import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  applyCardioBlock,
  BUILT_IN_CARDIO_SLUGS,
  CARDIO_BLOCK_SECONDS,
  cardioRow,
  isCardioBlockRow,
  isLowImpactCardio,
  liftingCandidates,
  LOW_IMPACT_CARDIO_EXPLANATION,
  pickCardioExercise,
  pickLowImpactCardio,
} from "@/domain/planning/cardio-block";
import type {
  PlanCandidate,
  PlanDraftDay,
  PlanDraftExercise,
  PlanDraftGroup,
  PlannerProfile,
} from "@/domain/planning/contract";
import { estimateDayMinutes } from "@/domain/planning/estimate-duration";
import { timedDay } from "@/domain/planning/fill-to-budget";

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

function cardio(n: number, equipmentSlug: string): PlanCandidate {
  return candidate(n, "locomotion", {
    modality: "cardio",
    name: `${equipmentSlug} cardio`,
    equipmentSlug,
  });
}

const PRESS = candidate(1, "horizontal-push");
const INCLINE = candidate(2, "horizontal-push");
const TRICEPS = candidate(3, "elbow-extension");
const BICEPS = candidate(4, "elbow-flexion");
const SQUAT = candidate(5, "knee-dominant");
const HINGE = candidate(6, "hip-hinge");
const PLANK = candidate(7, "anti-extension", {
  modality: "isometric",
  equipmentSlug: "bodyweight",
});
const SIDE_PLANK = candidate(8, "anti-lateral-flexion", {
  modality: "isometric",
  equipmentSlug: "bodyweight",
});
const ROW = candidate(9, "horizontal-pull");
const FLY = candidate(10, "horizontal-push");
const DECLINE = candidate(11, "horizontal-push");
const PUSHDOWN = candidate(12, "elbow-extension");
const TREADMILL = cardio(20, "treadmill");
const BIKE = cardio(21, "stationary-bike");
const ROWER = cardio(22, "rowing-machine");
const JOG = cardio(23, "bodyweight");
const ELLIPTICAL = cardio(24, "elliptical");
const INCLINE_WALK = candidate(25, "locomotion", {
  modality: "cardio",
  name: "Incline Treadmill Walk (12-3-30)",
  equipmentSlug: "treadmill",
});
const WALK_OR_RUN = candidate(26, "locomotion", {
  modality: "cardio",
  name: "Treadmill Walk / Run",
  equipmentSlug: "treadmill",
});
const FLAT_WALK = candidate(27, "locomotion", {
  modality: "cardio",
  name: "Brisk Flat Walk",
  equipmentSlug: "bodyweight",
});
const WALK_OR_JOG = candidate(28, "locomotion", {
  modality: "cardio",
  name: "Brisk Walk or Easy Jog",
  equipmentSlug: "bodyweight",
});

const LIFTS = [
  PRESS,
  INCLINE,
  TRICEPS,
  BICEPS,
  SQUAT,
  HINGE,
  PLANK,
  SIDE_PLANK,
  ROW,
  FLY,
];
const POOL = [...LIFTS, BIKE, TREADMILL];

const PROFILE: PlannerProfile = {
  goal: "Build strength",
  experience: "intermediate",
  availableDays: [1, 3, 5],
  maxWorkoutMinutes: 90,
  effortScale: "rir",
  noveltyPreference: "balanced",
  unitSystem: "metric",
  restrictions: [],
  includeCardio: true,
};

