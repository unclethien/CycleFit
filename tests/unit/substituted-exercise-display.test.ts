import { describe, expect, it } from "vitest";

import {
  exerciseTargetSnapshotSchema,
  type ExerciseTargetSnapshot,
  type TargetSet,
} from "@/domain/workouts/exercise-target-snapshot";
import { freezePreviousPerformance } from "@/lib/workouts/freeze-previous-performance";
import { plannedForDisplay, sessionPlanFor } from "@/lib/workouts/planned-exercise";
import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";
import { targetLine, targetSnapshotForDisplay } from "@/lib/workouts/target-copy";

/**
 * A substitution keeps the slot (its sets, rep range, rest and group) and
 * changes the exercise performed in it. What the slot captured about the old
 * exercise (its weights, its last performance, the engine's verdict on it) is
 * kept as History's record of the swap, and never shown as the new
 * exercise's.
 */

type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];
type Previous = NonNullable<PlannedExercise["previousPerformance"]>;
type ExerciseLog = SnapshotActiveSessionPayload["exerciseLogs"][number];

const OLD = "00000000-0000-4000-8000-0000000000a1";
const NEW = "00000000-0000-4000-8000-0000000000b2";
const SLOT = "00000000-0000-4000-8000-0000000000c3";
const LAST_SESSION = "00000000-0000-4000-8000-0000000000d4";
const LOG = "00000000-0000-4000-8000-0000000000e5";

function previous(exerciseId: string, sets = 3): Previous {
  return {
    exerciseId,
    sessionId: LAST_SESSION,
    performedAt: "2026-12-01T15:00:00.000Z",
    sets: Array.from({ length: sets }, (_, index) => ({
      setNumber: index + 1,
      side: "both" as const,
      isWarmup: false,
      loadKg: "60",
      addedLoadKg: null,
      assistedLoadKg: null,
      bodyweightKg: null,
      reps: 10,
      durationSeconds: null,
      distanceM: null,
      speedKmh: "8",
      inclinePct: "1",
      rir: null,
      rpe: null,
      effortScale: null,
      entryUnit: "kg" as const,
    })),
  };
}

function target(setNumber: number): TargetSet {
  return {
    setNumber,
    side: "both",
    isWarmup: false,
    values: {
      loadKg: 60,
      addedLoadKg: 5,
      assistedLoadKg: 20,
      reps: 10,
      durationSeconds: 45,
      distanceM: 400,
      speedKmh: 8,
      inclinePct: 1,
      rir: 2,
      rpe: null,
    },
    sources: {
      loadKg: "previous",
      addedLoadKg: "previous",
      assistedLoadKg: "plan",
      reps: "individual",
      durationSeconds: "plan",
      distanceM: "plan",
      speedKmh: "previous",
      inclinePct: "previous",
      rir: "plan",
      rpe: "unknown",
    },
  };
}

function captured(
  frozen = freezePreviousPerformance(previous(OLD)),
): ExerciseTargetSnapshot {
  return {
    version: 1,
    exerciseId: OLD,
    plannedExerciseId: SLOT,
    modality: "strength",
    manual: false,
    reason: "Same weight. Aim for 10 reps.",
    previousSessionId: LAST_SESSION,
    ...frozen,
    displayPrescription: {
      policy: "double",
      kind: "hold",
      unit: "kg",
      weight: 60,
      reps: 10,
      sets: 3,
      seconds: null,
      why: ["Same weight. Aim for 10 reps."],
    },
    sets: [target(1), target(2), target(3)],
  };
}

function plannedRow(overrides: Partial<PlannedExercise> = {}): PlannedExercise {
  return {
    id: SLOT,
    exerciseId: OLD,
    position: 0,
    groupId: "00000000-0000-4000-8000-0000000000f6",
    groupPosition: 1,
    sets: 3,
    repMin: 8,
    repMax: 12,
    targetLoadKg: "60",
    targetRir: 2,
    targetRpe: null,
    targetDurationSeconds: null,
    targetDistanceM: null,
    targetAssistedLoadKg: "20",
    restSeconds: 90,
    progressionStrategy: "double_progression",
    note: null,
    previousPerformance: previous(OLD),
    prescription: {
      policy: "double",
      kind: "hold",
      unit: "kg",
      weight: 60,
      reps: 10,
      sets: 3,
      seconds: null,
      why: ["Same weight. Aim for 10 reps."],
    },
    ...overrides,
  };
}

