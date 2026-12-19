import "fake-indexeddb/auto";

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uuidv7 } from "uuidv7";
import { and, eq } from "drizzle-orm";

import { createOfflineDb, readSnapshot, type OfflineDb } from "@/lib/offline/db";
import {
  countPendingOps,
  discardQueueGroup,
  enqueueOperation,
  keepAsSecondWorkout,
  listAllOps,
} from "@/lib/offline/queue";
import { createSyncEngine, type SyncEngine } from "@/lib/offline/sync-engine";
import type * as ModalityModule from "@/lib/workouts/modality";
import { db, pool } from "@/server/db/client";
import { clientOperations, setLogs, users, workoutSessions } from "@/server/db/schema";
import { getWorkoutSnapshot } from "@/server/services/workout-snapshot";
import { apiError } from "@/server/http/request";

import {
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import {
  buildStartSession,
  plannedForDay,
  resetWorkouts,
  seedPlan,
  type SeededPlan,
} from "../fixtures/workout-plan";
import { checkin } from "../fixtures/offline-operations";

/**
 * The offline queue against the real endpoints (docs/OFFLINE_SYNC.md §6, §7).
 *
 * The jsdom suite proves the drain's branches against an injected server. This
 * one proves the contract: that the statuses those branches depend on are the
 * statuses `POST /api/workouts/ops` actually returns, and that a redelivery does
 * to real Postgres what the ledger promises.
 *
 * A queue tested only against a mocked fetch is a queue that has never met the
 * thing it exists to talk to. So nothing is stubbed here but the auth guard, and
 * that only so a signed-in caller can exist without a passkey ceremony —
 * `fetch` itself is pointed at the Route Handler functions, which means the
 * engine's own default `postOperation`, the real `fetchJson`, the real
 * `HttpError` mapping, validation, the ledger, the appliers and the database are
 * all in the path.
 */

const signedInUser = { id: "", displayName: "Lifter", isAdmin: false };
let authenticated = true;

vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () =>
    Promise.resolve(
      authenticated
        ? { ok: true, user: signedInUser }
        : { ok: false, response: apiError("unauthorized", "Sign in required.") },
    ),
}));

/**
 * Which build answers: today's, or the image the release rolls back to, whose
 * isometric variant recorded seconds only and so refuses a hold's added
 * weight. Only the variant table differs, so the rollback is the real
 * validation and the real 409, not a scripted reply.
 */
const serverBuild = vi.hoisted(() => ({ beforeWeightedHolds: false }));

vi.mock("@/lib/workouts/modality", async (importOriginal) => {
  const actual = await importOriginal<typeof ModalityModule>();
  return {
    ...actual,
    setVariantFor: (input: Parameters<typeof actual.setVariantFor>[0]) => {
      const variant = actual.setVariantFor(input);
      return serverBuild.beforeWeightedHolds && variant.kind === "isometric"
        ? { kind: variant.kind, fields: ["duration"] as const }
        : variant;
    },
  };
});

const { POST: postOperationRoute } = await import("@/app/api/workouts/ops/route");
const { POST: postBatchRoute } = await import("@/app/api/workouts/ops/batch/route");
const { GET: getSnapshotRoute } = await import("@/app/api/workouts/snapshot/route");

const realFetch = globalThis.fetch;

/** Routes the app's own relative URLs to the handlers that serve them. */
function routeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? input : String(input);

  if (url === "/api/workouts/ops") {
    return postOperationRoute(
      new Request("http://localhost/api/workouts/ops", {
        method: "POST",
        headers: { "content-type": "application/json", ...init?.headers },
        body: init?.body as string,
      }),
    );
  }

  if (url === "/api/workouts/ops/batch") {
    return postBatchRoute(
      new Request("http://localhost/api/workouts/ops/batch", {
        method: "POST",
        headers: { "content-type": "application/json", ...init?.headers },
        body: init?.body as string,
      }),
    );
  }

  if (url === "/api/workouts/snapshot") {
    return getSnapshotRoute(
      new Request("http://localhost/api/workouts/snapshot", {
        ...(init?.headers ? { headers: init.headers } : {}),
      }),
    );
  }

  return Promise.reject(new Error(`Unexpected request to ${url}`));
}