function row(
  exercise: PlanCandidate,
  overrides: Partial<PlanDraftExercise> = {},
): PlanDraftExercise {
  return {
    exerciseId: exercise.exerciseId,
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

function group(
  groupId: string,
  kind: PlanDraftGroup["kind"],
  rounds = 3,
): PlanDraftGroup {
  return { id: groupId, kind, label: groupId, rounds, restSecondsAfter: 60 };
}

function day(
  exercises: PlanDraftExercise[],
  extra: Partial<PlanDraftDay> = {},
): PlanDraftDay {
  return { dayOffset: 0, name: "Push", isRest: false, exercises, ...extra };
}

/** Push work, a triceps superset, and a closing core circuit. */
function pushDayWithGroups(): PlanDraftDay {
  return day(
    [
      row(PRESS),
      row(INCLINE),
      row(TRICEPS, { groupId: "arms", restSeconds: 0 }),
      row(BICEPS, { groupId: "arms", restSeconds: 0 }),
      row(PLANK, { groupId: "core", restSeconds: 0, repMin: null, repMax: null }),
      row(SIDE_PLANK, { groupId: "core", restSeconds: 0, repMin: null, repMax: null }),
    ],
    { groups: [group("arms", "superset"), group("core", "circuit")] },
  );
}

const legDay = () =>
  day([row(SQUAT), row(HINGE), row(PLANK)], { dayOffset: 2, name: "Legs" });
const restDay = () => day([], { dayOffset: 1, name: "Rest", isRest: true });

const minutes = (value: PlanDraftDay, pool: readonly PlanCandidate[] = POOL) =>
  estimateDayMinutes(timedDay(value, pool));

const blockRows = (value: PlanDraftDay, pool: readonly PlanCandidate[] = POOL) => {
  const byId = new Map(pool.map((entry) => [entry.exerciseId, entry]));
  return value.exercises.filter((exercise) =>
    isCardioBlockRow(exercise, byId.get(exercise.exerciseId)),
  );
};

describe("pickCardioExercise", () => {
  it("prefers a treadmill, then a bike, then a rower, then the walk or jog", () => {
    const all = [JOG, ROWER, BIKE, TREADMILL, PRESS];

    expect(pickCardioExercise(all)).toBe(TREADMILL);
    expect(pickCardioExercise([JOG, ROWER, BIKE])).toBe(BIKE);
    expect(pickCardioExercise([JOG, ROWER])).toBe(ROWER);
    expect(pickCardioExercise([JOG, PRESS])).toBe(JOG);
  });

  it("falls back to any cardio exercise when none is on the preferred list", () => {
    expect(pickCardioExercise([PRESS, ELLIPTICAL])).toBe(ELLIPTICAL);
  });

  it("returns nothing when the pool has no cardio, even on cardio equipment", () => {
    const treadmillLunge = candidate(30, "knee-dominant", {
      equipmentSlug: "treadmill",
    });

    expect(pickCardioExercise(LIFTS)).toBeUndefined();
    expect(pickCardioExercise([treadmillLunge])).toBeUndefined();
    expect(pickCardioExercise([])).toBeUndefined();
  });
});

describe("low-impact cardio", () => {
  it("reads low impact from the name, and never for a run, a jog or stairs", () => {
    for (const lowImpact of [INCLINE_WALK, BIKE, ELLIPTICAL, FLAT_WALK]) {
      expect(isLowImpactCardio(lowImpact), lowImpact.name).toBe(true);
    }
    for (const notLowImpact of [WALK_OR_RUN, WALK_OR_JOG, TREADMILL, ROWER, PRESS]) {
      expect(isLowImpactCardio(notLowImpact), notLowImpact.name).toBe(false);
    }
    expect(isLowImpactCardio({ name: "Stair Climber Walk", modality: "cardio" })).toBe(
      false,
    );
  });

  it("puts the 12-3-30 first, then the bike, the elliptical and the flat walk", () => {
    expect(pickLowImpactCardio([FLAT_WALK, ELLIPTICAL, BIKE, INCLINE_WALK])).toBe(
      INCLINE_WALK,
    );
    expect(pickLowImpactCardio([FLAT_WALK, ELLIPTICAL, BIKE])).toBe(BIKE);
    expect(pickLowImpactCardio([FLAT_WALK, ELLIPTICAL])).toBe(ELLIPTICAL);
    expect(pickLowImpactCardio([FLAT_WALK, WALK_OR_JOG])).toBe(FLAT_WALK);
    expect(pickLowImpactCardio([WALK_OR_RUN, WALK_OR_JOG, ROWER])).toBeUndefined();
  });

  it("leaves the 12-3-30 to leg days when the treadmill has a plain row too", () => {
    expect(pickCardioExercise([INCLINE_WALK, WALK_OR_RUN])).toBe(WALK_OR_RUN);
    expect(pickCardioExercise([INCLINE_WALK])).toBe(INCLINE_WALK);
  });
});

describe("the built-in cardio rows", () => {
  const row = (
    n: number,
    name: string,
    equipmentSlug: string,
    slug: string,
  ): PlanCandidate =>
    candidate(n, "locomotion", { modality: "cardio", name, equipmentSlug, slug });

  // Built-in rows, with the slugs migrations 0025 and 0026 give them.
  const builtInBike = row(40, "Stationary Bike", "stationary-bike", "stationary-bike");
  const builtInWalkRun = row(
    41,
    "Treadmill Walk / Run",
    "treadmill",
    "treadmill-walk-run",
  );
  const builtInIncline = row(
    42,
    "Incline Treadmill Walk (12-3-30)",
    "treadmill",
    "incline-treadmill-walk-12-3-30",
  );
  const builtInElliptical = row(43, "Elliptical", "elliptical", "elliptical");

  // Imported rows on the same machines, named so they sort ahead of the
  // built-ins, as an easiest-first, alphabetical pool would put them.
  const bikeRun = row(
    50,
    "Stationary Bike Run v. 3",
    "stationary-bike",
    "stationary-bike-run-v-3",
  );
  const bikeSpin = row(
    51,
    "Stationary Bike Easy Spin",
    "stationary-bike",
    "stationary-bike-2",
  );
  const treadmillSprint = row(52, "Treadmill Sprint", "treadmill", "treadmill-sprint");
  const treadmillIncline = row(
    53,
    "Treadmill Incline Walk Intervals",
    "treadmill",
    "treadmill-incline-walk-intervals",
  );
  const ellipticalIntervals = row(
    54,
    "Elliptical Cross Trainer Intervals",
    "elliptical",
    "elliptical-cross-trainer-intervals",
  );

  it("names exactly the rows the cardio migrations insert", () => {
    const inserted = [
      "drizzle/0025_cardio-catalog-and-profile-toggle.sql",
      "drizzle/0026_low-impact-cardio-catalog.sql",
    ].flatMap((file) =>
      [
        ...readFileSync(file, "utf8").matchAll(
          /\('019a0000-0000-7000-8000-00000000c0\d\d', '[^']+', '([a-z][a-z0-9-]*)'/g,
        ),
      ].map((match) => match[1]),
    );

    expect(inserted).toHaveLength(8);
    expect([...BUILT_IN_CARDIO_SLUGS].sort()).toEqual([...inserted].sort());
  });

  it("opens a day on the built-in row of the preferred machine, whatever sorts first", () => {
    expect(pickCardioExercise([bikeRun, bikeSpin, builtInBike])).toBe(builtInBike);
    expect(
      pickCardioExercise([
        treadmillSprint,
        treadmillIncline,
        builtInIncline,
        builtInWalkRun,
      ]),
    ).toBe(builtInWalkRun);
    // The treadmill still beats the bike, built-in or not.
    expect(pickCardioExercise([builtInBike, treadmillSprint])).toBe(treadmillSprint);
  });

  it("closes a leg day on the built-in low-impact row, whatever sorts first", () => {
    expect(
      pickLowImpactCardio([treadmillIncline, bikeSpin, builtInBike, builtInIncline]),
    ).toBe(builtInIncline);
    expect(pickLowImpactCardio([bikeSpin, ellipticalIntervals, builtInBike])).toBe(
      builtInBike,
    );
    expect(pickLowImpactCardio([ellipticalIntervals, builtInElliptical])).toBe(
      builtInElliptical,
    );
  });

  it("takes an imported row when its machine has no built-in one", () => {
    expect(pickCardioExercise([bikeSpin, bikeRun])).toBe(bikeRun);
    expect(pickLowImpactCardio([bikeRun, bikeSpin])).toBe(bikeSpin);
  });

  it("never calls a stepmill low-impact, whatever else its name says", () => {
    for (const name of ["Stepmill Incline Walk", "Step Mill Easy Bike Pace"]) {
      expect(isLowImpactCardio({ name, modality: "cardio" }), name).toBe(false);
    }
  });
});

describe("liftingCandidates", () => {
  it("drops cardio and keeps every lift in order", () => {
    expect(liftingCandidates([TREADMILL, PRESS, BIKE, SQUAT, JOG])).toEqual([
      PRESS,
      SQUAT,
    ]);
  });
});

describe("cardioRow", () => {
  it("writes one thirty-minute set with no rest, held by hand", () => {
    const block = cardioRow(TREADMILL);

    expect(CARDIO_BLOCK_SECONDS).toBe(1800);
    expect(block).toMatchObject({
      exerciseId: TREADMILL.exerciseId,
      allowedActionId: null,
      sets: 1,
      repMin: null,
      repMax: null,
      targetDurationSeconds: CARDIO_BLOCK_SECONDS,
      targetRir: null,
      targetRpe: null,
      restSeconds: 0,
      groupId: null,
      plannedSets: null,
      progressionStrategy: "manual",
    });
    // 3 min warm-up + 30 min of walking + 90 s to get on the treadmill.
    expect(
      estimateDayMinutes({ exercises: [{ ...block, patternBucket: "carry" }] }),
    ).toBe(35);
  });
});

describe("isCardioBlockRow", () => {
  it("recognises the row the block writes", () => {
    expect(isCardioBlockRow(cardioRow(TREADMILL), TREADMILL)).toBe(true);
  });

  it("ignores the review action and the explanation a carried cycle rewrites", () => {
    const carried: PlanDraftExercise = {
      ...cardioRow(TREADMILL),
      allowedActionId: "00000000-0000-4000-a000-000000000001",
      explanation: "Carried over from last cycle.",
    };

    expect(isCardioBlockRow(carried, TREADMILL)).toBe(true);
  });

  it("treats a row with any changed target as the user's own", () => {
    const changes: Partial<PlanDraftExercise & { targetLoadKg: number }>[] = [
      { sets: 2 },
      { repMin: 10 },
      { repMax: 12 },
      { targetDurationSeconds: 1200 },
      { targetRir: 2 },
      { targetRpe: 7 },
      { restSeconds: 60 },
      { groupId: "core" },
      {
        plannedSets: {
          version: 1,
          items: [
            {
              setNumber: 1,
              role: "working",
              reps: null,
              durationSeconds: 1800,
              tempo: null,
            },
          ],
        },
      },
      { progressionStrategy: "time_progression" },
      { targetLoadKg: 10 },
    ];

    for (const change of changes) {
      expect(isCardioBlockRow({ ...cardioRow(TREADMILL), ...change }, TREADMILL)).toBe(
        false,
      );
    }
  });

  it("accepts a load that is absent or null", () => {
    expect(
      isCardioBlockRow({ ...cardioRow(TREADMILL), targetLoadKg: null }, TREADMILL),
    ).toBe(true);
  });

  it("refuses the block's shape on anything but a cardio exercise", () => {
    expect(isCardioBlockRow(cardioRow(PRESS), PRESS)).toBe(false);
    expect(isCardioBlockRow(cardioRow(PLANK), PLANK)).toBe(false);
    expect(isCardioBlockRow(cardioRow(TREADMILL), undefined)).toBe(false);
  });
});

describe("applyCardioBlock", () => {
  it("places the block last, after the superset and the closing circuit", () => {
    const { days, warnings } = applyCardioBlock([pushDayWithGroups()], PROFILE, POOL);
    const ids = days[0]?.exercises.map((exercise) => exercise.exerciseId);

    expect(warnings).toEqual([]);
    expect(ids).toEqual([
      PRESS.exerciseId,
      INCLINE.exerciseId,
      TRICEPS.exerciseId,
      BICEPS.exerciseId,
      PLANK.exerciseId,
      SIDE_PLANK.exerciseId,
      TREADMILL.exerciseId,
    ]);
    expect(days[0]?.exercises.at(-1)).toEqual(cardioRow(TREADMILL));
  });

  it("appends the block to a day without a circuit", () => {
    const supersetOnly = day(
      [
        row(PRESS),
        row(TRICEPS, { groupId: "arms", restSeconds: 0 }),
        row(BICEPS, { groupId: "arms", restSeconds: 0 }),
      ],
      { groups: [group("arms", "superset")] },
    );
    const { days } = applyCardioBlock([supersetOnly, day([row(ROW)])], PROFILE, POOL);

    expect(days[0]?.exercises.at(-1)).toEqual(cardioRow(TREADMILL));
    expect(days[0]?.exercises).toHaveLength(4);
    expect(days[1]?.exercises.map((exercise) => exercise.exerciseId)).toEqual([
      ROW.exerciseId,
      TREADMILL.exerciseId,
    ]);
  });

  it("is idempotent: a second pass leaves one block per training day", () => {
    const week = [pushDayWithGroups(), restDay(), legDay(), day([row(ROW)])];
    const once = applyCardioBlock(week, PROFILE, POOL);
    const twice = applyCardioBlock(once.days, PROFILE, POOL);

    expect(twice).toEqual(once);
    expect(twice.days.map((value) => blockRows(value).length)).toEqual([1, 0, 1, 1]);
  });

  it("closes a leg day with low-impact cardio", () => {
    const { days, warnings } = applyCardioBlock([legDay()], PROFILE, POOL);

    expect(days[0]?.exercises).toEqual([
      ...legDay().exercises,
      cardioRow(BIKE, LOW_IMPACT_CARDIO_EXPLANATION),
    ]);
    expect(warnings).toEqual([]);
  });

  it("leaves a leg day without cardio, and says so, when none on hand is low-impact", () => {
    const pool = [...LIFTS, TREADMILL, ROWER];
    const week = [legDay(), day([row(PRESS)])];
    const { days, warnings } = applyCardioBlock(week, PROFILE, pool);

    expect(days[0]).toEqual(legDay());
    expect(days[1]?.exercises).toEqual([row(PRESS), cardioRow(TREADMILL)]);
    expect(warnings).toEqual([
      "Cardio was left off Legs: no low-impact cardio suits your equipment.",
    ]);
  });

  it("keeps the cardio the user swapped in, unless it is not low-impact on a leg day", () => {
    const pool = [...LIFTS, TREADMILL, BIKE, INCLINE_WALK];
    const previous = [
      day([row(PRESS), cardioRow(BIKE)]),
      day([...legDay().exercises, cardioRow(TREADMILL)], {
        dayOffset: 2,
        name: "Legs",
      }),
    ];
    const lifting = previous.map((value) => ({
      ...value,
      exercises: value.exercises.filter((exercise) => exercise.sets !== 1),
    }));
    const { days } = applyCardioBlock(lifting, PROFILE, pool, previous);

    expect(days[0]?.exercises.at(-1)).toEqual(cardioRow(BIKE));
    expect(days[1]?.exercises.at(-1)).toEqual(
      cardioRow(INCLINE_WALK, LOW_IMPACT_CARDIO_EXPLANATION),
    );
  });

  it("skips rest days and days with no lifting", () => {
    const empty = day([], { dayOffset: 3, name: "Open" });
    const week = [restDay(), empty];
    const { days, warnings } = applyCardioBlock(week, PROFILE, POOL);

    expect(days).toEqual(week);
    expect(warnings).toEqual([]);
  });

  it("strips the app's earlier block and warns of nothing when cardio is off", () => {
    const withBlock = day([row(PRESS), cardioRow(TREADMILL)]);

    for (const includeCardio of [false, undefined]) {
      const { days, warnings } = applyCardioBlock(
        [withBlock],
        { ...PROFILE, includeCardio },
        POOL,
      );

      expect(days[0]?.exercises).toEqual([row(PRESS)]);
      expect(warnings).toEqual([]);
    }
  });

  it("strips the block and says why once when the session is too short for it", () => {
    const week = [
      day([row(PRESS), cardioRow(TREADMILL)]),
      day([row(ROW), cardioRow(TREADMILL)], { dayOffset: 2, name: "Pull" }),
    ];
    const { days, warnings } = applyCardioBlock(
      week,
      { ...PROFILE, maxWorkoutMinutes: 60 },
      POOL,
    );

    expect(days.map((value) => value.exercises)).toEqual([[row(PRESS)], [row(ROW)]]);
    expect(warnings).toEqual([
      "Cardio was left off: it needs a workout of at least 75 minutes, and yours is 60.",
    ]);
  });

  it("says so when no cardio exercise suits the equipment", () => {
    const { days, warnings } = applyCardioBlock([day([row(PRESS)])], PROFILE, LIFTS);

    expect(days[0]?.exercises).toEqual([row(PRESS)]);
    expect(warnings).toEqual([
      "Cardio was left off: no cardio exercise suits your equipment.",
    ]);
  });

  it("trims single rows from the end until the block fits, and no more", () => {
    // Six rows of five sets: 66 minutes of lifting, 96 with the block.
    const heavy = day(
      [PRESS, INCLINE, FLY, TRICEPS, BICEPS, ROW].map((exercise) =>
        row(exercise, { sets: 5 }),
      ),
    );
    expect(minutes(heavy)).toBeGreaterThan(PROFILE.maxWorkoutMinutes - 30);

    const { days, warnings } = applyCardioBlock([heavy], PROFILE, POOL);
    const placed = days[0] as PlanDraftDay;
    const lifting = placed.exercises.filter(
      (exercise) => exercise.exerciseId !== TREADMILL.exerciseId,
    );

    const dropped = heavy.exercises.length - lifting.length;
    expect(warnings).toEqual([
      `${heavy.name} drops its last ${dropped === 1 ? "exercise" : `${String(dropped)} exercises`} to make room for the cardio.`,
    ]);
    expect(minutes(placed)).toBeLessThanOrEqual(PROFILE.maxWorkoutMinutes);
    expect(lifting).toEqual(heavy.exercises.slice(0, lifting.length));
    expect(lifting.length).toBeLessThan(heavy.exercises.length);
    // One row fewer trimmed would not have fit.
    const oneMore = day([
      ...heavy.exercises.slice(0, lifting.length + 1),
      cardioRow(TREADMILL),
    ]);
    expect(minutes(oneMore)).toBeGreaterThan(PROFILE.maxWorkoutMinutes);
    expect(placed.exercises.at(-1)).toEqual(cardioRow(TREADMILL));
  });

  it("trims a whole group at a time, never half a superset", () => {
    // A mixed day, so no group is required and the trim is the plain one from
    // the end: the superset goes whole, then the lift before it.
    const lifts = [SQUAT, ROW, PRESS, FLY, INCLINE, HINGE];
    const heavy = day(
      [
        ...lifts.map((exercise) => row(exercise, { sets: 5 })),
        row(TRICEPS, { groupId: "arms", sets: 5, restSeconds: 0 }),
        row(BICEPS, { groupId: "arms", sets: 5, restSeconds: 0 }),
      ],
      { groups: [group("arms", "superset", 5)] },
    );
    expect(minutes(heavy) + 30).toBeGreaterThan(PROFILE.maxWorkoutMinutes);

    const { days } = applyCardioBlock([heavy], PROFILE, POOL);
    const placed = days[0] as PlanDraftDay;

    expect(placed.groups).toEqual([]);
    expect(placed.exercises.some((exercise) => exercise.groupId === "arms")).toBe(
      false,
    );
    // What stays is the front of the day, in order, with the block after it.
    const kept = placed.exercises.slice(0, -1).map((exercise) => exercise.exerciseId);
    expect(kept).toEqual(
      lifts.slice(0, kept.length).map((exercise) => exercise.exerciseId),
    );
    expect(placed.exercises.at(-1)).toEqual(cardioRow(TREADMILL));
    expect(minutes(placed)).toBeLessThanOrEqual(PROFILE.maxWorkoutMinutes);
    // One lift more would not have fit.
    const oneMore = day([
      ...lifts.slice(0, kept.length + 1).map((exercise) => row(exercise, { sets: 5 })),
      cardioRow(TREADMILL),
    ]);
    expect(minutes(oneMore)).toBeGreaterThan(PROFILE.maxWorkoutMinutes);
  });

  it("drops an extra lift before a group's only work on a push day", () => {
    // Four presses and a triceps superset; the cardio needs room. The
    // fly and the incline press repeat a group the press covers, and the
    // superset is the day's only triceps work, so the superset stays.
    const heavy = day(
      [
        ...[PRESS, INCLINE, FLY, DECLINE].map((exercise) => row(exercise, { sets: 5 })),
        row(TRICEPS, { groupId: "arms", sets: 5, restSeconds: 0 }),
        row(PUSHDOWN, { groupId: "arms", sets: 5, restSeconds: 0 }),
      ],
      { groups: [group("arms", "superset", 5)] },
    );
    expect(minutes(heavy) + 30).toBeGreaterThan(PROFILE.maxWorkoutMinutes);

    const { days } = applyCardioBlock([heavy], PROFILE, POOL);
    const placed = days[0] as PlanDraftDay;
    const kept = placed.exercises.map((exercise) => exercise.exerciseId);

    expect(kept).toContain(TRICEPS.exerciseId);
    expect(kept).toContain(PRESS.exerciseId);
    expect(kept).toContain(TREADMILL.exerciseId);
    expect(kept.length).toBeLessThan(heavy.exercises.length + 1);
    expect(minutes(placed)).toBeLessThanOrEqual(PROFILE.maxWorkoutMinutes);
    // The old trim would have taken the superset first, as the last unit.
    expect(kept).not.toEqual(
      [PRESS, INCLINE, FLY, DECLINE, TREADMILL].map((exercise) => exercise.exerciseId),
    );
  });

  it.each([
    ["one stray row", [ROW], [PUSHDOWN]],
    ["a stray row and a curl, on a day named for push", [ROW], [BICEPS]],
  ])(
    "drops an extra lift before a group's only work on a push day with %s",
    (_label, strays, partner) => {
      const heavy = day(
        [
          ...[PRESS, INCLINE, FLY, ...strays].map((exercise) =>
            row(exercise, { sets: 5 }),
          ),
          row(TRICEPS, { groupId: "arms", sets: 5, restSeconds: 0 }),
          row(partner[0] as PlanCandidate, {
            groupId: "arms",
            sets: 5,
            restSeconds: 0,
          }),
        ],
        { groups: [group("arms", "superset", 5)] },
      );
      expect(minutes(heavy) + 30).toBeGreaterThan(PROFILE.maxWorkoutMinutes);

      const { days } = applyCardioBlock([heavy], PROFILE, POOL);
      const kept = (days[0] as PlanDraftDay).exercises.map(
        (exercise) => exercise.exerciseId,
      );

      expect(kept).toContain(TRICEPS.exerciseId);
      expect(kept).toContain(PRESS.exerciseId);
      expect(kept).toContain(TREADMILL.exerciseId);
      expect(minutes(days[0] as PlanDraftDay)).toBeLessThanOrEqual(
        PROFILE.maxWorkoutMinutes,
      );
      // The old trim would have taken the superset first, as the last unit.
      expect(kept).not.toEqual(
        [PRESS, INCLINE, FLY, ...strays, TREADMILL].map(
          (exercise) => exercise.exerciseId,
        ),
      );
    },
  );

  it("keeps a day's lifting whole and goes without when its first lift fills the session", () => {
    // Five sets with ten minutes' rest: 56 minutes before the block, 86 after.
    const long = day([row(PRESS, { sets: 5, restSeconds: 600 }), row(INCLINE)]);
    const { days, warnings } = applyCardioBlock(
      [long],
      { ...PROFILE, maxWorkoutMinutes: 75 },
      POOL,
    );

    expect(days[0]).toEqual(long);
    expect(warnings).toEqual([
      "Cardio was left off Push: its lifting fills the workout.",
    ]);
  });

  it("keeps a cardio row the user edited in place of the block", () => {
    const edited = { ...cardioRow(BIKE), targetDurationSeconds: 1200 };
    const userDay = day([row(PRESS), edited]);

    const on = applyCardioBlock([userDay], PROFILE, POOL);
    expect(on.days[0]?.exercises).toEqual([row(PRESS), edited]);
    expect(on.warnings).toEqual([]);

    const off = applyCardioBlock([userDay], { ...PROFILE, includeCardio: false }, POOL);
    expect(off.days[0]?.exercises).toEqual([row(PRESS), edited]);
  });
});
