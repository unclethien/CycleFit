import "fake-indexeddb/auto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createOfflineDb, type OfflineDb } from "@/lib/offline/db";
import { countPendingOps, enqueueOperation } from "@/lib/offline/queue";
import {
  RequestCancelledError,
  RequestDeadlineError,
  requestDeadlineMs,
  runWithDeadline,
  SYNC_REQUEST_DEADLINE_MS,
} from "@/lib/offline/request-deadline";
import {
  createSyncEngine,
  type RequestOptions,
  type SyncEngine,
} from "@/lib/offline/sync-engine";
import type { WorkoutOperation } from "@/lib/workouts/operations";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";

import { completeSet, editSet } from "../fixtures/offline-operations";

/**
 * A request that never comes back must not hold the queue (docs/OFFLINE_SYNC.md,
 * "Request deadline").
 *
 * The send is injected as a promise that never settles, which is what a stalled
 * radio looks like from here: no response, no error, no end. What each test
 * proves is what the engine does about it — free the drain, keep the operation
 * queued under its own id, and send it again — not anything about `fetch`.
 */

let opened: OfflineDb[] = [];
let engines: SyncEngine[] = [];
let counter = 0;

function freshDb(): OfflineDb {
  const db = createOfflineDb(`offline-deadline-test-${++counter}`);
  opened.push(db);
  return db;
}