let catalog: SeededCatalog;
let plan: SeededPlan;
let offline: OfflineDb;
let engines: SyncEngine[] = [];
let counter = 0;

beforeEach(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  authenticated = true;
  serverBuild.beforeWeightedHolds = false;
  signedInUser.id = uuidv7();
  await db.insert(users).values({
    id: signedInUser.id,
    username: "offline-drain-1",
    displayName: "Lifter",
  });
  plan = await seedPlan({ userId: signedInUser.id, catalog });

  offline = createOfflineDb(`offline-drain-test-${(counter += 1)}`);
  globalThis.fetch = routeFetch as typeof fetch;
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  // Before the store goes away: a retryable failure leaves a real backoff timer
  // armed, and it would fire a drain at a closed connection long after the test
  // that created it finished.
  for (const created of engines) created.stop();
  engines = [];

  offline.close();
  await offline.delete();
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

function engine(queueOwnerId: string = signedInUser.id) {
  // No injected network: the defaults are what production uses, and they are
  // what this file is here to exercise.
  const created = createSyncEngine({ db: offline, queueOwnerId });
  engines.push(created);
  return created;
}

async function ledgerRowsFor(operationId: string): Promise<number> {
  const rows = await db
    .select({ id: clientOperations.operationId })
    .from(clientOperations)
    .where(eq(clientOperations.operationId, operationId));
  return rows.length;
}

describe("a whole offline session reaching the server", () => {
  it("drains start-then-complete in order and empties the queue", async () => {
    const start = buildStartSession({ plan, dayOffset: 0 });
    const firstSetId = start.payload.exerciseLogs[0]?.setLogs[0]?.id;
    expect(firstSetId).toBeDefined();

    await enqueueOperation(offline, {
      operation: start,
      queueGroup: start.entityId,
    });
    await enqueueOperation(offline, {
      operation: {
        operationId: uuidv7(),
        kind: "complete_set",
        entityId: firstSetId!,
        payload: { completedAt: "2026-08-25T17:05:00.000Z", reps: 8, loadKg: 60 },
      },
      queueGroup: start.entityId,
    });

    const outcome = await engine().drain();

    expect(outcome.sent).toBe(2);
    expect(outcome.failedGroups).toEqual([]);
    expect(await countPendingOps(offline)).toBe(0);

    const sessions = await db
      .select({ id: workoutSessions.id, status: workoutSessions.status })
      .from(workoutSessions)
      .where(eq(workoutSessions.userId, signedInUser.id));
    expect(sessions).toEqual([{ id: start.entityId, status: "active" }]);

    const completed = await db
      .select({ completed: setLogs.completed })
      .from(setLogs)
      .where(eq(setLogs.id, firstSetId!));
    expect(completed).toEqual([{ completed: true }]);
  });

  it("drains fifty queued operations in two requests", async () => {
    const start = buildStartSession({ plan, dayOffset: 0 });
    const setId = start.payload.exerciseLogs[0]?.setLogs[0]?.id;
    expect(setId).toBeDefined();

    await enqueueOperation(offline, { operation: start, queueGroup: start.entityId });
    await enqueueOperation(offline, {
      operation: {
        operationId: uuidv7(),
        kind: "complete_set",
        entityId: setId!,
        payload: { completedAt: "2026-08-25T17:05:00.000Z", reps: 8, loadKg: 60 },
      },
      queueGroup: start.entityId,
    });
    for (let reps = 1; reps <= 48; reps += 1) {
      await enqueueOperation(offline, {
        operation: {
          operationId: uuidv7(),
          kind: "edit_set",
          entityId: setId!,
          payload: { reps },
        },
        queueGroup: start.entityId,
      });
    }

    const requests: string[] = [];
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(String(input));
      return routeFetch(input, init);
    }) as typeof fetch;

    const outcome = await engine().drain();

    expect(outcome.sent).toBe(50);
    expect(outcome.failedGroups).toEqual([]);
    expect(await countPendingOps(offline)).toBe(0);
    // The start on its own, everything behind it in one.
    expect(requests.filter((url) => url.startsWith("/api/workouts/ops"))).toEqual([
      "/api/workouts/ops",
      "/api/workouts/ops/batch",
    ]);

    // Applied in the order queued: the last edit is the one that stands.
    const stored = await db
      .select({ reps: setLogs.reps, completed: setLogs.completed })
      .from(setLogs)
      .where(eq(setLogs.id, setId!));
    expect(stored).toEqual([{ reps: 48, completed: true }]);
  });

  it("parks the operation the server refuses mid-batch and keeps the ones behind it", async () => {
    const start = buildStartSession({ plan, dayOffset: 0 });
    const setId = start.payload.exerciseLogs[0]?.setLogs[0]?.id;
    await enqueueOperation(offline, { operation: start, queueGroup: start.entityId });
    const edit = (entityId: string, reps: number) => ({
      operationId: uuidv7(),
      kind: "edit_set" as const,
      entityId,
      payload: { reps },
    });
    await enqueueOperation(offline, {
      operation: edit(setId!, 5),
      queueGroup: start.entityId,
    });
    await enqueueOperation(offline, {
      operation: edit(uuidv7(), 6),
      queueGroup: start.entityId,
    });
    await enqueueOperation(offline, {
      operation: edit(setId!, 7),
      queueGroup: start.entityId,
    });

    const outcome = await engine().drain();

    expect(outcome.sent).toBe(2);
    expect(outcome.failedGroups).toEqual([start.entityId]);
    const left = await listAllOps(offline);
    expect(left.map((row) => row.status)).toEqual(["failed", "pending"]);
    expect(left[0]).toMatchObject({ lastErrorCode: "not_found" });

    const stored = await db
      .select({ reps: setLogs.reps })
      .from(setLogs)
      .where(eq(setLogs.id, setId!));
    expect(stored).toEqual([{ reps: 5 }]);
  });

  it("caches the snapshot the server sends once the queue is clear", async () => {
    // A training day, so the session carries exercise logs: `exerciseNames` is
    // built from the exercises the plan and session actually reference, and a
    // rest day would legitimately produce none.
    const start = buildStartSession({ plan, dayOffset: 0 });
    await enqueueOperation(offline, { operation: start, queueGroup: start.entityId });

    await engine().drain();

    // The offline cold start's whole input, produced by the real endpoint and
    // accepted by the client's own schema. A drift between the two would leave
    // this null and the logger with nothing to render with no network.
    const cached = await readSnapshot(offline);
    expect(cached?.activeSession?.id).toBe(start.entityId);
    expect(cached?.activeSession?.exerciseLogs.length).toBeGreaterThan(0);
    expect(cached?.exerciseNames.length).toBeGreaterThan(0);
  });

  it("caches a completed group before a later independent group is parked", async () => {
    const start = buildStartSession({ plan, dayOffset: 0 });
    await enqueueOperation(offline, { operation: start, queueGroup: start.entityId });

    const rejectedGroup = uuidv7();
    await enqueueOperation(offline, {
      operation: {
        operationId: uuidv7(),
        kind: "complete_set",
        entityId: uuidv7(),
        payload: { completedAt: "2026-08-25T17:05:00.000Z", reps: 8 },
      },
      queueGroup: rejectedGroup,
    });

    const outcome = await engine().drain();

    expect(outcome.sent).toBe(1);
    expect(outcome.failedGroups).toEqual([rejectedGroup]);
    expect((await readSnapshot(offline))?.activeSession?.id).toBe(start.entityId);
  });

  it("does not cache another user's snapshot if the session changes after delivery", async () => {
    const start = buildStartSession({ plan, dayOffset: 0 });
    await enqueueOperation(offline, { operation: start, queueGroup: start.entityId });
    const engineUnderTest = engine();
    let switched = false;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await routeFetch(input, init);
      if (!switched && String(input) === "/api/workouts/ops") {
        switched = true;
        signedInUser.id = uuidv7();
      }
      return response;
    }) as typeof fetch;

    const outcome = await engineUnderTest.drain();

    expect(outcome.sent).toBe(1);
    expect(await countPendingOps(offline)).toBe(0);
    expect(await readSnapshot(offline)).toBeNull();
  });
});

