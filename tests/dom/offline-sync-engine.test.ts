import "fake-indexeddb/auto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createOfflineDb, readSnapshot, type OfflineDb } from "@/lib/offline/db";
import {
  countPendingOps,
  discardOperation,
  enqueueOperation,
  keepAsSecondWorkout,
  listAllOps,
  markFailed,
  markSending,
  STALE_SEND_MS,
} from "@/lib/offline/queue";
import type { SenderLiveness } from "@/lib/offline/sender-liveness";
import {
  backoffDelayMs,
  createSyncEngine,
  type SyncEngine,
} from "@/lib/offline/sync-engine";
import { HttpError } from "@/lib/query/client";
import type { WorkoutOperation } from "@/lib/workouts/operations";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";

import {
  checkin,
  completeSet,
  editSet,
  finishSession,
  startSession,
} from "../fixtures/offline-operations";

/**
 * The drain (docs/OFFLINE_SYNC.md §5, §6, §11).
 *
 * Every test here is a branch on a status code, because that is what §6 is: a
 * mapping from what the server said to what happens to the user's logged work.
 * Getting one of them wrong is not a cosmetic bug — a 5xx read as permanent
 * parks a real set forever, and a 4xx read as retryable spins on a request that
 * can never succeed.
 *
 * The network is injected rather than mocked at `fetch`, so a test can be precise
 * about which error shape it is producing: an `HttpError` means the server
 * answered, and anything else means the request never arrived. §8 distinguishes
 * those two, and nothing else in the system does.
 */

let opened: OfflineDb[] = [];
let engines: SyncEngine[] = [];
let counter = 0;

function freshDb(): OfflineDb {
  const db = createOfflineDb(`offline-engine-test-${++counter}`);
  opened.push(db);
  return db;
}

/**
 * A second connection to the same database.
 *
 * What a second tab signed in as the same user actually is: another runtime,
 * another Dexie instance, one IndexedDB. Nothing in memory is shared between
 * them, which is the point of the tests that use it.
 */
function secondTab(db: OfflineDb): OfflineDb {
  const other = createOfflineDb(db.name);
  opened.push(other);
  return other;
}

/** A fake server whose answer each call is scripted by the test. */
function server() {
  const sent: WorkoutOperation[] = [];
  const answers: (HttpError | Error | "ok")[] = [];

  const postOperation = vi.fn((operation: WorkoutOperation): Promise<unknown> => {
    sent.push(operation);
    const answer = answers.length > 0 ? answers.shift() : "ok";
    if (answer === "ok" || answer === undefined) return Promise.resolve({ ok: true });
    return Promise.reject(answer);
  });

  return {
    postOperation,
    sent,
    /** Queue the answers to the next calls, in order. */
    willAnswer(...next: (HttpError | Error | "ok")[]) {
      answers.push(...next);
    },
    ids() {
      return sent.map((operation) => operation.operationId);
    },
  };
}

/**
 * The rest-timer default doubles as a marker: two refreshes racing each other
 * have to be told apart by their content, and this is the cheapest field that
 * carries no other meaning here.
 */
function snapshotPayload(restTimerDefaultSeconds = 120): WorkoutSnapshotPayload {
  return {
    activeSession: null,
    todayPlan: null,
    exerciseNames: [],
    preferences: {
      unitSystem: "imperial",
      effortScale: "rir",
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds,
      wakeLockEnabled: true,
    },
  };
}

/** Names the runtimes that are alive, in place of the browser's Web Locks. */
function aliveRuntimes(...owners: string[]): SenderLiveness {
  return {
    announce: () => Promise.resolve(),
    liveOwners: () => Promise.resolve(new Set(owners)),
  };
}

function engineFor(
  db: OfflineDb,
  overrides?: Partial<Parameters<typeof createSyncEngine>[0]>,
): SyncEngine {
  const engine = createSyncEngine({
    db,
    postOperation: () => Promise.resolve({ ok: true }),
    fetchSnapshot: () => Promise.resolve(snapshotPayload()),
    isOnline: () => true,
    now: () => 1_700_000_000_000,
    ...overrides,
  });
  engines.push(engine);
  return engine;
}

beforeEach(() => {
  // Surgical: faking the whole clock breaks fake-indexeddb's own scheduling.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(async () => {
  // All three steps happen before the databases go away, and each closes a way
  // for work to outlive the store it reads. An armed backoff timer, or a
  // fire-and-forget drain started by `discard`/`start`, would otherwise land on a
  // closed connection and surface as an unhandled rejection inside whichever
  // unlucky later test happened to be running.
  for (const engine of engines) engine.stop();
  vi.clearAllTimers();
  vi.useRealTimers();
  // Settles the fire-and-forget drains `discard` and `start` kick off.
  await Promise.all(engines.map((engine) => engine.drain().catch(() => undefined)));
  engines = [];

  for (const db of opened) {
    db.close();
    await db.delete();
  }
  opened = [];
});

