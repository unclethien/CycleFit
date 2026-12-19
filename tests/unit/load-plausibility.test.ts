import { describe, expect, it } from "vitest";

import {
  LOAD_JUMP_FACTOR,
  NO_HISTORY_CEILING_KG,
  loadToConfirm,
  slotHistoryKg,
  todayBestKg,
} from "@/domain/workouts/load-plausibility";
import { setVariantFor } from "@/lib/workouts/modality";
import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";

/**
 * When a typed load is far enough from anything this device knows about the
 * exercise that it is more likely a slipped digit than a lift, so the logger
 * asks before saving it.
 */

type SetLog = SnapshotActiveSessionPayload["exerciseLogs"][number]["setLogs"][number];
type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];
type Previous = NonNullable<PlannedExercise["previousPerformance"]>;
type PreviousSet = Previous["sets"][number];

const BENCH = "01936b3c-0000-7000-8000-0000000000b1";
const DUMBBELL_PRESS = "01936b3c-0000-7000-8000-0000000000b2";

const strength = setVariantFor({ modality: "strength" });
const bodyweight = setVariantFor({ modality: "bodyweight" });
const assisted = setVariantFor({ modality: "bodyweight", assisted: true });
const timed = setVariantFor({ modality: "timed" });

let counter = 0;
const id = (): string =>
  `01936b3c-0000-7000-8000-${String(++counter).padStart(12, "0")}`;

function previousSet(overrides: Partial<PreviousSet> = {}): PreviousSet {
  return {
    setNumber: 1,
    side: "both",
    isWarmup: false,
    loadKg: null,
    addedLoadKg: null,
    assistedLoadKg: null,
    bodyweightKg: null,
    reps: 5,
    durationSeconds: null,
    distanceM: null,
    speedKmh: null,
    inclinePct: null,
    rir: null,
    rpe: null,
    effortScale: null,
    entryUnit: null,
    ...overrides,
  };
}

function planned(
  sets: PreviousSet[] | null,
  exerciseId = BENCH,
): Pick<PlannedExercise, "previousPerformance" | "previousPerformanceSummary"> {
  return {
    previousPerformance:
      sets === null
        ? null
        : {
            exerciseId,
            sessionId: id(),
            performedAt: "2026-12-05T15:00:00.000Z",
            sets,
          },
  };
}

function setLog(overrides: Partial<SetLog> = {}): SetLog {
  return {
    id: id(),
    exerciseLogId: "01936b3c-0000-7000-8000-0000000000c1",
    setNumber: 1,
    isWarmup: false,
    completed: true,
    side: "both",
    loadKg: null,
    addedLoadKg: null,
    assistedLoadKg: null,
    bodyweightKg: null,
    reps: 5,
    durationSeconds: null,
    distanceM: null,
    speedKmh: null,
    inclinePct: null,
    rir: null,
    rpe: null,
    effortScale: null,
    entryUnit: "kg",
    completedAt: "2026-12-12T15:00:00.000Z",
    ...overrides,
  };
}

const entry = (load: number | null, addedLoad: number | null = null) => ({
  load,
  addedLoad,
});

describe("the two numbers", () => {
  it("asks past twice the reference, or past 300 kg with nothing to compare", () => {
    expect(LOAD_JUMP_FACTOR).toBe(2);
    expect(NO_HISTORY_CEILING_KG).toBe(300);
  });
});

