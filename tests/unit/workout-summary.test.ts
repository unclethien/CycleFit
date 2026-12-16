import { describe, expect, it } from "vitest";

import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";
import {
  bestLoadKg,
  completedSetCount,
  elapsedSeconds,
  endAtLastSetOffer,
  formatElapsed,
  isForgotten,
  lastSetCompletedAt,
  personalRecords,
  recordThresholdKg,
  setTally,
  startedLabel,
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

/** The exercise every log and every previous session here is of, unless a test says otherwise. */
const EXERCISE = "01936b3c-0000-7000-8000-ffffffffffff";
/** An exercise swapped into a slot whose previous session was another lift. */
const SUBSTITUTE = "01936b3c-0000-7000-8000-eeeeeeeeeeee";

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
  logs: { id?: string; exerciseId?: string; sets: SetLog[] }[],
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
      exerciseId: log.exerciseId ?? EXERCISE,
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
            exerciseId: EXERCISE,
            sessionId: id(),
            performedAt: "2026-08-22T15:00:00.000Z",
            sets: previousSets,
          },
  };
}

describe("completedSetCount", () => {
  it("counts performed sets across every exercise, warm-ups included", () => {
    const s = session([
      {
        sets: [
          set({ setNumber: 1, isWarmup: true }),
          set({ setNumber: 2 }),
          set({ setNumber: 3, completed: false }),
        ],
      },
      { sets: [set()] },
    ]);
    expect(completedSetCount(s)).toBe(3);
  });

  it("counts a one-sided set once, and only when both sides are done", () => {
    const s = session([
      {
        sets: [
          set({ setNumber: 1, side: "left" }),
          set({ setNumber: 1, side: "right" }),
          set({ setNumber: 2, side: "left" }),
          set({ setNumber: 2, side: "right", completed: false }),
        ],
      },
    ]);
    expect(completedSetCount(s)).toBe(1);
  });
});

