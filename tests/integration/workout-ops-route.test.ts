import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import { users } from "@/server/db/schema";
import { apiError } from "@/server/http/request";
import {
  MAX_START_OPERATION_BYTES,
  MAX_WORKOUT_MUTATION_BYTES,
} from "@/lib/workouts/payload-limits";
import { QUEUE_OWNER_HEADER } from "@/lib/offline/queue-owner";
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
 * The two Route Handlers at the HTTP boundary.
 *
 * The service tests prove which OUTCOME each operation produces; this file
 * proves what a client draining a queue actually receives. That distinction is
 * load-bearing, because OFFLINE_SYNC.md §6 branches entirely on the status
 * code: a 4xx parks the operation as permanently failed, a 5xx retries it
 * forever, and a 401 holds the whole queue for re-authentication. A correct
 * outcome mapped to the wrong status is a worse bug than a wrong outcome.
 *
 * Only the auth guard is mocked, and only so a signed-in caller can exist
 * without a passkey ceremony. Everything downstream of it — validation, the
 * ledger, the appliers, Postgres — is real.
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
const { GET: getSnapshot } = await import("@/app/api/workouts/snapshot/route");

let catalog: SeededCatalog;
let plan: SeededPlan;
let otherUserId: string;

function request(body: unknown, headers?: Record<string, string>): Request {
  return new Request("http://localhost/api/workouts/ops", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [QUEUE_OWNER_HEADER]: signedInUser.id,
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function snapshotRequest(ownerId: string = signedInUser.id): Request {
  return new Request("http://localhost/api/workouts/snapshot", {
    headers: { [QUEUE_OWNER_HEADER]: ownerId },
  });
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
    { id: signedInUser.id, username: "workout-ops-route-1", displayName: "Lifter" },
    { id: otherUserId, username: "workout-ops-route-2", displayName: "Other Lifter" },
  ]);

  plan = await seedPlan({ userId: signedInUser.id, catalog });
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

describe("POST /api/workouts/ops", () => {
  it("rejects a queue whose owner differs from the authenticated user", async () => {
    const operation = {
      operationId: uuidv7(),
      kind: "checkin",
      entityId: uuidv7(),
      payload: { date: "2026-09-01", readiness: 4 },
    };

    const response = await postOperation(
      request(operation, { [QUEUE_OWNER_HEADER]: otherUserId }),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "forbidden" } });
  });

  it("answers 200 with the stored result", async () => {
    const operation = buildStartSession({ plan, dayOffset: 0 });

    const response = await postOperation(request(operation));

    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      kind: "start_session",
      entityId: operation.entityId,
    });
    expect(body.appliedAt).toBeTypeOf("string");
  });

  it("answers a replay with the same status and the same body", async () => {
    const operation = buildStartSession({ plan, dayOffset: 0 });

    const first = await postOperation(request(operation));
    const second = await postOperation(request(operation));

    expect(second.status).toBe(first.status);
    // The drain cannot distinguish a replay from the delivery that applied,
    // which is the entire point of the ledger.
    expect(await second.json()).toEqual(await first.json());
  });

  it("answers 404 for an entity the caller does not own", async () => {
    const theirs = await seedPlan({ userId: otherUserId, catalog, status: "draft" });
    const operation = buildStartSession({ plan: theirs, dayOffset: 0 });

    const response = await postOperation(request(operation));

    // Criterion: another user's entity is a 404. Proving the service returns
    // `reason: "not_found"` is not the same as proving this number.
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: "not_found" } });
  });

  it("answers 409 when a workout is already active", async () => {
    await postOperation(request(buildStartSession({ plan, dayOffset: 0 })));

    const response = await postOperation(
      request(buildStartSession({ plan, dayOffset: 2 })),
    );

    expect(response.status).toBe(409);
    // A code of its own, which the queue keeps so the phone can offer to open
    // the workout that is already running instead of retrying this start.
    expect(await response.json()).toMatchObject({
      error: { code: "session_already_active" },
    });
  });

  it("answers 400 for an unrecognised operation kind", async () => {
    const response = await postOperation(
      request({
        operationId: uuidv7(),
        kind: "delete_everything",
        entityId: uuidv7(),
        payload: {},
      }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "bad_request" } });
  });

  it("answers 400 for a payload missing a required field", async () => {
    const response = await postOperation(
      request({
        operationId: uuidv7(),
        kind: "complete_set",
        entityId: uuidv7(),
        // `completedAt` is required, and no ledger row should be claimed for a
        // body that never validated.
        payload: { reps: 8 },
      }),
    );

    expect(response.status).toBe(400);
  });

  it("answers 400 for a body that is not JSON", async () => {
    const response = await postOperation(request("not json at all"));

    expect(response.status).toBe(400);
  });

  it("answers 413 for a body past the cap", async () => {
    const operation = buildStartSession({ plan, dayOffset: 0 });
    const oversized = {
      ...operation,
      payload: { ...operation.payload, notes: "x".repeat(MAX_START_OPERATION_BYTES) },
    };

    const response = await postOperation(request(oversized));

    // Rejected on size before validation, so an enormous body never becomes
    // parse work.
    expect(response.status).toBe(413);
  });

  it("keeps non-start mutations under the ordinary body cap", async () => {
    const response = await postOperation(
      request({
        operationId: uuidv7(),
        kind: "finish_session",
        entityId: uuidv7(),
        payload: {
          completedAt: "2026-08-24T19:00:00Z",
          notes: "x".repeat(MAX_WORKOUT_MUTATION_BYTES),
        },
      }),
    );
    expect(response.status).toBe(413);
  });

  it("answers 401 when the caller is not signed in", async () => {
    authenticated = false;

    const response = await postOperation(
      request(buildStartSession({ plan, dayOffset: 0 })),
    );

    // Never a redirect: OFFLINE_SYNC.md §6 keeps the queue pending on a 401 and
    // prompts re-authentication, and HTML would be read as a permanent failure.
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: "unauthorized" } });
  });

  it("checks authorization before it reads the body", async () => {
    authenticated = false;

    const response = await postOperation(request("not json at all"));

    // An anonymous caller learns nothing about what this endpoint accepts.
    expect(response.status).toBe(401);
  });
});

