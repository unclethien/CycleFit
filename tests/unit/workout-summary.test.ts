import { describe, expect, it } from "vitest";

import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";
import {
  bestLoadKg,
  completedSetCount,
  elapsedSeconds,
  personalRecords,
  recordThresholdKg,
  volumeKg,
} from "@/lib/workouts/workout-summary";

/**
 * The numbers the finish sheet shows and the PR toast fires on (PRODUCT_SPEC
 * §27 journey 13). Pure arithmetic over the projected session, so it is asserted
 * here rather than through a rendered tree.
 */

type SetLog = SnapshotActiveSessionPayload["exerciseLogs"][number]["setLogs"][number];
type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];
type PreviousSet = NonNullable<PlannedExercise["previousPerformance"]>["sets"][number];

let counter = 0;
const id = (): string =>
  `01936b3c-0000-7000-8000-${String(++counter).padStart(12, "0")}`;

function set(overrides: Partial<SetLog> = {}): SetLog {
  return {
    id: id(),
    exerciseLogId: "log",
    setNumber: 1,
    isWarmup: false,
    completed: true,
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

function previous(overrides: Partial<PreviousSet> = {}): PreviousSet {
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

function session(
  logs: { id?: string; sets: SetLog[] }[],
  startedAt = "2026-08-29T15:00:00.000Z",
): SnapshotActiveSessionPayload {
  return {
    id: id(),
    cycleId: null,
    workoutDayId: null,
    startedAt,
    timezone: null,
    energy: null,
    soreness: null,
    notes: null,
    exerciseLogs: logs.map((log, position) => ({
      id: log.id ?? id(),
      plannedExerciseId: null,
      exerciseId: id(),
      position,
      substituted: false,
      substitutionReason: null,
      painFlag: false,
      notes: null,
      setLogs: log.sets,
    })),
  };
}

function planned(previousSets: PreviousSet[] | null): PlannedExercise {
  return {
    id: id(),
    exerciseId: id(),
    position: 0,
    groupId: null,
    groupPosition: null,
    sets: null,
    repMin: null,
    repMax: null,
    targetLoadKg: null,
    targetRir: null,
    targetRpe: null,
    targetDurationSeconds: null,
    targetDistanceM: null,
    targetAssistedLoadKg: null,
    restSeconds: null,
    progressionStrategy: "manual",
    note: null,
    prescription: null,
    previousPerformance:
      previousSets === null
        ? null
        : {
            exerciseId: id(),
            sessionId: id(),
            performedAt: "2026-08-22T15:00:00.000Z",
            sets: previousSets,
          },
  };
}

describe("completedSetCount", () => {
  it("counts performed sets across every exercise, warm-ups included", () => {
    const s = session([
      { sets: [set(), set({ completed: false }), set({ isWarmup: true })] },
      { sets: [set()] },
    ]);
    expect(completedSetCount(s)).toBe(3);
  });
});

describe("volumeKg", () => {
  it("sums load times reps over completed working sets", () => {
    const s = session([
      {
        sets: [
          set({ loadKg: "100.00", reps: 5 }),
          set({ loadKg: "100.00", reps: 5, completed: false }),
          set({ loadKg: "60.00", reps: 10, isWarmup: true }),
          set({ loadKg: "100.00", reps: null }),
        ],
      },
    ]);
    expect(volumeKg(s)).toBe(500);
  });

  it("counts the body a bodyweight set moved, plus added and minus assistance", () => {
    const s = session([
      {
        sets: [
          set({ bodyweightKg: "80.00", addedLoadKg: "10.00", reps: 2 }),
          set({ bodyweightKg: "80.00", assistedLoadKg: "20.00", reps: 1 }),
          // No bodyweight recorded: nothing to multiply, nothing guessed.
          set({ addedLoadKg: "10.00", reps: 5 }),
        ],
      },
    ]);
    expect(volumeKg(s)).toBe(180 + 60);
  });
});

describe("elapsedSeconds", () => {
  it("is whole seconds since the start and never negative", () => {
    const started = "2026-08-29T15:00:00.000Z";
    expect(elapsedSeconds(started, Date.parse(started) + 90_500)).toBe(90);
    expect(elapsedSeconds(started, Date.parse(started) - 5_000)).toBe(0);
  });
});

describe("bestLoadKg", () => {
  it("takes the heaviest completed working set", () => {
    expect(
      bestLoadKg([
        set({ loadKg: "100.00" }),
        set({ loadKg: "120.00", completed: false }),
        set({ loadKg: "110.00", isWarmup: true }),
        set({ loadKg: "105.00" }),
      ]),
    ).toBe(105);
  });

  it("is null when no set carried a load", () => {
    expect(bestLoadKg([set({ reps: 10 })])).toBeNull();
    expect(bestLoadKg([])).toBeNull();
  });

  it("reads previous-performance sets, which have no completed flag", () => {
    expect(
      bestLoadKg([previous({ loadKg: "90.00" }), previous({ loadKg: "95.00" })]),
    ).toBe(95);
  });
});

describe("recordThresholdKg", () => {
  it("is null with no previous session to beat", () => {
    const log = session([{ sets: [set({ loadKg: "100.00" })] }]).exerciseLogs[0]!;
    expect(recordThresholdKg(log, null)).toBeNull();
    expect(recordThresholdKg(log, planned(null))).toBeNull();
    expect(recordThresholdKg(log, planned([previous({ reps: 10 })]))).toBeNull();
  });

  it("is the previous best until today's sets beat it", () => {
    const log = session([{ sets: [set({ loadKg: "95.00" })] }]).exerciseLogs[0]!;
    expect(recordThresholdKg(log, planned([previous({ loadKg: "100.00" })]))).toBe(100);
  });

  it("rises with the best set already recorded today, so a record toasts once", () => {
    const log = session([{ sets: [set({ loadKg: "105.00" })] }]).exerciseLogs[0]!;
    expect(recordThresholdKg(log, planned([previous({ loadKg: "100.00" })]))).toBe(105);
  });
});

describe("personalRecords", () => {
  it("names every exercise whose best load beat the previous session", () => {
    const s = session([
      { id: "beat", sets: [set({ loadKg: "105.00" }), set({ loadKg: "100.00" })] },
      { id: "matched", sets: [set({ loadKg: "100.00" })] },
      { id: "first-time", sets: [set({ loadKg: "50.00" })] },
    ]);
    const plans: Record<string, PlannedExercise | null> = {
      beat: planned([previous({ loadKg: "100.00" })]),
      matched: planned([previous({ loadKg: "100.00" })]),
      "first-time": null,
    };

    expect(
      personalRecords({
        session: s,
        plannedFor: (log) => plans[log.id] ?? null,
        nameFor: (log) => `Exercise ${log.id}`,
      }),
    ).toEqual([
      {
        exerciseLogId: "beat",
        exerciseName: "Exercise beat",
        loadKg: 105,
        previousLoadKg: 100,
      },
    ]);
  });
});
