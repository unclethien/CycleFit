import { uuidv7 } from "uuidv7";
import { workoutOperationSchema } from "@/lib/workouts/operations";
import { exerciseTargetSnapshotSchema } from "@/domain/workouts/exercise-target-snapshot";
import { sessionStartContextSchema } from "@/domain/workouts/session-start-context";
import { freezePreviousPerformance } from "@/lib/workouts/freeze-previous-performance";
import { MAX_PREPARATION_TOKEN_LENGTH } from "@/lib/workouts/workout-preparation";

/** Maximum supported membership, populated target fields, and bounded UTF-8 text. */
export function maximumWorkoutStart(textCharacter = "界") {
  const cycleId = uuidv7();
  const workoutDayId = uuidv7();
  const notes = textCharacter.repeat(2000);
  const groups = Array.from({ length: 40 }, (_, position) => ({
    id: uuidv7(),
    kind: "circuit" as const,
    label: "界".repeat(8),
    rounds: 40,
    restSecondsAfter: 3600,
    position,
  }));
  const exerciseLogs = groups.map((_group, position) => {
    const id = uuidv7();
    const exerciseId = uuidv7();
    const plannedExerciseId = uuidv7();
    const previousSessionId = uuidv7();
    const decimal = String(0.0000012345678901234567);
    const setLogs = Array.from({ length: 40 }, (_, index) => ({
      id: uuidv7(),
      setNumber: Math.floor(index / 2) + 1,
      side: index % 2 ? ("right" as const) : ("left" as const),
      isWarmup: index < 2,
    }));
    return {
      id,
      exerciseId,
      plannedExerciseId,
      position,
      notes,
      setLogs,
      targetSnapshot: exerciseTargetSnapshotSchema.parse({
        version: 1,
        exerciseId,
        plannedExerciseId,
        modality: "strength",
        manual: true,
        reason: notes,
        previousSessionId,
        ...freezePreviousPerformance({
          exerciseId,
          sessionId: previousSessionId,
          performedAt: "2026-09-12T15:00:00.000Z",
          sets: Array.from({ length: 606 }, (_, i) => ({
            setNumber: i < 600 ? Math.floor((i % 200) / 2) + 1 : 1,
            side: (["both", "left", "right"] as const)[
              i < 600 ? Math.floor(i / 200) : Math.floor((i - 600) / 2)
            ]!,
            isWarmup: i % 2 === 0,
            loadKg: decimal,
            addedLoadKg: decimal,
            assistedLoadKg: decimal,
            bodyweightKg: decimal,
            reps: 10000,
            durationSeconds: 86400,
            distanceM: decimal,
            speedKmh: decimal,
            inclinePct: decimal,
            rir: 30,
            rpe: decimal,
            effortScale: "rir",
            entryUnit: "kg",
          })),
        }),
        displayPrescription: {
          policy: "linear",
          kind: "hold",
          unit: "kg",
          weight: 100000,
          reps: 10000,
          sets: 100,
          seconds: 86400,
          why: Array.from({ length: 17 }, () => notes),
        },
        sets: setLogs.map((set) => ({
          setNumber: set.setNumber,
          side: set.side,
          isWarmup: set.isWarmup,
          values: {
            loadKg: 9999.99,
            addedLoadKg: 9999.99,
            assistedLoadKg: 9999.99,
            reps: 10000,
            durationSeconds: 86400,
            distanceM: 999999.99,
            speedKmh: 999.99,
            inclinePct: -999.9,
            rir: 30,
            rpe: 10,
          },
          sources: Object.fromEntries(
            [
              "loadKg",
              "addedLoadKg",
              "assistedLoadKg",
              "reps",
              "durationSeconds",
              "distanceM",
              "speedKmh",
              "inclinePct",
              "rir",
              "rpe",
            ].map((field) => [field, "progression"]),
          ),
        })),
      }),
    };
  });
  const startContext = sessionStartContextSchema.parse({
    version: 1,
    cycleId,
    workoutDayId,
    planRevision: 2147483647,
    plannedFor: "2026-09-13",
    name: "界".repeat(200),
    groups,
    acceptedSlotIds: exerciseLogs.map((log) => log.plannedExerciseId),
    baseSlots: exerciseLogs.map((log, index) => ({
      id: log.plannedExerciseId,
      exerciseId: log.exerciseId,
      exerciseLogId: log.id,
      name: "界".repeat(200),
      modality: "strength",
      position: log.position,
      groupId: groups[index]!.id,
      groupPosition: 0,
      sets: 20,
      plannedSets: {
        version: 1,
        items: Array.from({ length: 20 }, (_, i) => ({
          setNumber: i + 1,
          role: i === 0 ? "warmup" : "working",
          reps: 10000,
          durationSeconds: null,
          tempo: "9999",
        })),
      },
      repMin: 10000,
      repMax: 10000,
      targetLoadKg: "9999.99",
      targetRir: 30,
      targetRpe: "10",
      targetDurationSeconds: 86400,
      targetDistanceM: "999999.99",
      targetAssistedLoadKg: "9999.99",
      restSeconds: 3600,
      progressionStrategy: "manual",
      note: notes,
      workingSets: Array.from({ length: 19 }, (_, i) => ({
        setNumber: i + 2,
        sides: ["left", "right"],
      })),
    })),
  });
  return workoutOperationSchema.options[0].parse({
    operationId: uuidv7(),
    kind: "start_session",
    entityId: uuidv7(),
    payload: {
      cycleId,
      workoutDayId,
      planRevision: 2147483647,
      plannedFor: "2026-09-13",
      startedAt: "2026-09-13T15:00:00.000Z",
      timezone: "America/Chicago",
      notes,
      exerciseLogs,
      startContext,
    },
  });
}