const snapshot: WorkoutSnapshotPayload = {
  activeSession: null,
  todayPlan: null,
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

function engineFor(
  db: OfflineDb,
  overrides: Partial<Parameters<typeof createSyncEngine>[0]>,
): SyncEngine {
  const engine = createSyncEngine({
    db,
    fetchSnapshot: () => Promise.resolve(snapshot),
    isOnline: () => true,
    now: () => 1_700_000_000_000,
    ...overrides,
  });
  engines.push(engine);
  return engine;
}

/** Resolves once `condition` holds, letting IndexedDB's own scheduling run. */
async function until(condition: () => boolean): Promise<void> {
  await vi.waitFor(() => expect(condition()).toBe(true), { timeout: 5_000 });
}

/**
 * A server whose first `hangs` answers never arrive, and whose later ones are
 * 200s. Records the signal each request was given.
 */
function stalledServer(hangs: number) {
  const sent: WorkoutOperation[] = [];
  const signals: AbortSignal[] = [];

  const postOperation = vi.fn(
    (operation: WorkoutOperation, { signal }: RequestOptions): Promise<unknown> => {
      sent.push(operation);
      signals.push(signal);
      if (sent.length <= hangs) return new Promise<never>(() => {});
      return Promise.resolve({ ok: true });
    },
  );

  return { postOperation, sent, signals, ids: () => sent.map((o) => o.operationId) };
}

beforeEach(() => {
  // Surgical, like the drain's own suite: faking the whole clock breaks
  // fake-indexeddb's scheduling.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const engine of engines) engine.stop();
  vi.clearAllTimers();
  vi.useRealTimers();
  // Stopping cancels what is on the wire; wait for the sweeps that were sending
  // to unwind rather than start another, which would wait out a stalled stub.
  await vi.waitFor(
    () => expect(engines.some((engine) => engine.isDraining())).toBe(false),
    {
      timeout: 5_000,
    },
  );
  engines = [];

  for (const db of opened) {
    db.close();
    await db.delete();
  }
  opened = [];
});

describe("a request that never settles", () => {
  it("frees the drain at the deadline and sends the same operation id next time", async () => {
    const db = freshDb();
    const remote = stalledServer(1);
    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const engine = engineFor(db, { postOperation: remote.postOperation });

    const first = engine.drain();
    await until(() => remote.sent.length === 1);
    expect(engine.isDraining()).toBe(true);

    await vi.advanceTimersByTimeAsync(SYNC_REQUEST_DEADLINE_MS);
    const outcome = await first;

    // The drain is over and said why; nothing was parked or dropped.
    expect(outcome).toMatchObject({
      sent: 0,
      retryGroups: ["session-a"],
      failedGroups: [],
    });
    expect(engine.isDraining()).toBe(false);
    expect(remote.signals[0]!.aborted).toBe(true);
    expect(await db.pendingOps.get(queued.seq)).toMatchObject({
      status: "pending",
      opId: queued.opId,
      attempts: 1,
    });

    // A timeout reads as no connection, not as an error to act on.
    expect(engine.getState()).toMatchObject({ status: "offline", reachable: false });
    expect(engine.getState().failedCount).toBe(0);
    expect(engine.pendingRetryDelayMs()).toBe(1_000);

    await engine.drain();

    expect(remote.ids()).toEqual([queued.opId, queued.opId]);
    expect(await countPendingOps(db)).toBe(0);
  });

  it("is retried by the engine's own backoff, with no trigger from outside", async () => {
    const db = freshDb();
    const remote = stalledServer(1);
    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const engine = engineFor(db, { postOperation: remote.postOperation });

    const first = engine.drain();
    await until(() => remote.sent.length === 1);
    await vi.advanceTimersByTimeAsync(SYNC_REQUEST_DEADLINE_MS);
    await first;

    await vi.advanceTimersByTimeAsync(1_000);
    await until(() => remote.sent.length === 2);

    expect(remote.ids()).toEqual([queued.opId, queued.opId]);
    await until(() => !engine.isDraining());
    expect(await countPendingOps(db)).toBe(0);
  });

  it("does not time out a request that answers in time, and leaves no timer behind", async () => {
    const db = freshDb();
    const remote = stalledServer(0);
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    const engine = engineFor(db, { postOperation: remote.postOperation });

    const outcome = await engine.drain();

    expect(outcome).toMatchObject({ sent: 1, retryGroups: [], failedGroups: [] });
    expect(remote.signals[0]!.aborted).toBe(false);
    expect(engine.getState().status).toBe("saved");
    expect(vi.getTimerCount()).toBe(0);

    // Advancing past the deadline cancels nothing that is already done.
    await vi.advanceTimersByTimeAsync(SYNC_REQUEST_DEADLINE_MS * 2);
    expect(remote.signals[0]!.aborted).toBe(false);
  });

  it("gives a batch the same deadline and keeps every operation under its id", async () => {
    const db = freshDb();
    const first = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const second = await enqueueOperation(db, {
      operation: editSet(),
      queueGroup: "session-a",
    });

    const batches: string[][] = [];
    const postOperations = vi.fn((operations: WorkoutOperation[]) => {
      batches.push(operations.map((operation) => operation.operationId));
      if (batches.length === 1) return new Promise<never>(() => {});
      return Promise.resolve({
        applied: operations.map((operation) => ({
          operationId: operation.operationId,
          result: {
            kind: operation.kind,
            entityId: operation.entityId,
            appliedAt: "2026-08-25T17:05:00.000Z",
            detail: null,
          },
        })),
        stopped: null,
      });
    });
    const engine = engineFor(db, {
      postOperation: () => Promise.resolve({ ok: true }),
      postOperations: postOperations as never,
    });

    const attempt = engine.drain();
    await until(() => batches.length === 1);
    await vi.advanceTimersByTimeAsync(SYNC_REQUEST_DEADLINE_MS);
    const outcome = await attempt;

    expect(outcome.retryGroups).toEqual(["session-a"]);
    expect(await db.pendingOps.toArray()).toEqual([
      expect.objectContaining({ status: "pending", opId: first.opId }),
      expect.objectContaining({ status: "pending", opId: second.opId }),
    ]);

    await engine.drain();

    expect(batches).toEqual([
      [first.opId, second.opId],
      [first.opId, second.opId],
    ]);
    expect(await countPendingOps(db)).toBe(0);
  });

  it("gives a snapshot refresh the deadline too, and keeps the drain's work delivered", async () => {
    const db = freshDb();
    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    let snapshotSignal: AbortSignal | undefined;
    const engine = engineFor(db, {
      postOperation: () => Promise.resolve({ ok: true }),
      fetchSnapshot: ({ signal }) => {
        snapshotSignal = signal;
        return new Promise<never>(() => {});
      },
    });

    const attempt = engine.drain();
    await until(() => snapshotSignal !== undefined);
    expect(engine.isDraining()).toBe(true);

    await vi.advanceTimersByTimeAsync(SYNC_REQUEST_DEADLINE_MS);
    const outcome = await attempt;

    expect(snapshotSignal!.aborted).toBe(true);
    expect(outcome.sent).toBe(1);
    expect(await db.pendingOps.get(queued.seq)).toBeUndefined();
    expect(engine.getState().snapshotStale).toBe(true);
    expect(engine.isDraining()).toBe(false);
  });
});

describe("a response whose body never finishes", () => {
  /**
   * `fetch` as a browser has it: the headers arrive, the body is a stream that
   * only ends when the request's own signal aborts it.
   */
  function fetchWithStalledBody() {
    const calls: { url: string; body: unknown; signal: AbortSignal | undefined }[] = [];

    const stub = vi.fn((url: string, init?: RequestInit): Promise<Response> => {
      const signal = init?.signal ?? undefined;
      calls.push({
        url,
        body: JSON.parse(String(init!.body)),
        signal,
      });

      if (calls.length > 1) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }

      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          signal?.addEventListener("abort", () =>
            controller.error(
              new DOMException("The operation was aborted.", "AbortError"),
            ),
          );
        },
      });
      return Promise.resolve(
        new Response(body, {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    return { stub, calls };
  }

  it("aborts the read at the deadline and re-sends the operation under the same id", async () => {
    const db = freshDb();
    const fake = fetchWithStalledBody();
    vi.stubGlobal("fetch", fake.stub);
    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    // No injected sender: this is the engine's own network path.
    const engine = createSyncEngine({
      db,
      queueOwnerId: "user-a",
      fetchSnapshot: () => Promise.resolve(snapshot),
      isOnline: () => true,
      now: () => 1_700_000_000_000,
    });
    engines.push(engine);

    const first = engine.drain();
    await until(() => fake.calls.length === 1);
    expect(fake.calls[0]!.url).toBe("/api/workouts/ops");

    await vi.advanceTimersByTimeAsync(SYNC_REQUEST_DEADLINE_MS);
    const outcome = await first;

    expect(outcome.retryGroups).toEqual(["session-a"]);
    expect(fake.calls[0]!.signal?.aborted).toBe(true);
    expect(engine.isDraining()).toBe(false);
    expect(await db.pendingOps.get(queued.seq)).toMatchObject({
      status: "pending",
      opId: queued.opId,
    });
    expect(engine.getState().status).toBe("offline");

    await engine.drain();

    expect(
      fake.calls.map((call) => (call.body as WorkoutOperation).operationId),
    ).toEqual([queued.opId, queued.opId]);
    expect(await countPendingOps(db)).toBe(0);
  });
});

describe("stopping the engine", () => {
  it("aborts the request on the wire, releases the row untouched and arms nothing", async () => {
    const db = freshDb();
    const remote = stalledServer(1);
    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const engine = engineFor(db, { postOperation: remote.postOperation });

    const attempt = engine.drain();
    await until(() => remote.sent.length === 1);

    engine.stop();
    await attempt;

    expect(remote.signals[0]!.aborted).toBe(true);
    expect(engine.isDraining()).toBe(false);
    // Not an attempt, not an error, and no backoff: stopping is not a failure.
    expect(await db.pendingOps.get(queued.seq)).toMatchObject({
      status: "pending",
      opId: queued.opId,
      attempts: 0,
      lastError: null,
    });
    expect(engine.pendingRetryDelayMs()).toBeNull();
    expect(engine.getState().failedCount).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not move on to another group once stopped", async () => {
    const db = freshDb();
    const remote = stalledServer(1);
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-b" });
    const engine = engineFor(db, { postOperation: remote.postOperation });

    const attempt = engine.drain();
    await until(() => remote.sent.length === 1);
    engine.stop();
    await attempt;

    expect(remote.sent).toHaveLength(1);
    expect(await countPendingOps(db)).toBe(2);
  });

  it("can be drained again afterwards, under the same operation id", async () => {
    const db = freshDb();
    const remote = stalledServer(1);
    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const engine = engineFor(db, { postOperation: remote.postOperation });

    const attempt = engine.drain();
    await until(() => remote.sent.length === 1);
    engine.stop();
    await attempt;

    const outcome = await engine.drain();

    expect(outcome.sent).toBe(1);
    expect(remote.ids()).toEqual([queued.opId, queued.opId]);
    expect(remote.signals[1]!.aborted).toBe(false);
    expect(await countPendingOps(db)).toBe(0);
  });

  it("can be started again afterwards", async () => {
    const db = freshDb();
    const remote = stalledServer(1);
    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const engine = engineFor(db, { postOperation: remote.postOperation });

    const stopFirst = engine.start();
    await until(() => remote.sent.length === 1);
    stopFirst();
    await until(() => !engine.isDraining());

    const stopSecond = engine.start();
    await until(() => remote.sent.length === 2);
    await until(() => !engine.isDraining());
    stopSecond();

    expect(remote.ids()).toEqual([queued.opId, queued.opId]);
    expect(await countPendingOps(db)).toBe(0);
  });

  it("a drain asked for while the stopped one unwinds still runs afterwards", async () => {
    const db = freshDb();
    const remote = stalledServer(1);
    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const engine = engineFor(db, { postOperation: remote.postOperation });

    const attempt = engine.drain();
    await until(() => remote.sent.length === 1);

    engine.stop();
    const requested = engine.drain();
    await Promise.all([attempt, requested]);

    expect(remote.ids()).toEqual([queued.opId, queued.opId]);
    expect(await countPendingOps(db)).toBe(0);
  });
});

describe("the deadline itself", () => {
  it("stays at the base for an ordinary change and grows only for a large body", () => {
    expect(requestDeadlineMs()).toBe(SYNC_REQUEST_DEADLINE_MS);
    expect(requestDeadlineMs(64 * 1024)).toBe(SYNC_REQUEST_DEADLINE_MS);
    // 24 MiB at the assumed floor of 128 KiB/s is about three more minutes.
    expect(requestDeadlineMs(24 * 1024 * 1024)).toBeGreaterThan(190_000);
    expect(requestDeadlineMs(24 * 1024 * 1024)).toBeLessThan(220_000);
  });

  it("rejects with a deadline error even when the work ignores its signal", async () => {
    const attempt = runWithDeadline(() => new Promise<never>(() => {}), {
      deadlineMs: 500,
    });
    const settled = expect(attempt).rejects.toBeInstanceOf(RequestDeadlineError);

    await vi.advanceTimersByTimeAsync(500);
    await settled;
  });

  it("rejects with a cancellation, at once, when already cancelled", async () => {
    const cancel = new AbortController();
    cancel.abort();
    const work = vi.fn(() => Promise.resolve(1));

    await expect(
      runWithDeadline(work, { cancel: cancel.signal }),
    ).rejects.toBeInstanceOf(RequestCancelledError);
    expect(work).not.toHaveBeenCalled();
  });
});
