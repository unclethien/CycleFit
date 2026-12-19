import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import { exercises, trainingCycles, users } from "@/server/db/schema";
import { findEditableCycle, listCycles } from "@/server/repositories/cycle-editor";
import { findSessionDetail } from "@/server/repositories/session-history";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import type { WorkoutOperation } from "@/lib/workouts/operations";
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
 * An archived cycle planned in reps on an exercise that has since become a hold.
 *
 * Moving an exercise to the hold type rewrites no plan and no workout. Two such
 * rows on production sit in archived cycles, which are never reviewed and so
 * never carried into a new one. What they must still do is read back: the
 * workout in History and the past plan in the plan list, with the reps they
 * were planned and done in.
 */

let catalog: SeededCatalog;
let plan: SeededPlan;
let userId: string;

beforeEach(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  userId = uuidv7();
  await db
    .insert(users)
    .values({ id: userId, username: "archived-hold-plan", displayName: "Lifter" });

  plan = await seedPlan({ userId, catalog });
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

async function apply(operation: WorkoutOperation): Promise<void> {
  const outcome = await applyWorkoutOperation({ userId, operation });
  if (outcome.status === "rejected") {
    throw new Error(`${operation.kind} rejected: ${outcome.message}`);
  }
}

/**
 * Day 0's first exercise, a strength row planned 3 × 8-12, done for one set of
 * 5 at 100 kg; then the cycle is archived and the exercise becomes a hold, the
 * way the hold migration moves a catalog row.
 */
async function archiveAfterTheMove(): Promise<{
  sessionId: string;
  exerciseId: string;
}> {
  const planned = plan.planned.find(
    (row) => row.dayOffset === 0 && row.position === 0,
  )!;
  expect(planned.modality).toBe("strength");

  const start = buildStartSession({ plan, dayOffset: 0 });
  await apply(start);
  const log = start.payload.exerciseLogs.find(
    (entry) => entry.exerciseId === planned.exerciseId,
  )!;
  await apply({
    operationId: uuidv7(),
    kind: "complete_set",
    entityId: log.setLogs[0]!.id,
    payload: { completedAt: "2026-08-25T17:30:00Z", reps: 5, loadKg: 100 },
  });
  await apply({
    operationId: uuidv7(),
    kind: "finish_session",
    entityId: start.entityId,
    payload: { completedAt: "2026-08-25T18:15:00Z" },
  });

  await db
    .update(trainingCycles)
    .set({ status: "archived" })
    .where(eq(trainingCycles.id, plan.cycleId));
  await db
    .update(exercises)
    .set({ modality: "isometric" })
    .where(eq(exercises.id, planned.exerciseId));

  return { sessionId: start.entityId, exerciseId: planned.exerciseId };
}

describe("an archived cycle planned in reps on a now-hold exercise", () => {
  it("still opens its workout in History, with the reps and weight done", async () => {
    const { sessionId, exerciseId } = await archiveAfterTheMove();

    const detail = await findSessionDetail(userId, sessionId);

    expect(detail?.status).toBe("completed");
    const exercise = detail?.exercises.find((entry) => entry.exerciseId === exerciseId);
    expect(exercise?.modality).toBe("strength");
    expect(
      exercise?.sets
        .filter((set) => set.completed)
        .map(({ reps, loadKg, durationSeconds }) => ({
          reps,
          loadKg,
          durationSeconds,
        })),
    ).toEqual([{ reps: 5, loadKg: "100.00", durationSeconds: null }]);
  });

  it("stays in the plan list, and its plan reads back with the reps as written", async () => {
    const { exerciseId } = await archiveAfterTheMove();

    const listed = await listCycles(userId);
    expect(listed.map(({ id, status }) => ({ id, status }))).toEqual([
      { id: plan.cycleId, status: "archived" },
    ]);

    const cycle = await findEditableCycle(userId, plan.cycleId);
    const row = cycle?.days
      .find((day) => day.dayOffset === 0)
      ?.exercises.find((entry) => entry.exerciseId === exerciseId);
    expect(row).toMatchObject({
      modality: "isometric",
      sets: 3,
      repMin: 8,
      repMax: 12,
      targetLoadKg: 60,
    });
  });
});
