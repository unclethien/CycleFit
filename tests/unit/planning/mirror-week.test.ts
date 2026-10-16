import { describe, expect, it } from "vitest";

import {
  PLAN_DRAFT_SCHEMA_VERSION,
  type PlanDraftDay,
  type PlanDraftExercise,
  type PlanDraftGroup,
  type PlanDraftPayload,
  type PreviousCycleExercisePrompt,
  type PreviousCyclePromptData,
} from "@/domain/planning/contract";
import {
  foldFortnight,
  isSymmetricFortnight,
  isWholeWeek,
  layWeekOntoCycle,
  mirrorWeek,
} from "@/domain/planning/mirror-week";
import { weekdayForOffset } from "@/domain/planning/validate-first-cycle";
import type { PreviousCycleDay } from "@/domain/planning/validate-next-cycle";

/**
 * One week in, a fortnight out — and the same question asked backwards of a
 * fortnight somebody already trained.
 *
 * What matters about the mirror is that the copy is a copy: the session the
 * user reads on offset 10 has to be the session they read on offset 3, down to
 * the sets, the explanation and the action it enacts. The one thing that cannot
 * be copied is a group id, because ids are unique across all fourteen days, so
 * the re-keying and the re-pointing are checked on their own.
 *
 * What matters about the fold is that nothing the planner has to see goes
 * missing on the way in: a session trained in only one of the two weeks lands
 * on its own weekday with its verdict and its offered moves, a repeated
 * exercise keeps the targets the gates will hold the answer to, and a pairing
 * is carried only where it is still a pairing.
 */

const SQUAT = "00000000-0000-4000-8000-000000000001";
const PRESS = "00000000-0000-4000-8000-000000000002";
const ROW = "00000000-0000-4000-8000-000000000003";
const ACTION = "00000000-0000-4000-a000-000000000001";

/** One day of the reviewed cycle, as the planner is shown it. */
type PromptDay = PreviousCyclePromptData["days"][number];

function exercise(overrides: Partial<PlanDraftExercise> = {}): PlanDraftExercise {
  return {
    groupId: null,
    plannedSets: null,
    exerciseId: SQUAT,
    allowedActionId: ACTION,
    sets: 3,
    repMin: 5,
    repMax: 8,
    targetDurationSeconds: null,
    targetRir: 2,
    targetRpe: null,
    restSeconds: 150,
    progressionStrategy: "double_progression",
    sourceType: "progression",
    explanation: "Five to eight, one rep more than last time.",
    ...overrides,
  };
}

/** A week with one grouped session, one ungrouped session and five rest days. */
function week(): PlanDraftPayload {
  const days: PlanDraftDay[] = [
    {
      dayOffset: 0,
      name: "Lower",
      isRest: false,
      groups: [
        { id: "pair-a", kind: "superset", label: "A", rounds: 3, restSecondsAfter: 90 },
      ],
      exercises: [
        exercise({ groupId: "pair-a" }),
        exercise({ exerciseId: PRESS, groupId: "pair-a", allowedActionId: null }),
      ],
    },
    {
      dayOffset: 1,
      name: "Rest",
      isRest: true,
      groups: [],
      exercises: [],
    },
    {
      dayOffset: 2,
      name: "Upper",
      isRest: false,
      groups: [],
      exercises: [
        exercise({
          exerciseId: PRESS,
          plannedSets: {
            version: 1,
            items: [
              {
                setNumber: 1,
                role: "warmup",
                reps: 8,
                durationSeconds: null,
                tempo: null,
              },
              {
                setNumber: 2,
                role: "working",
                reps: 5,
                durationSeconds: null,
                tempo: "3010",
              },
              {
                setNumber: 3,
                role: "working",
                reps: 5,
                durationSeconds: null,
                tempo: "3010",
              },
            ],
          },
        }),
      ],
    },
    ...[3, 4, 5, 6].map((dayOffset) => ({
      dayOffset,
      name: "Rest",
      isRest: true,
      groups: [],
      exercises: [],
    })),
  ];

  return {
    schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
    cycleTitle: "Two weeks of the same week",
    summary: "One week, repeated.",
    warnings: ["The pool was thin."],
    days,
  };
}