describe("a delivery the client never heard the answer to", () => {
  it("re-sends it and the server applies it exactly once", async () => {
    const start = buildStartSession({ plan, dayOffset: 0 });
    const exerciseLogId = start.payload.exerciseLogs[0]?.id;
    expect(exerciseLogId).toBeDefined();
    await enqueueOperation(offline, { operation: start, queueGroup: start.entityId });
    await engine().drain();

    const before = await db
      .select({ id: setLogs.id })
      .from(setLogs)
      .where(eq(setLogs.exerciseLogId, exerciseLogId!));

    const addSetId = uuidv7();
    const operationId = uuidv7();
    await enqueueOperation(offline, {
      operation: {
        operationId,
        kind: "add_set",
        entityId: addSetId,
        payload: { exerciseLogId: exerciseLogId!, setNumber: 3, reps: 10 },
      },
      queueGroup: start.entityId,
    });

    // The request arrives, the server commits it, and the reply is lost — a lift,
    // a tunnel, a killed app. This is the case the whole ledger exists for, and
    // the client cannot tell it apart from a request that never landed.
    let dropped = false;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      if (!dropped && String(input) === "/api/workouts/ops") {
        dropped = true;
        return routeFetch(input, init).then(() => {
          throw new TypeError("Failed to fetch");
        });
      }
      return routeFetch(input, init);
    }) as typeof fetch;

    const lost = await engine().drain();
    expect(lost.retryGroups).toEqual([start.entityId]);
    // Still queued, because as far as the phone knows nothing happened.
    expect(await countPendingOps(offline)).toBe(1);

    const resent = await engine().drain();

    expect(resent.sent).toBe(1);
    expect(await countPendingOps(offline)).toBe(0);
    // One ledger row and one new set row: the second delivery was answered from
    // the ledger and applied nothing.
    expect(await ledgerRowsFor(operationId)).toBe(1);
    const after = await db
      .select({ id: setLogs.id })
      .from(setLogs)
      .where(eq(setLogs.exerciseLogId, exerciseLogId!));
    expect(after).toHaveLength(before.length + 1);
  });

  it("recovers an operation left marked sending by a killed app", async () => {
    const start = buildStartSession({ plan, dayOffset: 0 });
    const queued = await enqueueOperation(offline, {
      operation: start,
      queueGroup: start.entityId,
    });
    await offline.pendingOps.update(queued.seq, { status: "sending" });

    // A reopened app finds a row mid-flight that nothing is flying. Skipping it,
    // as §6 says literally, would abandon a whole logged session.
    const outcome = await engine().drain();

    expect(outcome.sent).toBe(1);
    expect(await ledgerRowsFor(start.operationId)).toBe(1);
  });
});

