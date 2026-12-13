import { describe, expect, it } from "vitest";

import {
  hasBodyweightForDate,
  resolveActiveSession,
  resolveCompletionToday,
  resolveKnownBodyweightKg,
  unsyncedEndedSessionIds,
} from "@/lib/workouts/active-session";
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
  progress: { sessionsDone: 0, streakWeeks: 0 },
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
      prescription: null,
    },
  ],
};

function emptySnapshot(): WorkoutSnapshotPayload {
  return {
    activeSession: null,
    todayPlan: PLAN,
    exerciseNames: [],
    preferences: {
      unitSystem: "imperial",
      effortScale: "rir",
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
    },
  };
}

function startOp(seq: number): PendingOp {
  const session = materializeSession(PLAN, {
    now: new Date("2026-08-29T15:00:00.000Z"),
    timezone: "America/Chicago",
  });

  return op(seq, "start_session", session.sessionId, session.payload);
}

describe("known bodyweight resolution", () => {
  it("uses the cached latest measurement when no measured check-in is queued", () => {
    const snapshot = emptySnapshot();
    snapshot.preferences.bodyweightKg = "82.50";
    expect(resolveKnownBodyweightKg(snapshot, [])).toBe(82.5);
  });

  it("uses the newest measured queued check-in by seq over the cache", () => {
    const snapshot = emptySnapshot();
    snapshot.preferences.bodyweightKg = "80.00";

    expect(
      resolveKnownBodyweightKg(snapshot, [
        op(9, "checkin", newOperationId(), { date: "2026-09-02" }),
        op(4, "checkin", newOperationId(), {
          date: "2026-09-01",
          bodyweightKg: 81,
        }),
        op(10, "checkin", newOperationId(), {
          date: "2026-08-31",
          bodyweightKg: 82,
        }),
      ]),
    ).toBe(82);
  });
});

describe("hasBodyweightForDate", () => {
  it("is false with nothing measured on the day", () => {
    const snapshot = emptySnapshot();
    snapshot.preferences.bodyweightKg = "82.50";
    snapshot.preferences.bodyweightRecordedOn = "2026-09-01";

    expect(hasBodyweightForDate(snapshot, [], "2026-09-02")).toBe(false);
    expect(hasBodyweightForDate(null, [], "2026-09-02")).toBe(false);
  });

  it("is true when the cached latest measurement was taken that day", () => {
    const snapshot = emptySnapshot();
    snapshot.preferences.bodyweightKg = "82.50";
    snapshot.preferences.bodyweightRecordedOn = "2026-09-02";

    expect(hasBodyweightForDate(snapshot, [], "2026-09-02")).toBe(true);
  });

  it("counts a queued check-in for the day only when it carried a weight", () => {
    const snapshot = emptySnapshot();

    expect(
      hasBodyweightForDate(
        snapshot,
        [op(1, "checkin", newOperationId(), { date: "2026-09-02", energy: 3 })],
        "2026-09-02",
      ),
    ).toBe(false);
    expect(
      hasBodyweightForDate(
        snapshot,
        [op(1, "checkin", newOperationId(), { date: "2026-09-02", bodyweightKg: 81 })],
        "2026-09-02",
      ),
    ).toBe(true);
    expect(
      hasBodyweightForDate(
        snapshot,
        [op(1, "checkin", newOperationId(), { date: "2026-09-01", bodyweightKg: 81 })],
        "2026-09-02",
      ),
    ).toBe(false);
  });
});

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

/**
 * A session the server already knows about, with one exercise and two sets.
 *
 * Deliberately carrying real set rows rather than an empty list: the cases
 * below are about what happens to those rows when the queue holds operations
 * the server has not applied yet.
 */
