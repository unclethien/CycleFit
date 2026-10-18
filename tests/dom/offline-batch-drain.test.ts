import "fake-indexeddb/auto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createOfflineDb, type OfflineDb } from "@/lib/offline/db";
import { countPendingOps, enqueueOperation, listAllOps } from "@/lib/offline/queue";
import { createSyncEngine, type SyncEngine } from "@/lib/offline/sync-engine";
import { HttpError } from "@/lib/query/client";
import {
  MAX_BATCH_OPERATIONS,
  type OperationBatchResponse,
} from "@/lib/workouts/operation-batch";
import type { WorkoutOperation } from "@/lib/workouts/operations";

import {
  checkin,
  completeSet,
  finishSession,
  startSession,
} from "../fixtures/offline-operations";

/**
 * The drain sending a group's waiting operations in batches
 * (docs/OFFLINE_SYNC.md §6).
 *
 * A batch has to end every operation the way a single send would have: removed
 * when applied, parked or retried by the status the server reported for it, and
 * left exactly as it was when the server never reached it. Order never changes,
 * and a server with no batch route is served the same operations one at a time.
 */

let opened: OfflineDb[] = [];
let engines: SyncEngine[] = [];
let counter = 0;

function freshDb(): OfflineDb {
  const db = createOfflineDb(`offline-batch-test-${++counter}`);
  opened.push(db);
  return db;
}

type BatchAnswer = (operations: WorkoutOperation[]) => OperationBatchResponse | Error;

