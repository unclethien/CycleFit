import { afterAll, beforeEach, expect, it, vi } from "vitest";
import pg from "pg";
import { asc, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { emptyCyclePlan } from "@/lib/cycles/plan-input";
import { db, pool } from "@/server/db/client";
import { users, workoutDays } from "@/server/db/schema";
import { replaceDayContents } from "@/server/repositories/cycle-editor";
import { resetCatalog, seedCatalog } from "../fixtures/exercise-catalog";
import { resetWorkouts, seedPlan, type SeededPlan } from "../fixtures/workout-plan";

/**
 * Rewriting the days of a stored cycle sends one UPDATE for all of them, and
 * every day still ends up with its own values.
 */

let userId: string;
let plan: SeededPlan;

beforeEach(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  const catalog = await seedCatalog();
  userId = uuidv7();
  await db
    .insert(users)
    .values({ id: userId, username: "batched-days", displayName: "Lifter" });
  plan = await seedPlan({ userId, catalog, startsOn: "2026-08-25" });
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

it("gives each day its own name, rest flag and notes in a single statement", async () => {
  const days = emptyCyclePlan("2026-08-25").days.map((day) => ({
    ...day,
    name: day.dayOffset % 3 === 0 ? null : `Rewritten day ${String(day.dayOffset)}`,
    isRest: day.dayOffset % 2 === 1,
    notes: day.dayOffset % 4 === 0 ? undefined : `Note for ${String(day.dayOffset)}`,
  }));

  const spy = vi.spyOn(pg.Client.prototype, "query");
  let statements: string[];
  try {
    await db.transaction((tx) => replaceDayContents(tx, userId, plan.cycleId, days));
    statements = spy.mock.calls.map((call) => {
      const first: unknown = call[0];
      return typeof first === "string"
        ? first
        : ((first as { text?: string } | undefined)?.text ?? "");
    });
  } finally {
    spy.mockRestore();
  }
  expect(
    statements.filter((text) => text.startsWith('update "workout_days"')),
  ).toHaveLength(1);

  const stored = await db
    .select({
      id: workoutDays.id,
      dayOffset: workoutDays.dayOffset,
      name: workoutDays.name,
      isRest: workoutDays.isRest,
      notes: workoutDays.notes,
    })
    .from(workoutDays)
    .where(eq(workoutDays.cycleId, plan.cycleId))
    .orderBy(asc(workoutDays.dayOffset));

  expect(stored).toHaveLength(days.length);
  for (const day of days) {
    const row = stored[day.dayOffset];
    expect(row?.id).toBe(plan.dayIdByOffset[day.dayOffset]);
    expect(row?.name).toBe(day.name);
    expect(row?.isRest).toBe(day.isRest);
    expect(row?.notes).toBe(day.notes ?? null);
  }
});