describe("a queue the server accepts", () => {
  it("sends a group in insert order and empties it", async () => {
    const db = freshDb();
    const remote = server();
    const first = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const second = await enqueueOperation(db, {
      operation: editSet(),
      queueGroup: "session-a",
    });
    const third = await enqueueOperation(db, {
      operation: finishSession(),
      queueGroup: "session-a",
    });

    const outcome = await engineFor(db, remote).drain();

    expect(outcome.sent).toBe(3);
    expect(remote.ids()).toEqual([first.opId, second.opId, third.opId]);
    expect(await countPendingOps(db)).toBe(0);
  });

  it("drains a session and the check-in stream independently", async () => {
    const db = freshDb();
    const remote = server();
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    await enqueueOperation(db, { operation: checkin(), queueGroup: "checkin" });

    const outcome = await engineFor(db, remote).drain();

    expect(outcome.sent).toBe(2);
    expect(await countPendingOps(db)).toBe(0);
  });

  it("refreshes the snapshot once the queue is clear", async () => {
    const db = freshDb();
    const fetchSnapshot = vi.fn(() => Promise.resolve(snapshotPayload()));
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });

    await engineFor(db, { fetchSnapshot }).drain();

    // §6's "merge the server's answer into the snapshot", done by re-reading it.
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);
    expect(await readSnapshot(db)).toEqual(snapshotPayload());
  });

  it("does not refresh the snapshot when there was nothing to send", async () => {
    const db = freshDb();
    const fetchSnapshot = vi.fn(() => Promise.resolve(snapshotPayload()));

    await engineFor(db, { fetchSnapshot }).drain();

    expect(fetchSnapshot).not.toHaveBeenCalled();
  });

  it("keeps the cached snapshot when the refreshed one fails validation", async () => {
    const db = freshDb();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });

    const outcome = await engineFor(db, {
      fetchSnapshot: () => Promise.resolve({ exerciseNames: "not an array" }),
    }).drain();

    // The work reached the server, which is what the queue guarantees. A cache
    // that failed to validate is not allowed to turn that into a drain failure.
    expect(outcome.sent).toBe(1);
    expect(await readSnapshot(db)).toBeNull();
    warn.mockRestore();
  });

  it("keeps the code of a refusal on the row it parks", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(409, "Already completed.", "repeat_not_confirmed"));
    const start = await enqueueOperation(db, {
      operation: startSession(),
      queueGroup: "session-a",
    });

    await engineFor(db, { postOperation: remote.postOperation }).drain();

    expect(await db.pendingOps.get(start.seq)).toMatchObject({
      status: "failed",
      lastError: "Already completed.",
      lastErrorCode: "repeat_not_confirmed",
    });
  });

  it("sends a refused repeat again once it is flagged, and the sets behind it follow", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(409, "Already completed.", "repeat_not_confirmed"));
    const start = startSession();
    await enqueueOperation(db, { operation: start, queueGroup: start.entityId });
    await enqueueOperation(db, {
      operation: completeSet({
        setLogId: start.payload.exerciseLogs[0]!.setLogs[0]!.id,
      }),
      queueGroup: start.entityId,
    });
    const engine = engineFor(db, { postOperation: remote.postOperation });
    await engine.drain();
    expect(remote.sent).toHaveLength(1);

    await keepAsSecondWorkout(db, start.operationId);
    const outcome = await engine.drain();

    expect(outcome.sent).toBe(2);
    expect(outcome.failedGroups).toEqual([]);
    expect(remote.sent.map((operation) => operation.kind)).toEqual([
      "start_session",
      "start_session",
      "complete_set",
    ]);
    expect(remote.sent[1]).toMatchObject({
      operationId: start.operationId,
      entityId: start.entityId,
      payload: { repeat: true },
    });
    expect(await countPendingOps(db)).toBe(0);
  });

  it("refreshes a fully drained group before a later group fails", async () => {
    const db = freshDb();
    const remote = server();
    const fetchSnapshot = vi.fn(() => Promise.resolve(snapshotPayload()));
    remote.willAnswer("ok", new HttpError(409, "Conflict."));
    await enqueueOperation(db, { operation: checkin(), queueGroup: "checkin" });
    await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });

    const outcome = await engineFor(db, {
      postOperation: remote.postOperation,
      fetchSnapshot,
    }).drain();

    expect(outcome.sent).toBe(1);
    expect(outcome.failedGroups).toEqual(["session-a"]);
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);
    expect(await readSnapshot(db)).toEqual(snapshotPayload());
  });

  it("does not refresh a group that only partially drained", async () => {
    const db = freshDb();
    const remote = server();
    const fetchSnapshot = vi.fn(() => Promise.resolve(snapshotPayload()));
    remote.willAnswer("ok", new HttpError(503, "Service unavailable."));
    await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    await enqueueOperation(db, {
      operation: editSet(),
      queueGroup: "session-a",
    });

    const outcome = await engineFor(db, {
      postOperation: remote.postOperation,
      fetchSnapshot,
    }).drain();

    expect(outcome.sent).toBe(1);
    expect(outcome.retryGroups).toEqual(["session-a"]);
    expect(fetchSnapshot).not.toHaveBeenCalled();
    expect(await readSnapshot(db)).toBeNull();
  });

  it("continues draining later groups when a snapshot refresh fails", async () => {
    const db = freshDb();
    const remote = server();
    const fetchSnapshot = vi.fn(() => Promise.reject(new TypeError("Failed to fetch")));
    await enqueueOperation(db, { operation: checkin(), queueGroup: "checkin" });
    await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });

    const outcome = await engineFor(db, {
      postOperation: remote.postOperation,
      fetchSnapshot,
    }).drain();

    expect(outcome.sent).toBe(2);
    expect(outcome.failedGroups).toEqual([]);
    expect(outcome.retryGroups).toEqual([]);
    expect(fetchSnapshot).toHaveBeenCalledTimes(2);
    expect(await countPendingOps(db)).toBe(0);
  });
});

describe("the refreshes a drain commits", () => {
  it("counts each committed refresh, and not one that failed", async () => {
    const db = freshDb();
    const engine = engineFor(db);
    await enqueueOperation(db, { operation: checkin(), queueGroup: "checkin" });
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });

    await engine.drain();
    await engine.refreshState();
    expect(engine.getState().drainRefreshes).toBe(2);

    const failingDb = freshDb();
    const failing = engineFor(failingDb, {
      fetchSnapshot: vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    });
    await enqueueOperation(failingDb, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    await failing.drain();
    await failing.refreshState();
    expect(failing.getState().drainRefreshes).toBe(0);
  });
});

describe("a snapshot that could not be refreshed after a drain", () => {
  it("is reported as stale, so Today does not pass the old plan off as current", async () => {
    const db = freshDb();
    const engine = engineFor(db, {
      fetchSnapshot: vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    });
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });

    expect(engine.getState().snapshotStale).toBe(false);
    await engine.drain();
    await engine.refreshState();

    expect(engine.getState().snapshotStale).toBe(true);
  });

  it("is reported stale when the refresh answered with something unreadable", async () => {
    const db = freshDb();
    const engine = engineFor(db, {
      fetchSnapshot: vi.fn(() => Promise.resolve({ not: "a snapshot" })),
    });
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });

    await engine.drain();
    await engine.refreshState();

    expect(engine.getState().snapshotStale).toBe(true);
  });

  it("tries again on the next drain even with nothing left to send, and clears once it lands", async () => {
    const db = freshDb();
    const fetchSnapshot = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue(snapshotPayload(90));
    const engine = engineFor(db, { fetchSnapshot });
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });

    await engine.drain();
    await engine.refreshState();
    expect(engine.getState().snapshotStale).toBe(true);

    // The queue is empty now; the only thing owed is the read.
    await engine.drain();
    await engine.refreshState();

    expect(fetchSnapshot).toHaveBeenCalledTimes(2);
    expect(engine.getState().snapshotStale).toBe(false);
    expect(await readSnapshot(db)).toEqual(snapshotPayload(90));
  });

  it("stays clear when every refresh lands", async () => {
    const db = freshDb();
    const engine = engineFor(db);
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });

    await engine.drain();
    await engine.refreshState();

    expect(engine.getState().snapshotStale).toBe(false);
  });
});

