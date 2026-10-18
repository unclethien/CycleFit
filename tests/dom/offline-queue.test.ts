import "fake-indexeddb/auto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createOfflineDb, type OfflineDb } from "@/lib/offline/db";
import {
  countPendingOps,
  discardOperation,
  discardQueueGroup,
  enqueueOperation,
  isUnconfirmedRepeat,
  keepAsSecondWorkout,
  listGroupOps,
  listQueueGroups,
  markFailed,
  markRetryable,
  markSending,
  reclaimStuckSends,
  removeOp,
  retryFailedOperations,
  STALE_SEND_MS,
  toOperation,
} from "@/lib/offline/queue";
import type { WorkoutOperation } from "@/lib/workouts/operations";
import { newOperationId } from "@/lib/offline/uuid";
import { startWorkout, sessionQueueGroup } from "@/features/workouts/start-workout";
import { createSyncEngine } from "@/lib/offline/sync-engine";
import { workoutSnapshotSchema } from "@/lib/workouts/snapshot";
import { maximumWorkoutStart } from "../fixtures/maximum-workout-start";

import {
  checkin,
  completeSet,
  editSet,
  overweightSet,
  startSession,
} from "../fixtures/offline-operations";

/**
 * The durable queue (docs/OFFLINE_SYNC.md §4, §11).
 *
 * The property this file exists for is §4's ordering: disk before network, with
 * nothing about the network able to affect whether the local write lands. That is
 * what makes a workout logged in a basement survive the phone being killed, and
 * it is the difference between an offline-capable app and an app with a spinner.
 */

let opened: OfflineDb[] = [];
let counter = 0;

function freshDb(): OfflineDb {
  const db = createOfflineDb(`offline-queue-test-${++counter}`);
  opened.push(db);
  return db;
}

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const db of opened) {
    db.close();
    await db.delete();
  }
  opened = [];
});

describe("enqueue", () => {
  it("preserves every target in a maximum-size workout across disk reopen and wire reparsing", async () => {
    const db = freshDb();
    const operation = maximumWorkoutStart();
    await enqueueOperation(db, { operation, queueGroup: operation.entityId });
    db.close();
    await db.open();
    const [saved] = await listGroupOps(db, operation.entityId);
    expect(saved).toBeDefined();
    expect(toOperation(saved!)).toEqual(operation);
  });

  it("keeps original start provenance through durable queue reload and a sync drain", async () => {
    const db = freshDb();
    const snapshot = workoutSnapshotSchema.parse({
      activeSession: null,
      todayPlan: {
        cycleId: newOperationId(),
        cycleStartsOn: "2026-08-24",
        date: "2026-08-29",
        planRevision: 4,
        dayOffset: 5,
        workoutDayId: newOperationId(),
        name: null,
        isRest: false,
        estimatedMinutes: null,
        notes: null,
        groups: [],
        plannedExercises: [],
      },
      exerciseNames: [],
      preferences: { unitSystem: "metric", effortScale: "rir" },
    });
    const sessionId = await startWorkout(db, snapshot.todayPlan!, {
      now: new Date("2026-08-30T18:00:00Z"),
      timezone: "UTC",
    });
    db.close();
    await db.open();
    const rows = await listGroupOps(db, sessionQueueGroup(sessionId));
    expect(toOperation(rows[0]!).payload).toMatchObject({
      planRevision: 4,
      plannedFor: "2026-08-29",
    });
    const delivered: WorkoutOperation[] = [];
    const engine = createSyncEngine({
      db,
      isOnline: () => true,
      postOperation: async (operation) => {
        delivered.push(operation);
      },
      fetchSnapshot: async () => ({
        ...snapshot,
        todayPlan: { ...snapshot.todayPlan!, planRevision: 6, date: "2026-08-30" },
      }),
    });
    expect((await engine.drain()).sent).toBe(1);
    expect(delivered[0]?.payload).toMatchObject({
      planRevision: 4,
      plannedFor: "2026-08-29",
    });
  });
  it("resolves and persists while the network hangs forever", async () => {
    const db = freshDb();

    // Not a slow network — one that never answers at all. §4 asks for the local
    // write to complete before control returns to the UI, so nothing here may
    // await anything the network does.
    const hang = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", hang);

    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });

    expect(queued.status).toBe("pending");
    expect(await db.pendingOps.get(queued.seq)).toMatchObject({ status: "pending" });
    expect(hang).not.toHaveBeenCalled();
  });

  it("records the envelope the route handler expects and nothing else", async () => {
    const db = freshDb();
    const operation = completeSet({ reps: 5 });

    const queued = await enqueueOperation(db, { operation, queueGroup: "session-a" });

    expect(toOperation(queued)).toEqual(operation);
    expect(queued.attempts).toBe(0);
    expect(queued.lastError).toBeNull();
  });

  it("refuses a payload the server would reject, and stores nothing", async () => {
    const db = freshDb();

    // A load past `numeric(6,2)`. Reaching disk would make it a 400 on the first
    // drain, and §6 parks a 4xx permanently — so this has to fail now, while the
    // user is still looking at the stepper that produced it.
    await expect(
      enqueueOperation(db, { operation: overweightSet(), queueGroup: "session-a" }),
    ).rejects.toThrow();

    expect(await countPendingOps(db)).toBe(0);
  });

  it("strips a key this build does not recognise instead of rejecting the operation", async () => {
    const db = freshDb();
    const operation = completeSet();

    // Cast through `unknown` deliberately: this is what an operation built by a
    // NEWER build of the app looks like, and no current type can describe it.
    const fromALaterBuild = {
      ...operation,
      payload: { ...operation.payload, futureField: "from a later build" },
    } as unknown as WorkoutOperation;

    const queued = await enqueueOperation(db, {
      operation: fromALaterBuild,
      queueGroup: "session-a",
    });

    // §11: a queued operation can outlive the deploy that created it. Parking
    // real logged work over one unrecognised field is the worse failure.
    expect(queued.payload).not.toHaveProperty("futureField");
    expect(queued.status).toBe("pending");
  });
});

