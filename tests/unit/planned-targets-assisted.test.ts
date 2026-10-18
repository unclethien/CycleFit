import { describe, expect, it } from "vitest";

import {
  validatePlannedTargets,
  type PlannedTargets,
} from "@/domain/workouts/planned-targets";

/**
 * A load target on an assisted exercise is carried but unused, so it neither
 * fails a plan nor turns into a target anyone sees. Only the exercise's own flag
 * earns that: a load beside a mere assisted target is still a mistake.
 */

function targets(overrides: Partial<PlannedTargets> = {}): PlannedTargets {
  return {
    repMin: 8,
    repMax: 12,
    targetLoadKg: null,
    targetAssistedLoadKg: null,
    targetRir: null,
    targetRpe: null,
    targetDurationSeconds: null,
    targetDistanceM: null,
    ...overrides,
  };
}

const flagged = { modality: "strength", laterality: "bilateral", assisted: true };
const plain = { modality: "strength", laterality: "bilateral", assisted: false };

describe("validatePlannedTargets on an assisted exercise", () => {
  it("accepts a load target the exercise cannot show", () => {
    expect(
      validatePlannedTargets(flagged, targets({ targetLoadKg: "60.00" })),
    ).toBeNull();
  });

  it("accepts an assistance target and reps", () => {
    expect(
      validatePlannedTargets(flagged, targets({ targetAssistedLoadKg: "20.00" })),
    ).toBeNull();
  });

  it("still refuses what an assisted row cannot record", () => {
    expect(
      validatePlannedTargets(flagged, targets({ targetDurationSeconds: 60 })),
    ).toContain("targetDurationSeconds is not valid for a assisted exercise");
    expect(
      validatePlannedTargets(flagged, targets({ targetDistanceM: "100.00" })),
    ).toContain("targetDistanceM is not valid");
  });

  it("keeps a load target on an exercise that is not assisted", () => {
    expect(
      validatePlannedTargets(plain, targets({ targetLoadKg: "60.00" })),
    ).toBeNull();
  });

  it("does not forgive a load beside an assistance target on an unflagged exercise", () => {
    expect(
      validatePlannedTargets(
        plain,
        targets({ targetLoadKg: "60.00", targetAssistedLoadKg: "20.00" }),
      ),
    ).toContain("targetLoadKg is not valid for a assisted exercise");
  });

  it("does not let the flag excuse a load on a modality assistance cannot apply to", () => {
    expect(
      validatePlannedTargets(
        { modality: "timed", laterality: null, assisted: true },
        targets({ repMin: null, repMax: null, targetLoadKg: "60.00" }),
      ),
    ).toContain("targetLoadKg is not valid for a timed exercise");
  });
});