describe("a workout begun while an earlier one is stuck", () => {
  /** The earlier workout's start is long delivered; only its finish is waiting. */
  async function stuckEarlierWorkout(db: OfflineDb) {
    const earlier = await enqueueOperation(db, {
      operation: finishSession(),
      queueGroup: "session-earlier",
    });
    const later = await enqueueOperation(db, {
      operation: startSession(),
      queueGroup: "session-later",
    });
    return { earlier, later };
  }

  it("keeps the later start waiting while the earlier finish is backing off, then sends both in order", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(503, "Unavailable."));
    const { earlier, later } = await stuckEarlierWorkout(db);
    const engine = engineFor(db, remote);

    const first = await engine.drain();

    // The server would refuse a second active workout, so it was never asked.
    expect(first.retryGroups).toEqual(["session-earlier"]);
    expect(first.failedGroups).toEqual([]);
    expect(remote.ids()).toEqual([earlier.opId]);
    expect(await db.pendingOps.get(later.seq)).toMatchObject({ status: "pending" });

    const second = await engine.drain();

    expect(second.sent).toBe(2);
    expect(remote.ids()).toEqual([earlier.opId, earlier.opId, later.opId]);
    expect(await countPendingOps(db)).toBe(0);
  });

  it("keeps it waiting while the earlier workout is parked, and releases it once that is cleared", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(409, "Conflict."));
    const { earlier, later } = await stuckEarlierWorkout(db);
    const engine = engineFor(db, remote);

    const first = await engine.drain();

    expect(first.failedGroups).toEqual(["session-earlier"]);
    expect(remote.ids()).toEqual([earlier.opId]);
    expect(await db.pendingOps.get(later.seq)).toMatchObject({ status: "pending" });

    await engine.discard(earlier.opId);
    await engine.drain();

    expect(remote.ids()).toEqual([earlier.opId, later.opId]);
    expect(await countPendingOps(db)).toBe(0);
  });

  it("holds a later workout's start but not the rest of the later workout once it has begun", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(503, "Unavailable."));
    await enqueueOperation(db, {
      operation: finishSession(),
      queueGroup: "session-earlier",
    });
    // A session whose start landed on an earlier drain: only its sets remain.
    const laterSet = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-later",
    });

    await engineFor(db, remote).drain();

    expect(remote.ids()).toContain(laterSet.opId);
  });

  it("does not hold a start behind a stuck check-in, which opens no workout", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(503, "Unavailable."));
    await enqueueOperation(db, { operation: checkin(), queueGroup: "checkin" });
    const start = await enqueueOperation(db, {
      operation: startSession(),
      queueGroup: "session-later",
    });

    await engineFor(db, remote).drain();

    expect(remote.ids()).toContain(start.opId);
  });
});

describe("an expired session", () => {
  it("holds the queue pending, asks for re-authentication, and fails nothing", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(401, "Sign in required."));
    const first = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    await enqueueOperation(db, { operation: editSet(), queueGroup: "session-a" });
    const engine = engineFor(db, remote);

    const outcome = await engine.drain();

    expect(outcome.reauthRequired).toBe(true);
    expect(engine.getState().reauthRequired).toBe(true);
    // §11 is explicit: ops stay pending, never failed. An expiring session is
    // not the operation's fault and must not need a Discard to recover from.
    const rows = await db.pendingOps.toArray();
    expect(rows.every((row) => row.status === "pending")).toBe(true);
    // Only the first was attempted; the rest of the group was not.
    expect(remote.ids()).toEqual([first.opId]);
  });

  it("stops every group, not just the one that met the 401", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(401, "Sign in required."));
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    await enqueueOperation(db, { operation: checkin(), queueGroup: "checkin" });

    await engineFor(db, remote).drain();

    // Authentication is not per session. Trying the next group would burn a
    // request that cannot succeed.
    expect(remote.sent).toHaveLength(1);
    expect(await countPendingOps(db)).toBe(2);
  });

  it("treats a 403 the same way", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(403, "Forbidden."));
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });

    const engine = engineFor(db, remote);
    expect((await engine.drain()).reauthRequired).toBe(true);
    expect((await db.pendingOps.toArray())[0]?.status).toBe("pending");
  });

  it("resumes the drain after a passkey re-login", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(401, "Sign in required."));
    const first = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const second = await enqueueOperation(db, {
      operation: editSet(),
      queueGroup: "session-a",
    });
    const engine = engineFor(db, remote);
    await engine.drain();

    const outcome = await engine.markReauthenticated();

    expect(outcome.sent).toBe(2);
    expect(engine.getState().reauthRequired).toBe(false);
    // The same operation is delivered again — retrying is a second delivery of
    // one action, and the ledger is what makes that safe.
    expect(remote.ids()).toEqual([first.opId, first.opId, second.opId]);
    expect(await countPendingOps(db)).toBe(0);
  });

  it("ignores ordinary drain triggers until reauthentication is verified", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(401, "Sign in required."));
    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const engine = engineFor(db, remote);
    await engine.drain();

    const triggered = await engine.triggerDrain();

    expect(triggered).toMatchObject({ sent: 0, reauthRequired: true });
    expect(remote.ids()).toEqual([queued.opId]);
    expect(await countPendingOps(db)).toBe(1);

    expect((await engine.markReauthenticated()).sent).toBe(1);
    expect(remote.ids()).toEqual([queued.opId, queued.opId]);
  });
});