describe("what the real endpoint refuses", () => {
  it("keeps the queue parked if the shared session changes users before delivery", async () => {
    const queueOwnerId = signedInUser.id;
    const queued = await enqueueOperation(offline, {
      operation: checkin({ date: "2026-09-01" }),
      queueGroup: "checkin",
    });
    const engineUnderTest = engine(queueOwnerId);
    signedInUser.id = uuidv7();
    await db.insert(users).values({
      id: signedInUser.id,
      username: "offline-drain-2",
      displayName: "Other",
    });

    const outcome = await engineUnderTest.drain();

    expect(outcome.reauthRequired).toBe(true);
    expect(await offline.pendingOps.get(queued.seq)).toMatchObject({
      status: "pending",
    });
    expect(await ledgerRowsFor(queued.opId)).toBe(0);
  });

  it("parks an operation the server answers 404 to, and stops the group", async () => {
    const start = buildStartSession({ plan, dayOffset: 0 });
    await enqueueOperation(offline, { operation: start, queueGroup: start.entityId });
    await engine().drain();

    const orphaned = uuidv7();
    const blocker = await enqueueOperation(offline, {
      operation: {
        operationId: uuidv7(),
        kind: "complete_set",
        entityId: orphaned,
        payload: { completedAt: "2026-08-25T17:05:00.000Z", reps: 8 },
      },
      queueGroup: start.entityId,
    });
    const behind = await enqueueOperation(offline, {
      operation: {
        operationId: uuidv7(),
        kind: "finish_session",
        entityId: start.entityId,
        payload: { completedAt: "2026-08-25T18:00:00.000Z" },
      },
      queueGroup: start.entityId,
    });

    const outcome = await engine().drain();

    expect(outcome.failedGroups).toEqual([start.entityId]);
    expect(await offline.pendingOps.get(blocker.seq)).toMatchObject({
      status: "failed",
    });
    // The session must not be finished while an earlier operation in it is
    // unresolved — that is what stop-on-failure buys.
    expect(await offline.pendingOps.get(behind.seq)).toMatchObject({
      status: "pending",
    });
    const [session] = await db
      .select({ status: workoutSessions.status })
      .from(workoutSessions)
      .where(eq(workoutSessions.id, start.entityId));
    expect(session?.status).toBe("active");
  });

  it("rejects a second active session with a conflict rather than a retry loop", async () => {
    const first = buildStartSession({ plan, dayOffset: 0 });
    await enqueueOperation(offline, { operation: first, queueGroup: first.entityId });
    await engine().drain();

    const second = buildStartSession({ plan, dayOffset: 2 });
    const queued = await enqueueOperation(offline, {
      operation: second,
      queueGroup: second.entityId,
    });

    const outcome = await engine().drain();

    // A 409 from the partial unique index. Retrying it forever would never
    // succeed, so §6 is right to park it — and the Discard hatch is the way out.
    expect(outcome.failedGroups).toEqual([second.entityId]);
    expect(outcome.retryGroups).toEqual([]);
    expect(await offline.pendingOps.get(queued.seq)).toMatchObject({
      status: "failed",
      // Kept on the row, so the phone can offer the way out for this refusal
      // instead of a retry that can never succeed.
      lastErrorCode: "session_already_active",
    });
  });

  it("holds the sets logged behind a refused start until the workout is discarded as a whole", async () => {
    const first = buildStartSession({ plan, dayOffset: 0 });
    await enqueueOperation(offline, { operation: first, queueGroup: first.entityId });
    await engine().drain();

    const second = buildStartSession({ plan, dayOffset: 2 });
    const setId = second.payload.exerciseLogs[0]?.setLogs[0]?.id;
    const start = await enqueueOperation(offline, {
      operation: second,
      queueGroup: second.entityId,
    });
    await enqueueOperation(offline, {
      operation: {
        operationId: uuidv7(),
        kind: "complete_set",
        entityId: setId!,
        payload: { completedAt: "2026-08-27T17:05:00.000Z", reps: 9, loadKg: 62.5 },
      },
      queueGroup: second.entityId,
    });

    await engine().drain();

    expect(await offline.pendingOps.get(start.seq)).toMatchObject({
      status: "failed",
      lastErrorCode: "session_already_active",
    });
    // The set waits behind the refused start; nothing of it reached the server.
    expect(await countPendingOps(offline)).toBe(2);
    expect(
      await db.select({ id: setLogs.id }).from(setLogs).where(eq(setLogs.id, setId!)),
    ).toHaveLength(0);

    await discardQueueGroup(offline, second.entityId);

    expect(await countPendingOps(offline)).toBe(0);
    const outcome = await engine().drain();
    expect(outcome.failedGroups).toEqual([]);
    expect(outcome.retryGroups).toEqual([]);
  });

  it("holds the queue pending when the session has expired", async () => {
    const start = buildStartSession({ plan, dayOffset: 0 });
    const queued = await enqueueOperation(offline, {
      operation: start,
      queueGroup: start.entityId,
    });
    authenticated = false;

    const engineUnderTest = engine();
    const outcome = await engineUnderTest.drain();

    expect(outcome.reauthRequired).toBe(true);
    // §11: never `failed`. The work is fine; the credential is not.
    expect(await offline.pendingOps.get(queued.seq)).toMatchObject({
      status: "pending",
    });
    expect(await ledgerRowsFor(start.operationId)).toBe(0);

    authenticated = true;
    expect((await engineUnderTest.markReauthenticated()).sent).toBe(1);
    expect(await ledgerRowsFor(start.operationId)).toBe(1);
  });

  it("parks a payload the server will not validate", async () => {
    const start = buildStartSession({ plan, dayOffset: 0 });
    await enqueueOperation(offline, { operation: start, queueGroup: start.entityId });
    await engine().drain();

    const setId = start.payload.exerciseLogs[0]?.setLogs[0]?.id;
    const queued = await enqueueOperation(offline, {
      operation: {
        operationId: uuidv7(),
        kind: "edit_set",
        entityId: setId!,
        payload: { reps: 5 },
      },
      queueGroup: start.entityId,
    });
    // Corrupted after the enqueue gate, the way a row written by a build with a
    // different schema would look. The server answers 400, which is permanent.
    await offline.pendingOps.update(queued.seq, { payload: { reps: -1 } });

    const outcome = await engine().drain();

    expect(outcome.failedGroups).toEqual([start.entityId]);
    expect(await offline.pendingOps.get(queued.seq)).toMatchObject({
      status: "failed",
    });
  });
});

