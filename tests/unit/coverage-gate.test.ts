import { describe, expect, it } from "vitest";

import type {
  PlanCandidate,
  PlanDraftDay,
  PlanDraftExercise,
  PlanDraftPayload,
  PlannerProfile,
} from "@/domain/planning/contract";
import {
  coverageProblems,
  revalidateStoredCycle,
  validateFirstCycle,
  type CoverageMode,
  type FirstCycleContext,
} from "@/domain/planning/validate-first-cycle";
import { CYCLE_DAY_COUNT } from "@/lib/cycles/plan-input";
import { PLAN_DRAFT_SCHEMA_VERSION } from "@/server/ai/schemas/plan-draft";
import { catalogPool } from "../fixtures/catalog-pool";

/**
 * Gate 15: a push, pull or leg day has to work the groups it is named for.
 *
 * What matters is when it refuses. A model's or the template's first draft is
 * held to it, because the template can always answer with a day that passes. A
 * plan somebody already has, or one they edited, is never refused for it: the
 * gate only says so in a warning. And a group the session has no room for is
 * never refused either, because no draft could satisfy it.
 */

const STARTS_ON = "2026-09-07";
const MONDAY = 1;

const POOL = catalogPool();
const byName = (name: string): PlanCandidate => {
  const found = POOL.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`pool has no ${name}`);
  return found;
};

const BENCH = byName("Barbell Bench Press");
const INCLINE = byName("Barbell Incline Bench Press");
const PRESS = byName("Barbell Overhead Press");
const SKULL_CRUSHER = byName("Barbell Floor Skull Crusher");
const ROW = byName("Barbell Bent Over Row");
const PULL_UP = byName("Bar Pull Up");
const CURL = byName("Barbell Bicep Curl");
const SHRUG = byName("Barbell Shrug");
const SQUAT = byName("Barbell High Bar Back Squat");
const HINGE = byName("Barbell Romanian Deadlift");
const PLANK = byName("Bodyweight Plank");

function profile(overrides: Partial<PlannerProfile> = {}): PlannerProfile {
  return {
    goal: "Get stronger",
    experience: "intermediate",
    availableDays: [MONDAY],
    maxWorkoutMinutes: 120,
    effortScale: "rir",
    noveltyPreference: "balanced",
    unitSystem: "metric",
    restrictions: [],
    ...overrides,
  };
}

function row(candidate: PlanCandidate): PlanDraftExercise {
  const held = candidate.modality === "isometric";
  return {
    exerciseId: candidate.exerciseId,
    allowedActionId: null,
    sets: 3,
    repMin: held ? null : 8,
    repMax: held ? null : 12,
    targetDurationSeconds: held ? 30 : null,
    targetRir: held ? null : 2,
    targetRpe: null,
    restSeconds: 90,
    progressionStrategy: held ? "time_progression" : "double_progression",
    sourceType: "established",
    explanation: "Work for the day.",
  };
}

function day(
  dayOffset: number,
  name: string,
  candidates: readonly PlanCandidate[],
): PlanDraftDay {
  return {
    dayOffset,
    name,
    isRest: false,
    exercises: candidates.map(row),
  };
}

function context(
  coverage: CoverageMode | undefined,
  overrides: Partial<FirstCycleContext> = {},
): FirstCycleContext {
  let counter = 0;
  return {
    startsOn: STARTS_ON,
    profile: profile(),
    candidatesById: new Map(POOL.map((candidate) => [candidate.exerciseId, candidate])),
    userEquipmentSlugs: new Set(POOL.map((candidate) => candidate.equipmentSlug)),
    restrictedPatternSlugs: new Set(),
    restrictedExerciseIds: new Set(),
    newId: () => {
      counter += 1;
      return `00000000-0000-4000-9000-${String(counter).padStart(12, "0")}`;
    },
    ...(coverage === undefined ? {} : { coverage }),
    ...overrides,
  };
}

/** A push day that works chest and nothing else it is named for. */
const CHEST_ONLY = day(0, "Push A", [BENCH, INCLINE]);
/** A whole push day. */
const WHOLE_PUSH = day(0, "Push A", [BENCH, PRESS, SKULL_CRUSHER]);