describe("GET /api/workouts/snapshot", () => {
  it("answers 200 with the keys the offline cache stores", async () => {
    const response = await getSnapshot(snapshotRequest());

    expect(response.status).toBe(200);
    expect(Object.keys((await response.json()) as object).sort()).toEqual([
      "activeSession",
      "exerciseNames",
      "preferences",
      "todayPlan",
    ]);
  });

  it("revalidates: the same snapshot answers 304 with no body, a changed one 200", async () => {
    const first = await getSnapshot(snapshotRequest());
    const tag = first.headers.get("etag");
    expect(tag).toMatch(/^"[A-Za-z0-9_-]+"$/);
    // Stored by the browser but never reused without asking.
    expect(first.headers.get("cache-control")).toBe("private, no-cache");
    expect(first.headers.get("vary")).toContain("Cookie");

    const conditional = (header: string): Request =>
      new Request("http://localhost/api/workouts/snapshot", {
        headers: { [QUEUE_OWNER_HEADER]: signedInUser.id, "if-none-match": header },
      });

    const unchanged = await getSnapshot(conditional(tag ?? ""));
    expect(unchanged.status).toBe(304);
    expect(unchanged.headers.get("etag")).toBe(tag);
    expect(await unchanged.text()).toBe("");

    const stale = await getSnapshot(conditional('"not-the-current-snapshot"'));
    expect(stale.status).toBe(200);
    expect(stale.headers.get("etag")).toBe(tag);
    expect(Object.keys((await stale.json()) as object)).toContain("todayPlan");
  });

  it("answers 401 when the caller is not signed in", async () => {
    authenticated = false;

    const response = await getSnapshot(snapshotRequest());

    expect(response.status).toBe(401);
  });

  it("never answers 304 to a cache owner that differs from the authenticated user", async () => {
    const first = await getSnapshot(snapshotRequest());
    const tag = first.headers.get("etag") ?? "";

    const response = await getSnapshot(
      new Request("http://localhost/api/workouts/snapshot", {
        headers: { [QUEUE_OWNER_HEADER]: otherUserId, "if-none-match": tag },
      }),
    );

    expect(response.status).toBe(403);
  });

  it("rejects a cache owner that differs from the authenticated user", async () => {
    const response = await getSnapshot(snapshotRequest(otherUserId));

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "forbidden" } });
  });
});