describe("a second workout of a finished day from a client that did not ask for one", () => {
  /** A finished first workout on the server, then a second queued without the flag. */
  async function queueSecondWorkout() {
    const first = buildStartSession({ plan, dayOffset: 0 });
    await enqueueOperation(offline, { operation: first, queueGroup: first.entityId });
    await enqueueOperation(offline, {
      operation: {
        operationId: uuidv7(),
        kind: "finish_session",
        entityId: first.entityId,
        payload: { completedAt: "2026-08-25T17:30:00.000Z" },
      },
      queueGroup: first.entityId,
    });
    expect((await engine().drain()).sent).toBe(2);

    const second = buildStartSession({
      plan,
      dayOffset: 0,
      startedAt: "2026-08-25T18:00:00Z",
    });
    const setId = second.payload.exerciseLogs[0]?.setLogs[0]?.id;
    const start = await enqueueOperation(offline, {
      operation: second,
      queueGroup: second.entityId,
    });
    await enqueueOperation(offline, {
      operation: {
        operationId: uuidv7(),
        kind: "complete_set",
        entityId: setId!,
        payload: { completedAt: "2026-08-25T18:05:00.000Z", reps: 9, loadKg: 62.5 },
      },
      queueGroup: second.entityId,
    });
    await enqueueOperation(offline, {
      operation: {
        operationId: uuidv7(),
        kind: "finish_session",
        entityId: second.entityId,
        payload: { completedAt: "2026-08-25T18:40:00.000Z" },
      },
      queueGroup: second.entityId,
    });
    return { second, setId: setId!, start };
  }

  it("parks the start with a code the phone can act on, holding the sets behind it", async () => {
    const { second, start } = await queueSecondWorkout();

    const outcome = await engine().drain();

    expect(outcome.failedGroups).toEqual([second.entityId]);
    expect(await offline.pendingOps.get(start.seq)).toMatchObject({
      status: "failed",
      lastErrorCode: "repeat_not_confirmed",
    });
    expect(await countPendingOps(offline)).toBe(3);
  });

  it("lands the workout and its sets once the person keeps it as a second one, counted once", async () => {
    const { second, setId, start } = await queueSecondWorkout();
    await engine().drain();

    await keepAsSecondWorkout(offline, start.opId);
    const outcome = await engine().drain();

    expect(outcome.sent).toBe(3);
    expect(outcome.failedGroups).toEqual([]);
    expect(await countPendingOps(offline)).toBe(0);

    const sessions = await db
      .select({ id: workoutSessions.id, status: workoutSessions.status })
      .from(workoutSessions)
      .where(eq(workoutSessions.userId, signedInUser.id));
    expect(sessions).toHaveLength(2);
    expect(sessions.every((session) => session.status === "completed")).toBe(true);
    expect(sessions.map((session) => session.id)).toContain(second.entityId);

    const [logged] = await db
      .select({ completed: setLogs.completed, reps: setLogs.reps })
      .from(setLogs)
      .where(eq(setLogs.id, setId));
    expect(logged).toEqual({ completed: true, reps: 9 });

    const snapshot = await getWorkoutSnapshot(
      signedInUser.id,
      new Date("2026-08-25T19:00:00Z"),
    );
    expect(snapshot.todayPlan?.progress.sessionsDone).toBe(1);
  });
});