describe("with history for this exercise in this slot", () => {
  const ask = (load: number, unit: "kg" | "lb" = "kg") =>
    loadToConfirm({
      entry: entry(load),
      variant: strength,
      unit,
      historyKg: 100,
      todayBestKg: null,
    });

  it("lets exactly twice the reference through", () => {
    expect(ask(200)).toBeNull();
  });

  it("lets exactly twice a pound load through, though both round on the way to kilograms", () => {
    // 135 lb is kept as 61.23 kg and 270 lb as 122.47 kg: a step past double.
    const doubled = (load: number) =>
      loadToConfirm({
        entry: entry(load),
        variant: strength,
        unit: "lb",
        historyKg: 61.23,
        todayBestKg: null,
      });

    expect(doubled(270)).toBeNull();
    expect(doubled(271)).not.toBeNull();
  });

  it("asks just over twice the reference, naming it", () => {
    expect(ask(200.5)).toEqual({
      field: "load",
      value: 200.5,
      comparison: { kind: "history", referenceKg: 100 },
    });
  });

  it("asks about a slipped digit well under the 300 kg ceiling", () => {
    expect(ask(250)).not.toBeNull();
  });

  it("compares a pound entry in kilograms", () => {
    // 500 lb is 226.8 kg, past twice 100 kg; 440 lb is 199.58 kg, under it.
    expect(ask(500, "lb")).toEqual({
      field: "load",
      value: 500,
      comparison: { kind: "history", referenceKg: 100 },
    });
    expect(ask(440, "lb")).toBeNull();
  });

  it("raises the reference to today's best so far", () => {
    const today = (load: number) =>
      loadToConfirm({
        entry: entry(load),
        variant: strength,
        unit: "kg",
        historyKg: 100,
        todayBestKg: 150,
      });
    expect(today(300)).toBeNull();
    expect(today(301)).toEqual({
      field: "load",
      value: 301,
      comparison: { kind: "history", referenceKg: 150 },
    });
  });
});

describe("with no usable history", () => {
  const ask = (load: number, todayBest: number | null = null) =>
    loadToConfirm({
      entry: entry(load),
      variant: strength,
      unit: "kg",
      historyKg: null,
      todayBestKg: todayBest,
    });

  it("lets the ceiling itself through", () => {
    expect(ask(300)).toBeNull();
  });

  it("asks just over the ceiling", () => {
    expect(ask(300.5)).toEqual({
      field: "load",
      value: 300.5,
      comparison: { kind: "ceiling" },
    });
  });

  it("holds to the ceiling even when today already has a heavier set", () => {
    // Today's own sets are not history: a slipped digit confirmed on the first
    // set must not wave the rest through.
    expect(ask(301, 400)).toEqual({
      field: "load",
      value: 301,
      comparison: { kind: "ceiling" },
    });
    expect(ask(250, 400)).toBeNull();
  });

  it("compares a pound entry against the ceiling in kilograms", () => {
    // 661 lb is 299.82 kg; 662 lb is 300.28 kg.
    const lb = (load: number) =>
      loadToConfirm({
        entry: entry(load),
        variant: strength,
        unit: "lb",
        historyKg: null,
        todayBestKg: null,
      });
    expect(lb(661)).toBeNull();
    // 661.4 lb is how the ceiling itself reads in pounds; it is kept as 300.01 kg.
    expect(lb(661.4)).toBeNull();
    expect(lb(662)?.comparison).toEqual({ kind: "ceiling" });
  });
});

describe("what never asks", () => {
  it("never asks about an assisted exercise, where more means more help", () => {
    expect(
      loadToConfirm({
        entry: { load: 9000, addedLoad: 9000 },
        variant: assisted,
        unit: "kg",
        historyKg: 10,
        todayBestKg: null,
      }),
    ).toBeNull();
  });

  it("never asks about a bodyweight-only set", () => {
    for (const addedLoad of [null, 0]) {
      expect(
        loadToConfirm({
          // A load the row does not show is not the lifter's entry.
          entry: { load: 9000, addedLoad },
          variant: bodyweight,
          unit: "kg",
          historyKg: 10,
          todayBestKg: null,
        }),
      ).toBeNull();
    }
  });

  it("never asks about a set with no load cell", () => {
    expect(
      loadToConfirm({
        entry: { load: 9000, addedLoad: 9000 },
        variant: timed,
        unit: "kg",
        historyKg: null,
        todayBestKg: null,
      }),
    ).toBeNull();
  });

  it("checks a hold's added weight the way it checks a bodyweight set's", () => {
    // "Stop and complete set" asks the same questions as a tap, so a hold's
    // added weight is held to the plate-on-the-belt rule from either path.
    const hold = setVariantFor({ modality: "isometric" });

    expect(
      loadToConfirm({
        entry: { load: 9000, addedLoad: 400 },
        variant: hold,
        unit: "kg",
        historyKg: null,
        todayBestKg: null,
      }),
    ).toEqual({ field: "addedLoad", value: 400, comparison: { kind: "ceiling" } });
    expect(
      loadToConfirm({
        entry: { load: 9000, addedLoad: 20 },
        variant: hold,
        unit: "kg",
        historyKg: 10,
        todayBestKg: null,
      }),
    ).toBeNull();
    expect(
      loadToConfirm({
        entry: { load: null, addedLoad: 21 },
        variant: hold,
        unit: "kg",
        historyKg: 10,
        todayBestKg: null,
      }),
    ).toEqual({
      field: "addedLoad",
      value: 21,
      comparison: { kind: "history", referenceKg: 10 },
    });
  });

  it("has nothing to check on the timed and cardio variants", () => {
    for (const modality of ["timed", "distance", "cardio"]) {
      expect(
        loadToConfirm({
          entry: { load: 9000, addedLoad: 9000 },
          variant: setVariantFor({ modality }),
          unit: "kg",
          historyKg: null,
          todayBestKg: null,
        }),
      ).toBeNull();
    }
  });

  it("never asks about an empty or zero load", () => {
    for (const load of [null, 0]) {
      expect(
        loadToConfirm({
          entry: entry(load),
          variant: strength,
          unit: "kg",
          historyKg: null,
          todayBestKg: null,
        }),
      ).toBeNull();
    }
  });
});

