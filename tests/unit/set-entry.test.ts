import { describe, expect, it } from "vitest";

import { newOperationId } from "@/lib/offline/uuid";
import type {
  TargetSet,
  TargetValues,
} from "@/domain/workouts/exercise-target-snapshot";
import {
  carriedLoadFor,
  emptyEntry,
  entryIsBlank,
  resolveDisplayedTargets,
  setEntryFor,
} from "@/lib/workouts/set-entry";
import { setVariantFor } from "@/lib/workouts/modality";
import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";

type SetLog = SnapshotActiveSessionPayload["exerciseLogs"][number]["setLogs"][number];
type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];
type PreviousSet = NonNullable<PlannedExercise["previousPerformance"]>["sets"][number];

/**
 * What a set row starts out showing.
 *
 * The order of authority is the whole of it: what was recorded on this set,
 * then what was performed last time, then what the plan asked for. Getting it
 * wrong is not a cosmetic bug — a prefill that preferred the plan would put a
 * target on top of a set the user had already logged, and "never overwrite
 * history" is a product rule.
 */

function setLog(overrides: Partial<SetLog> = {}): SetLog {
  return {
    id: newOperationId(),
    exerciseLogId: newOperationId(),
    setNumber: 1,
    isWarmup: false,
    completed: false,
    side: "both",
    loadKg: null,
    addedLoadKg: null,
    assistedLoadKg: null,
    bodyweightKg: null,
    reps: null,
    durationSeconds: null,
    distanceM: null,
    speedKmh: null,
    inclinePct: null,
    rir: null,
    rpe: null,
    effortScale: null,
    entryUnit: null,
    completedAt: null,
    ...overrides,
  };
}