describe("targetSnapshotForDisplay", () => {
  it("leaves a target captured for the exercise in the slot untouched", () => {
    const snapshot = captured();

    expect(
      targetSnapshotForDisplay({ exerciseId: OLD, targetSnapshot: snapshot }),
    ).toBe(snapshot);
    expect(
      targetSnapshotForDisplay({ exerciseId: OLD, targetSnapshot: null }),
    ).toBeNull();
    expect(targetSnapshotForDisplay({ exerciseId: OLD })).toBeUndefined();
  });

  it("drops every load, the last performance and the reason after a substitution", () => {
    const shown = targetSnapshotForDisplay({
      exerciseId: NEW,
      substituted: true,
      targetSnapshot: captured(),
    })!;

    expect(shown.reason).toBeNull();
    expect(shown.displayPrescription).toBeNull();
    expect(shown.displayPreviousPerformance).toBeNull();
    expect(shown.previousSessionId).toBeNull();
    for (const set of shown.sets) {
      expect(set.values).toMatchObject({
        loadKg: null,
        addedLoadKg: null,
        assistedLoadKg: null,
        speedKmh: null,
        inclinePct: null,
      });
      expect(set.sources).toMatchObject({
        loadKg: "unknown",
        addedLoadKg: "unknown",
        assistedLoadKg: "unknown",
        speedKmh: "unknown",
        inclinePct: "unknown",
      });
    }
    expect(targetLine(shown, "kg")).toBe("3 × 10");
  });

  it("keeps the slot's set count, rep range and planned effort", () => {
    const shown = targetSnapshotForDisplay({
      exerciseId: NEW,
      targetSnapshot: captured(),
    })!;

    expect(shown.sets.map((set) => set.setNumber)).toEqual([1, 2, 3]);
    expect(shown.sets[0]!.values).toMatchObject({
      reps: 10,
      durationSeconds: 45,
      distanceM: 400,
      rir: 2,
    });
    expect(shown.plannedExerciseId).toBe(SLOT);
    // The stored provenance is not rewritten: it still names the replaced exercise.
    expect(shown.exerciseId).toBe(OLD);
  });

  it("drops a long last session's summary and lookup too", () => {
    const frozen = freezePreviousPerformance(previous(OLD, 201));
    expect(frozen.displayPreviousSummary).toBeDefined();

    const shown = targetSnapshotForDisplay({
      exerciseId: NEW,
      targetSnapshot: captured(frozen),
    })!;

    expect(shown.displayPreviousSummary).toBeUndefined();
    expect(shown.previousSetLookup).toBeUndefined();
  });

  it("still reads as a valid captured target and leaves the stored one alone", () => {
    const snapshot = captured();
    const before = structuredClone(snapshot);
    const shown = targetSnapshotForDisplay({
      exerciseId: NEW,
      targetSnapshot: snapshot,
    });

    expect(exerciseTargetSnapshotSchema.safeParse(shown).success).toBe(true);
    expect(snapshot).toEqual(before);
  });

  it("returns the same object each time for the same stored target", () => {
    const snapshot = captured();
    const log = { exerciseId: NEW, targetSnapshot: snapshot };

    expect(targetSnapshotForDisplay(log)).toBe(targetSnapshotForDisplay(log));
  });

  it("shows the target again once the swap is put back", () => {
    const snapshot = captured();

    expect(
      targetSnapshotForDisplay({
        exerciseId: OLD,
        substituted: true,
        targetSnapshot: snapshot,
      }),
    ).toBe(snapshot);
  });
});