describe("ordering the server can see", () => {
  it("applies a session's operations in the order they were queued", async () => {
    const start = buildStartSession({ plan, dayOffset: 0 });
    const setId = start.payload.exerciseLogs[0]?.setLogs[0]?.id;
    const planned = plannedForDay(plan, 0);
    const substituteTo = planned[1]?.exerciseId;
    expect(substituteTo).toBeDefined();

    await enqueueOperation(offline, { operation: start, queueGroup: start.entityId });
    await enqueueOperation(offline, {
      operation: {
        operationId: uuidv7(),
        kind: "complete_set",
        entityId: setId!,
        payload: { completedAt: "2026-08-25T17:05:00.000Z", reps: 8, loadKg: 60 },
      },
      queueGroup: start.entityId,
    });
    await enqueueOperation(offline, {
      operation: {
        operationId: uuidv7(),
        kind: "edit_set",
        entityId: setId!,
        payload: { reps: 9 },
      },
      queueGroup: start.entityId,
    });
    await enqueueOperation(offline, {
      operation: {
        operationId: uuidv7(),
        kind: "finish_session",
        entityId: start.entityId,
        payload: { completedAt: "2026-08-25T18:00:00.000Z" },
      },
      queueGroup: start.entityId,
    });

    expect((await engine().drain()).sent).toBe(4);

    // The edit landed after the completion, not before it: an edit applied first
    // would have been overwritten by the completion's own measurements, and the
    // user's correction would have silently vanished.
    const [row] = await db
      .select({ reps: setLogs.reps, completed: setLogs.completed })
      .from(setLogs)
      .where(eq(setLogs.id, setId!));
    expect(row).toEqual({ reps: 9, completed: true });

    const [session] = await db
      .select({ status: workoutSessions.status })
      .from(workoutSessions)
      .where(eq(workoutSessions.id, start.entityId));
    expect(session?.status).toBe("completed");
  });
});

