import { describe, expect, it } from "vitest";

import { newOperationId } from "@/lib/offline/uuid";
import { setEntryFor } from "@/lib/workouts/set-entry";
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

describe("setEntryFor", () => {
  it("prefers what is recorded on the set itself", () => {
    const entry = setEntryFor({
      set: setLog({ loadKg: "61.23", reps: 5, rir: 2 }),
      planned: withPrevious([previousSet({ loadKg: "50.00", reps: 8, rir: 4 })]),
      unit: "lb",
      effortScale: "rir",
    });

    expect(entry).toEqual({ load: 135, reps: 5, effort: 2 });
  });

  it("falls back to last time when the set holds nothing", () => {
    const entry = setEntryFor({
      set: setLog(),
      planned: withPrevious([previousSet({ loadKg: "61.23", reps: 5, rir: 2 })]),
      unit: "lb",
      effortScale: "rir",
    });

    expect(entry).toEqual({ load: 135, reps: 5, effort: 2 });
  });

  it("falls back to the plan's targets when there is no history", () => {
    const entry = setEntryFor({
      set: setLog(),
      planned: plannedExercise({ targetLoadKg: "61.23", targetRir: 3 }),
      unit: "lb",
      effortScale: "rir",
    });

    expect(entry).toEqual({ load: 135, reps: 5, effort: 3 });
  });

  it("is empty when nothing anywhere says what to do", () => {
    const entry = setEntryFor({
      set: setLog(),
      planned: null,
      unit: "lb",
      effortScale: "rir",
    });

    expect(entry).toEqual({ load: null, reps: null, effort: null });
  });

  it("shows last time's load in the unit the user works in now", () => {
    // `entryUnit` records how a number was typed, not how it must be read back.
    const planned = withPrevious([previousSet({ loadKg: "61.23", entryUnit: "lb" })]);

    expect(
      setEntryFor({ set: setLog(), planned, unit: "kg", effortScale: "rir" }).load,
    ).toBe(61.23);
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
        effortScale: "rir",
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
        effortScale: "rir",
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
      effortScale: "rir",
    });

    expect(entry.load).toBe(135);
    expect(entry.reps).toBe(5);
  });

  describe("effort", () => {
    it("reads RPE when RPE is the user's scale", () => {
      const planned = withPrevious([previousSet({ rpe: "8.5", rir: 2 })]);

      expect(
        setEntryFor({ set: setLog(), planned, unit: "lb", effortScale: "rpe" }).effort,
      ).toBe(8.5);
    });

    /**
     * RIR and RPE are never conflated (PRODUCT_SPEC §13). A 2 that meant "two
     * reps in reserve" read as an RPE would describe an easy set as an
     * all-out one.
     */
    it("does not offer a RIR value as an RPE prefill", () => {
      const planned = withPrevious([previousSet({ rir: 2 })]);

      expect(
        setEntryFor({ set: setLog(), planned, unit: "lb", effortScale: "rpe" }).effort,
      ).toBeNull();
    });

    it("does not offer an RPE value as a RIR prefill", () => {
      const planned = withPrevious([previousSet({ rpe: "8.5" })]);

      expect(
        setEntryFor({ set: setLog(), planned, unit: "lb", effortScale: "rir" }).effort,
      ).toBeNull();
    });
  });
});