describe("targetSnapshotForDisplay with the slot's plan", () => {
  /** A set whose reps, time and distance came from the given sources. */
  function earned(
    setNumber: number,
    sources: Partial<Record<"reps" | "durationSeconds" | "distanceM", string>>,
  ): TargetSet {
    const set = target(setNumber);
    return {
      ...set,
      sources: { ...set.sources, ...sources } as TargetSet["sources"],
    };
  }
  const swapped = (sets: TargetSet[]) => ({
    exerciseId: NEW,
    substituted: true,
    targetSnapshot: { ...captured(), sets },
  });

  it("replaces reps earned on the replaced exercise with the plan's rep range", () => {
    const log = swapped([
      earned(1, { reps: "previous" }),
      earned(2, { reps: "progression" }),
    ]);

    const shown = targetSnapshotForDisplay(log, { planned: plannedRow() })!;

    // 8 to 12 planned: a set's target reads the range's lower end, as it does
    // for a slot that was never swapped.
    expect(shown.sets.map((set) => set.values.reps)).toEqual([8, 8]);
    expect(shown.sets.map((set) => set.sources.reps)).toEqual(["plan", "plan"]);
    expect(targetLine(shown, "kg")).toBe("2 × 8");
  });

  it("takes a set's own planned figure before the range", () => {
    const log = swapped([
      earned(1, { reps: "previous" }),
      earned(2, { reps: "previous" }),
    ]);
    const planned = plannedRow({
      plannedSets: {
        version: 1,
        items: [
          {
            setNumber: 1,
            role: "working",
            reps: 6,
            durationSeconds: null,
            tempo: null,
          },
          {
            setNumber: 2,
            role: "working",
            reps: 9,
            durationSeconds: null,
            tempo: null,
          },
        ],
      },
    });

    const shown = targetSnapshotForDisplay(log, { planned })!;

    expect(shown.sets.map((set) => set.values.reps)).toEqual([6, 9]);
    expect(shown.sets.map((set) => set.sources.reps)).toEqual([
      "individual",
      "individual",
    ]);
  });

  it("falls back to the single planned number when the plan names only one end", () => {
    const log = swapped([earned(1, { reps: "previous" })]);

    expect(
      targetSnapshotForDisplay(log, {
        planned: plannedRow({ repMin: null, repMax: 10 }),
      })!.sets[0]!.values.reps,
    ).toBe(10);
  });

  it("shows no reps from the replaced exercise when the slot has no plan row", () => {
    const log = swapped([earned(1, { reps: "previous", durationSeconds: "previous" })]);

    const [set] = targetSnapshotForDisplay(log, { planned: null })!.sets;

    expect(set!.values.reps).toBeNull();
    expect(set!.sources.reps).toBe("unknown");
    expect(set!.values.durationSeconds).toBeNull();
    // Still a valid captured target: a null figure names an unknown source.
    expect(
      exerciseTargetSnapshotSchema.safeParse(
        targetSnapshotForDisplay(log, { planned: null }),
      ).success,
    ).toBe(true);
  });

  it("replaces an earned time and distance with the plan's", () => {
    const log = swapped([
      earned(1, { durationSeconds: "progression", distanceM: "previous" }),
    ]);
    const planned = plannedRow({ targetDurationSeconds: 60, targetDistanceM: "500" });

    const [set] = targetSnapshotForDisplay(log, { planned })!.sets;

    expect(set!.values.durationSeconds).toBe(60);
    expect(set!.values.distanceM).toBe(500);
    expect(set!.sources).toMatchObject({ durationSeconds: "plan", distanceM: "plan" });
  });

  it("keeps a figure from the plan or the lifter's own edit", () => {
    // `target()` names reps as the lifter's own and time and distance as the plan's.
    const log = swapped([target(1)]);

    const [set] = targetSnapshotForDisplay(log, {
      planned: plannedRow({ repMin: 3, repMax: 3, targetDurationSeconds: 99 }),
    })!.sets;

    expect(set!.values).toMatchObject({
      reps: 10,
      durationSeconds: 45,
      distanceM: 400,
    });
  });

  it("still drops the replaced exercise's loads", () => {
    const log = swapped([earned(1, { reps: "previous" })]);

    const [set] = targetSnapshotForDisplay(log, { planned: plannedRow() })!.sets;

    expect(set!.values).toMatchObject({ loadKg: null, addedLoadKg: null });
  });

  it("keeps the reps as captured without a slot, as History reads them", () => {
    const log = swapped([earned(1, { reps: "previous" })]);

    expect(targetSnapshotForDisplay(log)!.sets[0]!.values.reps).toBe(10);
  });

  it("leaves a target for the exercise in the slot alone, plan or not", () => {
    const snapshot = { ...captured(), sets: [earned(1, { reps: "previous" })] };

    expect(
      targetSnapshotForDisplay(
        { exerciseId: OLD, targetSnapshot: snapshot },
        { planned: plannedRow() },
      ),
    ).toBe(snapshot);
  });

  it("returns the same object each time for the same target and plan row", () => {
    const log = swapped([earned(1, { reps: "previous" })]);
    const planned = plannedRow();

    const first = targetSnapshotForDisplay(log, { planned });
    expect(targetSnapshotForDisplay(log, { planned })).toBe(first);
    expect(targetSnapshotForDisplay(log, { planned: null })).toBe(
      targetSnapshotForDisplay(log, { planned: null }),
    );
    expect(targetSnapshotForDisplay(log, { planned: plannedRow() })).not.toBe(first);
  });
});