describe("a weighted hold queued while the server is rolled back", () => {
  it("parks it with its finish, keeps both across a reload, and lands the workout once after Retry on a compatible build", async () => {
    const start = buildStartSession({ plan, dayOffset: 0 });
    const holdLog = start.payload.exerciseLogs.find(
      (log) =>
        plannedForDay(plan, 0).find((row) => row.id === log.plannedExerciseId)
          ?.modality === "isometric",
    );
    const holdSetId = holdLog?.setLogs[0]?.id;
    expect(holdSetId).toBeDefined();

    const holdPayload = {
      completedAt: "2026-08-25T17:05:00.000Z",
      durationSeconds: 45,
      addedLoadKg: 10,
      entryUnit: "kg" as const,
    };
    await enqueueOperation(offline, { operation: start, queueGroup: start.entityId });
    const hold = await enqueueOperation(offline, {
      operation: {
        operationId: uuidv7(),
        kind: "complete_set",
        entityId: holdSetId!,
        payload: holdPayload,
      },
      queueGroup: start.entityId,
    });
    const finish = await enqueueOperation(offline, {
      operation: {
        operationId: uuidv7(),
        kind: "finish_session",
        entityId: start.entityId,
        payload: { completedAt: "2026-08-25T18:00:00.000Z" },
      },
      queueGroup: start.entityId,
    });

    // --- the rolled-back build: the start lands, the weighted hold is refused
    serverBuild.beforeWeightedHolds = true;
    const firstEngine = engine();
    const refused = await firstEngine.drain();

    expect(refused.sent).toBe(1);
    expect(refused.failedGroups).toEqual([start.entityId]);
    expect(refused.retryGroups).toEqual([]);
    // A refusal is rolled back with its ledger claim, so a later retry is a
    // first delivery, not a replay of the 409.
    expect(await ledgerRowsFor(hold.opId)).toBe(0);
    expect(await ledgerRowsFor(finish.opId)).toBe(0);
    const [waiting] = await db
      .select({ completed: setLogs.completed })
      .from(setLogs)
      .where(eq(setLogs.id, holdSetId!));
    expect(waiting).toEqual({ completed: false });
    const [stillOpen] = await db
      .select({ status: workoutSessions.status })
      .from(workoutSessions)
      .where(eq(workoutSessions.id, start.entityId));
    expect(stillOpen?.status).toBe("active");

    // --- the app is closed and reopened: a new connection, nothing in memory
    firstEngine.stop();
    const name = offline.name;
    offline.close();
    offline = createOfflineDb(name);
    const kept = await listAllOps(offline);
    expect(kept.map(({ opId, status }) => ({ opId, status }))).toEqual([
      { opId: hold.opId, status: "failed" },
      { opId: finish.opId, status: "pending" },
    ]);
    expect(kept[0]).toMatchObject({ lastErrorCode: "conflict", payload: holdPayload });

    // --- a compatible build is back, and the lifter taps Retry
    serverBuild.beforeWeightedHolds = false;
    const outcome = await engine().retry(start.entityId);

    expect(outcome.sent).toBe(2);
    expect(outcome.failedGroups).toEqual([]);
    expect(await countPendingOps(offline)).toBe(0);
    expect(await listAllOps(offline)).toEqual([]);
    // The same operations, each applied exactly once.
    expect(await ledgerRowsFor(start.operationId)).toBe(1);
    expect(await ledgerRowsFor(hold.opId)).toBe(1);
    expect(await ledgerRowsFor(finish.opId)).toBe(1);

    const doneHolds = await db
      .select({
        id: setLogs.id,
        durationSeconds: setLogs.durationSeconds,
        addedLoadKg: setLogs.addedLoadKg,
        entryUnit: setLogs.entryUnit,
      })
      .from(setLogs)
      .where(and(eq(setLogs.exerciseLogId, holdLog!.id), eq(setLogs.completed, true)));
    expect(doneHolds).toEqual([
      { id: holdSetId, durationSeconds: 45, addedLoadKg: "10.00", entryUnit: "kg" },
    ]);
    const sessions = await db
      .select({ id: workoutSessions.id, status: workoutSessions.status })
      .from(workoutSessions)
      .where(eq(workoutSessions.userId, signedInUser.id));
    expect(sessions).toEqual([{ id: start.entityId, status: "completed" }]);
  });
});
