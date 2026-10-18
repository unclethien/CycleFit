import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { uuidv7 } from "uuidv7";
import { eq } from "drizzle-orm";

import { db, pool } from "@/server/db/client";
import { clientOperations, setLogs, users } from "@/server/db/schema";
import { apiError } from "@/server/http/request";
import { QUEUE_OWNER_HEADER } from "@/lib/offline/queue-owner";
import {
  MAX_BATCH_BODY_BYTES,
  MAX_BATCH_OPERATIONS,
} from "@/lib/workouts/operation-batch";
import { MAX_WORKOUT_MUTATION_BYTES } from "@/lib/workouts/payload-limits";
import {
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import {
  buildStartSession,
  resetWorkouts,
  seedPlan,
  type SeededPlan,
} from "../fixtures/workout-plan";

/**
 * The batch route at the HTTP boundary: what a drain with several operations
 * waiting receives, against the real appliers, ledger and Postgres.
 *
 * It must be the single-operation route repeated, not a second implementation:
 * the same operations apply in the same order, a rejection carries the status
 * and code the single route would have answered, and a replay is answered from
 * the ledger. Only the guard is mocked.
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

const { POST: postOperation } = await import("@/app/api/workouts/ops/route");
const { POST: postBatch } = await import("@/app/api/workouts/ops/batch/route");

let catalog: SeededCatalog;
let plan: SeededPlan;
let otherUserId: string;

function batchRequest(body: unknown, headers?: Record<string, string>): Request {
  return new Request("http://localhost/api/workouts/ops/batch", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [QUEUE_OWNER_HEADER]: signedInUser.id,
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function singleRequest(body: unknown): Request {
  return new Request("http://localhost/api/workouts/ops", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [QUEUE_OWNER_HEADER]: signedInUser.id,
    },
    body: JSON.stringify(body),
  });
}

/** A started workout and the ids of its first sets, ready to be completed. */
async function startWorkout(): Promise<string[]> {
  const start = buildStartSession({ plan, dayOffset: 0 });
  const response = await postOperation(singleRequest(start));
  expect(response.status).toBe(200);

  return start.payload.exerciseLogs.flatMap((log) => log.setLogs.map((set) => set.id));
}

function complete(setId: string, reps = 8) {
  return {
    operationId: uuidv7(),
    kind: "complete_set" as const,
    entityId: setId,
    payload: { completedAt: "2026-08-25T17:05:00.000Z", reps, loadKg: 60 },
  };
}

async function completedSetIds(): Promise<string[]> {
  const rows = await db
    .select({ id: setLogs.id })
    .from(setLogs)
    .where(eq(setLogs.completed, true));
  return rows.map((row) => row.id);
}

beforeEach(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  authenticated = true;
  signedInUser.id = uuidv7();
  otherUserId = uuidv7();
  await db.insert(users).values([
    { id: signedInUser.id, username: "workout-ops-batch-1", displayName: "Lifter" },
    { id: otherUserId, username: "workout-ops-batch-2", displayName: "Other Lifter" },
  ]);

  plan = await seedPlan({ userId: signedInUser.id, catalog });
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

describe("POST /api/workouts/ops/batch", () => {
  it("applies the operations in the order sent and reports each", async () => {
    const [first, second, third] = await startWorkout();
    const operations = [complete(first!), complete(second!), complete(third!)];

    const response = await postBatch(batchRequest({ operations }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      applied: operations.map((operation) => ({ operationId: operation.operationId })),
      stopped: null,
    });
    expect((await completedSetIds()).sort()).toEqual([first, second, third].sort());
  });

  it("stops at the first operation that is refused and applies nothing after it", async () => {
    const [first, second, third] = await startWorkout();
    const before = complete(first!);
    const refused = complete(uuidv7());
    const after = complete(second!);
    const alsoAfter = complete(third!);

    const response = await postBatch(
      batchRequest({ operations: [before, refused, after, alsoAfter] }),
    );

    // The request did what it could; the status of the refusal is in the body,
    // in the terms the single route answers it.
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      applied: [{ operationId: before.operationId }],
      stopped: { operationId: refused.operationId, status: 404, code: "not_found" },
    });
    expect(await completedSetIds()).toEqual([first]);

    // Nothing was claimed for the operations it never reached, so each can
    // still be delivered whole later.
    const ledger = await db
      .select({ id: clientOperations.operationId })
      .from(clientOperations);
    const claimed = ledger.map((row) => row.id);
    expect(claimed).toContain(before.operationId);
    expect(claimed).not.toContain(after.operationId);
    expect(claimed).not.toContain(alsoAfter.operationId);
  });

  it("answers a refusal with the status and code the single route gives it", async () => {
    await startWorkout();
    const second = buildStartSession({ plan, dayOffset: 2 });
    const single = await postOperation(singleRequest(second));
    expect(single.status).toBe(409);

    // A start is never carried in a batch, so the same refusal is reproduced
    // with an operation the batch does carry.
    const wrong = complete(uuidv7());
    const singleWrong = await postOperation(singleRequest(wrong));
    const batched = await postBatch(batchRequest({ operations: [wrong] }));

    const stopped = (
      (await batched.json()) as { stopped: { status: number; code: string } }
    ).stopped;
    expect(stopped.status).toBe(singleWrong.status);
    expect(stopped.code).toBe(
      ((await singleWrong.json()) as { error: { code: string } }).error.code,
    );
  });

  it("answers a replay from the ledger without applying anything twice", async () => {
    const [first, second] = await startWorkout();
    const operations = [complete(first!), complete(second!)];

    const one = await postBatch(batchRequest({ operations }));
    const again = await postBatch(batchRequest({ operations }));

    expect(await again.json()).toEqual(await one.json());
    const ledger = await db
      .select({ id: clientOperations.operationId })
      .from(clientOperations);
    expect(
      ledger.filter((row) => operations.some((op) => op.operationId === row.id)),
    ).toHaveLength(2);
  });

  it("is interchangeable with the single route for the same operation", async () => {
    const [first, second] = await startWorkout();
    const operation = complete(first!);

    const viaSingle = await postOperation(singleRequest(operation));
    expect(viaSingle.status).toBe(200);

    // Delivered once already, so the batch answers it as applied and the ones
    // beside it still apply.
    const response = await postBatch(
      batchRequest({ operations: [operation, complete(second!)] }),
    );

    expect(((await response.json()) as { stopped: unknown }).stopped).toBeNull();
    expect((await completedSetIds()).sort()).toEqual([first, second].sort());
  });

  it("refuses a workout start inside a batch and keeps what came before it", async () => {
    const [first] = await startWorkout();
    const before = complete(first!);
    const start = buildStartSession({ plan, dayOffset: 2 });

    const response = await postBatch(batchRequest({ operations: [before, start] }));

    expect(await response.json()).toMatchObject({
      applied: [{ operationId: before.operationId }],
      stopped: { operationId: start.operationId, status: 400, code: "bad_request" },
    });
  });

  it("stops at an entry that does not validate", async () => {
    const [first, second] = await startWorkout();
    const before = complete(first!);
    const invalid = {
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: uuidv7(),
      payload: {},
    };

    const response = await postBatch(
      batchRequest({ operations: [before, invalid, complete(second!)] }),
    );

    expect(await response.json()).toMatchObject({
      applied: [{ operationId: before.operationId }],
      stopped: { operationId: invalid.operationId, status: 400, code: "bad_request" },
    });
    expect(await completedSetIds()).toEqual([first]);
  });

  it("holds each operation to the ordinary size cap", async () => {
    const [first] = await startWorkout();
    const oversized = {
      operationId: uuidv7(),
      kind: "finish_session" as const,
      entityId: uuidv7(),
      payload: {
        completedAt: "2026-08-24T19:00:00Z",
        notes: "x".repeat(MAX_WORKOUT_MUTATION_BYTES),
      },
    };

    const response = await postBatch(
      batchRequest({ operations: [complete(first!), oversized] }),
    );

    expect(await response.json()).toMatchObject({
      applied: [expect.anything()],
      stopped: { operationId: oversized.operationId, status: 413 },
    });
  });

  it("rejects a queue whose owner differs from the authenticated user", async () => {
    const response = await postBatch(
      batchRequest(
        { operations: [complete(uuidv7())] },
        { [QUEUE_OWNER_HEADER]: otherUserId },
      ),
    );

    expect(response.status).toBe(403);
  });

  it("answers 401 before it reads the body when the caller is not signed in", async () => {
    authenticated = false;

    const response = await postBatch(batchRequest("not json at all"));

    expect(response.status).toBe(401);
  });

  it("answers 400 for an envelope with no operations, too many, or no list", async () => {
    expect((await postBatch(batchRequest({ operations: [] }))).status).toBe(400);
    expect((await postBatch(batchRequest({}))).status).toBe(400);
    expect((await postBatch(batchRequest("not json at all"))).status).toBe(400);

    const tooMany = Array.from({ length: MAX_BATCH_OPERATIONS + 1 }, () =>
      complete(uuidv7()),
    );
    expect((await postBatch(batchRequest({ operations: tooMany }))).status).toBe(400);
  });

  it("answers 413 for a body past the batch cap", async () => {
    const response = await postBatch(
      batchRequest({ operations: [{ padding: "x".repeat(MAX_BATCH_BODY_BYTES) }] }),
    );

    expect(response.status).toBe(413);
  });

  it("takes a full batch of operations in one request", async () => {
    const [first] = await startWorkout();
    const operations = [
      complete(first!),
      ...Array.from({ length: MAX_BATCH_OPERATIONS - 1 }, (_, index) => ({
        operationId: uuidv7(),
        kind: "edit_set" as const,
        entityId: first!,
        payload: { reps: 5 + (index % 5) },
      })),
    ];

    const response = await postBatch(batchRequest({ operations }));

    expect(response.status).toBe(200);
    expect(((await response.json()) as { applied: unknown[] }).applied).toHaveLength(
      operations.length,
    );
  });
});
