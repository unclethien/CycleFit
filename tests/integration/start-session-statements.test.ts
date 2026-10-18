import { afterAll, beforeEach, expect, it, vi } from "vitest";
import pg from "pg";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { db, pool } from "@/server/db/client";
import { exerciseLogs, setLogs, users, userProfiles } from "@/server/db/schema";
import { getWorkoutSnapshot } from "@/server/services/workout-snapshot";
import { startSession } from "@/server/repositories/session-start";
import { materializeSession } from "@/lib/workouts/materialize-session";
import { workoutOperationSchema } from "@/lib/workouts/operations";
import { resetCatalog, seedCatalog } from "../fixtures/exercise-catalog";
import { resetWorkouts, seedPlan } from "../fixtures/workout-plan";

/**
 * How many statements writing a started workout takes.
 *
 * The rows of a workout go in as multi-row inserts, so the statement count
 * follows the shape of the workout (exercise rows, then set rows), not the
 * number of sets in it. Statements are counted at the driver, where every one
 * Drizzle sends passes.
 */

let userId: string;
const NOW = new Date("2026-08-25T18:00:00Z");

beforeEach(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  const catalog = await seedCatalog();
  userId = uuidv7();
  await db
    .insert(users)
    .values({ id: userId, username: "start-statements", displayName: "Lifter" });
  await db
    .insert(userProfiles)
    .values({ userId, timezone: "America/Chicago", unitSystem: "metric" });
  await seedPlan({ userId, catalog, startsOn: "2026-08-25" });
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

async function statementsDuring(body: () => Promise<unknown>): Promise<string[]> {
  const spy = vi.spyOn(pg.Client.prototype, "query");
  try {
    await body();
    return spy.mock.calls.map((call) => {
      const first: unknown = call[0];
      if (typeof first === "string") return first;
      return (first as { text?: string } | undefined)?.text ?? "";
    });
  } finally {
    spy.mockRestore();
  }
}

it("writes every exercise row in one statement and every set row in one", async () => {
  const snapshot = await getWorkoutSnapshot(userId, NOW);
  if (!snapshot.todayPlan) throw new Error("Expected today's plan");
  const session = materializeSession(snapshot.todayPlan, {
    now: NOW,
    timezone: "America/Chicago",
    exerciseNames: snapshot.exerciseNames,
  });
  const operation = workoutOperationSchema.options[0].parse({
    operationId: uuidv7(),
    kind: "start_session",
    entityId: session.sessionId,
    payload: session.payload,
  });
  const exerciseCount = operation.payload.exerciseLogs.length;
  const setCount = operation.payload.exerciseLogs.reduce(
    (sum, log) => sum + log.setLogs.length,
    0,
  );
  expect(exerciseCount).toBeGreaterThan(1);
  expect(setCount).toBeGreaterThan(exerciseCount);

  let outcome: Awaited<ReturnType<typeof startSession>> | undefined;
  const statements = await statementsDuring(async () => {
    outcome = await db.transaction((tx) => startSession(tx, userId, operation));
  });

  expect(outcome?.ok).toBe(true);
  expect(
    statements.filter((text) => text.startsWith('insert into "exercise_logs"')),
  ).toHaveLength(1);
  expect(
    statements.filter((text) => text.startsWith('insert into "set_logs"')),
  ).toHaveLength(1);

  const rows = await db
    .select({ id: exerciseLogs.id, position: exerciseLogs.position })
    .from(exerciseLogs)
    .where(eq(exerciseLogs.sessionId, operation.entityId));
  expect(rows.map((row) => row.id).sort()).toEqual(
    operation.payload.exerciseLogs.map((log) => log.id).sort(),
  );
  const sets = await db
    .select({ id: setLogs.id })
    .from(setLogs)
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .where(eq(exerciseLogs.sessionId, operation.entityId));
  expect(sets).toHaveLength(setCount);
});