describe("reading the queue back", () => {
  it("returns a group's operations in insert order", async () => {
    const db = freshDb();
    const first = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const second = await enqueueOperation(db, {
      operation: editSet(),
      queueGroup: "session-a",
    });
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-b" });

    const ops = await listGroupOps(db, "session-a");
    expect(ops.map((op) => op.opId)).toEqual([first.opId, second.opId]);
  });

  it("keeps a group in insert order when the device clock jumped backwards", async () => {
    const db = freshDb();

    // An NTP correction mid-workout. The drain reads its order from THIS
    // function, so proving `seq` ordering on the table alone is not enough —
    // sorting here by `createdAt` would reverse these two and send the edit
    // before the completion it corrects.
    const earlier = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
      now: 1_700_000_000_000,
    });
    const later = await enqueueOperation(db, {
      operation: editSet(),
      queueGroup: "session-a",
      now: 1_600_000_000_000,
    });

    const ops = await listGroupOps(db, "session-a");
    expect(ops.map((op) => op.opId)).toEqual([earlier.opId, later.opId]);
  });

  it("lists groups by their oldest operation, by insert order and not by clock", async () => {
    const db = freshDb();
    await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-b",
      now: 1_700_000_000_000,
    });
    await enqueueOperation(db, {
      operation: checkin(),
      queueGroup: "checkin",
      now: 1_600_000_000_000,
    });
    await enqueueOperation(db, {
      operation: editSet(),
      queueGroup: "session-b",
      now: 1_700_000_001_000,
    });

    // The drain visits groups in this order, so it is subject to the same
    // clock-jump problem as the operations inside one of them.
    expect(await listQueueGroups(db)).toEqual(["session-b", "checkin"]);
  });

  it("counts every row whatever its status, which is what the badge shows", async () => {
    const db = freshDb();
    const a = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const b = await enqueueOperation(db, {
      operation: editSet(),
      queueGroup: "session-a",
    });

    await markSending(db, a.seq);
    await markFailed(db, b.seq, { error: "nope", now: 1 });

    // §8's unsynced badge is `pendingOps.count()` — an operation in flight and an
    // operation parked are both work the server does not have yet.
    expect(await countPendingOps(db)).toBe(2);
  });
});