describe("coverageProblems", () => {
  it("refuses a push day with no shoulders or triceps in error mode, naming the day and the groups", () => {
    const { errors, warnings } = coverageProblems([CHEST_ONLY], context("error"));

    expect(warnings).toEqual([]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      gate: 15,
      path: "days[0].exercises",
      message:
        "Push A is a push day with no shoulders or triceps, and push days train chest, shoulders and triceps.",
    });
  });

  it("only warns about the same day in warn mode", () => {
    const { errors, warnings } = coverageProblems([CHEST_ONLY], context("warn"));

    expect(errors).toEqual([]);
    expect(warnings).toEqual([
      "Push A is a push day with no shoulders or triceps, and push days train chest, shoulders and triceps.",
    ]);
  });

  it("says nothing when the mode is off or absent", () => {
    for (const mode of ["off", undefined] as const) {
      expect(coverageProblems([CHEST_ONLY], context(mode))).toEqual({
        errors: [],
        warnings: [],
      });
    }
  });

  it("is silent on a push day that works all three groups", () => {
    expect(coverageProblems([WHOLE_PUSH], context("error"))).toEqual({
      errors: [],
      warnings: [],
    });
  });

  it("holds a pull day to back, biceps and traps, and a leg day to legs and abs", () => {
    const pull = coverageProblems([day(1, "Pull A", [ROW, PULL_UP])], context("error"));
    const legs = coverageProblems([day(2, "Legs A", [SQUAT, HINGE])], context("error"));

    expect(pull.errors[0]?.message).toBe(
      "Pull A is a pull day with no biceps or traps, and pull days train back, biceps and traps.",
    );
    expect(legs.errors[0]?.message).toBe(
      "Legs A is a leg day with no abs, and leg days train legs and abs.",
    );
    expect(
      coverageProblems(
        [day(1, "Pull A", [ROW, CURL, SHRUG]), day(2, "Legs A", [SQUAT, PLANK])],
        context("error"),
      ),
    ).toEqual({ errors: [], warnings: [] });
  });

  it("leaves a full-body or upper day alone", () => {
    const fullBody = day(0, "Full body", [BENCH, ROW, SQUAT]);
    const upper = day(0, "Upper", [BENCH, ROW]);

    expect(coverageProblems([fullBody, upper], context("error"))).toEqual({
      errors: [],
      warnings: [],
    });
  });

  it("only warns for a group the session has no room for, even in error mode", () => {
    // Thirty minutes with standard rests fits chest and shoulders on a push
    // day but not triceps, so no draft could be asked for them.
    const tight = context("error", {
      profile: profile({ maxWorkoutMinutes: 30, restPreference: "standard" }),
    });
    const { errors, warnings } = coverageProblems(
      [day(0, "Push A", [BENCH, PRESS])],
      tight,
    );

    expect(errors).toEqual([]);
    expect(warnings).toEqual([
      "A 30-minute session leaves no room for triceps on push days.",
    ]);
  });

  it("still refuses the groups the same short session does have room for", () => {
    const tight = context("error", {
      profile: profile({ maxWorkoutMinutes: 30, restPreference: "standard" }),
    });
    const { errors, warnings } = coverageProblems([CHEST_ONLY], tight);

    expect(errors.map((error) => error.message)).toEqual([
      "Push A is a push day with no shoulders, and push days train chest, shoulders and triceps.",
    ]);
    expect(warnings).toEqual([
      "A 30-minute session leaves no room for triceps on push days.",
    ]);
  });

  it("only warns for a group no candidate in the pool can supply", () => {
    const withoutShrugs = POOL.filter((candidate) => !/Shrug/.test(candidate.name));
    const thinned = context("error", {
      candidatesById: new Map(
        withoutShrugs.map((candidate) => [candidate.exerciseId, candidate]),
      ),
    });
    const { errors, warnings } = coverageProblems(
      [day(1, "Pull A", [ROW, CURL])],
      thinned,
    );

    expect(errors).toEqual([]);
    expect(warnings).toEqual([
      "A 120-minute session leaves no room for traps on pull days.",
    ]);
  });

  it("warns about a core circuit on a push or pull day", () => {
    const { errors, warnings } = coverageProblems(
      [day(0, "Push A", [BENCH, PRESS, SKULL_CRUSHER, PLANK])],
      context("error"),
    );

    expect(errors).toEqual([]);
    expect(warnings).toEqual([
      "Push A carries a core circuit; push and pull days leave core for the leg day.",
    ]);
  });

  it("refuses only the days in scope, and warns about the rest", () => {
    const week = [
      { ...CHEST_ONLY, dayOffset: 0 },
      { ...CHEST_ONLY, dayOffset: 7, name: "Push B" },
    ];
    const { errors, warnings } = coverageProblems(
      week,
      context("error", { coverageOffsets: [7] }),
    );

    expect(errors.map((error) => error.path)).toEqual(["days[1].exercises"]);
    expect(errors[0]?.message).toContain("Push B is a push day");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("Push A is a push day");
  });

  it("says a message once when a week repeats across the cycle", () => {
    const week = [
      { ...CHEST_ONLY, dayOffset: 0 },
      { ...CHEST_ONLY, dayOffset: 7 },
    ];

    expect(coverageProblems(week, context("warn")).warnings).toHaveLength(1);
  });

  it("names a day with no name by its position", () => {
    const { warnings } = coverageProblems(
      [{ ...CHEST_ONLY, name: "" }],
      context("warn"),
    );

    expect(warnings[0]?.startsWith("Day 1 is a push day")).toBe(true);
  });
});

function draftOf(days: PlanDraftDay[]): PlanDraftPayload {
  const rest = Array.from({ length: CYCLE_DAY_COUNT }, (_unused, dayOffset) => ({
    dayOffset,
    name: "Rest",
    isRest: true,
    exercises: [],
  }));
  for (const trained of days) rest[trained.dayOffset] = trained as never;
  return {
    schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
    cycleTitle: "First cycle",
    summary: "Push on Monday.",
    warnings: [],
    days: rest,
  };
}

describe("validateFirstCycle with the coverage gate", () => {
  const gappy = draftOf([CHEST_ONLY, { ...CHEST_ONLY, dayOffset: 7 }]);

  it("refuses a chest-only push day as gate 15 in error mode", () => {
    const result = validateFirstCycle(gappy, context("error"));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect([...new Set(result.errors.map((error) => error.gate))]).toEqual([15]);
  });

  it("accepts it with a warning in warn mode, once, after the draft's own warnings", () => {
    const result = validateFirstCycle(
      { ...gappy, warnings: ["Take it easy."] },
      context("warn"),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.warnings).toEqual([
      "Take it easy.",
      "Push A is a push day with no shoulders or triceps, and push days train chest, shoulders and triceps.",
    ]);
  });

  it("accepts it without a word when the mode is off", () => {
    const result = validateFirstCycle(gappy, context("off"));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.warnings).toEqual([]);
  });

  it("never refuses a stored plan: the stored-plan check does not look at coverage", () => {
    const accepted = validateFirstCycle(gappy, context("off"));
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;

    expect(revalidateStoredCycle(accepted.plan, context("error"))).toEqual([]);
  });
});