function serverSession(): NonNullable<WorkoutSnapshotPayload["activeSession"]> {
  const exerciseLogId = newOperationId();

  return {
    id: newOperationId(),
    cycleId: null,
    workoutDayId: null,
    startedAt: "2026-08-29T15:00:00.000Z",
    timezone: "America/Chicago",
    energy: null,
    soreness: null,
    notes: null,
    exerciseLogs: [
      {
        id: exerciseLogId,
        plannedExerciseId: null,
        exerciseId: newOperationId(),
        position: 0,
        substituted: false,
        substitutionReason: null,
        painFlag: false,
        notes: null,
        setLogs: [1, 2].map((setNumber) => ({
          id: newOperationId(),
          exerciseLogId,
          setNumber,
          isWarmup: false,
          completed: false,
          side: "both" as const,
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
        })),
      },
    ],
  };
}

const COMPLETED_AT = "2026-08-29T15:20:00.000Z";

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
    const server = serverSession();

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [startOp(1)],
    );

    expect(session?.id).toBe(server.id);
  });

  /**
   * The server says a workout is active; the queue says it is over.
   *
   * The earlier version of this function returned the snapshot's session
   * before it ever read the queue, so a workout finished with no network went
   * on rendering as if it were still under way.
   */
  it("treats a queued end as ending the server's session too", () => {
    const server = serverSession();

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [op(1, "abandon_session", server.id)],
    );

    expect(session).toBeNull();
  });

  it("falls through to a workout begun after the server's was ended", () => {
    const server = serverSession();
    const restarted = startOp(2);

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [op(1, "finish_session", server.id), restarted],
    );

    expect(session?.id).toBe(restarted.entityId);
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

/**
 * The set operations the server has not acknowledged, folded onto the session.
 *
 * This is what makes a refresh mid-workout survivable. Once `start_session` has
 * drained the snapshot carries the session, and every set completed since is in
 * the queue and nowhere else — so a resolver that stopped at server truth would
 * redraw completed sets as empty, and the user would tap them again and enqueue
 * an operation the ledger has no way to recognise as the same act.
 */
describe("projecting queued set operations", () => {
  function withServerSession(ops: PendingOp[]) {
    const server = serverSession();
    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      ops,
    );

    return { server, session, log: session?.exerciseLogs[0] };
  }

  it("shows a set completed while its operation is still queued", () => {
    const server = serverSession();
    const target = server.exerciseLogs[0]!.setLogs[0]!;

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [
        op(1, "complete_set", target.id, {
          completedAt: COMPLETED_AT,
          loadKg: 61.23,
          reps: 5,
          rir: 2,
          effortScale: "rir",
          entryUnit: "lb",
        }),
      ],
    );

    const set = session?.exerciseLogs[0]?.setLogs[0];
    expect(set?.completed).toBe(true);
    expect(set?.completedAt).toBe(COMPLETED_AT);
    expect(set?.reps).toBe(5);
    expect(set?.entryUnit).toBe("lb");
  });

  /**
   * Numerics are rendered at the column's own scale, so a row does not visibly
   * change the moment its operation drains and Postgres's text replaces this.
   */
  it("renders a projected numeric the way the column stores it", () => {
    const server = serverSession();
    const target = server.exerciseLogs[0]!.setLogs[0]!;

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [op(1, "complete_set", target.id, { completedAt: COMPLETED_AT, loadKg: 61.2 })],
    );

    expect(session?.exerciseLogs[0]?.setLogs[0]?.loadKg).toBe("61.20");
  });

  it("leaves the snapshot object it was handed untouched", () => {
    // React is holding that object; mutating it would change what the cache
    // believes the server said.
    const server = serverSession();
    const target = server.exerciseLogs[0]!.setLogs[0]!;

    resolveActiveSession({ ...emptySnapshot(), activeSession: server }, [
      op(1, "complete_set", target.id, { completedAt: COMPLETED_AT, reps: 5 }),
    ]);

    expect(server.exerciseLogs[0]?.setLogs[0]?.completed).toBe(false);
    expect(server.exerciseLogs[0]?.setLogs[0]?.reps).toBeNull();
  });

  it("takes a completed set back when an untick is queued behind it", () => {
    const server = serverSession();
    const target = server.exerciseLogs[0]!.setLogs[0]!;

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [
        op(1, "complete_set", target.id, { completedAt: COMPLETED_AT, reps: 5 }),
        op(2, "edit_set", target.id, { completed: false }),
      ],
    );

    const set = session?.exerciseLogs[0]?.setLogs[0];
    expect(set?.completed).toBe(false);
    expect(set?.completedAt).toBeNull();
    expect(set?.reps).toBe(5);
  });

  it("completes the set again when a later tick follows the untick", () => {
    const server = serverSession();
    const target = server.exerciseLogs[0]!.setLogs[0]!;

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [
        op(1, "complete_set", target.id, { completedAt: COMPLETED_AT, reps: 5 }),
        op(2, "edit_set", target.id, { completed: false }),
        op(3, "complete_set", target.id, { completedAt: COMPLETED_AT, reps: 6 }),
      ],
    );

    const set = session?.exerciseLogs[0]?.setLogs[0];
    expect(set?.completed).toBe(true);
    expect(set?.reps).toBe(6);
  });

  it("applies an edit without un-completing a set that only had its numbers changed", () => {
    const server = serverSession();
    const target = server.exerciseLogs[0]!.setLogs[0]!;

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [
        op(1, "complete_set", target.id, { completedAt: COMPLETED_AT, reps: 5 }),
        op(2, "edit_set", target.id, { reps: 6 }),
      ],
    );

    const set = session?.exerciseLogs[0]?.setLogs[0];
    expect(set?.reps).toBe(6);
    expect(set?.completed).toBe(true);
  });

  it("clears a stored load when a queued edit says null for it", () => {
    const server = serverSession();
    const target = server.exerciseLogs[0]!.setLogs[0]!;

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [
        op(1, "complete_set", target.id, {
          completedAt: COMPLETED_AT,
          loadKg: 60,
          entryUnit: "kg",
          reps: 8,
        }),
        op(2, "edit_set", target.id, { loadKg: null }),
      ],
    );

    const set = session?.exerciseLogs[0]?.setLogs[0];
    expect(set?.loadKg).toBeNull();
    // The unit described the load, and goes with it.
    expect(set?.entryUnit).toBeNull();
    // Absent keeps: the reps the edit did not mention stand.
    expect(set?.reps).toBe(8);
    expect(set?.completed).toBe(true);
  });

  it("keeps the unit when a queued edit leaves the load alone", () => {
    const server = serverSession();
    const target = server.exerciseLogs[0]!.setLogs[0]!;

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [
        op(1, "complete_set", target.id, {
          completedAt: COMPLETED_AT,
          loadKg: 60,
          entryUnit: "lb",
          reps: 8,
        }),
        op(2, "edit_set", target.id, { reps: null }),
      ],
    );

    expect(session?.exerciseLogs[0]?.setLogs[0]?.entryUnit).toBe("lb");
  });

  it("clears stored reps when a re-tick says null for them", () => {
    const server = serverSession();
    const target = server.exerciseLogs[0]!.setLogs[0]!;

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [
        op(1, "complete_set", target.id, {
          completedAt: COMPLETED_AT,
          loadKg: 60,
          reps: 8,
        }),
        op(2, "edit_set", target.id, { completed: false }),
        op(3, "complete_set", target.id, {
          completedAt: COMPLETED_AT,
          loadKg: 60,
          reps: null,
        }),
      ],
    );

    const set = session?.exerciseLogs[0]?.setLogs[0];
    expect(set?.reps).toBeNull();
    expect(set?.loadKg).toBe("60.00");
    expect(set?.completed).toBe(true);
  });

  it("keeps a stored value an older queued edit leaves out", () => {
    const server = serverSession();
    const target = server.exerciseLogs[0]!.setLogs[0]!;

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [
        op(1, "complete_set", target.id, {
          completedAt: COMPLETED_AT,
          loadKg: 60,
          reps: 8,
        }),
        op(2, "edit_set", target.id, { reps: 9 }),
      ],
    );

    const set = session?.exerciseLogs[0]?.setLogs[0];
    expect(set?.loadKg).toBe("60.00");
    expect(set?.reps).toBe(9);
  });

  it("adds a set the plan did not contain", () => {
    const server = serverSession();
    const logId = server.exerciseLogs[0]!.id;
    const addedId = newOperationId();

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [op(1, "add_set", addedId, { exerciseLogId: logId, setNumber: 3, reps: 8 })],
    );

    const sets = session?.exerciseLogs[0]?.setLogs ?? [];
    expect(sets).toHaveLength(3);
    expect(sets[2]?.id).toBe(addedId);
    expect(sets[2]?.reps).toBe(8);
    expect(sets[2]?.completed).toBe(false);
  });

  it("projects a complete unilateral pair from either remaining add operation", () => {
    const server = serverSession();
    const logId = server.exerciseLogs[0]!.id;
    const leftId = newOperationId();
    const rightId = newOperationId();

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [
        op(2, "add_set", rightId, {
          exerciseLogId: logId,
          setNumber: 3,
          side: "right",
          siblingSetLogId: leftId,
        }),
      ],
    );

    expect(
      session?.exerciseLogs[0]?.setLogs
        .filter((set) => set.setNumber === 3)
        .map((set) => [set.id, set.side]),
    ).toEqual([
      [rightId, "right"],
      [leftId, "left"],
    ]);
  });

  it("fills a missing sibling when the queued add row is already in the snapshot", () => {
    const server = serverSession();
    const log = server.exerciseLogs[0]!;
    const existing = log.setLogs[0]!;
    existing.setNumber = 3;
    existing.side = "left";
    const siblingId = newOperationId();

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [
        op(2, "add_set", existing.id, {
          exerciseLogId: log.id,
          setNumber: 3,
          side: "left",
          siblingSetLogId: siblingId,
        }),
      ],
    );

    expect(session?.exerciseLogs[0]?.setLogs).toContainEqual(
      expect.objectContaining({ id: siblingId, side: "right", setNumber: 3 }),
    );
  });

  it("keeps added sets in set-number order", () => {
    const server = serverSession();
    const logId = server.exerciseLogs[0]!.id;

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [
        op(1, "add_set", newOperationId(), { exerciseLogId: logId, setNumber: 4 }),
        op(2, "add_set", newOperationId(), { exerciseLogId: logId, setNumber: 3 }),
      ],
    );

    expect(session?.exerciseLogs[0]?.setLogs.map((set) => set.setNumber)).toEqual([
      1, 2, 3, 4,
    ]);
  });

  it("removes a set the server still has", () => {
    const server = serverSession();
    const target = server.exerciseLogs[0]!.setLogs[1]!;

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [op(1, "remove_set", target.id)],
    );

    const sets = session?.exerciseLogs[0]?.setLogs ?? [];
    expect(sets).toHaveLength(1);
    expect(sets.some((set) => set.id === target.id)).toBe(false);
  });

  it("brings a removed set back, completed, when an add with its id is queued behind the removal", () => {
    const server = serverSession();
    const target = server.exerciseLogs[0]!.setLogs[1]!;
    const logId = server.exerciseLogs[0]!.id;

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [
        op(1, "remove_set", target.id),
        op(2, "add_set", target.id, {
          exerciseLogId: logId,
          setNumber: 2,
          reps: 8,
          completed: true,
          completedAt: COMPLETED_AT,
        }),
      ],
    );

    const sets = session?.exerciseLogs[0]?.setLogs ?? [];
    expect(sets.map((set) => set.id)).toContain(target.id);
    const restored = sets.find((set) => set.id === target.id);
    expect(restored?.completed).toBe(true);
    expect(restored?.reps).toBe(8);
    expect(sets).toHaveLength(2);
  });

  it("ignores an add whose id the session still holds", () => {
    const server = serverSession();
    const target = server.exerciseLogs[0]!.setLogs[0]!;

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [
        op(1, "add_set", target.id, {
          exerciseLogId: server.exerciseLogs[0]!.id,
          setNumber: 1,
          reps: 99,
        }),
      ],
    );

    const sets = session?.exerciseLogs[0]?.setLogs ?? [];
    expect(sets).toHaveLength(2);
    expect(sets[0]?.reps).toBeNull();
  });

  it("gives each side of a restored unilateral pair its own numbers", () => {
    const server = serverSession();
    const logId = server.exerciseLogs[0]!.id;
    const leftId = newOperationId();
    const rightId = newOperationId();

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [
        op(1, "add_set", leftId, {
          exerciseLogId: logId,
          setNumber: 3,
          side: "left",
          siblingSetLogId: rightId,
          reps: 8,
        }),
        op(2, "add_set", rightId, {
          exerciseLogId: logId,
          setNumber: 3,
          side: "right",
          siblingSetLogId: leftId,
          reps: 6,
        }),
      ],
    );

    const sets = session?.exerciseLogs[0]?.setLogs ?? [];
    expect(sets.find((set) => set.id === leftId)?.reps).toBe(8);
    expect(sets.find((set) => set.id === rightId)?.reps).toBe(6);
    expect(sets.find((set) => set.id === rightId)?.side).toBe("right");
    expect(sets).toHaveLength(4);
  });

  it("projects removal of a whole unilateral pair from either remaining operation", () => {
    const server = serverSession();
    const [left, right] = server.exerciseLogs[0]!.setLogs;
    left!.setNumber = 1;
    left!.side = "left";
    right!.setNumber = 1;
    right!.side = "right";

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [op(2, "remove_set", right!.id, { siblingSetLogId: left!.id })],
    );

    expect(session?.exerciseLogs[0]?.setLogs).toEqual([]);
  });

  it("applies operations in seq order, not array order", () => {
    const server = serverSession();
    const target = server.exerciseLogs[0]!.setLogs[0]!;

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [
        op(2, "edit_set", target.id, { reps: 6 }),
        op(1, "complete_set", target.id, { completedAt: COMPLETED_AT, reps: 5 }),
      ],
    );

    expect(session?.exerciseLogs[0]?.setLogs[0]?.reps).toBe(6);
  });

  it("folds set operations onto a session that is itself only queued", () => {
    // Started and logged in airplane mode: neither operation has been sent, and
    // the set rows exist only because the start's payload minted them.
    const queued = startOp(1);
    const started = resolveActiveSession(emptySnapshot(), [queued]);
    const target = started!.exerciseLogs[0]!.setLogs[0]!;

    const session = resolveActiveSession(emptySnapshot(), [
      queued,
      op(2, "complete_set", target.id, { completedAt: COMPLETED_AT, reps: 5 }),
    ]);

    expect(session?.exerciseLogs[0]?.setLogs[0]?.completed).toBe(true);
  });

  /**
   * Idempotence, which is not defensiveness here but a real case: §6's reclaim
   * re-sends an operation whose response was lost, so after a snapshot refresh
   * the base already carries its effect and the queue still holds it. Every
   * payload is an absolute value, so re-applying one has to change nothing.
   */
  it("is unchanged by an operation the snapshot already reflects", () => {
    const server = serverSession();
    const target = server.exerciseLogs[0]!.setLogs[0]!;
    target.completed = true;
    target.completedAt = COMPLETED_AT;
    target.reps = 5;

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [op(1, "complete_set", target.id, { completedAt: COMPLETED_AT, reps: 5 })],
    );

    expect(session?.exerciseLogs[0]?.setLogs[0]?.reps).toBe(5);
  });

  it("does not add a set twice when its operation is re-delivered", () => {
    const server = serverSession();
    const logId = server.exerciseLogs[0]!.id;
    const addedId = newOperationId();
    const payload = { exerciseLogId: logId, setNumber: 3 };

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [op(1, "add_set", addedId, payload), op(2, "add_set", addedId, payload)],
    );

    expect(session?.exerciseLogs[0]?.setLogs).toHaveLength(3);
  });

  it("skips an operation whose set is not in this session", () => {
    const { log } = withServerSession([
      op(1, "complete_set", newOperationId(), { completedAt: COMPLETED_AT }),
      op(2, "remove_set", newOperationId()),
      op(3, "add_set", newOperationId(), {
        exerciseLogId: newOperationId(),
        setNumber: 1,
      }),
    ]);

    expect(log?.setLogs).toHaveLength(2);
    expect(log?.setLogs.every((set) => !set.completed)).toBe(true);
  });

  /**
   * The one window this cannot close, pinned so it cannot change silently.
   *
   * The engine refreshes the snapshot only after a whole drain finishes with no
   * halted group, and operations leave the queue one at a time as each is
   * accepted. Accept one, lose the network before the next, and the accepted
   * one is gone from the queue while the snapshot still predates it. That set
   * reads uncompleted until a clean drain — display staleness, not lost work:
   * the server has it, and completing it again is an update to the same values.
   */
  it("shows a set uncompleted when its operation drained but the snapshot has not refreshed", () => {
    const server = serverSession();
    const drained = server.exerciseLogs[0]!.setLogs[0]!;
    const stillQueued = server.exerciseLogs[0]!.setLogs[1]!;

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [op(2, "complete_set", stillQueued.id, { completedAt: COMPLETED_AT })],
    );

    expect(session?.exerciseLogs[0]?.setLogs[0]?.id).toBe(drained.id);
    expect(session?.exerciseLogs[0]?.setLogs[0]?.completed).toBe(false);
    expect(session?.exerciseLogs[0]?.setLogs[1]?.completed).toBe(true);
  });
});