describe("layWeekOntoCycle", () => {
  it("is the mirror for a fourteen-day cycle", () => {
    expect(layWeekOntoCycle(week().days, 14)).toEqual(mirrorWeek(week()).days);
  });

  it("lays a Wednesday week onto a twelve-day first cycle by weekday", () => {
    // 2026-09-30 is a Wednesday; twelve days run to Sunday 2026-10-11.
    const days = layWeekOntoCycle(week().days, 12);

    expect(days.map((day) => day.dayOffset)).toEqual(
      Array.from({ length: 12 }, (_unused, index) => index),
    );
    expect(days[0]?.name).toBe("Lower");
    expect(days[7]?.name).toBe("Lower");
    expect(days[2]?.name).toBe("Upper");
    expect(days[9]?.name).toBe("Upper");
    for (const day of days) {
      expect(weekdayForOffset("2026-09-30", day.dayOffset)).toBe(
        weekdayForOffset("2026-09-30", day.dayOffset % 7),
      );
    }
  });

  it("copies a weekday a third time on a seventeen-day cycle with its own group ids", () => {
    const days = layWeekOntoCycle(week().days, 17);

    expect(days).toHaveLength(17);
    expect(days[14]?.name).toBe("Lower");
    expect(days[0]?.groups?.map((group) => group.id)).toEqual(["pair-a"]);
    expect(days[7]?.groups?.map((group) => group.id)).toEqual(["pair-a~2"]);
    expect(days[14]?.groups?.map((group) => group.id)).toEqual(["pair-a~3"]);
    for (const row of days[14]?.exercises ?? []) expect(row.groupId).toBe("pair-a~3");

    const ids = days.flatMap((day) => day.groups ?? []).map((group) => group.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(days[15]?.isRest).toBe(true);
    expect(days[16]?.name).toBe("Upper");
  });

  it("lays a Wednesday week onto a nineteen-day first cycle with unique group ids", () => {
    // 2026-09-30 is a Wednesday; nineteen days run to Sunday 2026-10-18.
    const days = layWeekOntoCycle(week().days, 19);

    expect(days.map((day) => day.dayOffset)).toEqual(
      Array.from({ length: 19 }, (_unused, index) => index),
    );
    expect(days[14]?.groups?.map((group) => group.id)).toEqual(["pair-a~3"]);
    expect(days[18]?.name).toBe(days[4]?.name);
    const ids = days.flatMap((day) => day.groups ?? []).map((group) => group.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("reads the week from a shifted start when the cycle opens on another weekday", () => {
    // The cycle starts two weekdays after the week did, so its day 0 is the
    // week's day 2.
    const days = layWeekOntoCycle(week().days, 11, 2);

    expect(days[0]?.name).toBe("Upper");
    expect(days[5]?.name).toBe("Lower");
    expect(days[7]?.name).toBe("Upper");
  });

  it("knows a whole week from a broken one", () => {
    expect(isWholeWeek(week().days)).toBe(true);
    expect(isWholeWeek(week().days.slice(0, 6))).toBe(false);
    expect(isWholeWeek(week().days.map((day) => ({ ...day, dayOffset: 0 })))).toBe(
      false,
    );
  });
});

describe("mirrorWeek", () => {
  it("lays a whole week across a first cycle's real length", () => {
    const laid = mirrorWeek(week(), 12);
    expect(laid.days).toEqual(layWeekOntoCycle(week().days, 12));
  });

  it("mirrors a week with a hole in it, so the shape gate names the model's mistake", () => {
    const holed = { ...week(), days: week().days.slice(0, 6) };
    expect(mirrorWeek(holed, 12).days).toHaveLength(12);
    expect(mirrorWeek(holed, 12).days.map((day) => day.dayOffset)).toEqual([
      0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12,
    ]);
  });

  it("turns seven days into fourteen, one per offset and in order", () => {
    const mirrored = mirrorWeek(week());

    expect(mirrored.days).toHaveLength(14);
    expect(mirrored.days.map((day) => day.dayOffset)).toEqual(
      Array.from({ length: 14 }, (_unused, index) => index),
    );
  });

  it("leaves the envelope alone", () => {
    const original = week();
    const mirrored = mirrorWeek(original);

    expect(mirrored.schemaVersion).toBe(original.schemaVersion);
    expect(mirrored.cycleTitle).toBe(original.cycleTitle);
    expect(mirrored.summary).toBe(original.summary);
    expect(mirrored.warnings).toEqual(original.warnings);
    // And the week it was handed is untouched, so a caller may still read it.
    expect(original.days).toHaveLength(7);
  });

  it("repeats every session at the same offset one week later", () => {
    const mirrored = mirrorWeek(week());

    for (let dayOffset = 0; dayOffset < 7; dayOffset += 1) {
      const first = mirrored.days[dayOffset];
      const second = mirrored.days[dayOffset + 7];

      expect(second?.name).toBe(first?.name);
      expect(second?.isRest).toBe(first?.isRest);
      // Every field of every row except the group it points at, which has to
      // be the second week's own group.
      expect(second?.exercises.map(withoutGroup)).toEqual(
        first?.exercises.map(withoutGroup),
      );
    }
  });

  it("rests on the day the week rested", () => {
    const mirrored = mirrorWeek(week());

    expect(mirrored.days[8]?.isRest).toBe(true);
    expect(mirrored.days[8]?.exercises).toEqual([]);
  });

  it("re-keys the second week's groups and re-points their members", () => {
    const mirrored = mirrorWeek(week());

    const first = mirrored.days[0];
    const second = mirrored.days[7];

    expect(first?.groups?.map((group) => group.id)).toEqual(["pair-a"]);
    expect(second?.groups?.map((group) => group.id)).toEqual(["pair-a~2"]);
    expect(second?.groups?.[0]).toMatchObject({
      kind: "superset",
      label: "A",
      rounds: 3,
      restSecondsAfter: 90,
    });

    // Every id in the fortnight is distinct, which is what gate 8 checks, and
    // each member points at the group on its own day.
    const ids = mirrored.days
      .flatMap((day) => day.groups ?? [])
      .map((group) => group.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const row of second?.exercises ?? []) expect(row.groupId).toBe("pair-a~2");
  });

  it("leaves a groupId naming no group on the day exactly as it found it", () => {
    const orphaned = week();
    orphaned.days[2] = {
      ...orphaned.days[2]!,
      exercises: [exercise({ groupId: "nothing-here" })],
    };

    const mirrored = mirrorWeek(orphaned);

    // A plan the group gate already refuses: renaming the reference would hide
    // which row is wrong without making the plan any more valid.
    expect(mirrored.days[9]?.exercises[0]?.groupId).toBe("nothing-here");
  });

  it("keeps every session on the weekday it was planned for", () => {
    const mirrored = mirrorWeek(week());

    // Whatever day of the week the cycle opens on, offset k + 7 is the same
    // weekday as offset k — so the mirror cannot move a session onto a day the
    // user never offered.
    for (const startsOn of [
      "2026-09-06",
      "2026-09-07",
      "2026-09-08",
      "2026-09-09",
      "2026-09-10",
      "2026-09-11",
      "2026-09-12",
    ]) {
      for (const day of mirrored.days.slice(0, 7)) {
        expect(weekdayForOffset(startsOn, day.dayOffset + 7)).toBe(
          weekdayForOffset(startsOn, day.dayOffset),
        );
      }
    }
  });
});

function withoutGroup(row: PlanDraftExercise) {
  const { groupId: _groupId, ...rest } = row;
  return rest;
}

/** One previous day, as the gates and the symmetry check read it. */
function previousDay(
  dayOffset: number,
  exercises: PreviousCycleDay["exercises"],
): PreviousCycleDay {
  return { dayOffset, isRest: exercises.length === 0, exercises };
}

function previousExercise(
  exerciseId: string,
  overrides: Partial<PreviousCycleDay["exercises"][number]> = {},
) {
  return {
    exerciseId,
    sets: 3,
    repMin: 5,
    repMax: 8,
    targetDurationSeconds: null,
    targetLoadKg: 60,
    ...overrides,
  };
}

/** A fortnight that was written as one week and repeated. */
function mirroredFortnight(): PreviousCycleDay[] {
  const firstWeek = [
    previousDay(0, [previousExercise(SQUAT), previousExercise(PRESS)]),
    previousDay(1, []),
    previousDay(2, [previousExercise(PRESS)]),
    previousDay(3, []),
    previousDay(4, []),
    previousDay(5, []),
    previousDay(6, []),
  ];

  return [
    ...firstWeek,
    ...firstWeek.map((day) => ({ ...day, dayOffset: day.dayOffset + 7 })),
  ];
}

describe("isSymmetricFortnight", () => {
  it("reads a week repeated as the repeat it is", () => {
    expect(isSymmetricFortnight(mirroredFortnight())).toBe(true);
  });

  it("does not mind the order the work was written in", () => {
    const days = mirroredFortnight();
    days[7] = previousDay(7, [previousExercise(PRESS), previousExercise(SQUAT)]);

    expect(isSymmetricFortnight(days)).toBe(true);
  });

  it("refuses a second week that trains a different exercise", () => {
    const days = mirroredFortnight();
    days[8] = previousDay(8, [previousExercise(SQUAT)]);

    expect(isSymmetricFortnight(days)).toBe(false);
  });

  it("refuses a second week that carries a different set count", () => {
    const days = mirroredFortnight();
    days[10] = previousDay(10, [previousExercise(PRESS, { sets: 5 })]);

    expect(isSymmetricFortnight(days)).toBe(false);
  });

  it("refuses a rest day that moved between the weeks", () => {
    const days = mirroredFortnight();
    days[8] = previousDay(8, [previousExercise(SQUAT), previousExercise(PRESS)]);
    days[7] = previousDay(7, []);

    expect(isSymmetricFortnight(days)).toBe(false);
  });

  it("refuses an exercise the second week added to a session", () => {
    const days = mirroredFortnight();
    days[9] = previousDay(9, [previousExercise(SQUAT)]);

    expect(isSymmetricFortnight(days)).toBe(false);
  });

  it("refuses a fortnight missing one of the two days it compares", () => {
    const days = mirroredFortnight().filter((day) => day.dayOffset !== 11);

    expect(isSymmetricFortnight(days)).toBe(false);
  });

  it("does not read a load as part of the shape of the week", () => {
    // Loads are not gated targets, and the same session lifted heavier is still
    // the same session: what the app cannot mirror is the plan, not the log.
    const days = mirroredFortnight();
    days[7] = previousDay(7, [
      previousExercise(SQUAT, { targetLoadKg: 80 }),
      previousExercise(PRESS, { targetLoadKg: 80 }),
    ]);

    expect(isSymmetricFortnight(days)).toBe(true);
  });
});

/** One day of the previous cycle, as the planner is shown it. */
function promptDay(
  dayOffset: number,
  exercises: PreviousCycleExercisePrompt[],
  overrides: Partial<PromptDay> = {},
): PromptDay {
  return {
    dayOffset,
    name: exercises.length === 0 ? "Rest" : "Session",
    isRest: exercises.length === 0,
    groups: [],
    exercises,
    ...overrides,
  };
}

function promptExercise(
  exerciseId: string,
  overrides: Partial<PreviousCycleExercisePrompt> = {},
): PreviousCycleExercisePrompt {
  return {
    exerciseId,
    name: "Whatever it is called",
    sets: 3,
    repMin: 5,
    repMax: 8,
    targetDurationSeconds: null,
    targetRir: 2,
    targetRpe: null,
    restSeconds: 150,
    progressionStrategy: "double_progression",
    groupId: null,
    status: "hold",
    offeredActions: [],
    ...overrides,
  };
}

/** The pairing a folded day either keeps whole or does not keep. */
const PAIR: PlanDraftGroup = {
  id: "pair-b",
  kind: "superset",
  label: "B",
  rounds: 3,
  restSecondsAfter: 90,
};

describe("foldFortnight", () => {
  it("folds a week that was repeated back into that week", () => {
    const week = [
      promptDay(0, [promptExercise(SQUAT), promptExercise(PRESS)], { name: "Lower" }),
      promptDay(1, []),
      promptDay(2, [promptExercise(PRESS)], { name: "Upper" }),
      promptDay(3, []),
      promptDay(4, []),
      promptDay(5, []),
      promptDay(6, []),
    ];

    expect(
      foldFortnight([
        ...week,
        ...week.map((day) => ({ ...day, dayOffset: day.dayOffset + 7 })),
      ]),
    ).toEqual(week);
  });

  it("puts a session that trained only in the second week on its own weekday", () => {
    const squat = promptExercise(SQUAT, {
      status: "up",
      offeredActions: [
        {
          id: ACTION,
          kind: "increase_repetitions",
          proposed: { sets: 3, repMin: 6, repMax: 9, targetDurationSeconds: null },
        },
      ],
    });

    const folded = foldFortnight([promptDay(13, [squat], { name: "Lower" })]);

    expect(folded).toHaveLength(7);
    expect(folded.map((day) => day.dayOffset)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    // Its verdict and the move the engine offered travel with it, or a plan
    // that keeps the session has nothing to cite.
    expect(folded[6]).toEqual({
      dayOffset: 6,
      name: "Lower",
      isRest: false,
      groups: [],
      exercises: [squat],
    });
    expect(folded.slice(0, 6).every((day) => day.isRest)).toBe(true);
  });

  it("keeps the earlier day's targets where both weeks trained the same exercise", () => {
    const folded = foldFortnight([
      promptDay(2, [promptExercise(SQUAT, { sets: 3 })], { name: "Lower" }),
      promptDay(9, [promptExercise(SQUAT, { sets: 5 })], { name: "Lower again" }),
    ]);

    // The lower offset wins, which is the appearance the gates and the load
    // carry read a baseline off.
    expect(folded[2]?.exercises.map((row) => [row.exerciseId, row.sets])).toEqual([
      [SQUAT, 3],
    ]);
  });

  it("is a training day when either week trained, named after the one that did", () => {
    const folded = foldFortnight([
      promptDay(3, [], { name: "Rest" }),
      promptDay(10, [promptExercise(PRESS)], { name: "Upper" }),
    ]);

    expect(folded[3]).toMatchObject({ name: "Upper", isRest: false });
    expect(folded[3]?.exercises.map((row) => row.exerciseId)).toEqual([PRESS]);
  });

  it("carries a second-week pairing whose exercises all survive the fold", () => {
    const folded = foldFortnight([
      promptDay(6, [promptExercise(SQUAT)], { name: "Lower" }),
      promptDay(
        13,
        [
          promptExercise(PRESS, { groupId: PAIR.id }),
          promptExercise(ROW, { groupId: PAIR.id }),
        ],
        { name: "Upper", groups: [PAIR] },
      ),
    ]);

    expect(folded[6]?.groups).toEqual([PAIR]);
    expect(folded[6]?.exercises.map((row) => [row.exerciseId, row.groupId])).toEqual([
      [SQUAT, null],
      [PRESS, PAIR.id],
      [ROW, PAIR.id],
    ]);
  });

  it("drops a pairing the fold breaks up and unpairs what is left of it", () => {
    const folded = foldFortnight([
      promptDay(6, [promptExercise(SQUAT), promptExercise(PRESS)], { name: "Lower" }),
      promptDay(
        13,
        [
          promptExercise(PRESS, { groupId: PAIR.id }),
          promptExercise(ROW, { groupId: PAIR.id }),
        ],
        { name: "Upper", groups: [PAIR] },
      ),
    ]);

    // The press is already on this day, so what the pairing would have been is
    // one exercise: a group missing a member is added volume, not the pairing
    // the user trained.
    expect(folded[6]?.groups).toEqual([]);
    expect(folded[6]?.exercises.map((row) => [row.exerciseId, row.groupId])).toEqual([
      [SQUAT, null],
      [PRESS, null],
      [ROW, null],
    ]);
  });
});
