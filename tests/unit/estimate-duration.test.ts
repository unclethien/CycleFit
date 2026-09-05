import { describe, expect, it } from "vitest";

import type { PlanDraftExercise } from "@/domain/planning/contract";
import {
  SECONDS_PER_REP,
  WARM_UP_MINUTES,
  estimateDayMinutes,
  estimateExerciseMinutes,
} from "@/domain/planning/estimate-duration";

/**
 * The estimate is a gate, not a nicety: a day that overruns the user's stated
 * budget is rejected by `validateFirstCycle`, and the template trims slots
 * against this same number. So the arithmetic is asserted against hand-computed
 * values rather than against itself.
 */

function exercise(overrides: Partial<PlanDraftExercise> = {}): PlanDraftExercise {
  return {
    exerciseId: "exercise-1",
    allowedActionId: null,
    sets: 3,
    repMin: 8,
    repMax: 12,
    targetDurationSeconds: null,
    targetRir: 2,
    targetRpe: null,
    restSeconds: 120,
    progressionStrategy: "double_progression",
    sourceType: "established",
    explanation: "Opening compound.",
    ...overrides,
  };
}

describe("estimateExerciseMinutes", () => {
  it("prices a rep-based set at the top of its range", () => {
    // 3 sets × (12 reps × 3 s + 120 s rest) = 468 s = 7.8 min.
    expect(estimateExerciseMinutes(exercise())).toBeCloseTo(7.8, 5);
  });

  it("prices an isometric set by its hold", () => {
    // 3 sets × (45 s hold + 60 s rest) = 315 s = 5.25 min.
    const hold = exercise({
      repMin: null,
      repMax: null,
      targetDurationSeconds: 45,
      restSeconds: 60,
      progressionStrategy: "time_progression",
    });

    expect(estimateExerciseMinutes(hold)).toBeCloseTo(5.25, 5);
  });

  it("falls back to a fixed rep count when there is no range", () => {
    const fixed = exercise({ repMin: 5, repMax: null, sets: 1, restSeconds: 0 });

    expect(estimateExerciseMinutes(fixed)).toBeCloseTo((5 * SECONDS_PER_REP) / 60, 5);
  });
});

describe("estimateDayMinutes", () => {
  it("adds one warm-up to a rep-based day", () => {
    const day = { exercises: [exercise(), exercise()] };

    // 3 + 7.8 + 7.8 = 18.6 → 19.
    expect(estimateDayMinutes(day)).toBe(19);
  });

  it("adds one warm-up to an isometric day", () => {
    const hold = exercise({
      repMin: null,
      repMax: null,
      targetDurationSeconds: 60,
      restSeconds: 60,
      sets: 3,
    });

    // 3 sets × 120 s = 6 min, twice, plus the warm-up.
    expect(estimateDayMinutes({ exercises: [hold, hold] })).toBe(WARM_UP_MINUTES + 12);
  });

  it("charges nothing for a rest day", () => {
    expect(estimateDayMinutes({ exercises: [] })).toBe(0);
  });

  it("grows with every slot, which is what lets the template trim", () => {
    const one = estimateDayMinutes({ exercises: [exercise()] });
    const two = estimateDayMinutes({ exercises: [exercise(), exercise()] });

    expect(two).toBeGreaterThan(one);
  });
});