/**
 * Pain, projected onto the exercise it was flagged on.
 *
 * PRODUCT_SPEC §17 makes the flag a value progression reads, which is why it
 * cannot live in component state: a user who taps it and sees nothing change
 * has no way to tell whether the thing that matters was recorded.
 */
describe("projecting a queued pain flag", () => {
  it("shows the flag while its operation is still queued", () => {
    const server = serverSession();
    const logId = server.exerciseLogs[0]!.id;

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [op(1, "flag_pain", logId, { painFlag: true })],
    );

    expect(session?.exerciseLogs[0]?.painFlag).toBe(true);
  });

  /**
   * Ordering, not idempotence. Two flags on one exercise are the same field
   * written twice, so the later `seq` has to win — a projection that took the
   * queue in the order it was handed would leave a re-flagged exercise cleared.
   *
   * The operations are deliberately passed newest-first and the expected answer
   * is deliberately NOT the base value: an assertion that agreed with the
   * unprojected session would pass just as well against a projection that
   * ignored `flag_pain` altogether, which is the trap the first draft of this
   * test fell into.
   */
  it("lets the later operation win over the one handed to it first", () => {
    const server = serverSession();
    const logId = server.exerciseLogs[0]!.id;

    expect(server.exerciseLogs[0]?.painFlag).toBe(false);

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [
        op(2, "flag_pain", logId, { painFlag: true }),
        op(1, "flag_pain", logId, { painFlag: false }),
      ],
    );

    expect(session?.exerciseLogs[0]?.painFlag).toBe(true);
  });

  /**
   * The server's own behaviour, pinned.
   *
   * `flagPain` spreads `...(payload.note === undefined ? {} : {...})`, so an
   * absent note leaves `exercise_logs.notes` alone. A projection written as
   * `payload.note ?? null` would clear a note the server keeps, and nothing
   * would notice until a drain replaced this answer with the server's.
   */
  it("leaves an existing note alone when the payload names none", () => {
    const server = serverSession();
    server.exerciseLogs[0]!.notes = "Felt fine last week";

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [op(1, "flag_pain", server.exerciseLogs[0]!.id, { painFlag: true })],
    );

    expect(session?.exerciseLogs[0]?.notes).toBe("Felt fine last week");
    expect(session?.exerciseLogs[0]?.painFlag).toBe(true);
  });

  it("records the note when the payload carries one", () => {
    const server = serverSession();

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [
        op(1, "flag_pain", server.exerciseLogs[0]!.id, {
          painFlag: true,
          note: "Left shoulder pinch",
        }),
      ],
    );

    expect(session?.exerciseLogs[0]?.notes).toBe("Left shoulder pinch");
  });

  it("skips an operation whose exercise log is not in this session", () => {
    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: serverSession() },
      [op(1, "flag_pain", newOperationId(), { painFlag: true })],
    );

    expect(session?.exerciseLogs[0]?.painFlag).toBe(false);
  });

  /** The snapshot React is holding is never mutated underneath it. */
  it("does not write the flag onto the snapshot it was given", () => {
    const server = serverSession();

    resolveActiveSession({ ...emptySnapshot(), activeSession: server }, [
      op(1, "flag_pain", server.exerciseLogs[0]!.id, { painFlag: true }),
    ]);

    expect(server.exerciseLogs[0]?.painFlag).toBe(false);
  });
});