function previousSet(overrides: Partial<PreviousSet> = {}): PreviousSet {
  return {
    setNumber: 1,
    side: "both",
    isWarmup: false,
    loadKg: null,
    addedLoadKg: null,
    assistedLoadKg: null,
    bodyweightKg: null,
    reps: null,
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

function plannedExercise(overrides: Partial<PlannedExercise> = {}): PlannedExercise {
  return {
    id: newOperationId(),
    exerciseId: newOperationId(),
    position: 0,
    groupId: null,
    groupPosition: null,
    sets: 3,
    repMin: 5,
    repMax: 8,
    targetLoadKg: null,
    targetRir: null,
    targetRpe: null,
    targetDurationSeconds: null,
    targetDistanceM: null,
    targetAssistedLoadKg: null,
    restSeconds: 120,
    progressionStrategy: "linear",
    note: null,
    previousPerformance: null,
    prescription: null,
    ...overrides,
  };
}

function withPrevious(sets: PreviousSet[]): PlannedExercise {
  return plannedExercise({
    previousPerformance: {
      exerciseId: newOperationId(),
      sessionId: newOperationId(),
      performedAt: "2026-08-22T15:00:00.000Z",
      sets,
    },
  });
}

it("preserves each planned target above history without overriding recorded values", () => {
  const planned = withPrevious([previousSet({ reps: 99 })]);
  planned.plannedSets = {
    version: 1,
    items: [
      { setNumber: 1, role: "warmup", reps: 12, durationSeconds: null, tempo: null },
      { setNumber: 2, role: "working", reps: 8, durationSeconds: null, tempo: "3010" },
    ],
  };
  planned.prescription = {
    policy: "linear",
    kind: "up",
    unit: "kg",
    weight: 100,
    reps: 20,
    sets: 2,
    seconds: null,
    why: null,
  };
  const input = { planned, unit: "kg" as const };
  expect(setEntryFor({ ...input, set: setLog({ setNumber: 2 }) }).reps).toBe(8);
  expect(setEntryFor({ ...input, set: setLog({ setNumber: 2, reps: 0 }) }).reps).toBe(
    0,
  );
  expect(setEntryFor({ ...input, set: setLog({ setNumber: 1 }) }).load).toBeNull();
});

const prescribed = {
  policy: "linear" as const,
  kind: "up" as const,
  unit: "kg" as const,
  weight: 65,
  reps: null,
  sets: null,
  seconds: null,
  why: null,
};

describe("setEntryFor", () => {
  it("never prefills a warm-up from working-set history", () => {
    const input = {
      set: setLog({ isWarmup: true }),
      unit: "kg" as const,
    };
    expect(
      setEntryFor({ ...input, planned: withPrevious([previousSet({ loadKg: "80" })]) })
        .load,
    ).toBeNull();
    expect(
      setEntryFor({
        ...input,
        planned: withPrevious([
          previousSet({ loadKg: "80" }),
          previousSet({ loadKg: "20", isWarmup: true }),
        ]),
      }).load,
    ).toBe(20);
  });
  it("prefers what is recorded on the set itself", () => {
    const entry = setEntryFor({
      set: setLog({ loadKg: "61.23", reps: 5, rir: 2 }),
      planned: withPrevious([previousSet({ loadKg: "50.00", reps: 8, rir: 4 })]),
      unit: "lb",
    });

    expect(entry).toMatchObject({ load: 135, reps: 5 });
  });

  it("falls back to last time when the set holds nothing", () => {
    const entry = setEntryFor({
      set: setLog(),
      planned: withPrevious([previousSet({ loadKg: "61.23", reps: 5, rir: 2 })]),
      unit: "lb",
    });

    expect(entry).toMatchObject({ load: 135, reps: 5 });
  });

  it("falls back to the plan's targets when there is no history", () => {
    const entry = setEntryFor({
      set: setLog(),
      planned: plannedExercise({ targetLoadKg: "61.23", targetRir: 3 }),
      unit: "lb",
    });

    expect(entry).toMatchObject({ load: 135, reps: 5 });
  });

  it("is empty when nothing anywhere says what to do", () => {
    const entry = setEntryFor({
      set: setLog(),
      planned: null,
      unit: "lb",
    });

    expect(entry).toMatchObject({ load: null, reps: null });
  });

  it("shows last time's load in the unit the user works in now", () => {
    // `entryUnit` records how a number was typed, not how it must be read back.
    const planned = withPrevious([previousSet({ loadKg: "61.23", entryUnit: "lb" })]);

    expect(setEntryFor({ set: setLog(), planned, unit: "kg" }).load).toBe(61.23);
  });

  it("matches last time's set by number", () => {
    const planned = withPrevious([
      previousSet({ setNumber: 1, reps: 5 }),
      previousSet({ setNumber: 2, reps: 7 }),
    ]);

    expect(
      setEntryFor({
        set: setLog({ setNumber: 2 }),
        planned,
        unit: "lb",
      }).reps,
    ).toBe(7);
  });

  it("uses the last set performed when this session goes further than the last", () => {
    // An empty box precisely when the user is deepest into the work is the
    // wrong answer; the third set of a session that previously ran to two is
    // better served by the second than by nothing.
    const planned = withPrevious([
      previousSet({ setNumber: 1, reps: 5 }),
      previousSet({ setNumber: 2, reps: 7 }),
    ]);

    expect(
      setEntryFor({
        set: setLog({ setNumber: 3 }),
        planned,
        unit: "lb",
      }).reps,
    ).toBe(7);
  });

  it("never prefills a working set from a warm-up", () => {
    const planned = withPrevious([
      previousSet({ setNumber: 1, isWarmup: true, loadKg: "20.00", reps: 10 }),
      previousSet({ setNumber: 2, isWarmup: false, loadKg: "61.23", reps: 5 }),
    ]);

    const entry = setEntryFor({
      set: setLog({ setNumber: 1 }),
      planned,
      unit: "lb",
    });

    expect(entry.load).toBe(135);
    expect(entry.reps).toBe(5);
  });

  /**
   * A rating is tapped after the set, so no row starts out holding one: not last
   * time's (a carried-over number would pass as one nobody gave), not the
   * plan's target.
   */
  describe("effort", () => {
    it("has no effort in an entry, whatever the set or last time held", () => {
      const entry = setEntryFor({
        set: setLog({ rir: 0, rpe: "9" }),
        planned: withPrevious([previousSet({ rpe: "8.5", rir: 2 })]),
        unit: "lb",
      });

      expect(entry).not.toHaveProperty("effort");
    });

    it("does not offer last time's effort as a target", () => {
      const planned = withPrevious([previousSet({ rpe: "8.5", rir: 2 })]);
      const { values, sources } = resolveDisplayedTargets({
        planned,
        setNumber: 1,
        side: "both",
        isWarmup: false,
      });

      expect(values.rir).toBeNull();
      expect(values.rpe).toBeNull();
      expect(sources.rir).toBe("unknown");
      expect(sources.rpe).toBe("unknown");
    });
  });

  /**
   * PRODUCT_SPEC §9: never assume weight×reps. A prefill that only ever filled
   * load and reps would leave every timed, distance and cardio row blank while
   * the data to fill it sat in the same snapshot.
   */
  describe("beyond weight and reps", () => {
    it("prefills a held or timed set from its own duration", () => {
      expect(
        setEntryFor({
          set: setLog({ durationSeconds: 45 }),
          planned: null,
          unit: "lb",
        }).duration,
      ).toBe(45);
    });

    it("prefills duration and distance from the plan's targets", () => {
      const planned = plannedExercise({
        targetDurationSeconds: 1200,
        targetDistanceM: "5000.00",
      });
      const entry = setEntryFor({
        set: setLog(),
        planned,
        unit: "lb",
      });

      expect(entry.duration).toBe(1200);
      expect(entry.distance).toBe(5000);
    });

    it("prefills speed and incline from last time, which the plan has no target for", () => {
      const planned = withPrevious([
        previousSet({ speedKmh: "11.50", inclinePct: "2.5" }),
      ]);
      const entry = setEntryFor({
        set: setLog(),
        planned,
        unit: "lb",
      });

      expect(entry.speed).toBe(11.5);
      expect(entry.incline).toBe(2.5);
    });

    it("reads added and assisted load in the user's own unit, as a load", () => {
      const entry = setEntryFor({
        set: setLog({ addedLoadKg: "61.23", assistedLoadKg: "61.23" }),
        planned: null,
        unit: "lb",
      });

      expect(entry.addedLoad).toBe(135);
      expect(entry.assistedLoad).toBe(135);
    });

    it("prefills the assisted load from the plan target that made the row assisted", () => {
      expect(
        setEntryFor({
          set: setLog(),
          planned: plannedExercise({ targetAssistedLoadKg: "61.23" }),
          unit: "lb",
        }).assistedLoad,
      ).toBe(135);
    });
  });

  /**
   * A unilateral exercise is two rows sharing a set number (DATA_MODEL.md), and
   * prefilling the weak side from the strong side's history would paper over
   * exactly the asymmetry the two rows exist to keep visible.
   */
  describe("sides", () => {
    const planned = withPrevious([
      previousSet({ setNumber: 1, side: "left", reps: 6 }),
      previousSet({ setNumber: 1, side: "right", reps: 8 }),
    ]);

    it("prefills each side from its own history", () => {
      for (const [side, reps] of [
        ["left", 6],
        ["right", 8],
      ] as const) {
        expect(
          setEntryFor({
            set: setLog({ setNumber: 1, side }),
            planned,
            unit: "lb",
          }).reps,
        ).toBe(reps);
      }
    });

    it("falls back to any side when the exercise was not logged per-side before", () => {
      expect(
        setEntryFor({
          set: setLog({ setNumber: 1, side: "left" }),
          planned: withPrevious([previousSet({ setNumber: 1, side: "both", reps: 7 })]),
          unit: "lb",
        }).reps,
      ).toBe(7);
    });
  });

  /**
   * The weight just lifted is the best guess for the next empty set. It is a
   * draft only: it sits below anything recorded and above the plan and last
   * session, which describe the user's intent rather than what they just did.
   */
  describe("carrying the last weight forward", () => {
    const input = { unit: "lb" as const };

    it("carries the last checked weight to the next empty set", () => {
      const done = setLog({ setNumber: 3, completed: true, loadKg: "61.23", reps: 6 });
      const next = setLog({ setNumber: 4 });
      const entry = setEntryFor({
        ...input,
        set: next,
        siblings: [done, next],
        planned: withPrevious([
          previousSet({ setNumber: 4, loadKg: "50.00", reps: 8 }),
        ]),
      });

      expect(entry.load).toBe(135);
      // Reps keep their own chain: only the weight carries.
      expect(entry.reps).toBe(8);
      expect(carriedLoadFor([done, next], next)).toMatchObject({ loadKg: "61.23" });
    });

    it("beats the prescription and the captured target, which are the same on every set", () => {
      const done = setLog({ setNumber: 1, completed: true, loadKg: "61.23" });
      const next = setLog({ setNumber: 2 });
      const entry = setEntryFor({
        ...input,
        set: next,
        siblings: [done, next],
        planned: {
          ...plannedExercise(),
          prescription: { ...prescribed, unit: "lb", weight: 100 },
        },
        target: {
          setNumber: 2,
          side: "both",
          isWarmup: false,
          values: { loadKg: 40 } as TargetValues,
          sources: {} as TargetSet["sources"],
        },
      });

      expect(entry.load).toBe(135);
    });

    it("lets a recorded value beat the carried one", () => {
      const done = setLog({ setNumber: 1, completed: true, loadKg: "61.23" });
      const recorded = setLog({ setNumber: 2, loadKg: "45.36" });
      const entry = setEntryFor({
        ...input,
        set: recorded,
        siblings: [done, recorded],
        planned: null,
      });

      expect(entry.load).toBe(100);
      expect(carriedLoadFor([done, recorded], recorded)).toBeNull();
    });

    it("never carries a warm-up weight into a working set, or the reverse", () => {
      const warmup = setLog({
        setNumber: 1,
        isWarmup: true,
        completed: true,
        loadKg: "20.41",
      });
      const working = setLog({ setNumber: 2 });
      expect(
        setEntryFor({
          ...input,
          set: working,
          siblings: [warmup, working],
          planned: null,
        }).load,
      ).toBeNull();

      const heavy = setLog({ setNumber: 1, completed: true, loadKg: "61.23" });
      const nextWarmup = setLog({ setNumber: 2, isWarmup: true });
      expect(
        setEntryFor({
          ...input,
          set: nextWarmup,
          siblings: [heavy, nextWarmup],
          planned: null,
        }).load,
      ).toBeNull();
    });

    it("takes the nearest earlier checked set, and ignores unchecked and later ones", () => {
      const first = setLog({ setNumber: 1, completed: true, loadKg: "45.36" });
      const second = setLog({ setNumber: 2, completed: true, loadKg: "61.23" });
      const skipped = setLog({ setNumber: 3 });
      const target = setLog({ setNumber: 4 });
      const later = setLog({ setNumber: 5, completed: true, loadKg: "90.72" });
      const sets = [first, second, skipped, target, later];

      expect(
        setEntryFor({ ...input, set: target, siblings: sets, planned: null }).load,
      ).toBe(135);
      // An unchecked set before it never supplies a weight.
      expect(carriedLoadFor([skipped, target], target)).toBeNull();
    });

    it("carries each side from its own side", () => {
      const left = setLog({
        setNumber: 1,
        side: "left",
        completed: true,
        loadKg: "27.22",
      });
      const right = setLog({
        setNumber: 1,
        side: "right",
        completed: true,
        loadKg: "31.75",
      });
      const nextLeft = setLog({ setNumber: 2, side: "left" });
      const nextRight = setLog({ setNumber: 2, side: "right" });
      const sets = [left, right, nextLeft, nextRight];

      expect(
        setEntryFor({ ...input, set: nextLeft, siblings: sets, planned: null }).load,
      ).toBe(60);
      expect(
        setEntryFor({ ...input, set: nextRight, siblings: sets, planned: null }).load,
      ).toBe(70);
    });

    it("falls back to any side when its own side has nothing checked yet", () => {
      const both = setLog({
        setNumber: 1,
        side: "both",
        completed: true,
        loadKg: "27.22",
      });
      const left = setLog({ setNumber: 2, side: "left" });

      expect(
        setEntryFor({ ...input, set: left, siblings: [both, left], planned: null })
          .load,
      ).toBe(60);
    });

    it("leaves a side's first set to its own history rather than the other side's same-numbered set", () => {
      const left = setLog({
        setNumber: 1,
        side: "left",
        completed: true,
        loadKg: "27.22",
      });
      const right = setLog({ setNumber: 1, side: "right" });
      const planned = withPrevious([previousSet({ side: "right", loadKg: "31.75" })]);

      expect(
        setEntryFor({ ...input, set: right, siblings: [left, right], planned }).load,
      ).toBe(70);
    });

    it("falls back to last session when no set has been checked yet", () => {
      const first = setLog({ setNumber: 1 });
      const entry = setEntryFor({
        ...input,
        set: first,
        siblings: [first, setLog({ setNumber: 2 })],
        planned: withPrevious([previousSet({ loadKg: "61.23" })]),
      });

      expect(entry.load).toBe(135);
    });

    it("carries added and assisted loads the same way", () => {
      const done = setLog({
        setNumber: 1,
        completed: true,
        addedLoadKg: "11.34",
        assistedLoadKg: "22.68",
      });
      const next = setLog({ setNumber: 2 });
      const entry = setEntryFor({
        ...input,
        set: next,
        siblings: [done, next],
        planned: null,
      });

      expect(entry.addedLoad).toBe(25);
      expect(entry.assistedLoad).toBe(50);
    });

    it("does not carry onto a set that is already recorded", () => {
      const done = setLog({ setNumber: 1, completed: true, loadKg: "61.23" });
      const bodyweight = setLog({ setNumber: 2, completed: true, reps: 10 });

      expect(
        setEntryFor({
          ...input,
          set: bodyweight,
          siblings: [done, bodyweight],
          planned: null,
        }).load,
      ).toBeNull();
    });
  });

  describe("the prescription", () => {
    it("outranks last time, because it was computed from last time", () => {
      const entry = setEntryFor({
        set: setLog(),
        planned: {
          ...withPrevious([previousSet({ loadKg: "60.00", reps: 5 })]),
          prescription: { ...prescribed, reps: 6 },
        },
        unit: "kg",
      });

      expect(entry).toMatchObject({ load: 65, reps: 6 });
    });

    it("never outranks what was recorded on the set", () => {
      const entry = setEntryFor({
        set: setLog({ loadKg: "60.00", reps: 5 }),
        planned: plannedExercise({ prescription: { ...prescribed, reps: 6 } }),
        unit: "kg",
      });

      expect(entry).toMatchObject({ load: 60, reps: 5 });
    });

    it("fills only the fields it names, leaving the rest to last time", () => {
      // Linear progression says nothing about reps; last time's 5 stays.
      const entry = setEntryFor({
        set: setLog(),
        planned: {
          ...withPrevious([previousSet({ loadKg: "60.00", reps: 5 })]),
          prescription: prescribed,
        },
        unit: "kg",
      });

      expect(entry).toMatchObject({ load: 65, reps: 5 });
    });

    it("is converted when the profile's unit changed since the snapshot", () => {
      const entry = setEntryFor({
        set: setLog(),
        planned: plannedExercise({
          prescription: { ...prescribed, unit: "lb", weight: 135 },
        }),
        unit: "kg",
      });

      expect(entry.load).toBeCloseTo(61.23, 2);
    });

    it("says nothing about load for bodyweight work", () => {
      // The engine's zero is "no load to add", not "lift zero".
      const entry = setEntryFor({
        set: setLog(),
        planned: {
          ...withPrevious([previousSet({ loadKg: null, reps: 8 })]),
          prescription: { ...prescribed, policy: "double", weight: 0, reps: 9 },
        },
        unit: "kg",
      });

      expect(entry).toMatchObject({ load: null, addedLoad: null, reps: 9 });
    });

    it("seeds a hold's duration from the prescribed seconds", () => {
      const entry = setEntryFor({
        set: setLog(),
        planned: plannedExercise({
          targetDurationSeconds: 45,
          prescription: { ...prescribed, policy: "time", weight: null, seconds: 50 },
        }),
        unit: "kg",
      });

      expect(entry.duration).toBe(50);
    });

    it("fills the load for a unilateral set from the prescription", () => {
      // A left-side set still takes the prescription's load; sides differ on
      // history, not on the plan. The two rows share one set number.
      const entry = setEntryFor({
        set: setLog({ side: "left" }),
        planned: plannedExercise({ prescription: prescribed }),
        unit: "kg",
      });

      expect(entry.load).toBe(65);
    });

    it("seeds the added load of bodyweight work done with a belt", () => {
      // The engine reads the belt as the load to move, and a dip's row has an
      // added-load box where a bench's has a load box; the answer lands there.
      const entry = setEntryFor({
        set: setLog(),
        planned: {
          ...withPrevious([
            previousSet({ loadKg: null, addedLoadKg: "20.00", reps: 12 }),
          ]),
          prescription: { ...prescribed, policy: "double", weight: 22.5, reps: 8 },
        },
        unit: "kg",
      });

      expect(entry).toMatchObject({ addedLoad: 22.5, reps: 8 });
    });
  });
});

it("records field-specific canonical sources without conflating effort scales", async () => {
  const planned = {
    ...withPrevious([
      previousSet({
        loadKg: "40",
        addedLoadKg: "10",
        assistedLoadKg: "20",
        reps: 8,
        rir: 2,
        rpe: "8.5",
      }),
    ]),
    targetAssistedLoadKg: "30",
    targetRir: 4,
    targetRpe: "7",
    prescription: { ...prescribed, unit: "lb" as const, weight: 110, reps: 6 },
  };
  const target = resolveDisplayedTargets({
    planned,
    setNumber: 1,
    side: "both",
    isWarmup: false,
  });
  expect(target.values.loadKg).toBeCloseTo(49.895, 2);
  expect(target.values).toMatchObject({
    assistedLoadKg: 20,
    reps: 6,
    rir: 4,
    rpe: 7,
  });
  expect(target.sources).toMatchObject({
    loadKg: "progression",
    addedLoadKg: "progression",
    assistedLoadKg: "previous",
    reps: "progression",
    rir: "plan",
    rpe: "plan",
  });
});

describe("entryIsBlank", () => {
  const strength = setVariantFor({ modality: "strength" });

  it("is true when nothing the variant shows is filled in", () => {
    expect(entryIsBlank(emptyEntry(), strength)).toBe(true);
  });

  it("is false once any cell the variant shows has a value", () => {
    expect(entryIsBlank({ ...emptyEntry(), reps: 5 }, strength)).toBe(false);
    expect(entryIsBlank({ ...emptyEntry(), load: 60 }, strength)).toBe(false);
  });

  it("ignores a value in a cell the variant does not show", () => {
    expect(entryIsBlank({ ...emptyEntry(), duration: 30 }, strength)).toBe(true);
    expect(
      entryIsBlank(
        { ...emptyEntry(), duration: 30 },
        setVariantFor({ modality: "isometric" }),
      ),
    ).toBe(false);
  });
});
