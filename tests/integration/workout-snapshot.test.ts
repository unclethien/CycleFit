import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  exerciseGroups,
  plannedExercises,
  trainingCycles,
  userProfiles,
  users,
} from "@/server/db/schema";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import { getWorkoutSnapshot } from "@/server/services/workout-snapshot";
import {
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import {
  addDays,
  buildStartSession,
  plannedForDay,
  resetWorkouts,
  seedPlan,
  type SeededPlan,
} from "../fixtures/workout-plan";

/**
 * The offline snapshot (docs/OFFLINE_SYNC.md §2).
 *
 * This is the whole of what an offline cold start has to work from, so the
 * assertions are about completeness as much as correctness: exactly the keys,
 * previous performance already embedded, and a name for every exercise the
 * client will have to render — including one the plan does not mention because
 * it was substituted in.
 *
 * "Today" is computed from the user's own timezone, which is why the fixture
 * anchors the cycle to the real current date rather than a literal.
 */

let catalog: SeededCatalog;
let userId: string;

/**
 * A fixed instant, passed to the service rather than read from the clock.
 *
 * 18:00 UTC is 13:00 the same day in Chicago, so "today" is unambiguous. The
 * suite used to anchor its fixture to the real current date and let the service
 * read its own clock, which meant a run spanning local midnight would compute a
 * different day than the fixture seeded — a once-a-day flake that would look
 * like a broken query.
 */
const NOW = new Date("2026-08-25T18:00:00Z");

/** The user's local date at `instant`, the same way the service decides it. */
function localDateIn(timeZone: string, instant: Date = NOW): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}

/** A cycle whose day `dayOffset` falls on NOW, so the snapshot has work. */
async function seedPlanStartingSoThat(dayOffset: number): Promise<SeededPlan> {
  return seedPlan({
    userId,
    catalog,
    startsOn: addDays(localDateIn("America/Chicago"), -dayOffset),
  });
}

beforeEach(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  userId = uuidv7();
  await db.insert(users).values({ id: userId, displayName: "Lifter" });
  await db.insert(userProfiles).values({ userId, timezone: "America/Chicago" });
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

describe("the snapshot's shape", () => {
  it("carries exactly the keys the offline cache stores", async () => {
    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(Object.keys(snapshot).sort()).toEqual([
      "activeSession",
      "exerciseNames",
      "preferences",
      "todayPlan",
    ]);
  });

  /**
   * The logger renders loads and effort from these with no network, so they
   * have to be the user's own rather than a guess made on the device.
   */
  it("carries the profile's own unit and effort scale", async () => {
    await db
      .update(userProfiles)
      .set({ unitSystem: "metric", effortScale: "rpe" })
      .where(eq(userProfiles.userId, userId));

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.preferences).toEqual({
      unitSystem: "metric",
      effortScale: "rpe",
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
    });
  });

  /**
   * The rest timer runs with no network, so how long it runs for has to be on
   * the device before the network goes. The per-exercise `restSeconds` in
   * today's plan overrides this; this is what the logger falls back to.
   */
  it("carries the profile's own rest length and Wake Lock setting", async () => {
    await db
      .update(userProfiles)
      .set({ restTimerDefaultSeconds: 210, wakeLockEnabled: false })
      .where(eq(userProfiles.userId, userId));

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.preferences.restTimerDefaultSeconds).toBe(210);
    expect(snapshot.preferences.wakeLockEnabled).toBe(false);
  });

  it("falls back to the column defaults when there is no profile row", async () => {
    await db.delete(userProfiles).where(eq(userProfiles.userId, userId));

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.preferences).toEqual({
      unitSystem: "imperial",
      effortScale: "rir",
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
    });
  });

  it("is empty rather than absent for a user with no cycle", async () => {
    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.todayPlan).toBeNull();
    expect(snapshot.activeSession).toBeNull();
    expect(snapshot.exerciseNames).toEqual([]);
  });
});