describe("setTally", () => {
  it("counts each planned set once, a one-sided set's two sides as one set", () => {
    const s = session([
      {
        sets: [
          set({ setNumber: 1 }),
          set({ setNumber: 2, completed: false }),
          set({ setNumber: 3, completed: false }),
        ],
      },
      {
        sets: [
          set({ setNumber: 1, side: "left" }),
          set({ setNumber: 1, side: "right", completed: false }),
          set({ setNumber: 2, side: "left", completed: false }),
          set({ setNumber: 2, side: "right", completed: false }),
        ],
      },
    ]);
    expect(setTally(s.exerciseLogs)).toEqual({ done: 1, total: 5 });
  });

  it("is zero over a workout with no sets", () => {
    expect(setTally([])).toEqual({ done: 0, total: 0 });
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

  it("counts external load only: bodyweight and assisted reps add nothing, a belt adds its plate", () => {
    const s = session([
      {
        sets: [
          // A plain pull-up, even with a bodyweight snapshot on the row.
          set({ bodyweightKg: "80.00", reps: 10 }),
          // A band chin-up: the assistance is not load and is not subtracted.
          set({ bodyweightKg: "80.00", assistedLoadKg: "45.36", reps: 10 }),
          // A weighted pull-up adds only its plate.
          set({ bodyweightKg: "80.00", addedLoadKg: "10.00", reps: 2 }),
          // A barbell set beside them.
          set({ loadKg: "100.00", reps: 5 }),
          // A loaded set with an added belt counts both columns.
          set({ loadKg: "20.00", addedLoadKg: "5.00", reps: 4 }),
        ],
      },
    ]);
    expect(volumeKg(s)).toBe(0 + 0 + 20 + 500 + 100);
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
  it("ignores a previous session of the exercise a substitution replaced", () => {
    const log = session([{ exerciseId: SUBSTITUTE, sets: [set({ loadKg: "40.00" })] }])
      .exerciseLogs[0]!;

    // Neither a record against the old lift's 100 kg nor a threshold that denies one.
    expect(
      recordThresholdKg(log, planned([previous({ loadKg: "100.00" })])),
    ).toBeNull();
    expect(
      recordThresholdKg(log, {
        ...planned(null),
        previousPerformanceSummary: summaryOf(EXERCISE, 100),
      }),
    ).toBeNull();
    expect(
      recordThresholdKg(log, {
        ...planned(null),
        previousPerformanceSummary: summaryOf(SUBSTITUTE, 30),
      }),
    ).toBe(40);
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
  it("names no record against the exercise a substitution replaced", () => {
    const s = session([
      { id: "swapped", exerciseId: SUBSTITUTE, sets: [set({ loadKg: "105.00" })] },
      {
        id: "swapped-summary",
        exerciseId: SUBSTITUTE,
        sets: [set({ loadKg: "105.00" })],
      },
    ]);
    const plans: Record<string, PlannedExercise> = {
      swapped: planned([previous({ loadKg: "100.00" })]),
      "swapped-summary": {
        ...planned(null),
        previousPerformanceSummary: summaryOf(EXERCISE, 100),
      },
    };

    expect(
      personalRecords({
        session: s,
        plannedFor: (log) => plans[log.id] ?? null,
        nameFor: (log) => `Exercise ${log.id}`,
      }),
    ).toEqual([]);
  });
});

/** A long previous session, kept as a summary of its working sets. */
function summaryOf(
  exerciseId: string,
  bestWorkingLoadKg: number,
): NonNullable<PlannedExercise["previousPerformanceSummary"]> {
  const none = { observedCount: 0, min: null, max: null };
  const measurements = {
    loadKg: { observedCount: 1, min: bestWorkingLoadKg, max: bestWorkingLoadKg },
    addedLoadKg: none,
    assistedLoadKg: none,
    bodyweightKg: none,
    reps: none,
    durationSeconds: none,
    distanceM: none,
    speedKmh: none,
    inclinePct: none,
    rir: none,
    rpe: none,
  };
  return {
    version: 1,
    exerciseId,
    sessionId: id(),
    performedAt: "2026-08-22T15:00:00.000Z",
    totalRows: 1,
    workingRows: 1,
    sideCounts: { both: 1, left: 0, right: 0 },
    bestWorkingLoadKg,
    measurements,
    sideMeasurements: { both: measurements, left: measurements, right: measurements },
  };
}

describe("formatElapsed", () => {
  it("reads minutes and seconds for an ordinary workout", () => {
    expect(formatElapsed(0)).toBe("0:00");
    expect(formatElapsed(65)).toBe("1:05");
    expect(formatElapsed(98 * 60 + 59)).toBe("98:59");
  });

  it("switches to hours and minutes from 99 minutes", () => {
    expect(formatElapsed(99 * 60)).toBe("1 h 39 m");
    expect(formatElapsed(14 * 3600 + 2 * 60 + 10)).toBe("14 h 2 m");
  });

  it("never goes negative", () => {
    expect(formatElapsed(-30)).toBe("0:00");
  });
});

describe("a forgotten workout", () => {
  const startedAt = "2026-08-29T15:00:00.000Z";
  const at = (hours: number) => Date.parse(startedAt) + hours * 3_600_000;

  it("is one open for twelve hours or more", () => {
    expect(isForgotten(startedAt, at(11.9))).toBe(false);
    expect(isForgotten(startedAt, at(12))).toBe(true);
  });

  it("finds the last completed set, ignoring unticked ones and clocks that moved back", () => {
    const s = session(
      [
        {
          sets: [
            set({ completedAt: "2026-08-29T15:10:00.000Z" }),
            set({ completedAt: "2026-08-29T15:40:00.000Z" }),
            set({ completed: false, completedAt: "2026-08-29T16:30:00.000Z" }),
            set({ completedAt: "2026-08-29T14:00:00.000Z" }),
          ],
        },
      ],
      startedAt,
    );

    expect(lastSetCompletedAt(s)).toBe("2026-08-29T15:40:00.000Z");
  });

  it("has no last set when nothing was ticked", () => {
    expect(
      lastSetCompletedAt(session([{ sets: [set({ completed: false })] }])),
    ).toBeNull();
  });

  it("offers ending at the last set only after more than three idle hours", () => {
    const s = session(
      [{ sets: [set({ completedAt: "2026-08-29T15:40:00.000Z" })] }],
      startedAt,
    );
    const lastSet = Date.parse("2026-08-29T15:40:00.000Z");

    expect(endAtLastSetOffer(s, lastSet + 3 * 3_600_000)).toBeNull();
    expect(endAtLastSetOffer(s, lastSet + 3 * 3_600_000 + 1000)).toEqual({
      at: "2026-08-29T15:40:00.000Z",
    });
  });

  it("offers nothing when no set was ever logged, however long it sat", () => {
    const s = session([{ sets: [set({ completed: false })] }], startedAt);
    expect(endAtLastSetOffer(s, at(30))).toBeNull();
  });
});

describe("startedLabel", () => {
  const zone = "America/Chicago";
  // 23:10 Chicago on the 28th.
  const startedAt = "2026-08-29T04:10:00.000Z";

  it("names no day when the workout began today in the profile's zone", () => {
    const label = startedLabel(startedAt, new Date("2026-08-29T04:50:00.000Z"), zone);
    expect(label).toMatch(/^Started \d/);
    expect(label).not.toMatch(/yesterday/);
  });

  it("says yesterday by the profile's clock, not the phone's", () => {
    // 00:50 Chicago on the 29th: a different date, an hour and forty minutes on.
    const label = startedLabel(startedAt, new Date("2026-08-29T05:50:00.000Z"), zone);
    expect(label).toMatch(/^Started yesterday /);
  });

  it("names the date for anything older", () => {
    const label = startedLabel(startedAt, new Date("2026-09-02T17:00:00.000Z"), zone);
    expect(label).toMatch(/^Started .*\b(Aug|28)\b/);
    expect(label).not.toMatch(/yesterday/);
  });
});