describe("added load on a bodyweight lift", () => {
  it("holds the plate to twice the plate added last time", () => {
    const ask = (added: number) =>
      loadToConfirm({
        entry: entry(null, added),
        variant: bodyweight,
        unit: "kg",
        historyKg: 20,
        todayBestKg: null,
      });
    expect(ask(40)).toBeNull();
    // 20 kg typed as 200 is caught, though it is under the ceiling.
    expect(ask(200)).toEqual({
      field: "addedLoad",
      value: 200,
      comparison: { kind: "history", referenceKg: 20 },
    });
  });

  it("reads history and today's sets from the added-load column", () => {
    const history = planned([
      previousSet({ addedLoadKg: "20.00" }),
      previousSet({ setNumber: 2, addedLoadKg: "22.50" }),
    ]);
    expect(
      slotHistoryKg({ planned: history, exerciseId: BENCH, variant: bodyweight }),
    ).toBe(22.5);
    expect(
      todayBestKg(
        [setLog({ addedLoadKg: "25.00", loadKg: "500.00" })],
        id(),
        bodyweight,
      ),
    ).toBe(25);
  });

  it("uses the ceiling when last time added no plate", () => {
    const history = planned([previousSet({ addedLoadKg: null })]);
    expect(
      slotHistoryKg({ planned: history, exerciseId: BENCH, variant: bodyweight }),
    ).toBeNull();
  });
});