describe("today's plan", () => {
  it("resolves the day by offset from the cycle start", async () => {
    const plan = await seedPlanStartingSoThat(2);
    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.todayPlan?.cycleId).toBe(plan.cycleId);
    expect(snapshot.todayPlan?.dayOffset).toBe(2);
    expect(snapshot.todayPlan?.date).toBe(localDateIn("America/Chicago"));
    expect(snapshot.todayPlan?.workoutDayId).toBe(plan.dayIdByOffset[2]);
    expect(snapshot.todayPlan?.isRest).toBe(false);
  });

  it("shows a rest day as a rest day rather than as nothing", async () => {
    // Offset 1 is a rest day in the fixture. A null plan and a rest day are
    // different screens: one says "build a cycle", the other says "recover".
    await seedPlanStartingSoThat(1);
    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.todayPlan?.isRest).toBe(true);
    expect(snapshot.todayPlan?.plannedExercises).toEqual([]);
  });

  it("has no plan once the cycle has run out", async () => {
    await seedPlanStartingSoThat(14);
    const snapshot = await getWorkoutSnapshot(userId, NOW);

    // Not clamped to day 13: clamping would replay the last workout every day
    // until somebody noticed.
    expect(snapshot.todayPlan).toBeNull();
  });

  it("has no plan before the cycle begins", async () => {
    await seedPlan({
      userId,
      catalog,
      startsOn: addDays(localDateIn("America/Chicago"), 3),
    });

    expect((await getWorkoutSnapshot(userId, NOW)).todayPlan).toBeNull();
  });

  it("ignores a draft cycle", async () => {
    await seedPlan({
      userId,
      catalog,
      status: "draft",
      startsOn: localDateIn("America/Chicago"),
    });

    expect((await getWorkoutSnapshot(userId, NOW)).todayPlan).toBeNull();
  });

  it("carries every target the logger prefills from", async () => {
    const plan = await seedPlanStartingSoThat(0);
    const snapshot = await getWorkoutSnapshot(userId, NOW);

    const expected = plannedForDay(plan, 0);
    const actual = snapshot.todayPlan?.plannedExercises ?? [];

    expect(actual.map((row) => row.id)).toEqual(expected.map((row) => row.id));
    expect(actual[0]?.sets).toBe(3);
    expect(actual[0]?.repMin).toBe(8);
    expect(actual[0]?.repMax).toBe(12);
    expect(actual[0]?.targetLoadKg).toBe("60.00");
    expect(actual[0]?.restSeconds).toBe(120);
    expect(actual[0]?.progressionStrategy).toBe("double_progression");
  });

  it("carries the groups a superset's rest depends on", async () => {
    const plan = await seedPlanStartingSoThat(0);
    const day = plan.dayIdByOffset[0];
    const first = plannedForDay(plan, 0)[0];
    if (day === undefined || first === undefined) throw new Error("fixture is empty");

    const groupId = uuidv7();
    await db.insert(exerciseGroups).values({
      id: groupId,
      workoutDayId: day,
      kind: "superset",
      label: "A",
      restSecondsAfter: 90,
      position: 0,
    });
    await db
      .update(plannedExercises)
      .set({ groupId, groupPosition: 1 })
      .where(eq(plannedExercises.id, first.id));

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.todayPlan?.groups).toEqual([
      {
        id: groupId,
        kind: "superset",
        label: "A",
        rounds: null,
        restSecondsAfter: 90,
        position: 0,
      },
    ]);
    expect(
      snapshot.todayPlan?.plannedExercises.find((row) => row.id === first.id)?.groupId,
    ).toBe(groupId);
  });
});

describe("previous performance", () => {
  it("is embedded per planned exercise", async () => {
    const plan = await seedPlanStartingSoThat(0);
    const target = plannedForDay(plan, 0)[0];
    if (!target) throw new Error("fixture produced no planned exercises");

    // A finished session on an earlier day of the same cycle.
    const earlier = buildStartSession({
      plan,
      dayOffset: 0,
      startedAt: "2026-08-10T17:00:00Z",
    });
    await applyWorkoutOperation({ userId, operation: earlier });

    const log = earlier.payload.exerciseLogs.find(
      (candidate) => candidate.exerciseId === target.exerciseId,
    );
    const set = log?.setLogs[0];
    if (!set) throw new Error("fixture produced no set logs");

    await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "complete_set",
        entityId: set.id,
        payload: { completedAt: "2026-08-10T17:05:00Z", reps: 7, loadKg: 55 },
      },
    });
    await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "finish_session",
        entityId: earlier.entityId,
        payload: { completedAt: "2026-08-10T18:00:00Z" },
      },
    });

    const snapshot = await getWorkoutSnapshot(userId, NOW);
    const planned = snapshot.todayPlan?.plannedExercises.find(
      (row) => row.id === target.id,
    );

    // Embedded, not fetched on demand: in an offline cold start there is
    // nothing to fetch it from.
    expect(planned?.previousPerformance?.sets).toHaveLength(1);
    expect(planned?.previousPerformance?.sets[0]?.reps).toBe(7);
    expect(planned?.previousPerformance?.sets[0]?.loadKg).toBe("55.00");
  });

  it("is null for an exercise never performed", async () => {
    await seedPlanStartingSoThat(0);
    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(
      snapshot.todayPlan?.plannedExercises.every(
        (row) => row.previousPerformance === null,
      ),
    ).toBe(true);
  });
});

