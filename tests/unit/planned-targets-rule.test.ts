import { describe, expect, it } from "vitest";

import type { PlanCandidate, PlannerProfile } from "@/domain/planning/contract";
import { templateFirstCycle } from "@/domain/planning/template-first-cycle";
import { TEMPLATE_BUCKETS, slugsForBucket } from "@/domain/planning/pattern-slugs";
import {
  allowsPlannedLoad,
  defaultPlannedTargets,
  describePlanProblem,
  plannedTargetKinds,
  plannedTargetProblem,
  validatePlannedTargets,
  type CanonicalExercise,
  type PlannedTargets,
} from "@/domain/workouts/planned-targets";

import { catalogModality } from "../fixtures/catalog-hold";

/**
 * The one rule every place that judges a planned target asks: the set row's
 * variant decides which targets can be planned. Every target kind is run
 * against every variant the logger knows, so a variant added later without a
 * decision here fails loudly.
 */

const EMPTY: PlannedTargets = {
  repMin: null,
  repMax: null,
  targetLoadKg: null,
  targetAssistedLoadKg: null,
  targetRir: null,
  targetRpe: null,
  targetDurationSeconds: null,
  targetDistanceM: null,
};

const EXERCISES: Record<string, CanonicalExercise> = {
  strength: { modality: "strength", laterality: "bilateral" },
  bodyweight: { modality: "bodyweight", laterality: "bilateral" },
  assisted: { modality: "strength", laterality: "bilateral", assisted: true },
  timed: { modality: "timed", laterality: "bilateral" },
  distance: { modality: "distance", laterality: "bilateral" },
  cardio: { modality: "cardio", laterality: "bilateral" },
  isometric: { modality: "isometric", laterality: "bilateral" },
};

const TARGETS: Record<string, Partial<PlannedTargets>> = {
  reps: { repMin: 8, repMax: 12 },
  time: { targetDurationSeconds: 45 },
  load: { repMin: 8, repMax: 12, targetLoadKg: "60.00" },
  distance: { targetDurationSeconds: 600, targetDistanceM: "1000.00" },
  effort: { repMin: 8, repMax: 12, targetRir: 2 },
};

/** Which target kind each variant accepts: the table the editor offers from. */
const ACCEPTS: Record<string, readonly string[]> = {
  strength: ["reps", "load", "effort"],
  bodyweight: ["reps", "effort"],
  assisted: ["reps", "load", "effort"],
  timed: ["time"],
  distance: ["time", "distance"],
  cardio: ["time", "distance"],
  isometric: ["time"],
};

describe("the planned-target rule", () => {
  for (const [variant, exercise] of Object.entries(EXERCISES)) {
    for (const [kind, targets] of Object.entries(TARGETS)) {
      const accepted = ACCEPTS[variant]?.includes(kind) ?? false;
      it(`${accepted ? "accepts" : "refuses"} a ${kind} target on a ${variant} exercise`, () => {
        const problem = plannedTargetProblem(exercise, { ...EMPTY, ...targets });
        if (accepted) expect(problem).toBeNull();
        else expect(problem?.reason).toMatch(/^this exercise /);
      });
    }
  }

  it("names the kind a timed plank should have been planned by", () => {
    const plank = EXERCISES.bodyweight!;
    expect(
      plannedTargetProblem(plank, { ...EMPTY, targetDurationSeconds: 45 }),
    ).toEqual({
      message: "targetDurationSeconds is not valid for a bodyweight exercise.",
      reason: "this exercise is planned by reps, not time.",
    });
    expect(
      plannedTargetProblem(EXERCISES.isometric!, { ...EMPTY, repMin: 8, repMax: 12 })
        ?.reason,
    ).toBe("this exercise is planned by time, not reps.");
  });

  it("keeps the technical message the planner gates have always fed back", () => {
    expect(
      validatePlannedTargets(EXERCISES.timed!, { ...EMPTY, targetLoadKg: "10.00" }),
    ).toBe("targetLoadKg is not valid for a timed exercise.");
  });

  it("reads numbers from the editor's form the same as strings from the database", () => {
    const bodyweight = EXERCISES.bodyweight!;
    expect(
      plannedTargetProblem(bodyweight, { ...EMPTY, repMin: 8, targetLoadKg: 20 })
        ?.reason,
    ).toBe("this exercise has no weight to plan.");
    // A form leaves fields it never touched undefined; that is not a target.
    expect(
      plannedTargetProblem(bodyweight, {
        repMin: 8,
        repMax: 12,
        targetLoadKg: undefined,
        targetAssistedLoadKg: undefined,
        targetRir: undefined,
        targetRpe: undefined,
        targetDurationSeconds: undefined,
        targetDistanceM: undefined,
      }),
    ).toBeNull();
  });

  it("judges individual set targets by the same variant", () => {
    const plannedSets = {
      version: 1 as const,
      items: [
        {
          setNumber: 1,
          role: "working" as const,
          reps: null,
          durationSeconds: 30,
          tempo: null,
        },
      ],
    };
    expect(
      plannedTargetProblem(EXERCISES.strength!, { ...EMPTY, plannedSets })?.reason,
    ).toBe("this exercise is planned by reps, not time.");
    expect(
      plannedTargetProblem(EXERCISES.isometric!, { ...EMPTY, plannedSets }),
    ).toBeNull();
  });

  it("offers exactly the kinds and load each variant accepts", () => {
    for (const [variant, exercise] of Object.entries(EXERCISES)) {
      const accepts = ACCEPTS[variant] ?? [];
      expect(plannedTargetKinds(exercise)).toEqual(
        ["reps", "time"].filter((kind) => accepts.includes(kind)),
      );
      // An assisted exercise carries a load nobody reads; the editor does not offer one.
      expect(allowsPlannedLoad(exercise)).toBe(variant === "strength");
    }
  });

  it("starts a new exercise in the kind it is planned by", () => {
    for (const exercise of Object.values(EXERCISES)) {
      expect(
        plannedTargetProblem(exercise, {
          ...EMPTY,
          ...defaultPlannedTargets(exercise),
        }),
      ).toBeNull();
    }
  });

  it("points at the day and the exercise, or says the reason alone", () => {
    expect(
      describePlanProblem({
        dayIndex: 2,
        exerciseName: "Plank",
        reason: "this exercise is planned by reps, not time.",
      }),
    ).toBe("Day 3, Plank: this exercise is planned by reps, not time.");
    expect(
      describePlanProblem({
        dayIndex: null,
        exerciseName: null,
        reason: "plan it again.",
      }),
    ).toBe("Plan it again.");
  });
});

