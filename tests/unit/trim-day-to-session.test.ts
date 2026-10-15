import { describe, expect, it } from "vitest";
import { estimateDayMinutes } from "@/domain/planning/estimate-duration";
import { bucketForSlug } from "@/domain/planning/pattern-slugs";
import {
  trimDayToSession,
  type TrimmableExercise,
  type TrimmableGroup,
} from "@/domain/planning/trim-day-to-session";

/**
 * Making a day fit the session by ending it sooner.
 *
 * Whole units leave from the end; the first unit and every main push, pull,
 * hinge or knee lift stay; cardio stays because it is the thing the user asked
 * to finish on. Nothing is shortened inside a unit, so what remains is exactly
 * as it was written.
 */

type Row = TrimmableExercise & { name: string };

let counter = 0;
function row(name: string, slug: string | null, overrides: Partial<Row> = {}): Row {
  counter += 1;
  return {
    id: `row-${String(counter)}-${name}`,
    name,
    groupId: null,
    laterality: "bilateral",
    modality: "strength",
    sets: 4,
    repMin: 8,
    repMax: 10,
    targetDurationSeconds: null,
    restSeconds: 90,
    plannedSets: null,
    primaryPatternSlug: slug,
    ...overrides,
  };
}

function minutes(rows: readonly Row[], groups: readonly TrimmableGroup[] = []): number {
  return estimateDayMinutes({
    exercises: rows.map((exercise) => ({
      ...exercise,
      patternBucket: bucketForSlug(exercise.primaryPatternSlug),
    })),
    groups,
  });
}

const day = (exercises: Row[], groups: TrimmableGroup[] = [], isRest = false) => ({
  isRest,
  exercises,
  groups,
});

describe("trimDayToSession", () => {
  it("leaves a day that already fits exactly as it is", () => {
    const exercises = [row("Bench", "horizontal-push"), row("Row", "vertical-pull")];
    const result = trimDayToSession(day(exercises), 120);

    expect(result.status).toBe("fits");
    expect(result.exercises).toBe(exercises);
    expect(result.droppedExerciseIds).toEqual([]);
  });

  it("leaves a rest day alone", () => {
    const result = trimDayToSession(day([], [], true), 30);
    expect(result.status).toBe("fits");
  });

  it("drops deferrable work from the end until the day fits, and nothing else", () => {
    const bench = row("Bench", "horizontal-push");
    const pull = row("Pull-up", "vertical-pull");
    const squatA = row("Goblet squat", "squat");
    const squatB = row("Split squat", "squat");
    const squatC = row("Wall sit", "squat");
    const all = [bench, pull, squatA, squatB, squatC];
    const budget = minutes([bench, pull, squatA]) + 1;

    const result = trimDayToSession(day(all), budget);

    expect(result.status).toBe("trimmed");
    expect(result.exercises.map((exercise) => exercise.id)).toEqual([
      bench.id,
      pull.id,
      squatA.id,
    ]);
    expect(result.droppedExerciseIds).toEqual([squatB.id, squatC.id]);
    expect(minutes(result.exercises)).toBeLessThanOrEqual(budget);
    // What stayed is the very same row, not a rewritten copy of it.
    expect(result.exercises[0]).toBe(bench);
  });

  it("keeps the main compound lifts even when they are last", () => {
    const warmupish = row("Plank", "squat");
    const bench = row("Bench", "horizontal-push");
    const hinge = row("Deadlift", "hip-hinge");
    const accessory = row("Curl", "squat");
    const all = [warmupish, accessory, bench, hinge];
    const floor = minutes([warmupish, bench, hinge]);

    const result = trimDayToSession(day(all), floor);

    expect(result.exercises.map((exercise) => exercise.id)).toEqual([
      warmupish.id,
      bench.id,
      hinge.id,
    ]);
    expect(result.droppedExerciseIds).toEqual([accessory.id]);
  });

  it("removes a superset as one unit with its group", () => {
    const bench = row("Bench", "horizontal-push");
    const a = row("Curl", "squat", { groupId: "g1", sets: 3 });
    const b = row("Pushdown", "squat", { groupId: "g1", sets: 3 });
    const group: TrimmableGroup = { id: "g1", kind: "superset", restSecondsAfter: 60 };
    const budget = minutes([bench]) + 1;

    const result = trimDayToSession(day([bench, a, b], [group]), budget);

    expect(result.status).toBe("trimmed");
    expect(result.exercises.map((exercise) => exercise.id)).toEqual([bench.id]);
    expect(result.groups).toEqual([]);
    expect(result.droppedExerciseIds).toEqual([a.id, b.id]);
  });

  it("keeps cardio, which the user asked to finish on", () => {
    const bench = row("Bench", "horizontal-push");
    const accessory = row("Fly", "squat");
    const cardio = row("Treadmill", "locomotion", {
      modality: "cardio",
      sets: 1,
      repMin: null,
      repMax: null,
      targetDurationSeconds: 1800,
    });
    const all = [bench, accessory, cardio];
    const budget = minutes([bench, cardio]);

    const result = trimDayToSession(day(all), budget);

    expect(result.exercises.map((exercise) => exercise.id)).toEqual([
      bench.id,
      cardio.id,
    ]);
    expect(result.droppedExerciseIds).toEqual([accessory.id]);
  });

  it("reports a day it cannot fit rather than cutting into protected work", () => {
    const exercises = [
      row("Bench", "horizontal-push", { sets: 10 }),
      row("Row", "vertical-pull", { sets: 10 }),
    ];
    const result = trimDayToSession(day(exercises), 20);

    expect(result.status).toBe("over");
    expect(result.exercises).toBe(exercises);
    expect(result.droppedExerciseIds).toEqual([]);
  });

  it("does not guess at a row it cannot measure", () => {
    const exercises = [
      row("Bench", "horizontal-push"),
      row("Mystery", "squat", { sets: null, repMin: null, repMax: null }),
    ];
    const result = trimDayToSession(day(exercises), 30);

    expect(result.status).toBe("unmeasurable");
    expect(result.exercises).toBe(exercises);
  });

  it("refuses to work to a session length that is not a whole number of minutes", () => {
    const exercises = [row("Bench", "horizontal-push")];
    expect(trimDayToSession(day(exercises), 3.5).status).toBe("invalid-budget");
  });
});