describe("status transitions", () => {
  it("counts an attempt and keeps the operation retryable", async () => {
    const db = freshDb();
    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });

    await markSending(db, queued.seq);
    await markRetryable(db, queued.seq, { error: "Request failed (503)", now: 1_000 });

    expect(await db.pendingOps.get(queued.seq)).toMatchObject({
      status: "pending",
      attempts: 1,
      lastError: "Request failed (503)",
      lastAttemptAt: 1_000,
    });
  });

  it("parks an operation the server will never accept", async () => {
    const db = freshDb();
    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });

    await markFailed(db, queued.seq, { error: "Request failed (404)", now: 1_000 });

    expect(await db.pendingOps.get(queued.seq)).toMatchObject({
      status: "failed",
      attempts: 1,
    });
  });

  it("returns operations stranded mid-send to the queue", async () => {
    const db = freshDb();
    const stranded = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const untouched = await enqueueOperation(db, {
      operation: editSet(),
      queueGroup: "session-a",
    });
    await markSending(db, stranded.seq);

    // The phone was killed with a request open. `sending` is persisted, so
    // without this the drain would step over real logged work forever.
    expect(await reclaimStuckSends(db, 2_000)).toBe(1);

    expect(await db.pendingOps.get(stranded.seq)).toMatchObject({ status: "pending" });
    expect(await db.pendingOps.get(untouched.seq)).toMatchObject({
      status: "pending",
      lastError: null,
    });
  });

  describe("a row another runtime may be sending", () => {
    const NOW = 1_700_000_000_000;

    async function sentBy(db: OfflineDb, owner: string, since: number) {
      const queued = await enqueueOperation(db, {
        operation: completeSet(),
        queueGroup: "session-a",
      });
      await markSending(db, queued.seq, { owner, now: since });
      return queued;
    }

    it("is left alone while its request can still be open", async () => {
      const db = freshDb();
      const queued = await sentBy(db, "other-tab", NOW - 1_000);

      expect(await reclaimStuckSends(db, NOW, "this-tab")).toBe(0);
      expect(await db.pendingOps.get(queued.seq)).toMatchObject({
        status: "sending",
        sendingOwner: "other-tab",
      });
    });

    it("is taken back once it has been open longer than any request lives", async () => {
      const db = freshDb();
      const queued = await sentBy(db, "other-tab", NOW - STALE_SEND_MS);

      expect(await reclaimStuckSends(db, NOW, "this-tab")).toBe(1);
      expect(await db.pendingOps.get(queued.seq)).toMatchObject({
        status: "pending",
        sendingOwner: null,
        sendingSince: null,
      });
    });

    it("is left alone while its owner is alive, however old the stamp", async () => {
      const db = freshDb();
      const queued = await sentBy(db, "other-tab", NOW - STALE_SEND_MS + 1);

      expect(await reclaimStuckSends(db, NOW, "this-tab", new Set(["other-tab"]))).toBe(
        0,
      );
      expect(await db.pendingOps.get(queued.seq)).toMatchObject({ status: "sending" });
    });

    it("is taken back at once when its owner is gone", async () => {
      const db = freshDb();
      const queued = await sentBy(db, "other-tab", NOW - 1_000);

      expect(
        await reclaimStuckSends(db, NOW, "this-tab", new Set(["a-third-tab"])),
      ).toBe(1);
      expect(await db.pendingOps.get(queued.seq)).toMatchObject({
        status: "pending",
        sendingOwner: null,
      });
    });

    it("is taken back when this runtime is the one that left it", async () => {
      const db = freshDb();
      const queued = await sentBy(db, "this-tab", NOW - 1_000);

      expect(await reclaimStuckSends(db, NOW, "this-tab")).toBe(1);
      expect(await db.pendingOps.get(queued.seq)).toMatchObject({ status: "pending" });
    });

    it("is taken back when its stamp is from the future of this clock", async () => {
      const db = freshDb();
      const queued = await sentBy(db, "other-tab", NOW + 60_000);

      expect(await reclaimStuckSends(db, NOW, "this-tab")).toBe(1);
      expect(await db.pendingOps.get(queued.seq)).toMatchObject({ status: "pending" });
    });

    it("is taken back when it names no owner", async () => {
      const db = freshDb();
      const queued = await enqueueOperation(db, {
        operation: completeSet(),
        queueGroup: "session-a",
      });
      await markSending(db, queued.seq);

      expect(await reclaimStuckSends(db, NOW, "this-tab")).toBe(1);
    });

    it("loses its owner when the send fails", async () => {
      const db = freshDb();
      const queued = await sentBy(db, "this-tab", NOW);

      await markRetryable(db, queued.seq, { error: "offline", now: NOW });

      expect(await db.pendingOps.get(queued.seq)).toMatchObject({
        status: "pending",
        sendingOwner: null,
        sendingSince: null,
      });
    });
  });

  it("forgets an operation the server confirmed", async () => {
    const db = freshDb();
    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });

    await removeOp(db, queued.seq);

    expect(await countPendingOps(db)).toBe(0);
  });
});

