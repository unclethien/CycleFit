import "fake-indexeddb/auto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { asc, eq, inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { db, pool } from "@/server/db/client";
import {
  users,
  trainingCycles,
  workoutDays,
  plannedExercises,
  exerciseGroups,
  workoutSessions,
} from "@/server/db/schema";
import { cycleRevisions } from "@/server/db/schema/cycle-revisions";
import {
  captureCycleRevision,
  advanceCycleRevision,
} from "@/server/repositories/cycle-revisions";
import { createCycle, replaceCyclePlan } from "@/server/repositories/cycle-editor";
import { activateCycle } from "@/server/services/cycle-activation";
import { getWorkoutSnapshot } from "@/server/services/workout-snapshot";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import { cyclePlanSchema, emptyCyclePlan } from "@/lib/cycles/plan-input";
import { workoutSnapshotSchema } from "@/lib/workouts/snapshot";
import { createOfflineDb, writeSnapshot } from "@/lib/offline/db";
import { listGroupOps, toOperation } from "@/lib/offline/queue";
import { startWorkout, sessionQueueGroup } from "@/features/workouts/start-workout";
import { signPreparationProof } from "@/server/workouts/preparation-token";
import { readPreparationFacts } from "@/lib/workouts/workout-preparation";
import { buildStartSession, resetWorkouts, seedPlan } from "../fixtures/workout-plan";
import { makeDeferrable, shorterStart } from "../fixtures/time-budget-start";
import {
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";

let userId: string;
let catalog: SeededCatalog;
beforeEach(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  userId = uuidv7();
  await db.insert(users).values({
    id: userId,
    username: "cycle-revision-provenanc-1",
    displayName: "Revision owner",
  });
  catalog = await seedCatalog();
});
afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

async function history(cycleId: string) {
  return db
    .select()
    .from(cycleRevisions)
    .where(eq(cycleRevisions.cycleId, cycleId))
    .orderBy(asc(cycleRevisions.revision));
}

