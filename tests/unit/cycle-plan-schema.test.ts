import { describe, expect, it } from "vitest";

import {
  CYCLE_DAY_COUNT,
  cycleEndDate,
  cyclePlanSchema,
  emptyCyclePlan,
  EXERCISE_GROUP_KINDS,
  PLANNED_EXERCISE_SOURCES,
  PLANNED_LOAD_SOURCES,
  PROGRESSION_STRATEGIES,
  TRAINING_CYCLE_SOURCES,
  TRAINING_CYCLE_STATUSES,
  type CyclePlanInput,
} from "@/lib/cycles/plan-input";
import {
  exerciseGroupKind,
  plannedExerciseSource,
  progressionStrategy,
  TARGET_LOAD_SOURCES,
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
    expect([...PLANNED_LOAD_SOURCES]).toEqual([...TARGET_LOAD_SOURCES]);
    expect([...TRAINING_CYCLE_STATUSES]).toEqual([...trainingCycleStatus.enumValues]);
    expect([...TRAINING_CYCLE_SOURCES]).toEqual([...trainingCycleSource.enumValues]);
  });
});

describe("cycle shape", () => {
  it("accepts an empty fourteen-day cycle", () => {
    expect(cyclePlanSchema.safeParse(validPlan()).success).toBe(true);
  });

  it.for([11, 12, 13, 15, 16, 17, 18, 19, 21, 28])(
    "accepts a stored cycle of %i days, new first cycles being 13 to 19",
    (dayCount) => {
      expect(
        cyclePlanSchema.safeParse(emptyCyclePlan("2026-09-07", dayCount)).success,
      ).toBe(true);
    },
  );

  it.for([10, 29])("refuses %i days, outside any cycle's length", (dayCount) => {
    expect(
      cyclePlanSchema.safeParse(emptyCyclePlan("2026-09-07", dayCount)).success,
    ).toBe(false);
  });

  it("refuses days that leave a gap", () => {
    const plan = validPlan();
    plan.days[13] = {
      ...plan.days[13],
      dayOffset: 15,
    } as CyclePlanInput["days"][number];

    const parsed = cyclePlanSchema.safeParse(plan);
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toBe(
      "A cycle's days must run from its start date without gaps.",
    );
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
    expect(parsed.days[0]?.exercises[0]?.trainingMaxKg).toBeNull();
    expect(parsed.days[0]?.exercises[0]?.percentOfMax).toBeNull();
  });

  const accepts = (overrides: Record<string, unknown>) =>
    cyclePlanSchema.safeParse(dayWith({ exercises: [{ ...exercise, ...overrides }] }))
      .success;

  it("accepts a training max and a share on the rules that use them", () => {
    expect(accepts({ progressionStrategy: "training_max", trainingMaxKg: 100 })).toBe(
      true,
    );
    expect(accepts({ progressionStrategy: "wave_531", trainingMaxKg: 100 })).toBe(true);
    expect(
      accepts({ progressionStrategy: "percentage_based", percentOfMax: 0.75 }),
    ).toBe(true);
    expect(accepts({ progressionStrategy: "volume_progression" })).toBe(true);
  });

  it("refuses a percentage or wave rule on a row measured in seconds", () => {
    for (const progressionStrategy of [
      "percentage_based",
      "training_max",
      "volume_progression",
      "wave_531",
    ]) {
      expect(
        accepts({
          progressionStrategy,
          repMin: null,
          repMax: null,
          targetDurationSeconds: 45,
        }),
      ).toBe(false);
      // And on one that states no rep target at all: there is nothing for the
      // percentage to be taken for.
      expect(accepts({ progressionStrategy, repMin: null, repMax: null })).toBe(false);
    }
  });

  it("refuses a reference on a rule that does not read one", () => {
    expect(accepts({ progressionStrategy: "linear", trainingMaxKg: 100 })).toBe(false);
    expect(
      accepts({ progressionStrategy: "percentage_based", trainingMaxKg: 100 }),
    ).toBe(false);
    expect(accepts({ progressionStrategy: "manual", percentOfMax: 0.75 })).toBe(false);
  });

  it("refuses a share outside the band a working set can sit in", () => {
    expect(
      accepts({ progressionStrategy: "percentage_based", percentOfMax: 1.2 }),
    ).toBe(false);
    expect(
      accepts({ progressionStrategy: "percentage_based", percentOfMax: 0.05 }),
    ).toBe(false);
  });

  it("rejects a training max a numeric(6,2) column would overflow", () => {
    expect(
      accepts({ progressionStrategy: "training_max", trainingMaxKg: 100_000 }),
    ).toBe(false);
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