/** Both routes of a fake server; the batch answer is scripted per test. */
function remote(batchAnswer?: BatchAnswer) {
  const singles: WorkoutOperation[] = [];
  const batches: WorkoutOperation[][] = [];

  const postOperation = vi.fn((operation: WorkoutOperation): Promise<unknown> => {
    singles.push(operation);
    return Promise.resolve({ ok: true });
  });

  const postOperations = vi.fn(
    (operations: WorkoutOperation[]): Promise<OperationBatchResponse> => {
      batches.push(operations);
      const answer: OperationBatchResponse | Error = batchAnswer
        ? batchAnswer(operations)
        : {
            applied: operations.map((operation) => ({
              operationId: operation.operationId,
            })),
            stopped: null,
          };
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  );

  return {
    postOperation,
    postOperations,
    singles,
    batches,
    requests: () => postOperation.mock.calls.length + postOperations.mock.calls.length,
  };
}

function engineFor(db: OfflineDb, server: ReturnType<typeof remote>): SyncEngine {
  const engine = createSyncEngine({
    db,
    postOperation: server.postOperation,
    postOperations: server.postOperations,
    fetchSnapshot: () =>
      Promise.resolve({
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
      }),
    isOnline: () => true,
    now: () => 1_700_000_000_000,
  });
  engines.push(engine);
  return engine;
}

async function queue(
  db: OfflineDb,
  operations: WorkoutOperation[],
  group = "session-a",
) {
  const rows = [];
  for (const operation of operations) {
    rows.push(await enqueueOperation(db, { operation, queueGroup: group }));
  }
  return rows;
}

const sets = (count: number) => Array.from({ length: count }, () => completeSet());

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(async () => {
  for (const engine of engines) engine.stop();
  vi.clearAllTimers();
  vi.useRealTimers();
  await Promise.all(engines.map((engine) => engine.drain().catch(() => undefined)));
  engines = [];

  for (const db of opened) {
    db.close();
    await db.delete();
  }
  opened = [];
});

describe("a group with several operations waiting", () => {
  it("sends fifty operations in at most two requests", async () => {
    const db = freshDb();
    const server = remote();
    const start = startSession();
    await queue(db, [start, ...sets(49)]);

    const outcome = await engineFor(db, server).drain();

    expect(outcome.sent).toBe(50);
    // The start goes on its own; the forty-nine sets behind it share one request.
    expect(server.requests()).toBeLessThanOrEqual(2);
    expect(server.singles.map((operation) => operation.operationId)).toEqual([
      start.operationId,
    ]);
    expect(server.batches).toHaveLength(1);
    expect(server.batches[0]).toHaveLength(49);
    expect(await countPendingOps(db)).toBe(0);
  });

  it("keeps the order of the queue across batches", async () => {
    const db = freshDb();
    const server = remote();
    const operations = sets(MAX_BATCH_OPERATIONS * 2 + 20);
    await queue(db, operations);

    await engineFor(db, server).drain();

    expect(server.batches.map((batch) => batch.length)).toEqual([
      MAX_BATCH_OPERATIONS,
      MAX_BATCH_OPERATIONS,
      20,
    ]);
    expect(server.batches.flat().map((operation) => operation.operationId)).toEqual(
      operations.map((operation) => operation.operationId),
    );
    expect(server.singles).toEqual([]);
  });

  it("never puts a workout start in a batch", async () => {
    const db = freshDb();
    const server = remote();
    const operations = [...sets(2), startSession(), ...sets(2)];
    await queue(db, operations);

    await engineFor(db, server).drain();

    expect(server.singles.map((operation) => operation.kind)).toEqual([
      "start_session",
    ]);
    expect(server.batches.map((batch) => batch.length)).toEqual([2, 2]);
    expect(await countPendingOps(db)).toBe(0);
  });

  it("sends a lone operation the way it always was", async () => {
    const db = freshDb();
    const server = remote();
    await queue(db, [completeSet()]);

    await engineFor(db, server).drain();

    expect(server.singles).toHaveLength(1);
    expect(server.postOperations).not.toHaveBeenCalled();
  });

  it("batches each group on its own", async () => {
    const db = freshDb();
    const server = remote();
    await queue(db, sets(3), "session-a");
    await queue(db, [checkin(), checkin({ date: "2026-08-26" })], "checkin");

    const outcome = await engineFor(db, server).drain();

    expect(outcome.sent).toBe(5);
    expect(server.batches.map((batch) => batch.length)).toEqual([3, 2]);
  });

  it("is not used by an engine that was only given a single-operation sender", async () => {
    const db = freshDb();
    const server = remote();
    await queue(db, sets(3));
    const engine = createSyncEngine({
      db,
      postOperation: server.postOperation,
      fetchSnapshot: () => Promise.reject(new Error("no snapshot here")),
      isOnline: () => true,
    });
    engines.push(engine);

    await engine.drain();

    expect(server.singles).toHaveLength(3);
    expect(server.postOperations).not.toHaveBeenCalled();
  });
});

describe("a batch the server stops partway", () => {
  it("removes what was applied and parks the operation it stopped at", async () => {
    const db = freshDb();
    const operations = sets(5);
    const server = remote((sent) => ({
      applied: sent
        .slice(0, 2)
        .map((operation) => ({ operationId: operation.operationId })),
      stopped: {
        operationId: sent[2]!.operationId,
        status: 409,
        code: "conflict",
        message: "Already completed.",
      },
    }));
    const rows = await queue(db, operations);

    const outcome = await engineFor(db, server).drain();

    expect(outcome.sent).toBe(2);
    expect(outcome.failedGroups).toEqual(["session-a"]);

    const left = await listAllOps(db);
    expect(left.map((row) => row.opId)).toEqual(rows.slice(2).map((row) => row.opId));
    expect(left[0]).toMatchObject({
      status: "failed",
      lastError: "Already completed.",
      lastErrorCode: "conflict",
    });
    // Never looked at by the server, so no attempt and no error to show.
    for (const behind of left.slice(1)) {
      expect(behind).toMatchObject({ status: "pending", attempts: 0, lastError: null });
      expect(behind.sendingOwner ?? null).toBeNull();
    }
  });

  it("retries an operation the server could not save, and the ones behind it", async () => {
    const db = freshDb();
    const server = remote((sent) => ({
      applied: [{ operationId: sent[0]!.operationId }],
      stopped: {
        operationId: sent[1]!.operationId,
        status: 500,
        code: "internal_error",
        message: "The change could not be saved.",
      },
    }));
    await queue(db, sets(4));

    const outcome = await engineFor(db, server).drain();

    expect(outcome.retryGroups).toEqual(["session-a"]);
    const left = await listAllOps(db);
    expect(left).toHaveLength(3);
    expect(left[0]).toMatchObject({ status: "pending", attempts: 1 });
    expect(left[1]).toMatchObject({ status: "pending", attempts: 0 });
  });

  it("does not send the operations behind a parked one", async () => {
    const db = freshDb();
    const server = remote((sent) => ({
      applied: [],
      stopped: {
        operationId: sent[0]!.operationId,
        status: 404,
        code: "not_found",
        message: "No such set.",
      },
    }));
    await queue(db, [...sets(3), finishSession()]);

    const engine = engineFor(db, server);
    await engine.drain();
    await engine.drain();

    // A parked operation blocks its group; the second drain sends nothing.
    expect(server.postOperations).toHaveBeenCalledTimes(1);
    expect(await countPendingOps(db)).toBe(4);
  });

  it("holds the whole queue for sign-in when an operation is answered 401", async () => {
    const db = freshDb();
    const server = remote((sent) => ({
      applied: [],
      stopped: {
        operationId: sent[0]!.operationId,
        status: 401,
        code: "unauthorized",
        message: "Sign in required.",
      },
    }));
    await queue(db, sets(3));

    const outcome = await engineFor(db, server).drain();

    expect(outcome.reauthRequired).toBe(true);
    const left = await listAllOps(db);
    expect(left.map((row) => row.status)).toEqual(["pending", "pending", "pending"]);
  });
});

describe("a batch request that fails as a whole", () => {
  it("retries from the first operation and leaves the others untouched on a 503", async () => {
    const db = freshDb();
    const server = remote(() => new HttpError(503, "Unavailable."));
    await queue(db, sets(3));

    const outcome = await engineFor(db, server).drain();

    expect(outcome.retryGroups).toEqual(["session-a"]);
    const left = await listAllOps(db);
    expect(left.map((row) => [row.status, row.attempts])).toEqual([
      ["pending", 1],
      ["pending", 0],
      ["pending", 0],
    ]);
    expect(server.singles).toEqual([]);
  });

  it("reports Offline, not a refusal, when the request never arrived", async () => {
    const db = freshDb();
    const server = remote(() => new TypeError("Failed to fetch"));
    await queue(db, sets(3));
    const engine = engineFor(db, server);

    await engine.drain();

    expect(engine.getState().reachable).toBe(false);
    expect((await listAllOps(db)).every((row) => row.status === "pending")).toBe(true);
  });

  it("holds the queue for sign-in on a 401 for the request", async () => {
    const db = freshDb();
    const server = remote(() => new HttpError(401, "Sign in required."));
    await queue(db, sets(3));

    const outcome = await engineFor(db, server).drain();

    expect(outcome.reauthRequired).toBe(true);
    expect((await listAllOps(db)).map((row) => row.status)).toEqual([
      "pending",
      "pending",
      "pending",
    ]);
  });

  it("falls back to one at a time when the server has no batch route", async () => {
    const db = freshDb();
    const server = remote(() => new HttpError(404, "Not found."));
    const operations = sets(4);
    await queue(db, operations);
    const engine = engineFor(db, server);

    const outcome = await engine.drain();

    expect(outcome.sent).toBe(4);
    expect(server.singles.map((operation) => operation.operationId)).toEqual(
      operations.map((operation) => operation.operationId),
    );
    expect(await countPendingOps(db)).toBe(0);

    // Learned once for the life of the engine, not asked again on every drain.
    await queue(db, sets(3));
    await engine.drain();
    expect(server.postOperations).toHaveBeenCalledTimes(1);
    expect(server.singles).toHaveLength(7);
  });

  it("falls back for a 405, and for a 413 or 400 against the envelope", async () => {
    for (const status of [405, 413, 400]) {
      const db = freshDb();
      const server = remote(() => new HttpError(status, "No."));
      await queue(db, sets(3));

      const outcome = await engineFor(db, server).drain();

      expect(outcome.sent).toBe(3);
      expect(server.singles).toHaveLength(3);
    }
  });

  it("asks for a batch again on the next drain after a 400 or 413, unlike a missing route", async () => {
    for (const status of [400, 413]) {
      const db = freshDb();
      let answers = 0;
      const server = remote((operations) => {
        answers += 1;
        return answers === 1
          ? new HttpError(status, "Refused.")
          : {
              applied: operations.map((operation) => ({
                operationId: operation.operationId,
              })),
              stopped: null,
            };
      });
      await queue(db, sets(3));
      const engine = engineFor(db, server);

      // The refused batch is sent one at a time, and is not tried again inside
      // this drain.
      expect((await engine.drain()).sent).toBe(3);
      expect(server.postOperations).toHaveBeenCalledTimes(1);
      expect(server.singles).toHaveLength(3);

      // A one-off answer does not turn batching off for the life of the engine.
      await queue(db, sets(3));
      expect((await engine.drain()).sent).toBe(3);
      expect(server.postOperations).toHaveBeenCalledTimes(2);
      expect(server.singles).toHaveLength(3);
    }
  });

  it("parks nothing for a refusal of the batch itself, only of an operation", async () => {
    const db = freshDb();
    const server = remote(() => new HttpError(400, "Request body failed validation."));
    await queue(db, sets(3));

    await engineFor(db, server).drain();

    // The batch was refused, so the single route is what judges each of them.
    expect((await listAllOps(db)).filter((row) => row.status === "failed")).toEqual([]);
  });

  it("does not trust an answer that does not describe the batch", async () => {
    const db = freshDb();
    const server = remote((sent) => ({
      applied: [{ operationId: sent[1]!.operationId }],
      stopped: null,
    }));
    await queue(db, sets(3));

    const outcome = await engineFor(db, server).drain();

    // Deleting rows on a count that does not line up would lose work the server
    // never saw.
    expect(outcome.sent).toBe(0);
    expect(outcome.retryGroups).toEqual(["session-a"]);
    expect(await countPendingOps(db)).toBe(3);
  });

  it("does not trust an answer that claims everything while naming a stop", async () => {
    const db = freshDb();
    const server = remote((sent) => ({
      applied: sent.map((operation) => ({ operationId: operation.operationId })),
      stopped: {
        operationId: sent[0]!.operationId,
        status: 409,
        message: "Already.",
      },
    }));
    await queue(db, sets(3));

    const outcome = await engineFor(db, server).drain();

    expect(outcome.sent).toBe(0);
    expect(await countPendingOps(db)).toBe(3);
  });
});

describe("the engine's own transport", () => {
  const OWNER = "01936b3c-0000-7000-8000-0000000000aa";

  function network(answer: (url: string) => Response) {
    const urls: string[] = [];
    const headers: Record<string, string>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        urls.push(url);
        headers.push((init?.headers ?? {}) as Record<string, string>);
        if (url.startsWith("/api/workouts/snapshot")) {
          return Promise.resolve(new Response("{}", { status: 500 }));
        }
        return Promise.resolve(answer(url));
      }),
    );
    return { urls, headers };
  }

  function realEngine(db: OfflineDb): SyncEngine {
    const engine = createSyncEngine({
      db,
      queueOwnerId: OWNER,
      isOnline: () => true,
      now: () => 1_700_000_000_000,
    });
    engines.push(engine);
    return engine;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("posts a waiting group to the batch route under the queue owner", async () => {
    const db = freshDb();
    const operations = sets(3);
    await queue(db, operations);
    const wire = network(() =>
      Response.json({
        applied: operations.map((operation) => ({
          operationId: operation.operationId,
        })),
        stopped: null,
      }),
    );

    const outcome = await realEngine(db).drain();

    expect(outcome.sent).toBe(3);
    expect(wire.urls.filter((url) => url.startsWith("/api/workouts/ops"))).toEqual([
      "/api/workouts/ops/batch",
    ]);
    expect(wire.headers[0]).toMatchObject({ "x-cyclefit-queue-owner": OWNER });
  });

  it("falls back to the single route when the batch route is missing", async () => {
    const db = freshDb();
    await queue(db, sets(3));
    const wire = network((url) =>
      url === "/api/workouts/ops/batch"
        ? Response.json(
            { error: { code: "not_found", message: "No." } },
            { status: 404 },
          )
        : Response.json({ ok: true }),
    );

    const outcome = await realEngine(db).drain();

    expect(outcome.sent).toBe(3);
    expect(wire.urls.filter((url) => url.startsWith("/api/workouts/ops"))).toEqual([
      "/api/workouts/ops/batch",
      "/api/workouts/ops",
      "/api/workouts/ops",
      "/api/workouts/ops",
    ]);
  });

  it("reads an answer that is not the batch contract as a retryable failure", async () => {
    const db = freshDb();
    await queue(db, sets(2));
    network(() => Response.json({ hello: "from a proxy" }));

    const outcome = await realEngine(db).drain();

    expect(outcome.sent).toBe(0);
    expect(outcome.retryGroups).toEqual(["session-a"]);
    expect(await countPendingOps(db)).toBe(2);
  });
});
