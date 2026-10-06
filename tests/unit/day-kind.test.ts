import { describe, expect, it } from "vitest";

import type { PlannerProfile } from "@/domain/planning/contract";
import {
  CARDIO_BLOCK_MINUTES,
  isLegDay,
  MIN_MINUTES_FOR_CARDIO,
  strengthBudgetMinutes,
  wantsCardio,
} from "@/domain/planning/day-kind";

/**
 * Exercise ids are their pattern slugs here, so a day reads as the movements
 * it trains and `patternOf` is the identity on anything it knows.
 */
const KNOWN = new Set([
  "knee-dominant",
  "hip-hinge",
  "hip-extension",
  "horizontal-push",
  "vertical-push",
  "horizontal-pull",
  "vertical-pull",
  "elbow-flexion",
  "elbow-extension",
  "anti-extension",
  "loaded-carry",
  "locomotion",
  "conditioning",
]);
const patternOf = (exerciseId: string) =>
  KNOWN.has(exerciseId) ? exerciseId : undefined;
const dayOf = (...patterns: string[]) => patterns.map((exerciseId) => ({ exerciseId }));

const PUSH_PULL_LEGS_LEG_DAY = dayOf(
  "knee-dominant",
  "hip-hinge",
  "knee-dominant",
  "knee-dominant",
  "hip-extension",
);
const UPPER_LOWER_LOWER_DAY = dayOf(
  "knee-dominant",
  "hip-hinge",
  "knee-dominant",
  "hip-hinge",
  "loaded-carry",
  "anti-extension",
);
const FULL_BODY_DAY = dayOf(
  "knee-dominant",
  "horizontal-push",
  "hip-hinge",
  "horizontal-pull",
  "elbow-extension",
  "elbow-flexion",
  "anti-extension",
);
const PUSH_DAY = dayOf("horizontal-push", "horizontal-push", "elbow-extension");

function profile(
  overrides: Partial<Pick<PlannerProfile, "includeCardio" | "maxWorkoutMinutes">> = {},
): Pick<PlannerProfile, "includeCardio" | "maxWorkoutMinutes"> {
  return { includeCardio: true, maxWorkoutMinutes: 90, ...overrides };
}

describe("cardio block constants", () => {
  it("promises thirty minutes and needs a session of at least seventy-five", () => {
    expect(CARDIO_BLOCK_MINUTES).toBe(30);
    expect(MIN_MINUTES_FOR_CARDIO).toBe(75);
  });
});

describe("isLegDay", () => {
  it("counts a push/pull/legs leg day as a leg day", () => {
    expect(isLegDay(PUSH_PULL_LEGS_LEG_DAY, patternOf)).toBe(true);
  });

  it("counts an upper/lower lower day as a leg day despite its carry and core work", () => {
    expect(isLegDay(UPPER_LOWER_LOWER_DAY, patternOf)).toBe(true);
  });

  it("never counts a full-body day, which always presses", () => {
    expect(isLegDay(FULL_BODY_DAY, patternOf)).toBe(false);
  });

  it("does not count a push day", () => {
    expect(isLegDay(PUSH_DAY, patternOf)).toBe(false);
  });

  it("is spoiled by any pressing, pulling or arm work", () => {
    for (const upper of ["vertical-push", "vertical-pull", "elbow-flexion"]) {
      expect(isLegDay([...PUSH_PULL_LEGS_LEG_DAY, ...dayOf(upper)], patternOf)).toBe(
        false,
      );
    }
  });

  it("ignores core, carry, cardio and unclassified rows either way", () => {
    expect(
      isLegDay(
        [
          ...dayOf("hip-hinge"),
          ...dayOf("anti-extension", "loaded-carry", "locomotion", "conditioning"),
          { exerciseId: "not-in-the-pool" },
        ],
        patternOf,
      ),
    ).toBe(true);
    expect(
      isLegDay(dayOf("anti-extension", "loaded-carry", "locomotion"), patternOf),
    ).toBe(false);
  });

  it("does not count an empty day", () => {
    expect(isLegDay([], patternOf)).toBe(false);
  });
});

describe("wantsCardio", () => {
  it("wants cardio when it is asked for and the session has room", () => {
    expect(wantsCardio(profile({ maxWorkoutMinutes: 75 }))).toBe(true);
    expect(wantsCardio(profile({ maxWorkoutMinutes: 120 }))).toBe(true);
  });

  it("does not want cardio below seventy-five minutes", () => {
    expect(wantsCardio(profile({ maxWorkoutMinutes: 74 }))).toBe(false);
    expect(wantsCardio(profile({ maxWorkoutMinutes: 45 }))).toBe(false);
  });

  it("does not want cardio when the toggle is off or was never set", () => {
    expect(wantsCardio(profile({ includeCardio: false }))).toBe(false);
    expect(wantsCardio({ maxWorkoutMinutes: 90 })).toBe(false);
    expect(wantsCardio(profile({ includeCardio: undefined }))).toBe(false);
  });
});

describe("strengthBudgetMinutes", () => {
  it("leaves the lifting the session less thirty minutes, leg days included", () => {
    expect(strengthBudgetMinutes(profile())).toBe(60);
    expect(strengthBudgetMinutes(profile({ maxWorkoutMinutes: 75 }))).toBe(45);
  });

  it("gives every day the whole session when cardio is off or does not fit", () => {
    expect(strengthBudgetMinutes(profile({ includeCardio: false }))).toBe(90);
    expect(strengthBudgetMinutes(profile({ maxWorkoutMinutes: 60 }))).toBe(60);
  });
});