describe("the active session", () => {
  it("carries the whole tree the logger renders", async () => {
    const plan = await seedPlanStartingSoThat(0);
    const operation = buildStartSession({ plan, dayOffset: 0 });
    await applyWorkoutOperation({ userId, operation });

    const setLogId = operation.payload.exerciseLogs[0]?.setLogs[0]?.id;
    if (!setLogId) throw new Error("fixture produced no set logs");

    await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "complete_set",
        entityId: setLogId,
        payload: { completedAt: "2026-08-25T17:05:00Z", reps: 8, loadKg: 60 },
      },
    });

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.activeSession?.id).toBe(operation.entityId);
    expect(snapshot.activeSession?.exerciseLogs).toHaveLength(
      operation.payload.exerciseLogs.length,
    );

    const sets = snapshot.activeSession?.exerciseLogs[0]?.setLogs ?? [];
    expect(sets).toHaveLength(3);

    const completed = sets.find((set) => set.id === setLogId);
    expect(completed?.completed).toBe(true);
    expect(completed?.reps).toBe(8);
    // Serialized as an instant, so the client stores it without a Date here.
    expect(completed?.completedAt).toBe("2026-08-25T17:05:00.000Z");
  });

  it("drops out once the session is finished", async () => {
    const plan = await seedPlanStartingSoThat(0);
    const operation = buildStartSession({ plan, dayOffset: 0 });
    await applyWorkoutOperation({ userId, operation });
    await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "finish_session",
        entityId: operation.entityId,
        payload: { completedAt: "2026-08-25T18:00:00Z" },
      },
    });

    expect((await getWorkoutSnapshot(userId, NOW)).activeSession).toBeNull();
  });

  it("belongs to its own user only", async () => {
    const plan = await seedPlanStartingSoThat(0);
    const operation = buildStartSession({ plan, dayOffset: 0 });
    await applyWorkoutOperation({ userId, operation });

    const otherUserId = uuidv7();
    await db.insert(users).values({ id: otherUserId, displayName: "Other Lifter" });

    const snapshot = await getWorkoutSnapshot(otherUserId, NOW);

    expect(snapshot.activeSession).toBeNull();
    expect(snapshot.todayPlan).toBeNull();
  });
});

describe("exercise names", () => {
  it("names today's plan and nothing more of the catalog", async () => {
    const plan = await seedPlanStartingSoThat(0);
    const snapshot = await getWorkoutSnapshot(userId, NOW);

    const expected = plannedForDay(plan, 0).map((row) => row.exerciseId);
    expect(snapshot.exerciseNames.map((row) => row.id).sort()).toEqual(
      [...expected].sort(),
    );
    // Not the 3,240-row catalog: the snapshot lives in IndexedDB on a phone and
    // PRODUCT_SPEC §14 says it is not a replica.
    expect(snapshot.exerciseNames.length).toBeLessThan(10);
    expect(snapshot.exerciseNames[0]?.name).toBeTypeOf("string");
    expect(snapshot.exerciseNames[0]?.modality).toBeTypeOf("string");
  });

  it("names a substituted exercise the plan never mentioned", async () => {
    const plan = await seedPlanStartingSoThat(0);
    const operation = buildStartSession({ plan, dayOffset: 0 });
    await applyWorkoutOperation({ userId, operation });

    const exerciseLogId = operation.payload.exerciseLogs[0]?.id;
    const replacement = catalog.idByIndex[50];
    if (!exerciseLogId || !replacement)
      throw new Error("fixture is smaller than assumed");

    await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "substitute_exercise",
        entityId: exerciseLogId,
        payload: { exerciseId: replacement },
      },
    });

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    // Without this the logger would render a blank where the substituted
    // exercise's name belongs, and only when offline.
    expect(snapshot.exerciseNames.map((row) => row.id)).toContain(replacement);
  });
});

