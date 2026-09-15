import { describe, expect, it } from "vitest";
import { maximumWorkoutStart } from "../fixtures/maximum-workout-start";
import {
  exerciseTargetSnapshotSchema,
  readExerciseTargetSnapshot,
} from "@/domain/workouts/exercise-target-snapshot";
import { sessionStartContextSchema } from "@/domain/workouts/session-start-context";
import { workoutOperationSchema } from "@/lib/workouts/operations";

describe("frozen workout evidence boundaries", () => {
  it("rejects malformed versions, duplicate identities, oversized evidence and false provenance", () => {
    const snapshot = maximumWorkoutStart().payload.exerciseLogs[0]!.targetSnapshot!;
    expect(exerciseTargetSnapshotSchema.safeParse(snapshot).success).toBe(true);
    expect(readExerciseTargetSnapshot({ ...snapshot, version: 2 })).toBeNull();
    expect(
      readExerciseTargetSnapshot({
        ...snapshot,
        sets: [snapshot.sets[0], snapshot.sets[0]],
      }),
    ).toBeNull();
    expect(
      readExerciseTargetSnapshot({ ...snapshot, reason: "x".repeat(2001) }),
    ).toBeNull();
    const bad = structuredClone(snapshot);
    bad.sets[0]!.values.reps = null;
    bad.sets[0]!.sources.reps = "plan";
    expect(readExerciseTargetSnapshot(bad)).toBeNull();
  });
  it("rejects duplicate accepted/base slots and logical sides", () => {
    const context = maximumWorkoutStart().payload.startContext!;
    expect(sessionStartContextSchema.safeParse(context).success).toBe(true);
    expect(
      sessionStartContextSchema.safeParse({
        ...context,
        acceptedSlotIds: [context.acceptedSlotIds[0], context.acceptedSlotIds[0]],
      }).success,
    ).toBe(false);
    const bad = structuredClone(context);
    bad.baseSlots[0]!.workingSets[0]!.sides = ["left", "left"];
    expect(sessionStartContextSchema.safeParse(bad).success).toBe(false);
  });
  it("preserves absent metadata on legacy wire payloads rather than injecting nulls", () => {
    const operation = maximumWorkoutStart();
    delete operation.payload.startContext;
    for (const log of operation.payload.exerciseLogs) delete log.targetSnapshot;
    const parsed = workoutOperationSchema.parse(operation);
    expect(parsed.payload).not.toHaveProperty("startContext");
    if (parsed.kind === "start_session")
      expect(parsed.payload.exerciseLogs[0]).not.toHaveProperty("targetSnapshot");
  });
});

it("requires target evidence for every accepted context slot before local acceptance", () => {
  const operation = maximumWorkoutStart();
  delete operation.payload.exerciseLogs[0]!.targetSnapshot;
  expect(workoutOperationSchema.safeParse(operation).success).toBe(false);
});

it("bounds frozen display evidence and rejects nonnumeric previous measurements", async () => {
  const { frozenPreviousPerformanceSchema, frozenPrescriptionSchema } =
    await import("@/domain/workouts/exercise-target-snapshot");
  const previous = {
    exerciseId: "018f9c3a-0000-7000-8000-000000000001",
    sessionId: "018f9c3a-0000-7000-8000-000000000002",
    performedAt: "2026-08-25T18:00:00Z",
    sets: [
      {
        setNumber: 1,
        side: "both",
        isWarmup: false,
        loadKg: "60.00",
        addedLoadKg: null,
        assistedLoadKg: null,
        bodyweightKg: null,
        reps: 5,
        durationSeconds: null,
        distanceM: null,
        speedKmh: null,
        inclinePct: null,
        rir: 2,
        rpe: null,
        effortScale: "rir",
        entryUnit: "kg",
      },
    ],
  };
  expect(frozenPreviousPerformanceSchema.safeParse(previous).success).toBe(true);
  expect(
    frozenPreviousPerformanceSchema.safeParse({
      ...previous,
      sets: [{ ...previous.sets[0], loadKg: "not a load" }],
    }).success,
  ).toBe(false);
  expect(
    frozenPreviousPerformanceSchema.safeParse({
      ...previous,
      sets: Array(607).fill(previous.sets[0]),
    }).success,
  ).toBe(false);
  expect(
    frozenPrescriptionSchema.safeParse({
      policy: "linear",
      kind: "up",
      unit: "kg",
      weight: 65,
      reps: 5,
      sets: 3,
      seconds: null,
      why: Array(18).fill("argument"),
    }).success,
  ).toBe(false);
});