describe("an operation the server refuses", () => {
  it("parks it and stops the rest of its group", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(404, "That set does not exist."));
    const blocker = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const behind = await enqueueOperation(db, {
      operation: editSet(),
      queueGroup: "session-a",
    });

    const outcome = await engineFor(db, remote).drain();

    expect(outcome.failedGroups).toEqual(["session-a"]);
    expect(await db.pendingOps.get(blocker.seq)).toMatchObject({
      status: "failed",
      lastError: "That set does not exist.",
    });
    // Not skipped ahead to: an edit can depend on the completion before it, so
    // sending past a hole would write this session's history out of order.
    expect(remote.ids()).toEqual([blocker.opId]);
    expect(await db.pendingOps.get(behind.seq)).toMatchObject({ status: "pending" });
  });

  it("publishes how many of the queued rows are parked, apart from the ones that wait", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(404, "That set does not exist."));
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    await enqueueOperation(db, { operation: editSet(), queueGroup: "session-a" });
    const engine = engineFor(db, remote);

    expect(await engine.refreshState()).toMatchObject({
      pendingCount: 2,
      failedCount: 0,
    });

    await engine.drain();

    // One parked, one stopped behind it: both are still queued, one is refused.
    expect(engine.getState()).toMatchObject({ pendingCount: 2, failedCount: 1 });
  });

  it("leaves another group free to drain", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(409, "Conflict."));
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    const elsewhere = await enqueueOperation(db, {
      operation: checkin(),
      queueGroup: "checkin",
    });

    const outcome = await engineFor(db, remote).drain();

    expect(outcome.sent).toBe(1);
    expect(await db.pendingOps.get(elsewhere.seq)).toBeUndefined();
  });

  it("does not send past an operation already parked", async () => {
    const db = freshDb();
    const remote = server();
    const parked = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    await enqueueOperation(db, { operation: editSet(), queueGroup: "session-a" });
    await markFailed(db, parked.seq, { error: "conflict", now: 1 });

    await engineFor(db, remote).drain();

    expect(remote.sent).toHaveLength(0);
  });

  it("parks a stored operation this build can no longer read", async () => {
    const db = freshDb();
    const remote = server();
    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    await db.pendingOps.update(queued.seq, { payload: { completedAt: "not a date" } });

    const outcome = await engineFor(db, remote).drain();

    // Parked rather than dropped: §11 forbids losing work silently, and parked
    // means the Discard flow can show the user what it held.
    expect(outcome.failedGroups).toEqual(["session-a"]);
    expect(remote.sent).toHaveLength(0);
    expect(await db.pendingOps.get(queued.seq)).toMatchObject({ status: "failed" });
  });
});

describe("a failure worth retrying", () => {
  it("keeps a 5xx operation pending and counts the attempt", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(503, "Service unavailable."));
    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });

    const outcome = await engineFor(db, remote).drain();

    expect(outcome.retryGroups).toEqual(["session-a"]);
    expect(await db.pendingOps.get(queued.seq)).toMatchObject({
      status: "pending",
      attempts: 1,
    });
  });

  it("resends the same operation on the next drain", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(500, "Boom."));
    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const engine = engineFor(db, remote);

    await engine.drain();
    await engine.triggerDrain();

    expect(remote.ids()).toEqual([queued.opId, queued.opId]);
    expect(await countPendingOps(db)).toBe(0);
  });

  it("treats a rate limit as retryable rather than permanent", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(429, "Too many requests."));
    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });

    const outcome = await engineFor(db, remote).drain();

    // The ops endpoint is deliberately unlimited today, but a limit appearing in
    // front of it must not park real logged work as unrecoverable.
    expect(outcome.retryGroups).toEqual(["session-a"]);
    expect(outcome.failedGroups).toEqual([]);
    expect(await db.pendingOps.get(queued.seq)).toMatchObject({ status: "pending" });
  });

  it("treats a request timeout as retryable", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(408, "Request timeout."));
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });

    expect((await engineFor(db, remote).drain()).retryGroups).toEqual(["session-a"]);
  });

  it("retries a status no branch claims without calling the phone offline", async () => {
    const db = freshDb();
    const remote = server();
    // A 3xx from something in front of the app. No applier produces one, so this
    // is unreachable today — but a status this code does not understand is not
    // evidence the write can never succeed, and the request plainly arrived.
    remote.willAnswer(new HttpError(302, "Found."));
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    const engine = engineFor(db, remote);

    const outcome = await engine.drain();

    expect(outcome.retryGroups).toEqual(["session-a"]);
    expect(outcome.failedGroups).toEqual([]);
    expect(engine.getState().reachable).toBe(true);
  });

  it("reports offline when the request never reached a server", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new TypeError("Failed to fetch"));
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    const engine = engineFor(db, remote);

    await engine.drain();

    // §8 folds `navigator.onLine` together with a network-failed attempt, because
    // the research is blunt that the flag alone lies on iOS Safari.
    expect(engine.getState().reachable).toBe(false);
    expect(engine.getState().status).toBe("offline");
  });

  it("reports pending, not offline, when the server answered with a 5xx", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(502, "Bad gateway."));
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    const engine = engineFor(db, remote);

    await engine.drain();

    // A 502 means something answered. Telling the user they are offline in a gym
    // with four bars would send them looking for the wrong problem.
    expect(engine.getState().reachable).toBe(true);
    expect(engine.getState().status).toBe("pending");
  });
});

describe("the backoff ladder", () => {
  it("doubles from a second and caps at thirty", () => {
    expect(backoffDelayMs(1)).toBe(1_000);
    expect(backoffDelayMs(2)).toBe(2_000);
    expect(backoffDelayMs(3)).toBe(4_000);
    expect(backoffDelayMs(5)).toBe(16_000);
    // 32s would exceed §6's "capped ~30s".
    expect(backoffDelayMs(6)).toBe(30_000);
    expect(backoffDelayMs(100)).toBe(30_000);
  });
});

