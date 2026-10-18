import "fake-indexeddb/auto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { uuidv7 } from "uuidv7";
import { eq } from "drizzle-orm";
import { createOfflineDb, type OfflineDb } from "@/lib/offline/db";
import { enqueueOperation, listAllOps, toOperation } from "@/lib/offline/queue";
import { createSyncEngine, type SyncEngine } from "@/lib/offline/sync-engine";
import { QUEUE_OWNER_HEADER } from "@/lib/offline/queue-owner";
import { workoutRecoveryPreviewSchema } from "@/lib/workouts/recovery";
import type { StartSessionOperation } from "@/lib/workouts/operations";
import { db, pool } from "@/server/db/client";
import {
  users,
  trainingCycles,
  workoutDays,
  workoutSessions,
  exerciseLogs,
  setLogs,
} from "@/server/db/schema";
import {
  captureCycleRevision,
  advanceCycleRevision,
} from "@/server/repositories/cycle-revisions";
import { getWorkoutSnapshot } from "@/server/services/workout-snapshot";
import { resetCatalog, seedCatalog } from "../fixtures/exercise-catalog";
import { buildStartSession, resetWorkouts, seedPlan } from "../fixtures/workout-plan";
import { makeDeferrable, shorterStart } from "../fixtures/time-budget-start";

const owner = {
  id: "",
  username: "recovery-owner",
  displayName: "Recovery owner",
  isAdmin: false,
};
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: async () => ({ ok: true, user: owner }),
}));
const { POST: operationRoute } = await import("@/app/api/workouts/ops/route");
const { POST: recoveryRoute } = await import("@/app/api/workouts/recovery/route");

let offline: OfflineDb;
let engine: SyncEngine;
let start: StartSessionOperation;
let plan: Awaited<ReturnType<typeof seedPlan>>;

beforeEach(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  owner.id = uuidv7();
  await db.insert(users).values(owner);
  plan = await seedPlan({ userId: owner.id, catalog: await seedCatalog() });
  start = buildStartSession({ plan, dayOffset: 0 });
  start.payload.planRevision = 0;
  start.payload.plannedFor = "2026-08-24";
  await db.transaction(async (tx) => {
    await captureCycleRevision(tx, owner.id, plan.cycleId);
    await tx
      .update(workoutDays)
      .set({ dayOffset: 14 })
      .where(eq(workoutDays.id, plan.dayIdByOffset[0]!));
    await tx
      .update(workoutDays)
      .set({ dayOffset: 0 })
      .where(eq(workoutDays.id, plan.dayIdByOffset[1]!));
    await tx
      .update(workoutDays)
      .set({ dayOffset: 1 })
      .where(eq(workoutDays.id, plan.dayIdByOffset[0]!));
    await advanceCycleRevision(tx, owner.id, plan.cycleId);
  });
  offline = createOfflineDb(`recovery-drain-${uuidv7()}`);
  const forward = async (operation: unknown) => {
    const response = await operationRoute(
      new Request("http://localhost/api/workouts/ops", {
        method: "POST",
        headers: { "content-type": "application/json", [QUEUE_OWNER_HEADER]: owner.id },
        body: JSON.stringify(operation),
      }),
    );
    if (!response.ok) {
      const { HttpError } = await import("@/lib/query/client");
      const body = await response.json();
      throw new HttpError(response.status, body.error.message);
    }
    return response.json();
  };
  engine = createSyncEngine({
    db: offline,
    postOperation: forward,
    fetchSnapshot: () => getWorkoutSnapshot(owner.id, new Date("2026-08-25T18:00:00Z")),
  });
});
afterEach(async () => {
  engine.stop();
  offline.close();
  await offline.delete();
});
afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

async function recovery(body: unknown, queueOwnerId = owner.id) {
  return recoveryRoute(
    new Request("http://localhost/api/workouts/recovery", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [QUEUE_OWNER_HEADER]: queueOwnerId,
      },
      body: JSON.stringify(body),
    }),
  );
}