describe("what counts as history", () => {
  it("is the slot's previous best working load for the exercise being performed", () => {
    const history = planned([
      previousSet({ loadKg: "60.00" }),
      previousSet({ setNumber: 2, loadKg: "100.00" }),
      // A warm-up is never the reference, however it was logged.
      previousSet({ setNumber: 3, isWarmup: true, loadKg: "140.00" }),
    ]);
    expect(
      slotHistoryKg({ planned: history, exerciseId: BENCH, variant: strength }),
    ).toBe(100);
  });

  it("is none for a swapped exercise, whose slot history is another lift's", () => {
    const history = planned([previousSet({ loadKg: "100.00" })], BENCH);
    expect(
      slotHistoryKg({
        planned: history,
        exerciseId: DUMBBELL_PRESS,
        variant: strength,
      }),
    ).toBeNull();

    // So the swapped lift is held to the ceiling, not to twice the bench.
    expect(
      loadToConfirm({
        entry: entry(250),
        variant: strength,
        unit: "kg",
        historyKg: slotHistoryKg({
          planned: history,
          exerciseId: DUMBBELL_PRESS,
          variant: strength,
        }),
        todayBestKg: null,
      }),
    ).toBeNull();
  });

  it("is none with no plan row, as in an unplanned workout or an added exercise", () => {
    expect(
      slotHistoryKg({ planned: null, exerciseId: BENCH, variant: strength }),
    ).toBeNull();
    expect(
      slotHistoryKg({ planned: planned(null), exerciseId: BENCH, variant: strength }),
    ).toBeNull();
  });

  it("is none when last time carried no load above zero", () => {
    expect(
      slotHistoryKg({
        planned: planned([previousSet({ loadKg: "0.00" })]),
        exerciseId: BENCH,
        variant: strength,
      }),
    ).toBeNull();
  });

  it("is none for an assisted exercise", () => {
    expect(
      slotHistoryKg({
        planned: planned([previousSet({ assistedLoadKg: "30.00", loadKg: "30.00" })]),
        exerciseId: BENCH,
        variant: assisted,
      }),
    ).toBeNull();
  });

  it("reads a long session's summary when only that was kept", () => {
    const summary: NonNullable<PlannedExercise["previousPerformanceSummary"]> = {
      version: 1,
      exerciseId: BENCH,
      sessionId: id(),
      performedAt: "2026-12-05T15:00:00.000Z",
      totalRows: 240,
      workingRows: 240,
      sideCounts: { both: 240, left: 0, right: 0 },
      bestWorkingLoadKg: 120,
      measurements: measurements({ loadKg: 120, addedLoadKg: 15 }),
      sideMeasurements: {
        both: measurements({ loadKg: 120, addedLoadKg: 15 }),
        left: measurements({}),
        right: measurements({}),
      },
    };
    const row = { previousPerformance: null, previousPerformanceSummary: summary };

    expect(slotHistoryKg({ planned: row, exerciseId: BENCH, variant: strength })).toBe(
      120,
    );
    expect(
      slotHistoryKg({ planned: row, exerciseId: BENCH, variant: bodyweight }),
    ).toBe(15);
    expect(
      slotHistoryKg({ planned: row, exerciseId: DUMBBELL_PRESS, variant: strength }),
    ).toBeNull();
  });

  it("holds each side of a unilateral set to the heaviest side", () => {
    const history = planned([
      previousSet({ side: "left", loadKg: "20.00" }),
      previousSet({ side: "right", loadKg: "22.00" }),
    ]);
    const historyKg = slotHistoryKg({
      planned: history,
      exerciseId: BENCH,
      variant: strength,
    });
    expect(historyKg).toBe(22);

    // A per-side load stays a per-side load: 44 kg in one hand passes, 220 asks.
    const side = (load: number) =>
      loadToConfirm({
        entry: entry(load),
        variant: strength,
        unit: "kg",
        historyKg,
        todayBestKg: null,
      });
    expect(side(44)).toBeNull();
    expect(side(220)?.comparison).toEqual({ kind: "history", referenceKg: 22 });
  });
});

describe("today's best so far", () => {
  it("counts completed working sets of either side, never the set being entered", () => {
    const self = setLog({ loadKg: "900.00" });
    const sets = [
      self,
      setLog({ side: "left", loadKg: "80.00" }),
      setLog({ side: "right", loadKg: "85.00" }),
      setLog({ loadKg: "120.00", completed: false }),
      setLog({ loadKg: "140.00", isWarmup: true }),
    ];
    expect(todayBestKg(sets, self.id, strength)).toBe(85);
  });

  it("is none when nothing else has been recorded", () => {
    const self = setLog({ loadKg: "100.00" });
    expect(todayBestKg([self], self.id, strength)).toBeNull();
    expect(todayBestKg([setLog({ loadKg: "40.00" })], id(), assisted)).toBeNull();
  });
});

function measurements(max: { loadKg?: number; addedLoadKg?: number }) {
  const observed = (value: number | undefined) => ({
    observedCount: value === undefined ? 0 : 1,
    min: value ?? null,
    max: value ?? null,
  });
  return {
    loadKg: observed(max.loadKg),
    addedLoadKg: observed(max.addedLoadKg),
    assistedLoadKg: observed(undefined),
    bodyweightKg: observed(undefined),
    reps: observed(undefined),
    durationSeconds: observed(undefined),
    distanceM: observed(undefined),
    speedKmh: observed(undefined),
    inclinePct: observed(undefined),
    rir: observed(undefined),
    rpe: observed(undefined),
  };
}
