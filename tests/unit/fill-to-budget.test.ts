import { describe, expect, it } from "vitest";

import type {
  PlanCandidate,
  PlanDraftDay,
  PlanDraftExercise,
  PlannerProfile,
} from "@/domain/planning/contract";
import { estimateDayMinutes } from "@/domain/planning/estimate-duration";
import {
  budgetCeilingMinutes,
  budgetFloorMinutes,
  fillDayToBudget,
  MAX_FILLED_SETS,
  shortfallWarning,
  timedDay,
} from "@/domain/planning/fill-to-budget";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function candidate(
  n: number,
  patternSlug: string,
  overrides: Partial<PlanCandidate> = {},
): PlanCandidate {
  return {
    exerciseId: id(n),
    name: `${patternSlug} ${String(n)}`,
    modality: "strength",
    laterality: "bilateral",
    difficulty: "beginner",
    patternSlug,
    equipmentSlug: "barbell",
    ...overrides,
  };
}

const POOL: PlanCandidate[] = [
  candidate(1, "horizontal-push"),
  candidate(2, "horizontal-push"),
  candidate(3, "horizontal-push"),
  candidate(4, "elbow-extension"),
  candidate(5, "elbow-extension"),
  candidate(6, "locomotion", { modality: "cardio", name: "Treadmill Walk" }),
  candidate(7, "knee-dominant"),
  candidate(8, "knee-dominant"),
];

const PROFILE: PlannerProfile = {
  goal: "Build strength",
  experience: "intermediate",
  availableDays: [1, 3, 5],
  maxWorkoutMinutes: 90,
  effortScale: "rir",
  noveltyPreference: "balanced",
  unitSystem: "metric",
  restrictions: [],
};

function row(n: number, overrides: Partial<PlanDraftExercise> = {}): PlanDraftExercise {
  return {
    exerciseId: id(n),
    allowedActionId: null,
    sets: 3,
    repMin: 10,
    repMax: 12,
    targetDurationSeconds: null,
    targetRir: 2,
    targetRpe: null,
    restSeconds: 90,
    groupId: null,
    plannedSets: null,
    progressionStrategy: "double_progression",
    sourceType: "established",
    explanation: "A row.",
    ...overrides,
  };
}

function day(
  exercises: PlanDraftExercise[],
  extra: Partial<PlanDraftDay> = {},
): PlanDraftDay {
  return { dayOffset: 0, name: "Push", isRest: false, exercises, ...extra };
}

const minutes = (value: PlanDraftDay) => estimateDayMinutes(timedDay(value, POOL));

/** A pool with a lift for every group of a push, pull and leg day, fussy ones listed first. */
const SPLIT_POOL: PlanCandidate[] = [
  candidate(21, "horizontal-push", { name: "Barbell Bench Press" }),
  candidate(22, "horizontal-push", { name: "Barbell Incline Bench Press" }),
  candidate(23, "horizontal-push", { name: "Double Cable Chest Fly" }),
  candidate(24, "vertical-push", { name: "Barbell Half Kneeling Overhead Press" }),
  candidate(25, "vertical-push", { name: "Barbell Overhead Press" }),
  candidate(26, "shoulder-abduction", { name: "Resistance Band Pull Apart" }),
  candidate(27, "shoulder-abduction", { name: "Double Dumbbell Lateral Raise" }),
  candidate(28, "elbow-extension", { name: "Barbell Floor Skull Crusher" }),
  candidate(29, "elbow-flexion", { name: "Barbell Bicep Curl" }),
  candidate(30, "scapular-elevation", { name: "Barbell Shrug" }),
  candidate(31, "vertical-pull", { name: "Bar Pull Up" }),
  candidate(32, "knee-dominant", { name: "Barbell Back Squat" }),
  candidate(33, "knee-dominant", { name: "Barbell Front Squat" }),
  candidate(34, "hip-hinge", { name: "Barbell Sumo Deadlift" }),
  candidate(35, "anti-extension", { name: "Ab Wheel Rollout", modality: "isometric" }),
];