/**
 * Who owns the end state, pinned.
 *
 * The end of a workout is decided by `resolveBaseSession` reading the queue, and
 * NOT by an applier in `projectPendingOps` — the projection never runs for an
 * ended session, so an applier for `finish_session` would be unreachable. These
 * are the cases that would start failing if someone moved that ownership down a
 * level, which is the reading the absent applier invites.
 */
describe("a workout that has been ended on this device", () => {
  it("stays ended even with set operations queued behind the end", () => {
    // The realistic shape after a badly ordered write, and the one a projection
    // that owned the end state would get wrong: the end is not the last thing in
    // the queue, so a fold that applied kinds in `seq` order would see a live
    // session again by the time it finished.
    const server = serverSession();
    const setId = server.exerciseLogs[0]!.setLogs[0]!.id;

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [
        op(1, "finish_session", server.id, { completedAt: "2026-08-29T16:00:00.000Z" }),
        op(2, "complete_set", setId, {
          completedAt: "2026-08-29T16:01:00.000Z",
          reps: 5,
        }),
      ],
    );

    expect(session).toBeNull();
  });

  it("stays ended when a finish has been parked as failed", () => {
    /*
     * `projectPendingOps` deliberately ignores `status` so a failed operation
     * keeps its effect on screen, and the same reasoning has to hold here: a
     * finish the server refused is still the newest thing the user did, and
     * reopening the workout under them would invite a second end operation for a
     * session the recovery surface is already trying to resolve.
     */
    const server = serverSession();

    const session = resolveActiveSession(
      { ...emptySnapshot(), activeSession: server },
      [{ ...op(1, "finish_session", server.id), status: "failed" }],
    );

    expect(session).toBeNull();
  });
});