describe("recovering a retained offline workout through the real routes", () => {
  it.each([false, true])(
    "drains original dependent sets exactly once, legacy=%s",
    async (legacy) => {
      if (legacy) {
        delete start.payload.planRevision;
        delete start.payload.plannedFor;
      }
      const setId = start.payload.exerciseLogs[0]!.setLogs[0]!.id;
      const complete = {
        operationId: uuidv7(),
        kind: "complete_set" as const,
        entityId: setId,
        payload: { completedAt: "2026-08-25T17:05:00Z", reps: 8, loadKg: 60 },
      };
      const finish = {
        operationId: uuidv7(),
        kind: "finish_session" as const,
        entityId: start.entityId,
        payload: { completedAt: "2026-08-25T17:45:00Z" },
      };
      for (const operation of [start, complete, finish])
        await enqueueOperation(offline, { operation, queueGroup: start.entityId });
      expect((await engine.drain()).failedGroups).toEqual([start.entityId]);
      const before = await listAllOps(offline);
      expect(before.map(toOperation)).toEqual([start, complete, finish]);
      expect(before.map((op) => op.status)).toEqual(["failed", "pending", "pending"]);
      const response = await recovery({ action: "preview", operation: start });
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const preview = workoutRecoveryPreviewSchema.parse(await response.json());
      const candidate = preview.candidates.find((row) => row.revision === 0)!;
      expect(candidate.plannedFor).toBe("2026-08-24");
      expect(await listAllOps(offline)).toEqual(before);
      const approved = await recovery({
        action: "recover",
        operation: start,
        token: candidate.token,
      });
      expect(approved.status).toBe(200);
      const result = await approved.json();
      // Simulate a lost response: original failed row remains and confirmation is repeated.
      expect(await listAllOps(offline)).toEqual(before);
      const replay = await recovery({
        action: "recover",
        operation: start,
        token: candidate.token,
      });
      expect(replay.status).toBe(200);
      expect(await replay.json()).toEqual(result);
      expect((await engine.retry(start.entityId)).sent).toBe(3);
      expect(await listAllOps(offline)).toEqual([]);
      const [session] = await db
        .select()
        .from(workoutSessions)
        .where(eq(workoutSessions.id, start.entityId));
      expect(session).toMatchObject({
        status: "completed",
        workoutDayId: plan.dayIdByOffset[0],
        originalPlanRevision: 0,
        originalPlannedFor: "2026-08-24",
        dayNameSnapshot: "Training day 0",
      });
      const [set] = await db.select().from(setLogs).where(eq(setLogs.id, setId));
      expect(set).toMatchObject({ completed: true, reps: 8, loadKg: "60.00" });
      const snapshot = await getWorkoutSnapshot(
        owner.id,
        new Date("2026-08-25T18:00:00Z"),
      );
      expect(snapshot.todayPlan).toMatchObject({
        dayOffset: 1,
        completedSessionId: start.entityId,
      });
      const duplicate = buildStartSession({ plan, dayOffset: 0 });
      const duplicateResponse = await operationRoute(
        new Request("http://localhost/api/workouts/ops", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [QUEUE_OWNER_HEADER]: owner.id,
          },
          body: JSON.stringify(duplicate),
        }),
      );
      expect(duplicateResponse.status).toBe(409);
      expect(
        (
          await db
            .select()
            .from(trainingCycles)
            .where(eq(trainingCycles.id, plan.cycleId))
        )[0]?.revision,
      ).toBe(1);
    },
  );

  it("carries a shortened start through recovery unchanged, under this key alone", async () => {
    // Today is the day the fixture moved to offset 1, and its trailing slot is
    // given a pattern the budget may set aside.
    const NOW = new Date("2026-08-25T18:00:00Z");
    const trailing = plan.planned.filter((row) => row.dayOffset === 0).at(-1);
    if (trailing === undefined) throw new Error("fixture produced no day to shorten");
    await makeDeferrable(trailing.exerciseId);

    const { operation, selection } = await shorterStart({ userId: owner.id, now: NOW });
    expect(selection.deferredSlotIds).toEqual([trailing.id]);

    // The plan moves on under the queued workout, which is what makes this a
    // recovery rather than an ordinary drain.
    await db.transaction(async (tx) => {
      await captureCycleRevision(tx, owner.id, plan.cycleId);
      await tx
        .update(workoutDays)
        .set({ name: "Renamed while the phone was offline" })
        .where(eq(workoutDays.id, plan.dayIdByOffset[0]!));
      await advanceCycleRevision(tx, owner.id, plan.cycleId);
    });

    const setId = operation.payload.exerciseLogs[0]!.setLogs[0]!.id;
    const queue = [
      operation,
      {
        operationId: uuidv7(),
        kind: "complete_set" as const,
        entityId: setId,
        payload: { completedAt: "2026-08-25T18:05:00Z", reps: 8, loadKg: 60 },
      },
      {
        operationId: uuidv7(),
        kind: "finish_session" as const,
        entityId: operation.entityId,
        payload: { completedAt: "2026-08-25T18:40:00Z" },
      },
    ];
    for (const queued of queue)
      await enqueueOperation(offline, {
        operation: queued,
        queueGroup: operation.entityId,
      });
    expect((await engine.drain()).failedGroups).toEqual([operation.entityId]);

    const preview = workoutRecoveryPreviewSchema.parse(
      await (await recovery({ action: "preview", operation })).json(),
    );
    const candidate = preview.candidates.find((row) => row.revision === 1);
    if (candidate === undefined)
      throw new Error("no candidate for the queued revision");

    // The preparation proof survives an AUTH_SECRET rotation on purpose; a
    // recovery approval does not. A token whose body this server wrote but
    // whose signature another key made confirms nothing.
    const body = candidate.token.split(".")[0]!;
    const forged = `${body}.${createHmac(
      "sha256",
      "another-auth-secret-0123456789abcdefghij",
    )
      .update("cyclefit/workout-recovery/v1\n")
      .update(body)
      .digest("base64url")}`;
    const before = await listAllOps(offline);
    expect(
      (await recovery({ action: "recover", operation, token: forged })).status,
    ).toBe(409);
    expect(await listAllOps(offline)).toEqual(before);
    expect(await db.select().from(workoutSessions)).toEqual([]);

    expect(
      (await recovery({ action: "recover", operation, token: candidate.token })).status,
    ).toBe(200);
    expect((await engine.retry(operation.entityId)).sent).toBe(3);
    expect(await listAllOps(offline)).toEqual([]);

    const [session] = await db
      .select()
      .from(workoutSessions)
      .where(eq(workoutSessions.id, operation.entityId));
    expect(session).toMatchObject({
      status: "completed",
      originalPlanRevision: 1,
      dayNameSnapshot: "Training day 0",
    });
    // The account of why the workout was short is the one the device wrote,
    // replayed against the revision it was written under.
    expect(session?.startContext).toEqual(operation.payload.startContext);

    const logs = await db
      .select({ plannedExerciseId: exerciseLogs.plannedExerciseId })
      .from(exerciseLogs)
      .where(eq(exerciseLogs.sessionId, operation.entityId));
    expect(logs.map((row) => row.plannedExerciseId).sort()).toEqual(
      [...selection.acceptedSlotIds].sort(),
    );
  });

  it("rejects wrong account and forged top-level approval without touching the queue", async () => {
    await enqueueOperation(offline, { operation: start, queueGroup: start.entityId });
    await engine.drain();
    const before = await listAllOps(offline);
    expect(
      (await recovery({ action: "preview", operation: start }, uuidv7())).status,
    ).toBe(403);
    expect(
      (await recovery({ action: "preview", operation: start, approved: true })).status,
    ).toBe(400);
    expect(
      (await recovery({ action: "recover", operation: start, token: "forged" })).status,
    ).toBe(409);
    expect(await listAllOps(offline)).toEqual(before);
    expect(await db.select().from(workoutSessions)).toEqual([]);
  });
});