describe("the user's timezone", () => {
  it("decides which day is today", async () => {
    // A zone a full day ahead of the profile's default puts the same instant on
    // a different calendar date, and therefore on a different workout.
    await db
      .update(userProfiles)
      .set({ timezone: "Pacific/Kiritimati" })
      .where(eq(userProfiles.userId, userId));

    const startsOn = localDateIn("Pacific/Kiritimati");
    await seedPlan({ userId, catalog, startsOn });

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.todayPlan?.dayOffset).toBe(0);
    expect(snapshot.todayPlan?.date).toBe(startsOn);
  });

  it("uses the local date, not the UTC one, near local midnight", async () => {
    // 04:00 UTC on the 26th is 23:00 on the 25th in Chicago. Reading the date
    // off the instant in UTC would put the user on tomorrow's workout for the
    // last five hours of every single day.
    const lateEvening = new Date("2026-08-26T04:00:00Z");
    await seedPlan({ userId, catalog, startsOn: "2026-08-25" });

    const snapshot = await getWorkoutSnapshot(userId, lateEvening);

    expect(snapshot.todayPlan?.date).toBe("2026-08-25");
    expect(snapshot.todayPlan?.dayOffset).toBe(0);
  });

  it("crosses to the next day at local midnight, not before", async () => {
    // 05:00 UTC on the 26th is 00:00 on the 26th in Chicago — one hour later
    // than the case above, and a different workout.
    const justAfterMidnight = new Date("2026-08-26T05:00:00Z");
    await seedPlan({ userId, catalog, startsOn: "2026-08-25" });

    const snapshot = await getWorkoutSnapshot(userId, justAfterMidnight);

    expect(snapshot.todayPlan?.date).toBe("2026-08-26");
    expect(snapshot.todayPlan?.dayOffset).toBe(1);
  });

  it("counts days across a daylight-saving change", async () => {
    // Chicago leaves DST on 2026-11-01. Counting elapsed hours instead of
    // calendar days would land a day short somewhere in this span.
    await seedPlan({ userId, catalog, startsOn: "2026-10-27" });

    const snapshot = await getWorkoutSnapshot(userId, new Date("2026-11-04T18:00:00Z"));

    expect(snapshot.todayPlan?.date).toBe("2026-11-04");
    expect(snapshot.todayPlan?.dayOffset).toBe(8);
  });

  it("survives a timezone string that is not a real zone", async () => {
    // The column is plain unconstrained text, and Intl throws RangeError on an
    // unrecognised zone rather than degrading. Unguarded, one bad row turns the
    // whole offline cache into a 500 — on the one screen that has to work with
    // no network.
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await db
      .update(userProfiles)
      .set({ timezone: "Mars/Olympus_Mons" })
      .where(eq(userProfiles.userId, userId));
    const plan = await seedPlanStartingSoThat(0);

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    // Served, from the configured default, rather than failing the request.
    expect(snapshot.todayPlan?.cycleId).toBe(plan.cycleId);
    expect(snapshot.todayPlan?.date).toBe(localDateIn("America/Chicago"));
    // And it says so, because a silently wrong day is its own bug report.
    expect(warning).toHaveBeenCalledOnce();
    warning.mockRestore();
  });

  it("falls back to the configured default when there is no profile", async () => {
    await db.delete(userProfiles).where(eq(userProfiles.userId, userId));
    const plan = await seedPlanStartingSoThat(0);

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.todayPlan?.cycleId).toBe(plan.cycleId);
    expect(snapshot.todayPlan?.date).toBe(localDateIn("America/Chicago"));
  });
});

describe("one cycle at a time", () => {
  it("reads the active cycle, not an archived one that overlaps", async () => {
    const archived = await seedPlan({
      userId,
      catalog,
      status: "archived",
      startsOn: localDateIn("America/Chicago"),
    });
    const active = await seedPlanStartingSoThat(0);

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.todayPlan?.cycleId).toBe(active.cycleId);
    expect(snapshot.todayPlan?.cycleId).not.toBe(archived.cycleId);
    expect(
      await db
        .select({ id: trainingCycles.id })
        .from(trainingCycles)
        .where(eq(trainingCycles.userId, userId)),
    ).toHaveLength(2);
  });
});