describe("unsyncedEndedSessionIds", () => {
  it("finds nothing in a queue holding no end operation", () => {
    const queued = startOp(1);

    expect(
      unsyncedEndedSessionIds([queued, op(2, "complete_set", newOperationId())]),
    ).toEqual([]);
  });

  it("names the session a queued finish ends", () => {
    const queued = startOp(1);

    expect(
      unsyncedEndedSessionIds([queued, op(2, "finish_session", queued.entityId)]),
    ).toEqual([queued.entityId]);
  });

  it("counts a finish and an abandon of the same session once", () => {
    // One workout the server has not heard about, not two: a finish that parked
    // as failed followed by an abandon to get out of it is the ordinary way this
    // pair arises, and history must not report two lost workouts.
    const queued = startOp(1);

    expect(
      unsyncedEndedSessionIds([
        queued,
        op(2, "finish_session", queued.entityId),
        op(3, "abandon_session", queued.entityId),
      ]),
    ).toEqual([queued.entityId]);
  });

  it("names two sessions separately when two were ended", () => {
    const first = startOp(1);
    const second = startOp(3);

    const ids = unsyncedEndedSessionIds([
      first,
      op(2, "abandon_session", first.entityId),
      second,
      op(4, "finish_session", second.entityId),
    ]);

    expect(ids).toHaveLength(2);
    expect(new Set(ids)).toEqual(new Set([first.entityId, second.entityId]));
  });
});