describe("fillDayToBudget on a push, pull or leg day", () => {
  const fill = (rows: PlanDraftExercise[], budget: number) =>
    fillDayToBudget(day(rows), budget, PROFILE, SPLIT_POOL).exercises.map(
      (exercise) => exercise.exerciseId,
    );
  const capped = (n: number) => row(n, { sets: MAX_FILLED_SETS });

  it("gives a push day with no shoulder lift a press or a lateral raise, not another chest lift", () => {
    const ids = fill([capped(21), capped(22), capped(28)], 90);

    expect(ids.slice(0, 3)).toEqual([id(21), id(22), id(28)]);
    expect(ids[3]).toBe(id(25));
    expect(ids).not.toContain(id(26));
  });

  it("picks the plain lift before the fussy one", () => {
    const ids = fill([capped(21), capped(22), capped(28)], 90);

    expect(ids).toContain(id(25));
    expect(ids.indexOf(id(25))).toBeLessThan(
      ids.includes(id(24)) ? ids.indexOf(id(24)) : Infinity,
    );
  });

  it("keeps a pull day to its own groups", () => {
    const ids = fill([capped(31)], 90);

    expect(ids).toContain(id(30));
    expect(ids).toContain(id(29));
    expect(ids).not.toContain(id(21));
    expect(ids).not.toContain(id(34));
  });

  it("adds legs to a leg day and leaves its abs to the circuit", () => {
    const ids = fill([capped(32), capped(34)], 90);

    expect(ids).toContain(id(33));
    expect(ids).not.toContain(id(35));
  });
});

