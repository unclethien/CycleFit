import "fake-indexeddb/auto";

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asc, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { createOfflineDb, type OfflineDb } from "@/lib/offline/db";
import {
  countPendingOps,
  enqueueOperation,
  listAllOps,
  toOperation,
} from "@/lib/offline/queue";
import { createSyncEngine, type SyncEngine } from "@/lib/offline/sync-engine";
import {
  materializeFreestyleSession,
  type FreestylePick,
} from "@/lib/workouts/materialize-session";
import {
  SESSION_ALREADY_ACTIVE_CODE,
  workoutOperationSchema,
  type OperationOf,
} from "@/lib/workouts/operations";
import {
  startFreestyleWorkout,
  sessionQueueGroup,
} from "@/features/workouts/start-workout";
import { db, pool } from "@/server/db/client";
import {
  clientOperations,
  estimated1rms,
  exerciseLogs,
  exercises,
  personalRecords,
  setLogs,
  userExercisePreferences,
  userProfiles,
  users,
  workoutSessions,
} from "@/server/db/schema";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import { getWorkoutSnapshot } from "@/server/services/workout-snapshot";
import {
  CATALOG,
  resetCatalog,
  seedCatalog,
  type CatalogSpec,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import { resetWorkouts } from "../fixtures/workout-plan";

/**
 * A workout logged outside the plan, from the phone's start to the server's rows.
 *
 * The payload under test is what `materializeFreestyleSession` produces, not a
 * hand-built twin of it, so a drift between the client's builder and the
 * server's ad-hoc validation fails here and not in a gym.
 */

const signedInUser = { id: "", displayName: "Lifter", isAdmin: false };

vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () => Promise.resolve({ ok: true, user: signedInUser }),
}));

const { POST: postOperationRoute } = await import("@/app/api/workouts/ops/route");
const { POST: postBatchRoute } = await import("@/app/api/workouts/ops/batch/route");

const realFetch = globalThis.fetch;

function routeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? input : String(input);
  const route =
    url === "/api/workouts/ops"
      ? postOperationRoute
      : url === "/api/workouts/ops/batch"
        ? postBatchRoute
        : null;
  if (route === null) return Promise.reject(new Error(`Unexpected request to ${url}`));

  return route(
    new Request(`http://localhost${url}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...init?.headers },
      body: init?.body as string,
    }),
  );
}

const NOW = new Date("2026-08-25T18:00:00Z");

let catalog: SeededCatalog;
let userId: string;
let offline: OfflineDb;
let engines: SyncEngine[] = [];
let counter = 0;

/** The first active fixture exercise with this shape, so no index is hard-coded. */
function specWhere(predicate: (spec: CatalogSpec) => boolean): CatalogSpec {
  const found = CATALOG.find((spec) => spec.active && predicate(spec));
  if (!found) throw new Error("the fixture catalog has no such exercise");
  return found;
}

const strengthSpec = () =>
  specWhere((spec) => spec.modality === "strength" && spec.laterality === "bilateral");
const unilateralSpec = () =>
  specWhere((spec) => spec.modality === "strength" && spec.laterality === "unilateral");
const bodyweightSpec = () =>
  specWhere((spec) => spec.modality === "bodyweight" && spec.laterality === "none");
const timedSpec = () => specWhere((spec) => spec.modality === "isometric");

function pickOf(spec: CatalogSpec): FreestylePick {
  return {
    id: catalog.idByIndex[spec.index] as string,
    modality: spec.modality,
    laterality: spec.laterality,
  };
}

/** The wire operation for a freestyle start, parsed the way the route parses it. */
function freestyleStart(
  picks: FreestylePick[],
  overrides: { operationId?: string } = {},
): OperationOf<"start_session"> {
  const session = materializeFreestyleSession(picks, {
    now: NOW,
    timezone: "America/Chicago",
  });
  return workoutOperationSchema.options[0].parse({
    operationId: overrides.operationId ?? uuidv7(),
    kind: "start_session",
    entityId: session.sessionId,
    payload: session.payload,
  });
}

function apply(operation: OperationOf<"start_session"> | Record<string, unknown>) {
  return applyWorkoutOperation({
    userId,
    operation: workoutOperationSchema.parse(operation),
  });
}

async function ledgerRows() {
  return db.select({ id: clientOperations.operationId }).from(clientOperations);
}

async function sessionRows() {
  return db.select().from(workoutSessions).where(eq(workoutSessions.userId, userId));
}

beforeEach(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  userId = uuidv7();
  signedInUser.id = userId;
  await db
    .insert(users)
    .values({ id: userId, username: "freestyle-start-1", displayName: "Lifter" });
  await db.insert(userProfiles).values({ userId, timezone: "America/Chicago" });

  offline = createOfflineDb(`freestyle-start-test-${(counter += 1)}`);
  globalThis.fetch = routeFetch as typeof fetch;
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  for (const created of engines) created.stop();
  engines = [];
  offline.close();
  await offline.delete();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

function engine(): SyncEngine {
  const created = createSyncEngine({ db: offline, queueOwnerId: userId });
  engines.push(created);
  return created;
}

describe("starting a workout outside the plan", () => {
  it("is applied with strength, unilateral, bodyweight and timed picks, and stores no plan", async () => {
    const picks = [
      pickOf(strengthSpec()),
      pickOf(unilateralSpec()),
      pickOf(bodyweightSpec()),
      pickOf(timedSpec()),
    ];
    const start = freestyleStart(picks);

    const outcome = await apply(start);

    expect(outcome.status).toBe("applied");
    const [session] = await sessionRows();
    expect(session).toMatchObject({
      id: start.entityId,
      status: "active",
      cycleId: null,
      workoutDayId: null,
      startContext: null,
      originalPlanRevision: null,
      originalPlannedFor: null,
      dayNameSnapshot: null,
    });

    const logs = await db
      .select()
      .from(exerciseLogs)
      .where(eq(exerciseLogs.sessionId, start.entityId))
      .orderBy(asc(exerciseLogs.position));
    expect(logs.map((log) => log.exerciseId)).toEqual(picks.map((pick) => pick.id));
    expect(logs.map((log) => log.position)).toEqual([0, 1, 2, 3]);
    expect(logs.every((log) => log.plannedExerciseId === null)).toBe(true);
    // The captured target is stored exactly as the phone minted it.
    for (const [index, log] of logs.entries()) {
      expect(log.targetSnapshot).toEqual(
        start.payload.exerciseLogs[index]?.targetSnapshot,
      );
    }

    const rows = await db
      .select()
      .from(setLogs)
      .where(eq(setLogs.exerciseLogId, logs[1]!.id));
    // A unilateral pick opens as one left and one right row sharing set 1.
    expect(
      rows
        .map((row) => [row.setNumber, row.side])
        .sort(([, a], [, b]) => String(a).localeCompare(String(b))),
    ).toEqual([
      [1, "left"],
      [1, "right"],
    ]);
    expect(rows.every((row) => !row.completed)).toBe(true);
  });

  it("is answered from the ledger on a replay, and a different payload under the same id changes nothing", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const start = freestyleStart([pickOf(strengthSpec())]);

    const first = await apply(start);
    const second = await apply(start);
    const different = freestyleStart([pickOf(timedSpec())], {
      operationId: start.operationId,
    });
    const third = await apply(different);

    expect(first.status).toBe("applied");
    expect(second.status).toBe("replayed");
    expect(third.status).toBe("replayed");
    if (first.status === "rejected" || third.status === "rejected") return;
    expect(third.result).toEqual(first.result);
    expect(await sessionRows()).toHaveLength(1);
    expect(await ledgerRows()).toHaveLength(1);
    expect(await db.select({ id: exerciseLogs.id }).from(exerciseLogs)).toHaveLength(1);
  });

  it("is refused while another workout is open, and leaves no ledger row for the refusal", async () => {
    const open = freestyleStart([pickOf(strengthSpec())]);
    expect((await apply(open)).status).toBe("applied");

    const second = freestyleStart([pickOf(timedSpec())]);
    const refused = await apply(second);

    expect(refused.status).toBe("rejected");
    if (refused.status !== "rejected") return;
    expect(refused.reason).toBe("conflict");
    expect(refused.code).toBe(SESSION_ALREADY_ACTIVE_CODE);
    const sessions = await sessionRows();
    expect(sessions.map((row) => row.id)).toEqual([open.entityId]);
    const ledger = await ledgerRows();
    expect(ledger.map((row) => row.id)).toEqual([open.operationId]);
  });

  it("is refused for an exercise retired since the list was cached, with no session and no ledger row", async () => {
    const pick = pickOf(strengthSpec());
    await db.update(exercises).set({ active: false }).where(eq(exercises.id, pick.id));

    const refused = await apply(freestyleStart([pick]));

    expect(refused).toMatchObject({
      status: "rejected",
      reason: "conflict",
      message: "That exercise is no longer active.",
    });
    expect(await sessionRows()).toHaveLength(0);
    expect(await ledgerRows()).toHaveLength(0);
  });

  it("does not find another user's custom exercise", async () => {
    const otherId = uuidv7();
    await db
      .insert(users)
      .values({ id: otherId, username: "freestyle-start-2", displayName: "Other" });
    const foreignId = uuidv7();
    await db.insert(exercises).values({
      id: foreignId,
      slug: `freestyle-foreign-${foreignId}`,
      name: "Another lifter's movement",
      modality: "strength",
      difficulty: "beginner",
      createdBy: otherId,
    });

    const refused = await apply(
      freestyleStart([{ id: foreignId, modality: "strength" }]),
    );

    expect(refused).toMatchObject({ status: "rejected", reason: "not_found" });
    expect(await sessionRows()).toHaveLength(0);
    expect(await ledgerRows()).toHaveLength(0);
  });
});

describe("logging a freestyle workout", () => {
  it("refuses a load on an assisted pick, which is why its row draws as assistance", async () => {
    const spec = bodyweightSpec();
    const pick = pickOf(spec);
    await db.update(exercises).set({ assisted: true }).where(eq(exercises.id, pick.id));
    const start = freestyleStart([pick]);
    expect((await apply(start)).status).toBe("applied");
    const setId = start.payload.exerciseLogs[0]!.setLogs[0]!.id;

    const refused = await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: setId,
      payload: { completedAt: "2026-08-25T17:10:00Z", loadKg: 40, reps: 8 },
    });
    const accepted = await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: setId,
      payload: { completedAt: "2026-08-25T17:10:00Z", assistedLoadKg: 20, reps: 8 },
    });

    expect(refused).toMatchObject({ status: "rejected", reason: "conflict" });
    expect(accepted.status).toBe("applied");
  });

  it("drains the start, its sets and the finish from the phone, in order, and writes records and recents", async () => {
    const strength = pickOf(strengthSpec());
    const timed = pickOf(timedSpec());
    const untouched = pickOf(bodyweightSpec());

    const sessionId = await startFreestyleWorkout(
      offline,
      [strength, timed, untouched],
      {
        now: NOW,
        timezone: "America/Chicago",
      },
    );
    const [queuedStart] = await listAllOps(offline);
    const queued = toOperation(queuedStart!);
    if (queued.kind !== "start_session")
      throw new Error("the first queued change is not the start");
    const logs = queued.payload.exerciseLogs;
    const strengthSet = logs[0]!.setLogs[0]!.id;
    const timedSet = logs[1]!.setLogs[0]!.id;
    const queue = (operation: Record<string, unknown>) =>
      enqueueOperation(offline, {
        operation: workoutOperationSchema.parse(operation),
        queueGroup: sessionQueueGroup(sessionId),
      });
    await queue({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: strengthSet,
      payload: { completedAt: "2026-08-25T17:05:00.000Z", loadKg: 100, reps: 5 },
    });
    await queue({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: timedSet,
      payload: { completedAt: "2026-08-25T17:10:00.000Z", durationSeconds: 60 },
    });
    await queue({
      operationId: uuidv7(),
      kind: "finish_session",
      entityId: sessionId,
      payload: { completedAt: "2026-08-25T17:20:00.000Z" },
    });

    const outcome = await engine().drain();

    expect(outcome.sent).toBe(4);
    expect(outcome.failedGroups).toEqual([]);
    expect(await countPendingOps(offline)).toBe(0);

    const [session] = await sessionRows();
    expect(session).toMatchObject({
      id: sessionId,
      status: "completed",
      cycleId: null,
      workoutDayId: null,
    });
    const done = await db
      .select({ id: setLogs.id, completed: setLogs.completed })
      .from(setLogs)
      .where(eq(setLogs.completed, true));
    expect(done.map((row) => row.id).sort()).toEqual([strengthSet, timedSet].sort());

    // The finish counts a freestyle workout like any other: records and an
    // estimated max for the strength set, and a recent exercise for the two
    // that were performed, and not for the one nobody touched.
    const records = await db
      .select({ exerciseId: personalRecords.exerciseId })
      .from(personalRecords)
      .where(eq(personalRecords.userId, userId));
    expect(records.map((row) => row.exerciseId)).toContain(strength.id);
    const estimates = await db
      .select({ exerciseId: estimated1rms.exerciseId })
      .from(estimated1rms)
      .where(eq(estimated1rms.userId, userId));
    expect(estimates.map((row) => row.exerciseId)).toEqual([strength.id]);

    const performed = await db
      .select({ exerciseId: userExercisePreferences.exerciseId })
      .from(userExercisePreferences)
      .where(eq(userExercisePreferences.userId, userId));
    expect(performed.map((row) => row.exerciseId).sort()).toEqual(
      [strength.id, timed.id].sort(),
    );

    // And the next snapshot lists them, which is what makes them one tap away
    // offline the next time.
    const snapshot = await getWorkoutSnapshot(userId, NOW);
    expect(new Set(snapshot.preferences.freestyleExerciseIds)).toEqual(
      new Set([strength.id, timed.id]),
    );
  });

  it("leaves the start refused by the server parked, with nothing recorded for the rest", async () => {
    const pick = pickOf(strengthSpec());
    await db.update(exercises).set({ active: false }).where(eq(exercises.id, pick.id));
    const sessionId = await startFreestyleWorkout(offline, [pick], {
      now: NOW,
      timezone: "America/Chicago",
    });

    const outcome = await engine().drain();

    expect(outcome.failedGroups).toEqual([sessionQueueGroup(sessionId)]);
    expect(await sessionRows()).toHaveLength(0);
    expect(await ledgerRows()).toHaveLength(0);
  });
});