describe("resolveCompletionToday", () => {
  const SERVER_FINISH = {
    sessionId: newOperationId(),
    endedAt: "2026-08-29T14:00:00.000Z",
  };

  function snapshotWith(
    completedToday: { sessionId: string; endedAt: string } | null,
  ): WorkoutSnapshotPayload {
    return { ...emptySnapshot(), todayPlan: { ...PLAN, completedToday } };
  }

  it("is null with no plan, no finish and nothing queued", () => {
    expect(resolveCompletionToday(null, [])).toBeNull();
    expect(
      resolveCompletionToday({ ...emptySnapshot(), todayPlan: null }, []),
    ).toBeNull();
    expect(resolveCompletionToday(snapshotWith(null), [])).toBeNull();
  });

  it("takes the server's finish when nothing newer is queued", () => {
    expect(resolveCompletionToday(snapshotWith(SERVER_FINISH), [])).toEqual({
      ...SERVER_FINISH,
      queued: false,
    });
  });

  it("reads a finish queued for a workout begun on this phone, ahead of the server's", () => {
    const start = startOp(1);
    const finish = op(2, "finish_session", start.entityId, {
      completedAt: "2026-08-29T16:00:00.000Z",
    });

    expect(
      resolveCompletionToday(snapshotWith(SERVER_FINISH), [start, finish]),
    ).toEqual({
      sessionId: start.entityId,
      endedAt: "2026-08-29T16:00:00.000Z",
      queued: true,
    });
  });

  it("reads a finish queued for a workout the server already had, by its day", () => {
    const active = { ...serverSession(), workoutDayId: PLAN.workoutDayId };
    const finish = op(1, "finish_session", active.id, {
      completedAt: "2026-08-29T16:00:00.000Z",
    });

    const result = resolveCompletionToday(
      { ...snapshotWith(null), activeSession: active },
      [finish],
    );

    expect(result).toEqual({
      sessionId: active.id,
      endedAt: "2026-08-29T16:00:00.000Z",
      queued: true,
    });
  });

  it("takes the newest of two queued finishes", () => {
    const first = startOp(1);
    const second = startOp(3);
    const ops = [
      first,
      op(2, "finish_session", first.entityId, {
        completedAt: "2026-08-29T15:30:00.000Z",
      }),
      second,
      op(4, "finish_session", second.entityId, {
        completedAt: "2026-08-29T17:00:00.000Z",
      }),
    ];

    expect(resolveCompletionToday(snapshotWith(null), ops)?.sessionId).toBe(
      second.entityId,
    );
  });

  it("does not read a finish the server refused as saved, and falls back to its word", () => {
    const start = startOp(1);
    const parked = {
      ...op(2, "finish_session", start.entityId, {
        completedAt: "2026-08-29T16:00:00.000Z",
      }),
      status: "failed" as const,
      lastError: "That workout can't be finished.",
    } as PendingOp;

    expect(resolveCompletionToday(snapshotWith(null), [start, parked])).toBeNull();
    expect(
      resolveCompletionToday(snapshotWith(SERVER_FINISH), [start, parked]),
    ).toEqual({ ...SERVER_FINISH, queued: false });
  });

  it("still reads a finish that is only waiting to be retried as saved", () => {
    const start = startOp(1);
    const retrying = {
      ...op(2, "finish_session", start.entityId, {
        completedAt: "2026-08-29T16:00:00.000Z",
      }),
      status: "pending" as const,
      attempts: 3,
    } as PendingOp;

    expect(resolveCompletionToday(snapshotWith(null), [start, retrying])?.queued).toBe(
      true,
    );
  });

  it("does not count an abandon, a finish of another day, or a finish it cannot place", () => {
    const start = startOp(1);
    const otherDay = op(3, "start_session", newOperationId(), {
      ...(startOp(3).payload as object),
      workoutDayId: newOperationId(),
    });
    const ops = [
      start,
      op(2, "abandon_session", start.entityId, { completedAt: COMPLETED_AT }),
      otherDay,
      op(4, "finish_session", otherDay.entityId, { completedAt: COMPLETED_AT }),
      op(5, "finish_session", newOperationId(), { completedAt: COMPLETED_AT }),
    ];

    expect(resolveCompletionToday(snapshotWith(null), ops)).toBeNull();
  });
});