describe("backoff", () => {
  it("arms one second after the first retryable failure", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(500, "Boom."));
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    const engine = engineFor(db, remote);

    await engine.drain();

    expect(engine.pendingRetryDelayMs()).toBe(backoffDelayMs(1));
    expect(vi.getTimerCount()).toBe(1);
  });

  it("climbs the ladder across successive failures of the same group", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(
      new HttpError(500, "Boom."),
      new HttpError(500, "Boom."),
      new HttpError(500, "Boom."),
    );
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    const engine = engineFor(db, remote);

    // Drains that are NOT triggers — an enqueue, or the armed timer firing.
    await engine.drain();
    expect(engine.backoffFailureCount("session-a")).toBe(1);
    await engine.drain();
    expect(engine.backoffFailureCount("session-a")).toBe(2);
    await engine.drain();

    // The count is the ladder. A scheduled retry must not reset it, or every
    // retry for the rest of an outage would happen one second apart.
    expect(engine.backoffFailureCount("session-a")).toBe(3);
  });

  it("counts each stalled group separately", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(500, "Boom."), new HttpError(500, "Boom."));
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    await enqueueOperation(db, { operation: checkin(), queueGroup: "checkin" });
    const engine = engineFor(db, remote);

    await engine.drain();
    // Only the session fails this time; the check-in gets through.
    remote.willAnswer(new HttpError(500, "Boom."));
    await engine.drain();

    // §6's ladder is per group: a session stuck behind a server error must not
    // make the check-in stream wait longer than its own history justifies, and a
    // check-in that lands clears its own count without touching the session's.
    expect(engine.backoffFailureCount("session-a")).toBe(2);
    expect(engine.backoffFailureCount("checkin")).toBe(0);
  });

  it("forgets the ladder when a trigger event fires", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(500, "Boom."), new HttpError(500, "Boom."));
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    const engine = engineFor(db, remote);

    await engine.drain();
    await engine.drain();
    expect(engine.backoffFailureCount("session-a")).toBe(2);

    remote.willAnswer(new HttpError(500, "Boom."));
    // §6: the ladder resets on any trigger. A real reconnect is new information,
    // so the accumulated wait is dropped rather than served out.
    await engine.triggerDrain();

    expect(engine.backoffFailureCount("session-a")).toBe(1);
    expect(engine.pendingRetryDelayMs()).toBe(backoffDelayMs(1));
  });

  it("clears a group's count as soon as one of its operations lands", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(500, "Boom."));
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    const engine = engineFor(db, remote);

    await engine.drain();
    expect(engine.backoffFailureCount("session-a")).toBe(1);
    await engine.drain();

    // A success means the outage is over; the next failure starts at one second.
    expect(engine.backoffFailureCount("session-a")).toBe(0);
  });

  it("disarms the timer once the queue drains", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(500, "Boom."));
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    const engine = engineFor(db, remote);

    await engine.drain();
    await engine.triggerDrain();

    expect(engine.pendingRetryDelayMs()).toBeNull();
    expect(await countPendingOps(db)).toBe(0);
  });

  it("does not stack a timer per stalled group", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(500, "Boom."), new HttpError(500, "Boom."));
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    await enqueueOperation(db, { operation: checkin(), queueGroup: "checkin" });

    await engineFor(db, remote).drain();

    expect(remote.sent).toHaveLength(2);
    // One drain sweeps every group, so the earliest deadline is the only one
    // that matters; a timer each would fire redundant drains.
    expect(vi.getTimerCount()).toBe(1);
  });

  it("actually retries when the armed timer fires", async () => {
    // Real timers for the whole test. The delay itself is proven above; what is
    // proven here is only that the timer is wired to a drain at all — and that
    // needs the timer to have been armed against the same clock that fires it,
    // as well as IndexedDB's own scheduling to complete for the send to show up.
    vi.useRealTimers();

    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(500, "Boom."));
    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const engine = engineFor(db, remote);

    await engine.drain();
    expect(remote.sent).toHaveLength(1);

    await vi.waitFor(() => expect(remote.sent).toHaveLength(2), { timeout: 5_000 });

    expect(remote.ids()).toEqual([queued.opId, queued.opId]);
    expect(await countPendingOps(db)).toBe(0);
  });
});