describe("cycle revisions and original start provenance", () => {
  it("captures full legacy baseline before replacing identities, then appends monotonically", async () => {
    const old = await seedPlan({ userId, catalog, status: "draft" });
    const dayId = old.dayIdByOffset[0]!;
    const groupId = uuidv7();
    await db.insert(exerciseGroups).values({
      id: groupId,
      workoutDayId: dayId,
      kind: "superset",
      label: "A",
      position: 0,
      rounds: 3,
    });
    await db
      .update(plannedExercises)
      .set({
        groupId,
        groupPosition: 0,
        progressionConfig: { incrementKg: 2.5 },
        targetLoadKg: "42.50",
        plannedSets: {
          version: 1,
          items: [1, 2, 3].map((setNumber) => ({
            setNumber,
            role: "working" as const,
            reps: 8,
            durationSeconds: null,
            tempo: "3010",
          })),
        },
      })
      .where(eq(plannedExercises.id, old.planned[0]!.id));
    const beforeDays = await db
      .select()
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, old.cycleId))
      .orderBy(asc(workoutDays.dayOffset));
    const beforePlanned = await db
      .select()
      .from(plannedExercises)
      .where(inArray(plannedExercises.workoutDayId, old.dayIdByOffset))
      .orderBy(
        asc(plannedExercises.workoutDayId),
        asc(plannedExercises.position),
        asc(plannedExercises.id),
      );
    const plan = cyclePlanSchema.parse(emptyCyclePlan("2026-09-07"));
    await replaceCyclePlan(userId, old.cycleId, plan);
    const [baseline, after] = await history(old.cycleId);
    expect(baseline?.revision).toBe(0);
    expect(baseline?.snapshot.plannedExercises).toEqual(beforePlanned);
    expect(baseline?.snapshot.days.map(({ plannedFor: _date, ...day }) => day)).toEqual(
      beforeDays,
    );
    expect(baseline?.snapshot.days[0]).toMatchObject({
      id: dayId,
      plannedFor: "2026-08-24",
    });
    expect(baseline?.snapshot.groups[0]).toMatchObject({
      id: groupId,
      workoutDayId: dayId,
      kind: "superset",
      rounds: 3,
    });
    expect(
      baseline?.snapshot.plannedExercises.find((row) => row.id === old.planned[0]!.id),
    ).toMatchObject({
      targetLoadKg: "42.50",
      groupId,
      groupPosition: 0,
      progressionConfig: { incrementKg: 2.5 },
    });
    expect(after?.revision).toBe(1);
    expect(after?.snapshot.days[0]?.plannedFor).toBe("2026-09-07");
    await Promise.all([
      replaceCyclePlan(userId, old.cycleId, plan),
      replaceCyclePlan(userId, old.cycleId, plan),
    ]);
    const records = await history(old.cycleId);
    expect(records.map((row) => row.revision)).toEqual([0, 1, 2, 3]);
    expect(records[0]).toEqual(baseline);
    expect(records[1]).toEqual(after);
  });

  it("rolls back revision and captured history together and rejects another owner", async () => {
    const cycleId = await createCycle(
      userId,
      cyclePlanSchema.parse(emptyCyclePlan("2026-09-07")),
    );
    const before = await history(cycleId);
    await expect(
      db.transaction(async (tx) => {
        await captureCycleRevision(tx, userId, cycleId);
        await tx
          .update(trainingCycles)
          .set({ goal: "must roll back" })
          .where(eq(trainingCycles.id, cycleId));
        await advanceCycleRevision(tx, userId, cycleId);
        throw new Error("injected failure");
      }),
    ).rejects.toThrow("injected failure");
    expect(await history(cycleId)).toEqual(before);
    await expect(
      db.transaction((tx) => captureCycleRevision(tx, uuidv7(), cycleId)),
    ).rejects.toThrow("does not exist");
    expect(
      await replaceCyclePlan(
        uuidv7(),
        cycleId,
        cyclePlanSchema.parse(emptyCyclePlan("2026-09-07")),
      ),
    ).toBe(false);
    expect(await history(cycleId)).toEqual(before);
  });

  it("rejects database history overwrites and negative revisions", async () => {
    const cycleId = await createCycle(
      userId,
      cyclePlanSchema.parse(emptyCyclePlan("2026-09-07")),
    );
    const before = await history(cycleId);
    await expect(
      db
        .update(cycleRevisions)
        .set({ snapshot: { ...before[0]!.snapshot, days: [] } })
        .where(eq(cycleRevisions.cycleId, cycleId)),
    ).rejects.toThrow();
    await expect(
      db
        .update(trainingCycles)
        .set({ revision: -1 })
        .where(eq(trainingCycles.id, cycleId)),
    ).rejects.toThrow();
    expect(await history(cycleId)).toEqual(before);
  });

  it("captures activation and accepts legacy starts without pretending draft revisions are active edits", async () => {
    const plan = await seedPlan({ userId, catalog, status: "draft" });
    expect(
      await activateCycle(userId, plan.cycleId, new Date("2026-08-25T18:00:00Z")),
    ).toMatchObject({ ok: true });
    expect(
      (await history(plan.cycleId)).map((row) => [
        row.revision,
        row.snapshot.cycle.status,
      ]),
    ).toEqual([
      [0, "draft"],
      [1, "active"],
    ]);
    const operation = buildStartSession({ plan, dayOffset: 0 });
    expect(await applyWorkoutOperation({ userId, operation })).toMatchObject({
      status: "applied",
    });
    const [session] = await db
      .select()
      .from(workoutSessions)
      .where(eq(workoutSessions.id, operation.entityId));
    expect(session).toMatchObject({
      originalPlanRevision: null,
      originalPlannedFor: null,
    });
  });

  it("preserves snapshot → materializer → IndexedDB → refreshed cache → replay → session provenance", async () => {
    const plan = await seedPlan({ userId, catalog });
    const snapshot = workoutSnapshotSchema.parse(
      await getWorkoutSnapshot(userId, new Date("2026-08-24T18:00:00Z")),
    );
    expect(snapshot.todayPlan?.planRevision).toBe(0);
    const offline = createOfflineDb(`provenance-${uuidv7()}`);
    try {
      const sessionId = await startWorkout(offline, snapshot.todayPlan!, {
        now: new Date("2026-08-25T18:00:00Z"),
        exerciseNames: snapshot.exerciseNames,
      });
      await writeSnapshot(offline, {
        ...snapshot,
        todayPlan: { ...snapshot.todayPlan!, planRevision: 9, date: "2026-09-01" },
      });
      const queued = await listGroupOps(offline, sessionQueueGroup(sessionId));
      const operation = toOperation(queued[0]!);
      expect(operation.payload).toMatchObject({
        planRevision: 0,
        plannedFor: "2026-08-24",
      });
      expect(await applyWorkoutOperation({ userId, operation })).toMatchObject({
        status: "applied",
      });
      await db
        .update(trainingCycles)
        .set({ revision: 1 })
        .where(eq(trainingCycles.id, plan.cycleId));
      expect(await applyWorkoutOperation({ userId, operation })).toMatchObject({
        status: "replayed",
      });
      const [session] = await db
        .select()
        .from(workoutSessions)
        .where(eq(workoutSessions.id, sessionId));
      expect(session).toMatchObject({
        originalPlanRevision: 0,
        originalPlannedFor: "2026-08-24",
      });
    } finally {
      offline.close();
      await offline.delete();
    }
  });

  it("accepts a shortened start only under the revision and date its proof names", async () => {
    const plan = await seedPlan({ userId, catalog });
    const day = plan.planned.filter((row) => row.dayOffset === 0);
    const deferrable = day.at(-1);
    if (deferrable === undefined) throw new Error("fixture produced no day to shorten");
    await makeDeferrable(deferrable.exerciseId);

    const { operation } = await shorterStart({
      userId,
      now: new Date("2026-08-24T18:00:00Z"),
    });
    const context = operation.payload.startContext;
    if (context?.version !== 2) throw new Error("the start carries no time budget");
    const facts = readPreparationFacts(context.timeBudget.proof);
    if (!facts) throw new Error("the proof does not read back");

    // Both forgeries are signed by this very server, so the signature is
    // genuine and only the statement is wrong: a proof issued for the next
    // revision of this day, and one issued for the day after.
    for (const elsewhere of [
      { planRevision: facts.planRevision + 1 },
      { plannedFor: "2026-08-25" },
    ]) {
      const outcome = await applyWorkoutOperation({
        userId,
        operation: {
          ...operation,
          operationId: uuidv7(),
          payload: {
            ...operation.payload,
            startContext: {
              ...context,
              timeBudget: {
                ...context.timeBudget,
                proof: signPreparationProof({ ...facts, ...elsewhere }),
              },
            },
          },
        },
      });
      expect(outcome, JSON.stringify(elsewhere)).toMatchObject({
        status: "rejected",
        reason: "conflict",
        message:
          "The time-budget proof describes a different workout. Keep this workout on this phone.",
      });
      expect(await db.select().from(workoutSessions)).toHaveLength(0);
    }

    // The proof the server actually issued for this revision of this day.
    expect(await applyWorkoutOperation({ userId, operation })).toMatchObject({
      status: "applied",
    });
    const [session] = await db
      .select()
      .from(workoutSessions)
      .where(eq(workoutSessions.id, operation.entityId));
    expect(session).toMatchObject({
      originalPlanRevision: 0,
      originalPlannedFor: "2026-08-24",
    });
    expect(session?.startContext?.version).toBe(2);
  });

  it.each([{ planRevision: 1 }, { plannedFor: "2026-08-25" }])(
    "rejects supplied stale provenance %j without creating a session",
    async (provenance) => {
      const plan = await seedPlan({ userId, catalog });
      const base = buildStartSession({ plan, dayOffset: 0 });
      const operation = { ...base, payload: { ...base.payload, ...provenance } };
      expect(await applyWorkoutOperation({ userId, operation })).toMatchObject({
        status: "rejected",
        reason: "conflict",
      });
      expect(await db.select().from(workoutSessions)).toHaveLength(0);
      const otherUserId = uuidv7();
      await db.insert(users).values({
        id: otherUserId,
        username: "cycle-revision-provenanc-2",
        displayName: "Other owner",
      });
      expect(
        await applyWorkoutOperation({ userId: otherUserId, operation }),
      ).toMatchObject({ status: "rejected", reason: "not_found" });
    },
  );
});
