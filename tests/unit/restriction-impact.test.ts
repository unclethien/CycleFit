import { describe, expect, it } from "vitest";

import type { PlanCandidate } from "@/domain/planning/contract";
import {
  formatRestrictionImpactSentence,
  summarizeRestrictionImpact,
} from "@/domain/planning/restriction-impact";

function candidate(
  exerciseId: string,
  name: string,
  patternSlug: string,
  overrides: Partial<PlanCandidate> = {},
): PlanCandidate {
  return {
    exerciseId,
    name,
    modality: "strength",
    assisted: false,
    laterality: "bilateral",
    difficulty: "beginner",
    patternSlug,
    equipmentSlug: "barbell",
    targetMuscles: ["shoulders"],
    ...overrides,
  };
}

describe("summarizeRestrictionImpact", () => {
  it("counts eligible exercises kept out per restricted pattern and picks plain examples", () => {
    const rows = [
      candidate("e1", "Alternating Double Dumbbell Arnold Press", "vertical-push", {
        equipmentSlug: "dumbbell",
      }),
      candidate("e2", "Barbell Overhead Press", "vertical-push"),
      candidate("e3", "Dumbbell Arnold Press", "vertical-push", {
        equipmentSlug: "dumbbell",
      }),
      candidate("e4", "Barbell Bench Press", "horizontal-push"),
      // Unowned equipment is not counted as kept out by the restriction.
      candidate("e5", "Kettlebell Press", "vertical-push", {
        equipmentSlug: "kettlebell",
      }),
      // Expert difficulty is outside every ceiling and never enters the plan.
      candidate("e6", "Barbell Expert Press", "vertical-push", {
        difficulty: "expert",
      }),
      // Duplicate row from two primary equipment matches counts once.
      candidate("e2", "Barbell Overhead Press", "vertical-push", {
        equipmentSlug: "dumbbell",
      }),
    ];

    const impact = summarizeRestrictionImpact(rows, {
      experience: "intermediate",
      equipmentSlugs: new Set(["barbell", "dumbbell"]),
      restrictions: [
        { description: "No overhead pressing", movementPatternSlug: "vertical-push" },
        // Free-text note does not filter and produces no kept-out entry.
        { description: "Left wrist feels tight", movementPatternSlug: null },
      ],
      restrictedExerciseIds: new Set(),
    });

    expect(impact).toEqual([
      {
        patternSlug: "vertical-push",
        label: "No overhead pressing",
        excludedCount: 3,
        exampleNames: ["Barbell Overhead Press", "Dumbbell Arnold Press"],
      },
    ]);
  });

  it("respects the experience ceiling when counting kept-out exercises", () => {
    const rows = [
      candidate("e1", "Barbell Overhead Press", "vertical-push", {
        difficulty: "beginner",
      }),
      candidate("e2", "Barbell Push Jerk", "vertical-push", {
        difficulty: "advanced",
      }),
    ];

    const beginnerImpact = summarizeRestrictionImpact(rows, {
      experience: "beginner",
      equipmentSlugs: new Set(["barbell"]),
      restrictions: [
        { description: "No overhead pressing", movementPatternSlug: "vertical-push" },
      ],
      restrictedExerciseIds: new Set(),
    });

    expect(beginnerImpact[0]?.excludedCount).toBe(1);
    expect(beginnerImpact[0]?.exampleNames).toEqual(["Barbell Overhead Press"]);
  });

  it("returns empty when there are only free-text notes", () => {
    const rows = [candidate("e1", "Barbell Bench Press", "horizontal-push")];

    expect(
      summarizeRestrictionImpact(rows, {
        experience: "advanced",
        equipmentSlugs: new Set(["barbell"]),
        restrictions: [{ description: "No bench press", movementPatternSlug: null }],
        restrictedExerciseIds: new Set(),
      }),
    ).toEqual([]);
  });

  it("deduplicates multiple restrictions naming the same movement pattern", () => {
    const rows = [candidate("e1", "Barbell Overhead Press", "vertical-push")];

    const impact = summarizeRestrictionImpact(rows, {
      experience: "advanced",
      equipmentSlugs: new Set(["barbell"]),
      restrictions: [
        { description: "No overhead pressing", movementPatternSlug: "vertical-push" },
        { description: "Still no overhead", movementPatternSlug: "vertical-push" },
      ],
      restrictedExerciseIds: new Set(),
    });

    expect(impact).toHaveLength(1);
    expect(impact[0]?.label).toBe("No overhead pressing");
  });
});

describe("formatRestrictionImpactSentence", () => {
  it("says a restriction keeps no exercises out right now, and counts one or more in the present tense", () => {
    expect(
      formatRestrictionImpactSentence({
        patternSlug: "vertical-push",
        label: "No overhead pressing",
        excludedCount: 0,
        exampleNames: [],
      }),
    ).toBe("No overhead pressing keeps no exercises out of your plans right now.");

    expect(
      formatRestrictionImpactSentence({
        patternSlug: "vertical-push",
        label: "No overhead pressing",
        excludedCount: 1,
        exampleNames: ["Overhead Press"],
      }),
    ).toBe(
      "No overhead pressing keeps 1 exercise out of your plans, including Overhead Press.",
    );

    expect(
      formatRestrictionImpactSentence({
        patternSlug: "vertical-push",
        label: "No overhead pressing",
        excludedCount: 14,
        exampleNames: ["Overhead Press", "Arnold Press"],
      }),
    ).toBe(
      "No overhead pressing keeps 14 exercises out of your plans, including Overhead Press and Arnold Press.",
    );
  });
});