describe("one drain at a time", () => {
  it("coalesces concurrent drains into a single sweep", async () => {
    const db = freshDb();
    const remote = server();
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    const engine = engineFor(db, remote);

    await Promise.all([engine.drain(), engine.drain(), engine.drain()]);

    // Three triggers, one delivery. Without the guard the same row would be
    // posted three times and the unsynced count would go negative-ish.
    expect(remote.sent).toHaveLength(1);
  });

  it("sends work queued while a drain was already running", async () => {
    const db = freshDb();
    const remote = server();
    const first = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const engine = engineFor(db, remote);

    let queuedLate: string | undefined;
    remote.postOperation.mockImplementationOnce(async (operation) => {
      remote.sent.push(operation);
      // The user taps the next set while the previous one is still in the air.
      const late = await enqueueOperation(db, {
        operation: editSet(),
        queueGroup: "session-a",
      });
      queuedLate = late.opId;
      void engine.drain();
      return { ok: true };
    });

    await engine.drain();

    // The sweep had already passed this group. Without the re-run it would wait
    // for the next trigger, which in a gym could be a long time.
    expect(remote.ids()).toEqual([first.opId, queuedLate]);
    expect(await countPendingOps(db)).toBe(0);
  });

  it("recovers an operation stranded mid-send by a killed app", async () => {
    const db = freshDb();
    const remote = server();
    const stranded = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const behind = await enqueueOperation(db, {
      operation: editSet(),
      queueGroup: "session-a",
    });
    await markSending(db, stranded.seq);

    const outcome = await engineFor(db, remote).drain();

    // The drain does skip a `sending` row, per §6. Reclaiming them first is what
    // keeps that rule from abandoning this operation — and everything queued
    // behind it — on every future attempt, forever.
    expect(outcome.sent).toBe(2);
    expect(remote.ids()).toEqual([stranded.opId, behind.opId]);
    expect(await countPendingOps(db)).toBe(0);
  });

  it("leaves a request another tab started a moment ago open, and halts behind it", async () => {
    const db = freshDb();
    const remote = server();
    const inFlight = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const behind = await enqueueOperation(db, {
      operation: editSet(),
      queueGroup: "session-a",
    });
    await markSending(db, inFlight.seq, {
      owner: "another-tab",
      now: 1_700_000_000_000 - 1_000,
    });

    const outcome = await engineFor(db, {
      ...remote,
      senderLiveness: aliveRuntimes("another-tab"),
    }).drain();

    // Resetting the other tab's row would send it twice; the group waits for it.
    expect(outcome.sent).toBe(0);
    expect(remote.ids()).toEqual([]);
    expect(await db.pendingOps.get(inFlight.seq)).toMatchObject({ status: "sending" });
    expect(await db.pendingOps.get(behind.seq)).toMatchObject({ status: "pending" });
  });

  it("takes back a request a closed tab left behind a moment ago", async () => {
    const db = freshDb();
    const remote = server();
    const left = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    await markSending(db, left.seq, {
      owner: "closed-tab",
      now: 1_700_000_000_000 - 1_000,
    });

    const outcome = await engineFor(db, {
      ...remote,
      senderLiveness: aliveRuntimes(),
    }).drain();

    expect(outcome.sent).toBe(1);
    expect(remote.ids()).toEqual([left.opId]);
    expect(await countPendingOps(db)).toBe(0);
  });

  it("takes back a request a live-looking tab has held open past the age bound", async () => {
    const db = freshDb();
    const remote = server();
    const held = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    // A frozen tab keeps its Web Lock and sends nothing.
    await markSending(db, held.seq, {
      owner: "frozen-tab",
      now: 1_700_000_000_000 - STALE_SEND_MS,
    });

    const outcome = await engineFor(db, {
      ...remote,
      senderLiveness: aliveRuntimes("frozen-tab"),
    }).drain();

    expect(outcome.sent).toBe(1);
    expect(remote.ids()).toEqual([held.opId]);
  });

  it("drains without liveness when the locks fail, and announces again on the next drain", async () => {
    const db = freshDb();
    const remote = server();
    const announce = vi
      .fn<SenderLiveness["announce"]>()
      .mockRejectedValueOnce(new Error("Web Locks are unavailable."))
      .mockResolvedValue(undefined);
    const engine = engineFor(db, {
      ...remote,
      senderLiveness: { announce, liveOwners: () => Promise.resolve(new Set()) },
    });
    const first = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    // Another tab's row, old enough to be taken back by its age alone.
    const old = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-b",
    });
    await markSending(db, old.seq, {
      owner: "other-tab",
      now: 1_700_000_000_000 - STALE_SEND_MS,
    });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const outcome = await engine.drain();

      // The failed announcement did not stop the queue, and the old row was
      // reclaimed by its age without anyone vouching for its owner.
      expect(outcome.sent).toBe(2);
      expect(remote.ids().sort()).toEqual([first.opId, old.opId].sort());
      expect(announce).toHaveBeenCalledTimes(1);

      await enqueueOperation(db, { operation: editSet(), queueGroup: "session-a" });
      expect((await engine.drain()).sent).toBe(1);
      // The rejection was not kept: this drain asked again, and it held.
      expect(announce).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });

  it("stamps what it is sending with its own owner", async () => {
    const db = freshDb();
    const remote = server();
    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    let during:
      { sendingOwner?: string | null; sendingSince?: number | null } | undefined;
    remote.postOperation.mockImplementationOnce(async (operation) => {
      remote.sent.push(operation);
      during = await db.pendingOps.get(queued.seq);
      return { ok: true };
    });

    await engineFor(db, remote).drain();

    expect(during?.sendingOwner).toEqual(expect.any(String));
    expect(during?.sendingSince).toBe(1_700_000_000_000);
  });

  it("halts a group rather than sending past an operation another runtime has in flight", async () => {
    const db = freshDb();
    const remote = server();
    const inFlight = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const behind = await enqueueOperation(db, {
      operation: editSet(),
      queueGroup: "session-a",
    });
    const engine = engineFor(db, remote);

    // A second tab marks it sending after this engine's reclaim has run, which
    // is the only way a `sending` row can be genuinely in flight here.
    remote.postOperation.mockImplementationOnce(async (operation) => {
      remote.sent.push(operation);
      await markSending(db, behind.seq);
      return { ok: true };
    });

    await engine.drain();

    expect(remote.ids()).toEqual([inFlight.opId]);
    // Not skipped ahead to: this group's order is the guarantee.
    expect(await db.pendingOps.get(behind.seq)).toMatchObject({ status: "sending" });
  });

  it("does not send an operation discarded while the drain was running", async () => {
    const db = freshDb();
    const remote = server();
    const first = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const doomed = await enqueueOperation(db, {
      operation: editSet(),
      queueGroup: "session-a",
    });
    // Behind the discarded one, so that skipping the gap and stopping at it are
    // distinguishable — §11 says the operations behind a discard drain normally.
    const last = await enqueueOperation(db, {
      operation: finishSession(),
      queueGroup: "session-a",
    });
    const engine = engineFor(db, remote);

    remote.postOperation.mockImplementationOnce(async (operation) => {
      remote.sent.push(operation);
      // The user hits Discard on the next entry while this request is open.
      await discardOperation(db, doomed.opId);
      return { ok: true };
    });

    await engine.drain();

    // Sending it anyway would resurrect work the user explicitly threw away.
    expect(remote.ids()).toEqual([first.opId, last.opId]);
    expect(await countPendingOps(db)).toBe(0);
  });
});

describe("the escape hatch", () => {
  it("discards a parked operation and drains the ones behind it", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(409, "Conflict."));
    const blocker = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const behind = await enqueueOperation(db, {
      operation: editSet(),
      queueGroup: "session-a",
    });
    const engine = engineFor(db, remote);
    await engine.drain();

    const discarded = await engine.discard(blocker.opId);
    await engine.drain();

    expect(discarded?.opId).toBe(blocker.opId);
    expect(remote.ids()).toContain(behind.opId);
    expect(await countPendingOps(db)).toBe(0);
  });

  it("is reachable again once a discard leaves nothing waiting behind a network failure", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new Error("Failed to fetch"));
    const stuck = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const engine = engineFor(db, remote);
    await engine.drain();
    expect(engine.getState().reachable).toBe(false);

    await engine.discard(stuck.opId);

    expect(engine.getState().pendingCount).toBe(0);
    expect(engine.getState().reachable).toBe(true);
  });

  it("is reachable again once discarding a session leaves nothing waiting", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new Error("Failed to fetch"));
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    await enqueueOperation(db, { operation: editSet(), queueGroup: "session-a" });
    const engine = engineFor(db, remote);
    await engine.drain();
    expect(engine.getState().reachable).toBe(false);

    await engine.discardGroup("session-a");

    expect(engine.getState().reachable).toBe(true);
  });

  it("keeps reporting a network failure while other work still waits after a discard", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new Error("Failed to fetch"));
    remote.willAnswer(new Error("Failed to fetch"));
    const stuck = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    await enqueueOperation(db, { operation: checkin(), queueGroup: "checkin" });
    const engine = engineFor(db, remote);
    await engine.drain();
    expect(engine.getState().reachable).toBe(false);

    await engine.discard(stuck.opId);

    expect(engine.getState().pendingCount).toBe(1);
    expect(engine.getState().reachable).toBe(false);
  });

  it("discards a whole session's remaining queue", async () => {
    const db = freshDb();
    const remote = server();
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    await enqueueOperation(db, { operation: editSet(), queueGroup: "session-a" });
    const kept = await enqueueOperation(db, {
      operation: checkin(),
      queueGroup: "checkin",
    });
    const engine = engineFor(db, remote);

    const discarded = await engine.discardGroup("session-a");

    expect(discarded).toHaveLength(2);
    expect((await db.pendingOps.toArray()).map((row) => row.opId)).toEqual([kept.opId]);
  });

  it("re-attempts a parked operation on an explicit retry", async () => {
    const db = freshDb();
    const remote = server();
    remote.willAnswer(new HttpError(409, "Conflict."));
    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const engine = engineFor(db, remote);
    await engine.drain();

    const outcome = await engine.retry("session-a");

    expect(outcome.sent).toBe(1);
    expect(remote.ids()).toEqual([queued.opId, queued.opId]);
  });
});

