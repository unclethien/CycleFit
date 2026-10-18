import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import { users, userProfiles } from "@/server/db/schema";
import { getWorkoutSnapshot } from "@/server/services/workout-snapshot";
import {
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import { seedSessionWithSets } from "../fixtures/session-with-sets";
import {
  addDays,
  resetWorkouts,
  seedPlan,
  type SeededPlan,
} from "../fixtures/workout-plan";

/**
 * What Today is told about skipped days.
 *
 * The offer rides in the snapshot so the card can be drawn offline, and it comes
 * from the same rule the catch-up preview applies, so these cases are the ones
 * the preview would refuse as well.
 */

let catalog: SeededCatalog;
let userId: string;

/** 18:00 UTC is 13:00 in Chicago on the same date: today is unambiguous. */
const NOW = new Date("2026-08-25T18:00:00Z");
const TODAY = "2026-08-25";

beforeEach(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();
  userId = uuidv7();
  await db
    .insert(users)
    .values({ id: userId, username: "snapshot-catch-up-1", displayName: "Lifter" });
  await db
    .insert(userProfiles)
    .values({ userId, timezone: "America/Chicago", availableDays: [1, 2, 3, 4, 5] });
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

/** Training days sit at 0, 2, 4, 7, 9 and 11; this makes `dayOffset` today. */
async function planWithTodayAt(dayOffset: number): Promise<SeededPlan> {
  return seedPlan({ userId, catalog, startsOn: addDays(TODAY, -dayOffset) });
}

const catchUpOf = async () =>
  (await getWorkoutSnapshot(userId, NOW)).todayPlan?.catchUp;

describe("the snapshot's catch-up offer", () => {
  it("lists the skipped workouts, most recent first, and leaves out rest days", async () => {
    const plan = await planWithTodayAt(4);
    const start = addDays(TODAY, -4);
    expect(plan.cycleId).toBeTruthy();
    expect(await catchUpOf()).toEqual({
      missed: [
        { date: addDays(start, 2), name: expect.any(String) },
        { date: addDays(start, 0), name: expect.any(String) },
      ],
    });
  });

  it("is offered on a rest day, where the missed workout takes the rest's place", async () => {
    await planWithTodayAt(3);
    const offer = await catchUpOf();
    expect(offer?.missed.map((day) => day.date)).toEqual([
      addDays(TODAY, -1),
      addDays(TODAY, -3),
    ]);
  });

  it("is empty on the plan's first day", async () => {
    await planWithTodayAt(0);
    expect(await catchUpOf()).toBeNull();
  });

  it("drops a day that was trained", async () => {
    const plan = await planWithTodayAt(4);
    await seedSessionWithSets({
      userId,
      cycleId: plan.cycleId,
      workoutDayId: plan.dayIdByOffset[2]!,
      exerciseId: catalog.idByIndex[0]!,
      status: "completed",
      completedSets: 2,
    });
    expect((await catchUpOf())?.missed.map((entry) => entry.date)).toEqual([
      addDays(TODAY, -4),
    ]);
  });

  it("is withdrawn once today has been trained", async () => {
    const plan = await planWithTodayAt(4);
    await seedSessionWithSets({
      userId,
      cycleId: plan.cycleId,
      workoutDayId: plan.dayIdByOffset[4]!,
      exerciseId: catalog.idByIndex[0]!,
      status: "completed",
      completedSets: 3,
    });
    expect(await catchUpOf()).toBeNull();
  });

  it("is withdrawn while a workout is open", async () => {
    const plan = await planWithTodayAt(4);
    await seedSessionWithSets({
      userId,
      cycleId: plan.cycleId,
      workoutDayId: plan.dayIdByOffset[0]!,
      exerciseId: catalog.idByIndex[0]!,
      status: "active",
      completedSets: 0,
    });
    expect(await catchUpOf()).toBeNull();
  });

  it("is withdrawn when the profile names no available days", async () => {
    await planWithTodayAt(4);
    await db
      .update(userProfiles)
      .set({ availableDays: null })
      .where(eq(userProfiles.userId, userId));
    expect(await catchUpOf()).toBeNull();
  });
});