describe("the escape hatch", () => {
  it("hands back the discarded operation so its payload can be shown first", async () => {
    const db = freshDb();
    const operation = completeSet({ reps: 7 });
    const queued = await enqueueOperation(db, { operation, queueGroup: "session-a" });
    await markFailed(db, queued.seq, { error: "conflict", now: 1 });

    const discarded = await discardOperation(db, queued.opId);

    // §11 permits discarding only alongside the payload. Returning the row is
    // how this layer keeps "nothing silently lost" without knowing about any UI.
    expect(discarded?.payload).toEqual(operation.payload);
    expect(await countPendingOps(db)).toBe(0);
  });

  it("unblocks the operations queued behind the one discarded", async () => {
    const db = freshDb();
    const blocker = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const behind = await enqueueOperation(db, {
      operation: editSet(),
      queueGroup: "session-a",
    });
    await markFailed(db, blocker.seq, { error: "conflict", now: 1 });

    await discardOperation(db, blocker.opId);

    const remaining = await listGroupOps(db, "session-a");
    expect(remaining.map((op) => op.opId)).toEqual([behind.opId]);
    expect(remaining[0]?.status).toBe("pending");
  });

  it("answers with nothing when the operation is already gone", async () => {
    const db = freshDb();
    expect(await discardOperation(db, completeSet().operationId)).toBeNull();
  });

  it("discards a whole group and leaves the other groups alone", async () => {
    const db = freshDb();
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    await enqueueOperation(db, { operation: editSet(), queueGroup: "session-a" });
    await enqueueOperation(db, { operation: checkin(), queueGroup: "checkin" });

    const discarded = await discardQueueGroup(db, "session-a");

    expect(discarded).toHaveLength(2);
    expect(await countPendingOps(db)).toBe(1);
    expect(await listQueueGroups(db)).toEqual(["checkin"]);
  });
});

describe("manual retry", () => {
  it("un-parks failed operations while keeping their operation ids", async () => {
    const db = freshDb();
    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    await markFailed(db, queued.seq, { error: "conflict", now: 1 });

    expect(await retryFailedOperations(db)).toBe(1);

    const row = await db.pendingOps.get(queued.seq);
    expect(row).toMatchObject({ status: "pending", lastError: null });
    // §11: a retry is another delivery of one logical action, never a new one. A
    // fresh id would defeat the ledger and let a logged set apply twice.
    expect(row?.opId).toBe(queued.opId);
  });

  it("retries only the group asked for", async () => {
    const db = freshDb();
    const a = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const b = await enqueueOperation(db, {
      operation: checkin(),
      queueGroup: "checkin",
    });
    await markFailed(db, a.seq, { error: "conflict", now: 1 });
    await markFailed(db, b.seq, { error: "conflict", now: 1 });

    expect(await retryFailedOperations(db, "session-a")).toBe(1);

    expect(await db.pendingOps.get(a.seq)).toMatchObject({ status: "pending" });
    expect(await db.pendingOps.get(b.seq)).toMatchObject({ status: "failed" });
  });
});