describe("a listed hold against the planned-target rule", () => {
  const PUSH_UP = "Bodyweight Push Up";
  const FOREARM_PLANK = "Bodyweight Forearm Plank";
  const exercise = (name: string): CanonicalExercise => ({
    modality: catalogModality(name),
    laterality: "bilateral",
  });

  it("still plans an unlisted bodyweight exercise by reps and refuses time on it", () => {
    expect(catalogModality(PUSH_UP)).toBe("bodyweight");
    expect(plannedTargetKinds(exercise(PUSH_UP))).toEqual(["reps"]);
    expect(
      plannedTargetProblem(exercise(PUSH_UP), { ...EMPTY, targetDurationSeconds: 45 }),
    ).toEqual({
      message: "targetDurationSeconds is not valid for a bodyweight exercise.",
      reason: "this exercise is planned by reps, not time.",
    });
  });

  it("plans a listed hold by time, and refuses reps with the existing reason", () => {
    const plank = exercise(FOREARM_PLANK);
    expect(plank.modality).toBe("isometric");
    expect(plannedTargetKinds(plank)).toEqual(["time"]);
    expect(
      plannedTargetProblem(plank, { ...EMPTY, targetDurationSeconds: 45 }),
    ).toBeNull();
    expect(plannedTargetProblem(plank, { ...EMPTY, repMin: 8, repMax: 12 })).toEqual({
      message: "rep range is not valid for a isometric exercise.",
      reason: "this exercise is planned by time, not reps.",
    });
  });

  it("plans no weight on a hold, though a set of it may log added weight", () => {
    // The added weight comes from what was logged last time; a planned row
    // carries no added-weight target and no load.
    const plank = exercise(FOREARM_PLANK);
    expect(allowsPlannedLoad(plank)).toBe(false);
    expect(
      plannedTargetProblem(plank, {
        ...EMPTY,
        targetDurationSeconds: 45,
        targetLoadKg: "10.00",
      })?.reason,
    ).toBe("this exercise has no weight to plan.");
    expect(
      plannedTargetProblem(plank, {
        ...EMPTY,
        targetDurationSeconds: 45,
        targetRir: 2,
      })?.reason,
    ).toBe("this exercise has no effort to plan.");
  });

  it("starts a listed hold at the default hold time", () => {
    expect(defaultPlannedTargets(exercise(FOREARM_PLANK))).toEqual({
      repMin: null,
      repMax: null,
      targetDurationSeconds: 45,
    });
  });
});

describe("the generated plans against the planned-target rule", () => {
  /** One candidate per modality per pattern, so every variant reaches the template. */
  const MODALITIES = ["strength", "bodyweight", "isometric", "timed", "cardio"];
  let counter = 0;
  const pool: PlanCandidate[] = TEMPLATE_BUCKETS.filter((bucket) => bucket !== "other")
    .flatMap((bucket) => slugsForBucket(bucket).slice(0, 2))
    .flatMap((patternSlug) =>
      MODALITIES.map((modality) => {
        counter += 1;
        return {
          exerciseId: `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`,
          name: `${patternSlug} ${modality}`,
          modality,
          laterality: "bilateral",
          difficulty: "beginner",
          patternSlug,
          equipmentSlug: "barbell",
        };
      }),
    );
  const byId = new Map(pool.map((candidate) => [candidate.exerciseId, candidate]));

  const profile = (availableDays: number[]): PlannerProfile => ({
    goal: "Build strength",
    experience: "beginner",
    availableDays,
    maxWorkoutMinutes: 60,
    effortScale: "rir",
    noveltyPreference: "balanced",
    unitSystem: "metric",
    restrictions: [],
  });

  for (const days of [
    [1, 3, 5],
    [1, 2, 4, 5],
    [1, 2, 3, 4, 5, 6],
  ]) {
    it(`passes for a ${String(days.length)}-day week`, () => {
      const plan = templateFirstCycle(profile(days), pool, "2026-09-07");
      const rows = plan.days.flatMap((day) => day.exercises);
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        const candidate = byId.get(row.exerciseId);
        expect(candidate).toBeDefined();
        expect(
          plannedTargetProblem(candidate!, {
            plannedSets: row.plannedSets,
            repMin: row.repMin,
            repMax: row.repMax,
            targetLoadKg: row.targetLoadKg,
            targetAssistedLoadKg: null,
            targetRir: row.targetRir,
            targetRpe: row.targetRpe,
            targetDurationSeconds: row.targetDurationSeconds,
            targetDistanceM: null,
          }),
        ).toBeNull();
      }
    });
  }
});
