import { describe, expect, it } from "vitest";
import { workoutSnapshotSchema } from "@/lib/workouts/snapshot";
import {
  workoutRecoveryRequestSchema,
  workoutRecoveryPreviewSchema,
  workoutRecoveryResultSchema,
} from "@/lib/workouts/recovery";
import {
  MAX_START_OPERATION_BYTES,
  serializedJsonBytes,
} from "@/lib/workouts/payload-limits";
import { timeBudgetOf } from "@/domain/workouts/session-start-context";
import { maximumTimeBudgetWorkoutStart } from "../fixtures/maximum-workout-start";

const operation = {
  operationId: "01936b3c-0000-7000-8000-000000000001",
  kind: "start_session",
  entityId: "01936b3c-0000-7000-8000-000000000002",
  payload: {
    cycleId: "01936b3c-0000-7000-8000-000000000003",
    workoutDayId: "01936b3c-0000-7000-8000-000000000004",
    startedAt: "2026-09-07T15:00:00.000Z",
    exerciseLogs: [],
  },
};

describe("workout recovery public contract", () => {
  it("retains the completed moved-workout marker while accepting older caches without it", () => {
    const plan = {
      cycleId: operation.payload.cycleId,
      workoutDayId: operation.payload.workoutDayId,
      planRevision: 3,
      cycleStartsOn: "2026-09-07",
      date: "2026-09-08",
      dayOffset: 1,
      name: "Moved strength",
      isRest: false,
      estimatedMinutes: null,
      notes: null,
      groups: [],
      plannedExercises: [],
    };
    const schema = workoutSnapshotSchema.shape.todayPlan.unwrap();
    expect(schema.parse(plan)).not.toHaveProperty("completedSessionId");
    expect(
      schema.parse({ ...plan, completedSessionId: operation.entityId })
        .completedSessionId,
    ).toBe(operation.entityId);
    expect(schema.safeParse({ ...plan, completedSessionId: "not-an-id" }).success).toBe(
      false,
    );
  });

  it("carries an accepted shorter workout into recovery with its intent intact", () => {
    const start = maximumTimeBudgetWorkoutStart();
    const parsed = workoutRecoveryRequestSchema.parse({
      action: "preview",
      operation: start,
    });
    // Recovery re-validates the original operation against a preserved plan; it
    // must not be a route by which the reason a workout was short gets dropped.
    expect(parsed.operation.payload.startContext).toEqual(start.payload.startContext);
    expect(
      timeBudgetOf(parsed.operation.payload.startContext)?.deferredUnitIds,
    ).toEqual(timeBudgetOf(start.payload.startContext)?.deferredUnitIds);
    expect(serializedJsonBytes(start)).toBeLessThanOrEqual(MAX_START_OPERATION_BYTES);
  });

  it("accepts original legacy starts without inventing provenance", () => {
    const parsed = workoutRecoveryRequestSchema.parse({ action: "preview", operation });
    expect(parsed).toEqual({ action: "preview", operation });
    expect(parsed.operation.payload).not.toHaveProperty("planRevision");
    expect(parsed.operation.payload).not.toHaveProperty("plannedFor");
  });

  it.each([undefined, null])(
    "requires both original planned IDs, not %s",
    (missing) => {
      for (const key of ["cycleId", "workoutDayId"]) {
        expect(
          workoutRecoveryRequestSchema.safeParse({
            action: "preview",
            operation: {
              ...operation,
              payload: { ...operation.payload, [key]: missing },
            },
          }).success,
        ).toBe(false);
      }
    },
  );

  it.each([
    { action: "preview", operation, token: "must-not-apply" },
    { action: "recover", operation },
    { action: "recover", operation, token: "" },
    { action: "recover", operation, token: "x".repeat(4097) },
    { action: "recover", operation, token: "signed", snapshot: {} },
    { action: "apply", operation, token: "signed" },
    {
      action: "preview",
      operation: {
        ...operation,
        kind: "finish_session",
        payload: { completedAt: "2026-09-07T16:00:00.000Z" },
      },
    },
  ])("rejects malformed approval request %#", (body) => {
    expect(workoutRecoveryRequestSchema.safeParse(body).success).toBe(false);
  });

  it("accepts bounded approval without changing original IDs or provenance", () => {
    const body = {
      action: "recover",
      operation: {
        ...operation,
        payload: { ...operation.payload, planRevision: 0, plannedFor: "2026-09-07" },
      },
      token: "x".repeat(4096),
    };
    expect(workoutRecoveryRequestSchema.parse(body)).toEqual(body);
  });

  it("rejects malformed candidates and non-start approval results", () => {
    expect(
      workoutRecoveryPreviewSchema.safeParse({
        candidates: [
          { revision: -1, plannedFor: "2026-09-07", dayName: null, token: "signed" },
        ],
      }).success,
    ).toBe(false);
    expect(
      workoutRecoveryResultSchema.safeParse({
        kind: "finish_session",
        entityId: operation.entityId,
        appliedAt: "2026-09-07T16:00:00.000Z",
        detail: {},
      }).success,
    ).toBe(false);
    expect(
      workoutRecoveryResultSchema.safeParse({
        kind: "start_session",
        entityId: operation.entityId,
      }).success,
    ).toBe(false);
  });
});