describe("fillDayToBudget", () => {
  it("brings a short day into the 80-90% band", () => {
    const short = day([row(1), row(2)]);
    expect(minutes(short)).toBeLessThan(budgetFloorMinutes(40));

    const filled = fillDayToBudget(short, 40, PROFILE, POOL);

    expect(minutes(filled)).toBeGreaterThanOrEqual(budgetFloorMinutes(40));
    expect(minutes(filled)).toBeLessThanOrEqual(budgetCeilingMinutes(40));
  });

  it("states the band as 80% to 90% of the budget", () => {
    expect(budgetFloorMinutes(90)).toBe(72);
    expect(budgetCeilingMinutes(90)).toBe(81);
    expect(budgetFloorMinutes(60)).toBe(48);
    expect(budgetCeilingMinutes(60)).toBe(54);
  });

  it("stops at the top of the band even when more would still fit the budget", () => {
    // Each set of this row costs about thirteen minutes, so a day of three sets
    // sits under the floor of 48 and a fourth lands between the ceiling of 54
    // and the budget of 60. With the whole pool a single press, no accessory
    // can take its place.
    const onePress = [POOL[0] as PlanCandidate];
    const slow = day([row(1, { sets: 3, restSeconds: 750 })]);
    const refused = day([row(1, { sets: 4, restSeconds: 750 })]);
    const timed = (value: PlanDraftDay) =>
      estimateDayMinutes(timedDay(value, onePress));

    expect(timed(slow)).toBeLessThan(budgetFloorMinutes(60));
    expect(timed(refused)).toBeGreaterThan(budgetCeilingMinutes(60));
    expect(timed(refused)).toBeLessThanOrEqual(60);

    const filled = fillDayToBudget(slow, 60, PROFILE, onePress);

    expect(filled.exercises[0]?.sets).toBe(3);
    expect(timed(filled)).toBeLessThanOrEqual(budgetCeilingMinutes(60));
  });

  it("leaves a day already in the band alone", () => {
    const inBand = day([row(1), row(2)]);
    const budget = minutes(inBand);

    expect(fillDayToBudget(inBand, budget, PROFILE, POOL)).toBe(inBand);
  });

  it("spreads extra sets across the day, the opening lift first", () => {
    const short = day([row(1), row(2), row(3)]);
    const filled = fillDayToBudget(short, 42, PROFILE, POOL);

    expect(filled.exercises.map((exercise) => exercise.sets)).toEqual([5, 4, 4]);
  });

  it("grows a group by whole rounds, so every member's sets still equal the rounds", () => {
    const short = day(
      [
        row(1),
        row(4, { groupId: "arms", restSeconds: 0 }),
        row(5, { groupId: "arms", restSeconds: 0 }),
      ],
      {
        groups: [
          {
            id: "arms",
            kind: "superset",
            label: "Arms",
            rounds: 3,
            restSecondsAfter: 60,
          },
        ],
      },
    );
    const filled = fillDayToBudget(short, 60, PROFILE, POOL);
    const rounds = filled.groups?.[0]?.rounds;

    expect(rounds).toBeGreaterThan(3);
    for (const member of filled.exercises.filter((exercise) => exercise.groupId)) {
      expect(member.sets).toBe(rounds);
    }
  });

  it("repeats a planned sequence's last set, keeping set numbers contiguous", () => {
    const pyramid = row(1, {
      sets: 4,
      repMin: 10,
      repMax: 15,
      progressionStrategy: "manual",
      plannedSets: {
        version: 1,
        items: [15, 12, 10, 10].map((reps, index) => ({
          setNumber: index + 1,
          role: "working" as const,
          reps,
          durationSeconds: null,
          tempo: null,
        })),
      },
    });
    const onePress = [POOL[0] as PlanCandidate];
    const filled = fillDayToBudget(day([pyramid]), 25, PROFILE, onePress);
    const main = filled.exercises[0];

    expect(main?.sets).toBe(MAX_FILLED_SETS);
    expect(main?.plannedSets?.items.map((item) => [item.setNumber, item.reps])).toEqual(
      [
        [1, 15],
        [2, 12],
        [3, 10],
        [4, 10],
        [5, 10],
      ],
    );
  });

  it("adds accessories from the push groups once every row is at the cap, never cardio or legs", () => {
    const capped = day([
      row(1, { sets: MAX_FILLED_SETS }),
      row(2, { sets: MAX_FILLED_SETS }),
    ]);
    const filled = fillDayToBudget(capped, 90, PROFILE, POOL);
    const ids = filled.exercises.map((exercise) => exercise.exerciseId);

    // Triceps have no lift yet and chest has two, so both triceps lifts come
    // before a third press.
    expect(ids).toEqual([id(1), id(2), id(4), id(5), id(3)]);
    expect(ids).not.toContain(id(6));
    expect(ids).not.toContain(id(7));
  });

  it("writes an added accessory's rest from the lifter's preference", () => {
    const capped = day([
      row(1, { sets: MAX_FILLED_SETS }),
      row(2, { sets: MAX_FILLED_SETS }),
    ]);
    const addedRest = (restPreference: PlannerProfile["restPreference"]) =>
      fillDayToBudget(capped, 90, { ...PROFILE, restPreference }, POOL).exercises.find(
        (exercise) => exercise.exerciseId === id(3),
      )?.restSeconds;

    expect(addedRest(undefined)).toBe(60);
    expect(addedRest("standard")).toBe(60);
    expect(addedRest("long")).toBe(90);
    // A shorter rest makes the day shorter, so the fill may add more than one;
    // the first one it adds still rests as the preset says.
    expect(addedRest("short")).toBe(30);
  });

  it("puts added accessories ahead of the day's groups", () => {
    const capped = day(
      [
        row(1, { sets: MAX_FILLED_SETS }),
        row(4, { groupId: "arms", restSeconds: 0, sets: MAX_FILLED_SETS }),
        row(5, { groupId: "arms", restSeconds: 0, sets: MAX_FILLED_SETS }),
      ],
      {
        groups: [
          {
            id: "arms",
            kind: "superset",
            label: "Arms",
            rounds: MAX_FILLED_SETS,
            restSecondsAfter: 60,
          },
        ],
      },
    );
    const filled = fillDayToBudget(capped, 90, PROFILE, POOL);

    expect(filled.exercises.map((exercise) => exercise.exerciseId)).toEqual([
      id(1),
      id(2),
      id(3),
      id(4),
      id(5),
    ]);
  });

  it("takes every row to four sets before adding an exercise, and a fifth set after", () => {
    const short = day([row(1), row(2)]);
    const filled = fillDayToBudget(short, 45, PROFILE, POOL);

    expect(filled.exercises.length).toBeGreaterThan(2);
    expect(filled.exercises.every((exercise) => exercise.sets >= 4)).toBe(true);
  });

  it("rotates added accessories through the buckets the day trains", () => {
    const capped = day([
      row(7, { sets: MAX_FILLED_SETS }),
      row(1, { sets: MAX_FILLED_SETS }),
    ]);
    const filled = fillDayToBudget(capped, 90, PROFILE, POOL);

    expect(filled.exercises.map((exercise) => exercise.exerciseId)).toEqual([
      id(7),
      id(1),
      id(8),
      id(2),
      id(3),
    ]);
  });

  it("never goes over the budget, and says so when it cannot reach the band", () => {
    const thin = day([row(1, { sets: MAX_FILLED_SETS })]);
    const onePress = [POOL[0] as PlanCandidate];
    const filled = fillDayToBudget(thin, 120, PROFILE, onePress);

    expect(estimateDayMinutes(timedDay(filled, onePress))).toBeLessThanOrEqual(120);
    expect(shortfallWarning(filled, 120, onePress)).toMatch(
      /^Push plans about \d+ of your 120 minutes/,
    );
  });

  it("leaves a rest day alone", () => {
    const rest = day([], { isRest: true, name: "Rest" });
    expect(fillDayToBudget(rest, 90, PROFILE, POOL)).toBe(rest);
    expect(shortfallWarning(rest, 90, POOL)).toBeNull();
  });
});