/**
 * The same maximal start, as an accepted shorter workout.
 *
 * Derived from the ordinary one rather than written out again, so the two can
 * only differ in the things a time budget actually changes: one whole circuit
 * is deferred, its slot keeps its frozen description but names no log, and the
 * context gains an intent carrying a proof at the full wire bound. Everything
 * else is still the largest payload the schemas admit.
 */
export function maximumTimeBudgetWorkoutStart(textCharacter = "界") {
  const operation = maximumWorkoutStart(textCharacter);
  const context = operation.payload.startContext;
  if (!context) throw new Error("fixture produced no frozen context");

  const deferred = context.baseSlots.at(-1)!;
  const deferredGroupId = deferred.groupId!;
  const retainedUnitIds = context.baseSlots
    .slice(0, -1)
    .map((slot) => slot.groupId!)
    .filter((groupId) => groupId !== deferredGroupId);

  return workoutOperationSchema.options[0].parse({
    ...operation,
    operationId: uuidv7(),
    entityId: uuidv7(),
    payload: {
      ...operation.payload,
      exerciseLogs: operation.payload.exerciseLogs.filter(
        (log) => log.plannedExerciseId !== deferred.id,
      ),
      startContext: {
        ...context,
        version: 2,
        acceptedSlotIds: context.acceptedSlotIds.filter((id) => id !== deferred.id),
        baseSlots: context.baseSlots.map((slot) =>
          slot.id === deferred.id ? { ...slot, exerciseLogId: null } : slot,
        ),
        timeBudget: {
          budgetMinutes: 240,
          selectorVersion: 1,
          protectionPolicyVersion: 1,
          durationEstimatorVersion: 1,
          // The longest string the wire admits, shaped like a real token so the
          // size this exercises is the size a rotation could actually produce.
          proof: `${"A".repeat(MAX_PREPARATION_TOKEN_LENGTH - 2)}.A`,
          baseEstimatedMinutes: 2147483647,
          acceptedEstimatedMinutes: 2147483646,
          retainedUnitIds,
          deferredUnitIds: [deferredGroupId],
        },
      },
    },
  });
}