describe("plannedForDisplay", () => {
  it("returns the plan row itself when it is the exercise being performed", () => {
    const row = plannedRow();

    expect(plannedForDisplay(row, { exerciseId: OLD })).toBe(row);
    expect(plannedForDisplay(null, { exerciseId: OLD })).toBeNull();
  });

  it("keeps the slot's shape and drops the old exercise's loads, history and verdict", () => {
    const shown = plannedForDisplay(plannedRow(), { exerciseId: NEW })!;

    expect(shown).toMatchObject({
      id: SLOT,
      exerciseId: OLD,
      sets: 3,
      repMin: 8,
      repMax: 12,
      targetRir: 2,
      restSeconds: 90,
      groupId: "00000000-0000-4000-8000-0000000000f6",
      groupPosition: 1,
      targetLoadKg: null,
      targetAssistedLoadKg: null,
      previousPerformance: null,
      prescription: null,
    });
    expect(shown.previousPerformanceSummary).toBeUndefined();
    expect(shown.previousSetLookup).toBeUndefined();
  });

  it("keeps a last performance that names the exercise now in the slot", () => {
    const own = previous(NEW);
    const shown = plannedForDisplay(plannedRow({ previousPerformance: own }), {
      exerciseId: NEW,
    })!;

    expect(shown.previousPerformance).toBe(own);
    expect(shown.prescription).toBeNull();
  });
});

describe("sessionPlanFor after a substitution", () => {
  function session(exerciseId: string): SnapshotActiveSessionPayload {
    const row = plannedRow();
    const log: ExerciseLog = {
      id: LOG,
      plannedExerciseId: SLOT,
      exerciseId,
      position: 0,
      substituted: exerciseId !== OLD,
      substitutionReason: null,
      painFlag: false,
      notes: null,
      targetSnapshot: captured(),
      setLogs: [],
    };
    return {
      id: "00000000-0000-4000-8000-000000000101",
      cycleId: "00000000-0000-4000-8000-000000000102",
      workoutDayId: "00000000-0000-4000-8000-000000000103",
      startedAt: "2026-12-12T15:00:00.000Z",
      timezone: "America/Chicago",
      energy: null,
      soreness: null,
      notes: null,
      exerciseLogs: [log],
      startContext: {
        cycleId: "00000000-0000-4000-8000-000000000102",
        workoutDayId: "00000000-0000-4000-8000-000000000103",
        planRevision: null,
        plannedFor: "2026-12-12",
        name: "Push",
        groups: [],
        acceptedSlotIds: [SLOT],
        baseSlots: [
          {
            ...row,
            exerciseLogId: LOG,
            sourceType: null,
          },
        ],
      },
    } as unknown as SnapshotActiveSessionPayload;
  }

  it("gives the substitute no last performance or verdict, and keeps the slot's plan", () => {
    const planned = sessionPlanFor(session(NEW), null)!.plannedExercises[0]!;

    expect(planned).toMatchObject({
      exerciseId: OLD,
      restSeconds: 90,
      sets: 3,
      targetAssistedLoadKg: "20",
      previousPerformance: null,
      prescription: null,
    });
    // Its planned load is the slot's; the card drops it where it would be shown.
    expect(plannedForDisplay(planned, { exerciseId: NEW })?.targetLoadKg).toBeNull();
  });

  it("keeps everything for the exercise the slot was planned with", () => {
    const planned = sessionPlanFor(session(OLD), null)!.plannedExercises[0]!;

    expect(planned.previousPerformance?.exerciseId).toBe(OLD);
    expect(planned.prescription?.kind).toBe("hold");
    expect(planned.targetLoadKg).toBe("60");
  });
});
