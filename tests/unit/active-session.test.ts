import { describe, expect, it } from "vitest";

import { resolveActiveSession } from "@/lib/workouts/active-session";
import { materializeSession } from "@/lib/workouts/materialize-session";
import { newOperationId } from "@/lib/offline/uuid";
import type { PendingOp } from "@/lib/offline/db";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";

/**
 * Reading the queue and the snapshot together (OFFLINE_SYNC.md §2).
 *
 * The rule these cover is the one whose breach loses a workout: the snapshot is
 * server truth, and a server that has not yet seen `start_session` correctly
 * reports no active session. If that answer were allowed to stand alone, a
 * refresh arriving mid-drain would erase the session the user is training.
 */

const PLAN: NonNullable<WorkoutSnapshotPayload["todayPlan"]> = {
  cycleId: newOperationId(),
  cycleStartsOn: "2026-08-24",
  date: "2026-08-29",
  dayOffset: 5,
  workoutDayId: newOperationId(),
  name: "Lower A",
  isRest: false,
  estimatedMinutes: 55,
  notes: null,
  groups: [],
  plannedExercises: [
    {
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
    },
  ],
};

function emptySnapshot(): WorkoutSnapshotPayload {
  return {
    activeSession: null,
    todayPlan: PLAN,
    exerciseNames: [],
    preferences: { unitSystem: "imperial", effortScale: "rir" },
  };
}

function startOp(seq: number): PendingOp {
  const session = materializeSession(PLAN, {
    now: new Date("2026-08-29T15:00:00.000Z"),
    timezone: "America/Chicago",
  });

  return op(seq, "start_session", session.sessionId, session.payload);
}

function op(
  seq: number,
  kind: PendingOp["kind"],
  entityId: string,
  payload: unknown = {},
): PendingOp {
  return {
    seq,
    opId: newOperationId(),
    kind,
    queueGroup: `session:${entityId}`,
    entityId,
    payload,
    createdAt: seq,
    status: "pending",
    attempts: 0,
    lastError: null,
    lastAttemptAt: null,
  } as PendingOp;
}

describe("resolveActiveSession", () => {
  it("finds no session when neither the server nor the queue has one", () => {
    expect(resolveActiveSession(emptySnapshot(), [])).toBeNull();
  });

  it("projects a queued start the server has not seen yet", () => {
    const queued = startOp(1);

    const session = resolveActiveSession(emptySnapshot(), [queued]);

    expect(session?.id).toBe(queued.entityId);
    expect(session?.exerciseLogs).toHaveLength(1);
    expect(session?.exerciseLogs[0]?.setLogs).toHaveLength(3);
  });

  it("prefers the server's copy once the start has drained", () => {
    // The server's copy carries whatever later operations applied before they
    // too left the queue; the projection can only describe the start.
    const server = {
      id: newOperationId(),
      cycleId: null,
      workoutDayId: null,
      startedAt: "2026-08-29T15:00:00.000Z",
      timezone: "America/Chicago",
      energy: null,
      soreness: null,
      notes: null,
      exerciseLogs: [],
    };

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [startOp(1)],
    );

    expect(session?.id).toBe(server.id);
  });

  it("treats a queued finish as ending the session it names", () => {
    const queued = startOp(1);

    const session = resolveActiveSession(emptySnapshot(), [
      queued,
      op(2, "finish_session", queued.entityId),
    ]);

    expect(session).toBeNull();
  });

  it("treats a queued abandon the same way", () => {
    const queued = startOp(1);

    const session = resolveActiveSession(emptySnapshot(), [
      queued,
      op(2, "abandon_session", queued.entityId),
    ]);

    expect(session).toBeNull();
  });

  it("ignores a finish that names some other session", () => {
    const queued = startOp(1);

    const session = resolveActiveSession(emptySnapshot(), [
      queued,
      op(2, "finish_session", newOperationId()),
    ]);

    expect(session?.id).toBe(queued.entityId);
  });

  it("takes the newest start when two are queued", () => {
    // Started, abandoned and started again with no network in between: the
    // second is the one being trained.
    const first = startOp(1);
    const second = startOp(3);

    const session = resolveActiveSession(emptySnapshot(), [
      first,
      op(2, "abandon_session", first.entityId),
      second,
    ]);

    expect(session?.id).toBe(second.entityId);
  });

  it("ignores operations that are not about starting or ending a session", () => {
    const queued = startOp(1);

    const session = resolveActiveSession(emptySnapshot(), [
      queued,
      op(2, "checkin", newOperationId()),
    ]);

    expect(session?.id).toBe(queued.entityId);
  });
});
