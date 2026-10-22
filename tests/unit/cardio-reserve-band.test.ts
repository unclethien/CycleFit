import { describe, expect, it } from "vitest";

import type {
  PlanCandidate,
  PlanDraftDay,
  PlanDraftExercise,
  PlanDraftPayload,
  PlannerProfile,
} from "@/domain/planning/contract";
import { PLAN_DRAFT_SCHEMA_VERSION } from "@/domain/planning/contract";
import {
  CARDIO_SESSION_MINUTES,
  cardioReserveMinutes,
} from "@/domain/planning/day-kind";
import {
  estimateDayMinutes,
  estimateExerciseMinutes,
} from "@/domain/planning/estimate-duration";
import { budgetFloorMinutes, timedDay } from "@/domain/planning/fill-to-budget";
import { finishDraft } from "@/domain/planning/finish-draft";
import { templateFirstCycle } from "@/domain/planning/template-first-cycle";
import { REST_PREFERENCES } from "@/domain/planning/rest-preference";
import { catalogPool } from "../fixtures/catalog-pool";

/**
 * The cardio block and the lifting share one session, and each is measured by
 * the same estimator, so a day with cardio never reads under its floor without
 * a warning saying so.
 *
 * The reserve taken off the band is what the estimator charges the block, not
 * the thirty minutes it is named for: the setup every exercise carries is part
 * of it, and so is the half minute the day's rounding can add.
 */

const POOL = catalogPool();
const named = (name: string): PlanCandidate => {
  const found = POOL.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`pool has no ${name}`);
  return found;
};

function row(candidate: PlanCandidate): PlanDraftExercise {
  return {
    exerciseId: candidate.exerciseId,
    allowedActionId: null,
    sets: 3,
    repMin: 8,
    repMax: 10,
    targetDurationSeconds: null,
    targetRir: 2,
    targetRpe: null,
    restSeconds: 90,
    groupId: null,
    plannedSets: null,
    progressionStrategy: "double_progression",
    sourceType: "established",
    explanation: "Work.",
  };
}

const WEEK: Record<number, [string, string[]]> = {
  0: [
    "Push",
    ["Barbell Bench Press", "Barbell Overhead Press", "Barbell Floor Skull Crusher"],
  ],
  2: ["Pull", ["Barbell Bent Over Row", "Barbell Bicep Curl", "Barbell Shrug"]],
  4: [
    "Legs",
    ["Barbell High Bar Back Squat", "Barbell Romanian Deadlift", "Bodyweight Plank"],
  ],
};

function draft(): PlanDraftPayload {
  const days: PlanDraftDay[] = Array.from({ length: 14 }, (_unused, dayOffset) => {
    const planned = WEEK[dayOffset % 7];
    return planned
      ? {
          dayOffset,
          name: planned[0],
          isRest: false,
          exercises: planned[1].map((name) => row(named(name))),
        }
      : { dayOffset, name: "Rest", isRest: true, exercises: [] };
  });
  return {
    schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
    cycleTitle: "First cycle",
    summary: "Push, pull, legs.",
    warnings: [],
    days,
  };
}

describe("the cardio reserve", () => {
  it("is what the estimator charges the block, setup included", () => {
    const charged = estimateExerciseMinutes({
      sets: 1,
      repMin: null,
      repMax: null,
      targetDurationSeconds: 1_800,
      restSeconds: 0,
      patternBucket: null,
    });

    expect(CARDIO_SESSION_MINUTES).toBe(charged);
    expect(charged).toBeGreaterThan(30);
    expect(cardioReserveMinutes({ includeCardio: true, maxWorkoutMinutes: 90 })).toBe(
      charged,
    );
    expect(cardioReserveMinutes({ includeCardio: true, maxWorkoutMinutes: 60 })).toBe(
      0,
    );
  });

  const experiences = ["beginner", "intermediate", "advanced"] as const;
  const sessions = [75, 80, 85, 90, 100, 105, 120, 150, 180];

  for (const experience of experiences) {
    for (const maxWorkoutMinutes of sessions) {
      for (const restPreference of REST_PREFERENCES) {
        const label = `${experience}, ${String(maxWorkoutMinutes)} min, ${restPreference} rests`;

        it(`keeps every day with cardio inside its session, or says it is short: ${label}`, () => {
          const profile: PlannerProfile = {
            goal: "Get stronger",
            experience,
            availableDays: [1, 3, 5],
            maxWorkoutMinutes,
            effortScale: "rir",
            noveltyPreference: "balanced",
            unitSystem: "metric",
            restrictions: [],
            includeCardio: true,
            restPreference,
          };
          const floor = budgetFloorMinutes(maxWorkoutMinutes);
          const finished = finishDraft(draft(), profile, POOL, 20, { fill: true });
          const template = templateFirstCycle(profile, POOL, "2026-09-07");

          for (const day of [
            ...finished.days.slice(0, 7),
            ...template.days.slice(0, 7),
          ]) {
            if (day.isRest) continue;
            const total = estimateDayMinutes(timedDay(day, POOL));

            expect(total, `${day.name} is over the session`).toBeLessThanOrEqual(
              maxWorkoutMinutes,
            );
            if (total < floor) {
              expect(
                [...finished.warnings, ...template.warnings].some((warning) =>
                  warning.startsWith(`${day.name} plans`),
                ),
                `${day.name} reads ${String(total)} of a ${String(floor)}-minute floor with no warning`,
              ).toBe(true);
            }
          }
        });
      }
    }
  }
});
