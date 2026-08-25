import { describe, expect, it } from "vitest";

import {
  CYCLE_DAY_COUNT,
  cycleEndDate,
  cyclePlanSchema,
  emptyCyclePlan,
  EXERCISE_GROUP_KINDS,
  PLANNED_EXERCISE_SOURCES,
  PROGRESSION_STRATEGIES,
  TRAINING_CYCLE_SOURCES,
  TRAINING_CYCLE_STATUSES,
  type CyclePlanInput,
} from "@/lib/cycles/plan-input";
import {
  exerciseGroupKind,
  plannedExerciseSource,
  progressionStrategy,
  trainingCycleSource,
  trainingCycleStatus,
} from "@/server/db/schema/workouts";

/**
 * The builder's contract, checked without a database.
 *
 * The tuples in the browser-bundled schema module cannot import the Postgres
 * enums — that would drag Drizzle into the client bundle — so nothing but this
 * test stops the two lists drifting apart, and a value the schema accepts but
 * the enum rejects is a 500 on a real save.
 *
 * The rest is the boundary doing its job on the structural rules that Postgres
 * either cannot express or would express as a constraint violation the user
 * cannot act on.
 */

const EXERCISE_ID = "01936b3c-0000-7000-8000-000000000001";
const GROUP_ID = "01936b3c-0000-7000-8000-000000000002";
const PLANNED_ID = "01936b3c-0000-7000-8000-000000000003";

function validPlan(): CyclePlanInput {
  return emptyCyclePlan("2026-09-07") as CyclePlanInput;
}

describe("enum tuples pinned against the Postgres enums", () => {
  it("carries exactly the group kinds, strategies and sources the columns accept", () => {
    expect([...EXERCISE_GROUP_KINDS]).toEqual([...exerciseGroupKind.enumValues]);
    expect([...PROGRESSION_STRATEGIES]).toEqual([...progressionStrategy.enumValues]);
    expect([...PLANNED_EXERCISE_SOURCES]).toEqual([
      ...plannedExerciseSource.enumValues,
    ]);
    expect([...TRAINING_CYCLE_STATUSES]).toEqual([...trainingCycleStatus.enumValues]);
    expect([...TRAINING_CYCLE_SOURCES]).toEqual([...trainingCycleSource.enumValues]);
  });
});

describe("cycle shape", () => {
  it("accepts an empty fourteen-day cycle", () => {
    expect(cyclePlanSchema.safeParse(validPlan()).success).toBe(true);
  });

  it("requires exactly fourteen days", () => {
    const short = validPlan();
    short.days = short.days.slice(0, 13);
    expect(cyclePlanSchema.safeParse(short).success).toBe(false);

    const long = validPlan();
    long.days = [...long.days, { dayOffset: 14 }] as CyclePlanInput["days"];
    expect(cyclePlanSchema.safeParse(long).success).toBe(false);
  });

  it("requires the fourteen offsets to be distinct", () => {
    const plan = validPlan();
    // `workout_days` is unique on (cycle, day_offset), so a duplicate would
    // reach Postgres as a constraint violation and surface as a 500.
    plan.days[5] = { ...plan.days[5], dayOffset: 4 } as CyclePlanInput["days"][number];

    expect(cyclePlanSchema.safeParse(plan).success).toBe(false);
  });

  it.for([-1, CYCLE_DAY_COUNT])(
    "rejects the day offset %i, which is outside the cycle",
    (dayOffset) => {
      const plan = validPlan();
      plan.days[13] = {
        ...plan.days[13],
        dayOffset,
      } as CyclePlanInput["days"][number];

      expect(cyclePlanSchema.safeParse(plan).success).toBe(false);
    },
  );
});

describe("day rules", () => {
  function dayWith(overrides: Record<string, unknown>): CyclePlanInput {
    const plan = validPlan();
    plan.days[0] = { ...plan.days[0], ...overrides } as CyclePlanInput["days"][number];
    return plan;
  }

  const exercise = {
    id: PLANNED_ID,
    exerciseId: EXERCISE_ID,
    groupId: null,
    sets: 3,
    repMin: 5,
    repMax: 8,
  };

  it("rejects a rest day carrying exercises", () => {
    // It would render as rest on /today and as work in the logger, and only one
    // of those can be what the user meant.
    expect(
      cyclePlanSchema.safeParse(dayWith({ isRest: true, exercises: [exercise] }))
        .success,
    ).toBe(false);
  });

  it("accepts a rest day with no exercises", () => {
    expect(cyclePlanSchema.safeParse(dayWith({ isRest: true })).success).toBe(true);
  });

  it("rejects an exercise pointing at a group that is not on its day", () => {
    // The FK is ON DELETE SET NULL, so this inserts cleanly and silently
    // un-groups the exercise instead of failing.
    expect(
      cyclePlanSchema.safeParse(
        dayWith({ groups: [], exercises: [{ ...exercise, groupId: GROUP_ID }] }),
      ).success,
    ).toBe(false);
  });

  it("accepts an exercise in a group that is on its day", () => {
    expect(
      cyclePlanSchema.safeParse(
        dayWith({
          groups: [{ id: GROUP_ID, kind: "superset", label: "A" }],
          exercises: [{ ...exercise, groupId: GROUP_ID }],
        }),
      ).success,
    ).toBe(true);
  });

  it("rejects a rep range that runs backwards", () => {
    // A floor above its own ceiling prefills the logger with nonsense and makes
    // every later comparison against the range meaningless.
    expect(
      cyclePlanSchema.safeParse(
        dayWith({ exercises: [{ ...exercise, repMin: 12, repMax: 6 }] }),
      ).success,
    ).toBe(false);
  });

  it("accepts a fixed rep target where the bounds are equal", () => {
    expect(
      cyclePlanSchema.safeParse(
        dayWith({ exercises: [{ ...exercise, repMin: 5, repMax: 5 }] }),
      ).success,
    ).toBe(true);
  });

  it("rejects a load a numeric(6,2) column would overflow", () => {
    // Without the bound Postgres raises a numeric overflow, which surfaces as a
    // 500 — a typo has to be a 400 the first time it is seen.
    expect(
      cyclePlanSchema.safeParse(
        dayWith({ exercises: [{ ...exercise, targetLoadKg: 100_000 }] }),
      ).success,
    ).toBe(false);
  });

  it("defaults a planned exercise to manual progression", () => {
    const parsed = cyclePlanSchema.parse(dayWith({ exercises: [exercise] }));

    expect(parsed.days[0]?.exercises[0]?.progressionStrategy).toBe("manual");
    expect(parsed.days[0]?.exercises[0]?.sourceType).toBe("established");
  });
});

describe("cycleEndDate", () => {
  it("is the start plus thirteen, inclusive of both ends", () => {
    expect(cycleEndDate("2026-09-07")).toBe("2026-09-20");
  });

  it("crosses a month boundary", () => {
    expect(cycleEndDate("2026-09-25")).toBe("2026-10-08");
  });

  it("crosses a year boundary", () => {
    expect(cycleEndDate("2026-12-28")).toBe("2027-01-10");
  });

  it("crosses a leap day", () => {
    expect(cycleEndDate("2028-02-20")).toBe("2028-03-04");
  });
});

describe("emptyCyclePlan", () => {
  it("is fourteen consecutive offsets from zero", () => {
    const plan = emptyCyclePlan("2026-09-07");

    expect(plan.days.map((day) => day.dayOffset)).toEqual(
      Array.from({ length: CYCLE_DAY_COUNT }, (_, index) => index),
    );
    expect(plan.days.every((day) => !day.isRest)).toBe(true);
  });
});