describe("a weighted hold sent to a server rolled back to before holds took weight", () => {
  /*
   * The release's default rollback is the previous image, whose isometric
   * variant records seconds only: it answers a hold carrying added weight with
   * 409, the workout's finish waits behind it, and the lifter is told to keep
   * the queue, restore a compatible build and tap Retry. Reopening the app must
   * not lose or rewrite the queued hold, and the retry must deliver the same
   * operations once each.
   */
  const OLD_SERVER_REFUSAL = () =>
    new HttpError(
      409,
      "addedLoadKg is not valid for a isometric exercise.",
      "conflict",
    );

  async function queueWeightedHoldWorkout(db: OfflineDb) {
    const sessionId = "019b2a00-0000-7000-8000-00000000a001";
    const start = await enqueueOperation(db, {
      operation: startSession({ sessionId }),
      queueGroup: sessionId,
    });
    const hold = await enqueueOperation(db, {
      operation: {
        operationId: "019b2a00-0000-7000-8000-00000000a002",
        kind: "complete_set",
        entityId: "019b2a00-0000-7000-8000-00000000a003",
        payload: {
          completedAt: "2026-08-25T17:05:00.000Z",
          durationSeconds: 45,
          addedLoadKg: 10,
          entryUnit: "kg",
        },
      },
      queueGroup: sessionId,
    });
    const finish = await enqueueOperation(db, {
      operation: finishSession({ sessionId }),
      queueGroup: sessionId,
    });
    return { sessionId, start, hold, finish };
  }

  it("parks the hold and the finish behind it, keeps both across a reload, and delivers each once on retry", async () => {
    const db = freshDb();
    const oldServer = server();
    // The start carries no measurement, so the old build takes it.
    oldServer.willAnswer("ok", OLD_SERVER_REFUSAL());
    const queued = await queueWeightedHoldWorkout(db);

    const refused = await engineFor(db, oldServer).drain();

    expect(refused.sent).toBe(1);
    expect(refused.failedGroups).toEqual([queued.sessionId]);
    expect(refused.retryGroups).toEqual([]);
    // Nothing is sent past the refused hold: the finish never reached the server.
    expect(oldServer.ids()).toEqual([queued.start.opId, queued.hold.opId]);

    // The app is closed and reopened: a new connection and a new engine, with
    // nothing in memory carried over.
    const reopened = secondTab(db);
    db.close();
    const kept = await listAllOps(reopened);
    expect(kept.map(({ opId, status, kind }) => ({ opId, status, kind }))).toEqual([
      { opId: queued.hold.opId, status: "failed", kind: "complete_set" },
      { opId: queued.finish.opId, status: "pending", kind: "finish_session" },
    ]);
    expect(kept[0]).toMatchObject({ lastErrorCode: "conflict" });
    expect(kept[0]?.payload).toEqual({
      completedAt: "2026-08-25T17:05:00.000Z",
      durationSeconds: 45,
      addedLoadKg: 10,
      entryUnit: "kg",
    });

    // A retry while the old build still serves parks it again and loses nothing.
    const stillOld = server();
    stillOld.willAnswer(OLD_SERVER_REFUSAL());
    const afterReload = engineFor(reopened, stillOld);
    const again = await afterReload.retry(queued.sessionId);
    expect(again.sent).toBe(0);
    expect(again.failedGroups).toEqual([queued.sessionId]);
    expect(await countPendingOps(reopened)).toBe(2);
    afterReload.stop();

    // A compatible build is back: Retry sends the same two operations, once each.
    const compatible = server();
    const restored = engineFor(reopened, compatible);
    const outcome = await restored.retry(queued.sessionId);

    expect(outcome.sent).toBe(2);
    expect(outcome.failedGroups).toEqual([]);
    expect(compatible.ids()).toEqual([queued.hold.opId, queued.finish.opId]);
    expect(compatible.sent[0]).toEqual({
      operationId: queued.hold.opId,
      kind: "complete_set",
      entityId: "019b2a00-0000-7000-8000-00000000a003",
      payload: {
        completedAt: "2026-08-25T17:05:00.000Z",
        durationSeconds: 45,
        addedLoadKg: 10,
        entryUnit: "kg",
      },
    });
    expect(await countPendingOps(reopened)).toBe(0);
    expect(restored.getState()).toMatchObject({ pendingCount: 0, failedCount: 0 });
  });
});

describe("published state", () => {
  it("moves through saving to saved as the queue empties", async () => {
    const db = freshDb();
    const remote = server();
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    const engine = engineFor(db, remote);

    const seen: string[] = [];
    engine.subscribe((state) => seen.push(state.status));
    await engine.drain();

    expect(seen).toContain("saving");
    expect(seen.at(-1)).toBe("saved");
    expect(engine.getState()).toMatchObject({ status: "saved", pendingCount: 0 });
  });

  it("reports offline while a connection is missing and work is waiting", async () => {
    const db = freshDb();
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    const engine = engineFor(db, { isOnline: () => false });

    expect(await engine.refreshState()).toMatchObject({
      status: "offline",
      pendingCount: 1,
    });
  });

  it("surfaces a storage failure to a caller that awaits, and swallows it for one that cannot", async () => {
    const db = freshDb();
    const remote = server();
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    const engine = engineFor(db, remote);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    // The store itself fails — a quota, a database closed underneath the drain.
    // Nothing to do with the server, and not something a status branch covers.
    const broken = vi
      .spyOn(db.pendingOps, "get")
      .mockRejectedValue(new Error("QuotaExceededError"));

    await expect(engine.drain()).rejects.toThrow("QuotaExceededError");

    // A listener or a scheduled retry has nobody to hand the rejection to, so it
    // must not become an unhandled rejection at the top level.
    const stop = engine.start();
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    stop();

    broken.mockRestore();
    warn.mockRestore();

    // And the engine is not wedged: the in-flight handle was released, so a
    // later attempt against a working store still drains.
    expect((await engine.drain()).sent).toBe(1);
  });

  it("stops notifying an unsubscribed listener", async () => {
    const db = freshDb();
    const engine = engineFor(db, server());
    const listener = vi.fn();

    engine.subscribe(listener)();
    await engine.refreshState();

    expect(listener).not.toHaveBeenCalled();
  });
});