describe("a start refused only because its day was already finished", () => {
  const REPEAT = "repeat_not_confirmed";

  async function parkedStart(db: OfflineDb, code: string | null = REPEAT) {
    const start = startSession();
    const queued = await enqueueOperation(db, {
      operation: start,
      queueGroup: start.entityId,
    });
    const behind = await enqueueOperation(db, {
      operation: completeSet({
        setLogId: start.payload.exerciseLogs[0]!.setLogs[0]!.id,
      }),
      queueGroup: start.entityId,
    });
    await markFailed(db, queued.seq, {
      error: "refused",
      now: 1,
      ...(code === null ? {} : { code }),
    });
    return { start, queued, behind };
  }

  it("remembers the code the server gave, and only on the row it parked", async () => {
    const db = freshDb();
    const { queued, behind } = await parkedStart(db);

    expect(await db.pendingOps.get(queued.seq)).toMatchObject({
      status: "failed",
      lastErrorCode: REPEAT,
    });
    expect(await db.pendingOps.get(behind.seq)).toMatchObject({ status: "pending" });
    expect(isUnconfirmedRepeat((await db.pendingOps.get(queued.seq))!)).toBe(true);
  });

  it("does not take any other refusal of a start for one", async () => {
    const db = freshDb();
    const { queued } = await parkedStart(db, null);

    expect(isUnconfirmedRepeat((await db.pendingOps.get(queued.seq))!)).toBe(false);
    expect(await keepAsSecondWorkout(db, queued.opId)).toBeNull();
    expect(
      (await db.pendingOps.get(queued.seq))!.payload as Record<string, unknown>,
    ).not.toHaveProperty("repeat");
  });

  it("re-queues the same start flagged as a repeat under the same ids", async () => {
    const db = freshDb();
    const { start, queued, behind } = await parkedStart(db);

    const kept = await keepAsSecondWorkout(db, queued.opId);

    expect(kept).toMatchObject({
      seq: queued.seq,
      opId: start.operationId,
      entityId: start.entityId,
      queueGroup: start.entityId,
      status: "pending",
      lastError: null,
      lastErrorCode: null,
    });
    expect(toOperation(kept!)).toEqual({
      ...start,
      payload: { ...start.payload, repeat: true },
    });
    // The sets behind it are untouched and now unblocked: same group, still in order.
    expect(await db.pendingOps.get(behind.seq)).toEqual(behind);
    expect((await listGroupOps(db, start.entityId)).map((op) => op.status)).toEqual([
      "pending",
      "pending",
    ]);
  });

  it("will not flag a start that is no longer parked", async () => {
    const db = freshDb();
    const { queued } = await parkedStart(db);
    await retryFailedOperations(db);

    expect(await keepAsSecondWorkout(db, queued.opId)).toBeNull();
    expect(await keepAsSecondWorkout(db, "gone")).toBeNull();
  });

  it("forgets the code when the row is retried as it was", async () => {
    const db = freshDb();
    const { queued } = await parkedStart(db);

    await retryFailedOperations(db);

    expect(await db.pendingOps.get(queued.seq)).toMatchObject({
      status: "pending",
      lastErrorCode: null,
    });
  });
});

describe("rebuilding the request", () => {
  it("refuses a stored row this build can no longer validate", async () => {
    const db = freshDb();
    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });

    // A row from a build whose schema disagreed with this one (§11). Better to
    // fail loudly here than to post something the server will certainly refuse.
    await db.pendingOps.update(queued.seq, { payload: { completedAt: "not a date" } });
    const corrupt = await db.pendingOps.get(queued.seq);

    expect(corrupt).toBeDefined();
    expect(() => toOperation(corrupt!)).toThrow();
  });
});