describe("triggers", () => {
  it("drains on reconnect and on returning to the foreground", async () => {
    const db = freshDb();
    const remote = server();
    const engine = engineFor(db, remote);
    const stop = engine.start();

    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(remote.sent).toHaveLength(1));

    await enqueueOperation(db, { operation: editSet(), queueGroup: "session-a" });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(remote.sent).toHaveLength(2));

    stop();

    // §5's triggers are redundant by design, so the one thing that must be true
    // is that stopping really stops: a detached engine still listening would
    // drain against a database its owner has closed.
    await enqueueOperation(db, { operation: finishSession(), queueGroup: "session-a" });
    window.dispatchEvent(new Event("online"));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(50);
    expect(remote.sent).toHaveLength(2);
  });

  it("reports the loss of connection as soon as the browser does, and stops listening when stopped", async () => {
    const db = freshDb();
    let online = true;
    const engine = engineFor(db, { ...server(), isOnline: () => online });
    const stop = engine.start();
    await vi.waitFor(() => expect(engine.getState().initialized).toBe(true));
    expect(engine.getState().reachable).toBe(true);

    online = false;
    window.dispatchEvent(new Event("offline"));
    await vi.waitFor(() => expect(engine.getState().reachable).toBe(false));

    online = true;
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(engine.getState().reachable).toBe(true));

    stop();
    const listener = vi.fn();
    engine.subscribe(listener);
    online = false;
    window.dispatchEvent(new Event("offline"));
    await vi.advanceTimersByTimeAsync(50);
    expect(listener).not.toHaveBeenCalled();
  });

  it("does not drain when the app went to the background", async () => {
    const db = freshDb();
    const remote = server();
    const engine = engineFor(db, remote);
    const stop = engine.start();
    await vi.waitFor(() => expect(engine.getState().pendingCount).toBe(0));

    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(50);

    expect(remote.sent).toHaveLength(0);
    hidden.mockRestore();
    stop();
  });
});

/**
 * Two refreshes in the air at once.
 *
 * Not an edge case: a drain finishing while the screen is refocused is the
 * ordinary way it happens, and a second tab signed in as the same user makes it
 * two runtimes writing one IndexedDB. Whichever response was asked for LAST is
 * the only one allowed to land, however the network orders their replies.
 */
describe("overlapping snapshot refreshes", () => {
  /** A fetch the test can hold open, and that says when it was called. */
  function heldSnapshot() {
    let settle: (value: unknown) => void = () => {};
    let fail: (error: unknown) => void = () => {};
    let began: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      began = resolve;
    });

    return {
      started,
      fetchSnapshot: () => {
        began();
        return new Promise<unknown>((resolve, reject) => {
          settle = resolve;
          fail = reject;
        });
      },
      answer(payload: WorkoutSnapshotPayload) {
        settle(payload);
      },
      reject(error: Error) {
        fail(error);
      },
    };
  }

  it("discards an older response that arrives after a newer one, across tabs", async () => {
    const db = freshDb();
    const other = secondTab(db);
    const older = heldSnapshot();
    const newer = heldSnapshot();

    const first = engineFor(db, {
      fetchSnapshot: older.fetchSnapshot,
    }).refreshSnapshot();
    // The reservation is taken before the request goes out, so a started fetch
    // means this refresh already holds its generation.
    await older.started;
    const second = engineFor(other, {
      fetchSnapshot: newer.fetchSnapshot,
    }).refreshSnapshot();
    await newer.started;

    newer.answer(snapshotPayload(180));
    expect(await second).toEqual(snapshotPayload(180));

    older.answer(snapshotPayload(120));

    // The overtaken response is not returned to its caller and never reaches
    // the disk, so the cache keeps the newer copy.
    expect(await first).toBeNull();
    expect(await readSnapshot(db)).toEqual(snapshotPayload(180));
  });

  it("does not revive an older response when the newer request fails", async () => {
    const db = freshDb();
    await engineFor(db, {
      fetchSnapshot: () => Promise.resolve(snapshotPayload(240)),
    }).refreshSnapshot();

    const older = heldSnapshot();
    const newer = heldSnapshot();

    const first = engineFor(db, {
      fetchSnapshot: older.fetchSnapshot,
    }).refreshSnapshot();
    await older.started;
    const second = engineFor(db, {
      fetchSnapshot: newer.fetchSnapshot,
    }).refreshSnapshot();
    await newer.started;

    newer.reject(new TypeError("Failed to fetch"));
    await expect(second).rejects.toThrow(/Failed to fetch/);

    older.answer(snapshotPayload(120));

    expect(await first).toBeNull();
    // The copy the device already had, not the stale response that lost the
    // race: a failed refresh keeps the last committed copy and nothing else.
    expect(await readSnapshot(db)).toEqual(snapshotPayload(240));
  });

  it("refreshes for a productive group while an unrelated group is parked", async () => {
    const db = freshDb();
    const remote = server();
    const fetchSnapshot = vi.fn(() => Promise.resolve(snapshotPayload()));
    // The session is parked from an earlier attempt and needs a person; the
    // check-in behind it is unrelated and drains normally.
    const parked = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    await markFailed(db, parked.seq, { error: "Refused.", now: 1_700_000_000_000 });
    await enqueueOperation(db, { operation: checkin(), queueGroup: "checkin" });

    const outcome = await engineFor(db, {
      postOperation: remote.postOperation,
      fetchSnapshot,
    }).drain();

    expect(outcome.sent).toBe(1);
    expect(outcome.failedGroups).toEqual(["session-a"]);
    // No global pending gate: the group that reached the server refreshes.
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);
    expect(await readSnapshot(db)).toEqual(snapshotPayload());
    // And the parked work is still parked, not cleared by the refresh.
    expect(await countPendingOps(db)).toBe(1);
  });

  it("reports a drain in flight only while one is running", async () => {
    const db = freshDb();
    const remote = server();
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    const engine = engineFor(db, remote);

    expect(engine.isDraining()).toBe(false);

    const draining = engine.drain();
    expect(engine.isDraining()).toBe(true);

    await draining;
    expect(engine.isDraining()).toBe(false);
  });
});
