import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import pg from "pg";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  bodyweightEntries,
  equipment,
  exerciseEquipment,
  exerciseGroups,
  exerciseMedia,
  exerciseMovementPatterns,
  exerciseMuscles,
  exercises,
  movementPatterns,
  muscles,
  plannedExercises,
  trainingCycles,
  userEquipment,
  userExercisePreferences,
  workoutDays,
  userProfiles,
  users,
} from "@/server/db/schema";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import {
  getWorkoutSnapshot,
  resetSubstitutionCache,
} from "@/server/services/workout-snapshot";
import { verifyPreparationProof } from "@/server/workouts/preparation-token";
import { bucketFor } from "@/domain/planning/pattern-slugs";
import { selectTimeBudgetVariant } from "@/domain/workouts/time-budget-variant";
import { workoutSnapshotSchema } from "@/lib/workouts/snapshot";
import { readPreparationFacts } from "@/lib/workouts/workout-preparation";
import {
  CATALOG,
  EQUIPMENT_ITEMS,
  MUSCLE_GROUPS,
  resetCatalog,
  seedCatalog,
  type CatalogSpec,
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
  // Shortlists are cached across snapshots; each case builds its own catalog.
  resetSubstitutionCache();
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  userId = uuidv7();
  await db
    .insert(users)
    .values({ id: userId, username: "workout-snapshot-1", displayName: "Lifter" });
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
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
      // The zone `todayPlan.date` was computed in, so the device can judge
      // whether its saved copy is still for today without asking again.
      timezone: "America/Chicago",
      // There is a plan for today, so no cycle is waiting to begin.
      upcomingCycleStartsOn: null,
      upcomingCycleHasEarlierPlan: false,
      endedCycleEndsOn: null,
      draftCycle: null,
      // No exercise has been favourited or performed.
      freestyleExerciseIds: [],
    });
  });

  it("carries the latest dated bodyweight measurement", async () => {
    await db.insert(bodyweightEntries).values([
      {
        id: uuidv7(),
        userId,
        measuredOn: "2026-08-20",
        weightKg: "81.00",
      },
      {
        id: uuidv7(),
        userId,
        measuredOn: "2026-08-24",
        weightKg: "82.50",
      },
    ]);

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.preferences.bodyweightKg).toBe("82.50");
    // And the day it was taken, so the logger can tell a fresh weigh-in from
    // last week's without asking the server.
    expect(snapshot.preferences.bodyweightRecordedOn).toBe("2026-08-24");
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
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
      // No profile row still leaves a zone that decided the day, and that is
      // the one the device has to compare its saved date against.
      timezone: "America/Chicago",
      upcomingCycleStartsOn: null,
      upcomingCycleHasEarlierPlan: false,
      endedCycleEndsOn: null,
      draftCycle: null,
      // No exercise has been favourited or performed.
      freestyleExerciseIds: [],
    });
  });

  it("states the zone the plan date was computed in, even with no profile zone", async () => {
    await db.delete(userProfiles).where(eq(userProfiles.userId, userId));
    await seedPlanStartingSoThat(0);

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    // Without this the device reads "this copy cannot say which day it is
    // for" and can never tell today's copy from yesterday's.
    expect(snapshot.preferences.timezone).not.toBeNull();
    expect(snapshot.todayPlan?.date).toBe(localDateIn(snapshot.preferences.timezone!));
  });

  it("is empty rather than absent for a user with no cycle", async () => {
    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.todayPlan).toBeNull();
    expect(snapshot.activeSession).toBeNull();
    expect(snapshot.exerciseNames).toEqual([]);
    // Nothing to wait for either, which is a different screen from a cycle
    // that starts next week.
    expect(snapshot.preferences.upcomingCycleStartsOn).toBeNull();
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
    // A cycle that began a fortnight ago is not one to wait for.
    expect(snapshot.preferences.upcomingCycleStartsOn).toBeNull();
  });

  it.each([
    { dayCount: 17, lastOffset: 16 },
    { dayCount: 11, lastOffset: 10 },
  ])(
    "runs a $dayCount-day first cycle to its own last day",
    async ({ dayCount, lastOffset }) => {
      const today = localDateIn("America/Chicago");
      const plan = await seedPlan({
        userId,
        catalog,
        startsOn: addDays(today, -lastOffset),
        dayCount,
      });
      const snapshot = await getWorkoutSnapshot(userId, NOW);

      expect(snapshot.todayPlan?.dayOffset).toBe(lastOffset);
      expect(snapshot.todayPlan?.workoutDayId).toBe(plan.dayIdByOffset[lastOffset]);
    },
  );

  it.each([17, 11])(
    "has no plan the day after a %i-day cycle ends",
    async (dayCount) => {
      await seedPlan({
        userId,
        catalog,
        startsOn: addDays(localDateIn("America/Chicago"), -dayCount),
        dayCount,
      });
      const snapshot = await getWorkoutSnapshot(userId, NOW);

      expect(snapshot.todayPlan).toBeNull();
    },
  );

  it("names the day a cycle begins while it is still ahead", async () => {
    const startsOn = addDays(localDateIn("America/Chicago"), 3);
    await seedPlan({ userId, catalog, startsOn });

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.todayPlan).toBeNull();
    // Without this the logger says "nothing planned" over a plan that exists
    // and offers to build another one.
    expect(snapshot.preferences.upcomingCycleStartsOn).toBe(startsOn);
    expect(snapshot.preferences.upcomingCycleHasEarlierPlan).toBe(false);
  });

  it("says an earlier plan sits behind the cycle that is still ahead", async () => {
    const today = localDateIn("America/Chicago");
    await seedPlan({
      userId,
      catalog,
      status: "archived",
      startsOn: addDays(today, -5),
    });
    await seedPlan({ userId, catalog, startsOn: addDays(today, 1) });

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.todayPlan).toBeNull();
    expect(snapshot.preferences.upcomingCycleStartsOn).toBe(addDays(today, 1));
    expect(snapshot.preferences.upcomingCycleHasEarlierPlan).toBe(true);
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

  it("summarises a draft when the user has no live cycle", async () => {
    const startsOn = addDays(localDateIn("America/Chicago"), 2);
    const plan = await seedPlan({ userId, catalog, status: "draft", startsOn });

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.todayPlan).toBeNull();
    expect(snapshot.preferences.draftCycle).toEqual({
      id: plan.cycleId,
      startsOn,
      endsOn: addDays(startsOn, 13),
      goal: "Fixture cycle",
      dayCount: 14,
    });
    expect(workoutSnapshotSchema.safeParse(snapshot).success).toBe(true);
  });

  it("names the newest of several drafts", async () => {
    const today = localDateIn("America/Chicago");
    await seedPlan({ userId, catalog, status: "draft", startsOn: today });
    const newer = await seedPlan({
      userId,
      catalog,
      status: "draft",
      startsOn: addDays(today, 7),
    });

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.preferences.draftCycle?.id).toBe(newer.cycleId);
  });

  it("carries no draft while a live cycle exists", async () => {
    const today = localDateIn("America/Chicago");
    await seedPlan({ userId, catalog, status: "draft", startsOn: today });
    await seedPlan({ userId, catalog, startsOn: addDays(today, 3) });

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.preferences.upcomingCycleStartsOn).toBe(addDays(today, 3));
    expect(snapshot.preferences.draftCycle).toBeNull();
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
    await db.insert(users).values({
      id: otherUserId,
      username: "workout-snapshot-2",
      displayName: "Other Lifter",
    });

    const snapshot = await getWorkoutSnapshot(otherUserId, NOW);

    expect(snapshot.activeSession).toBeNull();
    expect(snapshot.todayPlan).toBeNull();
  });
});

describe("cycle progress", () => {
  /** Start on a training day and finish it, all inside one call. */
  async function finishSession(
    plan: SeededPlan,
    dayOffset: number,
    startedAt: string,
    completedAt: string,
  ): Promise<void> {
    const start = buildStartSession({ plan, dayOffset, startedAt });
    const started = await applyWorkoutOperation({ userId, operation: start });
    const finished = await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "finish_session",
        entityId: start.entityId,
        payload: { completedAt },
      },
    });
    // Both have to land, or the assertions below measure the wrong thing.
    expect(started.status).toBe("applied");
    expect(finished.status).toBe("applied");
  }

  it("counts the finished sessions in this cycle and the unbroken weeks", async () => {
    // NOW is Tuesday 25 August in Chicago. One session in each of the three
    // weeks ending with this one.
    const plan = await seedPlanStartingSoThat(11);
    await finishSession(plan, 0, "2026-08-14T17:00:00Z", "2026-08-14T18:00:00Z");
    await finishSession(plan, 4, "2026-08-18T17:00:00Z", "2026-08-18T18:00:00Z");
    await finishSession(plan, 11, "2026-08-25T15:00:00Z", "2026-08-25T16:00:00Z");

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.todayPlan?.progress).toEqual({ sessionsDone: 3, streakWeeks: 3 });
  });

  it("leaves a session still under way and an abandoned one out of the count", async () => {
    const plan = await seedPlanStartingSoThat(4);

    const abandoned = buildStartSession({
      plan,
      dayOffset: 0,
      startedAt: "2026-08-21T17:00:00Z",
    });
    await applyWorkoutOperation({ userId, operation: abandoned });
    await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "abandon_session",
        entityId: abandoned.entityId,
        payload: { completedAt: "2026-08-21T17:10:00Z" },
      },
    });

    const active = buildStartSession({ plan, dayOffset: 4 });
    await applyWorkoutOperation({ userId, operation: active });

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.todayPlan?.progress).toEqual({ sessionsDone: 0, streakWeeks: 0 });
  });

  it("keeps the streak across cycles while the sessions count starts over", async () => {
    // A completed cycle whose last training day was last week, then a fresh one
    // that began this Monday and has nothing logged yet.
    const earlier = await seedPlan({
      userId,
      catalog,
      startsOn: addDays(localDateIn("America/Chicago"), -15),
    });
    await finishSession(earlier, 11, "2026-08-21T17:00:00Z", "2026-08-21T18:00:00Z");
    // Only the active cycle can start a workout, so it retires after the fact.
    await db
      .update(trainingCycles)
      .set({ status: "completed" })
      .where(eq(trainingCycles.id, earlier.cycleId));

    await seedPlanStartingSoThat(1);
    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.todayPlan?.progress).toEqual({ sessionsDone: 0, streakWeeks: 1 });
  });
});

describe("exercise names", () => {
  it("carries an exercise's https YouTube demos in catalog order, and nothing else", async () => {
    const plan = await seedPlanStartingSoThat(0);
    const exerciseId = plannedForDay(plan, 0)[0]!.exerciseId;
    // The catalog is shared across files, so these rows are removed however
    // the assertions go.
    const inserted = await db
      .insert(exerciseMedia)
      .values([
        {
          exerciseId,
          kind: "external_demo_url",
          externalUrl: "https://youtu.be/deep",
          position: 2,
        },
        {
          exerciseId,
          kind: "external_demo_url",
          externalUrl: "https://youtu.be/demo",
          position: 1,
        },
        {
          exerciseId,
          kind: "external_demo_url",
          externalUrl: "javascript:alert(1)",
          position: 3,
        },
        // A stored file is media the app serves, not a video link.
        { exerciseId, kind: "image", storagePath: "exercises/still.jpg", position: 1 },
      ])
      .returning({ id: exerciseMedia.id });

    try {
      const snapshot = await getWorkoutSnapshot(userId, NOW);
      const row = snapshot.exerciseNames.find((name) => name.id === exerciseId);

      expect(row?.demoVideos).toEqual([
        { url: "https://youtu.be/demo", position: 1 },
        { url: "https://youtu.be/deep", position: 2 },
      ]);
    } finally {
      await db.delete(exerciseMedia).where(
        inArray(
          exerciseMedia.id,
          inserted.map((media) => media.id),
        ),
      );
    }
  });

  it("marks an exercise the library has retired, and only that one", async () => {
    const plan = await seedPlanStartingSoThat(0);
    const [retired, kept] = plannedForDay(plan, 0);
    if (!retired || !kept) throw new Error("fixture produced too few exercises");
    await db
      .update(exercises)
      .set({ active: false })
      .where(eq(exercises.id, retired.exerciseId));

    const snapshot = await getWorkoutSnapshot(userId, NOW);
    const names = new Map(snapshot.exerciseNames.map((row) => [row.id, row]));

    expect(names.get(retired.exerciseId)?.retired).toBe(true);
    // Absent, not false: a client that predates the field reads it the same way.
    expect(names.get(kept.exerciseId)).not.toHaveProperty("retired");
    // And the parse the offline cache applies keeps it.
    const parsed = workoutSnapshotSchema.parse(JSON.parse(JSON.stringify(snapshot)));
    expect(
      parsed.exerciseNames.find((row) => row.id === retired.exerciseId)?.retired,
    ).toBe(true);
  });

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
    // The Today preview links each exercise to its library page by slug.
    expect(snapshot.exerciseNames.every((row) => typeof row.slug === "string")).toBe(
      true,
    );
    // Demo videos are always an array, empty for an exercise the catalog has
    // none for, and only ever https links.
    for (const row of snapshot.exerciseNames) {
      expect(Array.isArray(row.demoVideos)).toBe(true);
      for (const video of row.demoVideos) {
        expect(video.url.startsWith("https://")).toBe(true);
        expect(video.position).toBeTypeOf("number");
      }
    }
    // This user owns no equipment, so nothing is offered as a substitute and
    // the list is the plan's own exercises exactly. The case below is the one
    // that bounds it once there ARE candidates — without it, this assertion
    // would go on passing for the wrong reason.
    expect(
      snapshot.exerciseNames.every((row) => row.substitutionFor.length === 0),
    ).toBe(true);
  });

  /**
   * §14's bound, with a shortlist actually present.
   *
   * The list grows by candidates, so "not a replica" stops being a statement
   * about the plan's size and becomes one about the cap: anchors, plus at most
   * the cap for each of them. Asserting a flat number instead would pass on this
   * 60-row fixture and say nothing about a 3,240-row catalog.
   */
  it("stays bounded by the cap once substitutes are offered", async () => {
    const rows = await db.select({ id: equipment.id }).from(equipment);
    for (const row of rows) {
      await db.insert(userEquipment).values({ userId, equipmentId: row.id });
    }
    const plan = await seedPlanStartingSoThat(0);

    const snapshot = await getWorkoutSnapshot(userId, NOW);
    const anchors = plannedForDay(plan, 0).length;

    expect(snapshot.exerciseNames.length).toBeGreaterThan(anchors);
    expect(snapshot.exerciseNames.length).toBeLessThanOrEqual(anchors + anchors * 12);
    // Every row beyond the plan's own is there as somebody's substitute, rather
    // than because the query leaked part of the catalog in.
    const plannedIds = plannedForDay(plan, 0).map((row) => row.exerciseId);
    for (const row of snapshot.exerciseNames) {
      if (plannedIds.includes(row.id)) continue;
      expect(row.substitutionFor.length).toBeGreaterThan(0);
      // A substitute read by the raw candidate query still carries its slug
      // and its demo videos, parsed from JSON rather than left as text.
      expect(row.slug).toBeTypeOf("string");
      expect(Array.isArray(row.demoVideos)).toBe(true);
    }
  });

  it("names a substituted exercise the plan never mentioned", async () => {
    const plan = await seedPlanStartingSoThat(0);
    const operation = buildStartSession({ plan, dayOffset: 0 });
    await applyWorkoutOperation({ userId, operation });

    const exerciseLogId = operation.payload.exerciseLogs[0]?.id;
    const original = plannedForDay(plan, 0)[0];
    const plannedIds = new Set(plannedForDay(plan, 0).map((row) => row.exerciseId));
    const replacementSpec = catalog.specByIndex.find(
      (spec) =>
        original !== undefined &&
        spec.active &&
        spec.modality === original.modality &&
        spec.laterality === original.laterality &&
        !plannedIds.has(catalog.idByIndex[spec.index] as string),
    );
    const replacement =
      replacementSpec === undefined
        ? undefined
        : catalog.idByIndex[replacementSpec.index];
    if (!exerciseLogId || !replacement)
      throw new Error("fixture has no compatible replacement");

    const substituted = await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "substitute_exercise",
        entityId: exerciseLogId,
        payload: { exerciseId: replacement },
      },
    });
    expect(substituted.status).toBe("applied");

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    // Without this the logger would render a blank where the substituted
    // exercise's name belongs, and only when offline.
    expect(snapshot.exerciseNames.map((row) => row.id)).toContain(replacement);
  });

  it("returns when an exercise was substituted, and null for one never swapped", async () => {
    const plan = await seedPlanStartingSoThat(0);
    const operation = buildStartSession({ plan, dayOffset: 0 });
    await applyWorkoutOperation({ userId, operation });

    const exerciseLogId = operation.payload.exerciseLogs[0]?.id;
    const original = plannedForDay(plan, 0)[0];
    const replacementSpec = catalog.specByIndex.find(
      (spec) =>
        original !== undefined &&
        spec.active &&
        spec.modality === original.modality &&
        spec.laterality === original.laterality &&
        catalog.idByIndex[spec.index] !== original.exerciseId,
    );
    const replacement =
      replacementSpec === undefined
        ? undefined
        : catalog.idByIndex[replacementSpec.index];
    if (!exerciseLogId || !replacement)
      throw new Error("fixture has no compatible replacement");

    const swappedAt = new Date(Date.now() - 5 * 60_000).toISOString();
    const substituted = await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "substitute_exercise",
        entityId: exerciseLogId,
        payload: { exerciseId: replacement, substitutedAt: swappedAt },
      },
    });
    expect(substituted.status).toBe("applied");

    const snapshot = await getWorkoutSnapshot(userId, NOW);
    const logs = snapshot.activeSession?.exerciseLogs ?? [];
    const swapped = logs.find((log) => log.id === exerciseLogId);

    expect(swapped?.substitutedAt).toBe(swappedAt);
    expect(logs.filter((log) => log.id !== exerciseLogId).length).toBeGreaterThan(0);
    for (const log of logs) {
      if (log.id !== exerciseLogId) expect(log.substitutedAt).toBeNull();
    }
    // And it survives the client's own schema, which is what the offline cache
    // stores.
    const cached = workoutSnapshotSchema.parse(JSON.parse(JSON.stringify(snapshot)));
    expect(
      cached.activeSession?.exerciseLogs.find((log) => log.id === exerciseLogId)
        ?.substitutedAt,
    ).toBe(swappedAt);
  });
});

describe("whether an exercise takes a load", () => {
  /** The spec behind a seeded exercise id. */
  function specOf(exerciseId: string): CatalogSpec {
    const index = catalog.idByIndex.indexOf(exerciseId);
    const spec = catalog.specByIndex[index];
    if (!spec) throw new Error("exercise is not in the fixture catalog");
    return spec;
  }

  it("is decided by the exercise's equipment, not its modality", async () => {
    const plan = await seedPlanStartingSoThat(0);
    const snapshot = await getWorkoutSnapshot(userId, NOW);

    const planned = plannedForDay(plan, 0);
    expect(planned.length).toBeGreaterThan(0);
    for (const row of planned) {
      const name = snapshot.exerciseNames.find((entry) => entry.id === row.exerciseId);
      // Barbell and dumbbell are on the closed list; bodyweight is not.
      expect(name?.takesLoad).toBe(
        specOf(row.exerciseId).equipmentSlug !== "bodyweight",
      );
    }
  });

  it("reads bodyweight as not loaded, and counts a loaded secondary piece, such as a kettlebell held in a slider lunge", async () => {
    const plan = await seedPlanStartingSoThat(0);
    const [row] = plannedForDay(plan, 0);
    if (!row) throw new Error("fixture day has no exercises");
    const kit = new Map(
      (
        await db
          .select({ id: equipment.id, slug: equipment.slug })
          .from(equipment)
          .where(inArray(equipment.slug, ["bodyweight", "dumbbell"]))
      ).map((entry) => [entry.slug, entry.id]),
    );
    const original = await db
      .select()
      .from(exerciseEquipment)
      .where(eq(exerciseEquipment.exerciseId, row.exerciseId));
    const takesLoadNow = async () =>
      (await getWorkoutSnapshot(userId, NOW)).exerciseNames.find(
        (entry) => entry.id === row.exerciseId,
      )?.takesLoad;

    try {
      await db
        .delete(exerciseEquipment)
        .where(eq(exerciseEquipment.exerciseId, row.exerciseId));
      await db.insert(exerciseEquipment).values({
        exerciseId: row.exerciseId,
        equipmentId: kit.get("bodyweight")!,
        role: "primary",
        quantity: 1,
      });
      expect(await takesLoadNow()).toBe(false);

      await db.insert(exerciseEquipment).values({
        exerciseId: row.exerciseId,
        equipmentId: kit.get("dumbbell")!,
        role: "secondary",
        quantity: 1,
      });
      expect(await takesLoadNow()).toBe(true);
    } finally {
      await db
        .delete(exerciseEquipment)
        .where(eq(exerciseEquipment.exerciseId, row.exerciseId));
      await db.insert(exerciseEquipment).values(original);
    }
  });

  // A slug the catalogue does not have, and the catalogue's own pieces whose
  // weight the lifter rarely knows or that carry none.
  it.each([
    ["Mystery Rig", "mystery-rig"],
    ["Indian Club", "indian-club"],
    ["Tire", "tire"],
    ["Battle Ropes", "battle-ropes"],
    ["Sledge Hammer", "sledge-hammer"],
  ])("reads %s as not loaded", async (name, slug) => {
    const plan = await seedPlanStartingSoThat(0);
    const loaded = plannedForDay(plan, 0).find(
      (row) => specOf(row.exerciseId).equipmentSlug !== "bodyweight",
    );
    if (!loaded) throw new Error("fixture day has no loaded exercise");
    const [kit] = await db
      .insert(equipment)
      .values({ name, slug })
      .returning({ id: equipment.id });
    const original = await db
      .select()
      .from(exerciseEquipment)
      .where(eq(exerciseEquipment.exerciseId, loaded.exerciseId));
    await db
      .delete(exerciseEquipment)
      .where(eq(exerciseEquipment.exerciseId, loaded.exerciseId));
    await db.insert(exerciseEquipment).values({
      exerciseId: loaded.exerciseId,
      equipmentId: kit!.id,
      role: "primary",
      quantity: 1,
    });

    try {
      const snapshot = await getWorkoutSnapshot(userId, NOW);
      expect(
        snapshot.exerciseNames.find((row) => row.id === loaded.exerciseId)?.takesLoad,
      ).toBe(false);
    } finally {
      await db
        .delete(exerciseEquipment)
        .where(eq(exerciseEquipment.exerciseId, loaded.exerciseId));
      await db.insert(exerciseEquipment).values(original);
      await db.delete(equipment).where(eq(equipment.id, kit!.id));
    }
  });

  it("is carried by a substitution candidate too, so a swap made offline still asks", async () => {
    const rows = await db.select({ id: equipment.id }).from(equipment);
    for (const row of rows) {
      await db.insert(userEquipment).values({ userId, equipmentId: row.id });
    }
    const plan = await seedPlanStartingSoThat(0);
    const plannedIds = new Set(plannedForDay(plan, 0).map((row) => row.exerciseId));

    const snapshot = await getWorkoutSnapshot(userId, NOW);
    const candidates = snapshot.exerciseNames.filter((row) => !plannedIds.has(row.id));

    expect(candidates.length).toBeGreaterThan(0);
    for (const row of candidates) {
      expect(row.takesLoad).toBe(specOf(row.id).equipmentSlug !== "bodyweight");
    }
  });
});

describe("an exercise's text details", () => {
  it("carries the catalogue's muscles and equipment for the workout's own exercises", async () => {
    const plan = await seedPlanStartingSoThat(0);
    const [first] = plannedForDay(plan, 0);
    if (!first) throw new Error("fixture day has no exercises");
    const index = catalog.idByIndex.indexOf(first.exerciseId);
    const spec = catalog.specByIndex[index]!;
    const group = MUSCLE_GROUPS.find((entry) => entry.slug === spec.groupSlug)!;
    const kit = EQUIPMENT_ITEMS.find((entry) => entry.slug === spec.equipmentSlug)!;

    const snapshot = await getWorkoutSnapshot(userId, NOW);
    const row = snapshot.exerciseNames.find((entry) => entry.id === first.exerciseId);

    // Imported rows have no description; the muscles and equipment stand in.
    expect(row?.details).toEqual({
      description: null,
      instructions: null,
      primaryMuscles: [group.name, group.child.name],
      secondaryMuscles: [],
      equipment: [kit.name],
    });
    // And the parse the offline cache applies keeps them.
    const parsed = workoutSnapshotSchema.parse(JSON.parse(JSON.stringify(snapshot)));
    expect(
      parsed.exerciseNames.find((entry) => entry.id === first.exerciseId)?.details,
    ).toEqual(row?.details);
  });

  it("carries a description the catalogue holds", async () => {
    const plan = await seedPlanStartingSoThat(0);
    const [first] = plannedForDay(plan, 0);
    if (!first) throw new Error("fixture day has no exercises");
    await db
      .update(exercises)
      .set({ description: "  Brace, then drive the floor away.  " })
      .where(eq(exercises.id, first.exerciseId));

    try {
      const snapshot = await getWorkoutSnapshot(userId, NOW);
      expect(
        snapshot.exerciseNames.find((row) => row.id === first.exerciseId)?.details
          ?.description,
      ).toBe("Brace, then drive the floor away.");
    } finally {
      await db
        .update(exercises)
        .set({ description: null })
        .where(eq(exercises.id, first.exerciseId));
    }
  });

  it("carries the catalogue's steps, line breaks kept and the ends trimmed", async () => {
    const plan = await seedPlanStartingSoThat(0);
    const [first] = plannedForDay(plan, 0);
    if (!first) throw new Error("fixture day has no exercises");
    await db
      .update(exercises)
      .set({ instructions: "\n1. Brace.\n2. Drive the floor away.  " })
      .where(eq(exercises.id, first.exerciseId));

    try {
      const snapshot = await getWorkoutSnapshot(userId, NOW);
      expect(
        snapshot.exerciseNames.find((row) => row.id === first.exerciseId)?.details
          ?.instructions,
      ).toBe("1. Brace.\n2. Drive the floor away.");
    } finally {
      await db
        .update(exercises)
        .set({ instructions: null })
        .where(eq(exercises.id, first.exerciseId));
    }
  });

  it("is left off the substitution shortlist, which only needs a name", async () => {
    const rows = await db.select({ id: equipment.id }).from(equipment);
    for (const row of rows) {
      await db.insert(userEquipment).values({ userId, equipmentId: row.id });
    }
    const plan = await seedPlanStartingSoThat(0);
    const plannedIds = new Set(plannedForDay(plan, 0).map((row) => row.exerciseId));

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    for (const row of snapshot.exerciseNames) {
      if (plannedIds.has(row.id)) expect(row.details).toBeDefined();
      else expect(row).not.toHaveProperty("details");
    }
  });
});

describe("the freestyle exercise list", () => {
  const idAt = (index: number) => catalog.idByIndex[index] as string;

  async function prefer(
    index: number,
    values: { favorite?: boolean; lastPerformedAt?: Date | null; disliked?: boolean },
    forUser: string = userId,
  ) {
    await db.insert(userExercisePreferences).values({
      userId: forUser,
      exerciseId: idAt(index),
      favorite: values.favorite ?? false,
      disliked: values.disliked ?? false,
      lastPerformedAt: values.lastPerformedAt ?? null,
    });
  }

  it("is empty for a user who has favourited and performed nothing", async () => {
    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.preferences.freestyleExerciseIds).toEqual([]);
  });

  it("lists favourites first, then recent exercises newest first", async () => {
    await prefer(10, {
      favorite: true,
      lastPerformedAt: new Date("2026-06-01T12:00:00Z"),
    });
    await prefer(11, { favorite: true });
    await prefer(12, { lastPerformedAt: new Date("2026-08-20T12:00:00Z") });
    await prefer(13, { lastPerformedAt: new Date("2026-08-24T12:00:00Z") });
    await prefer(14, { lastPerformedAt: new Date("2026-08-01T12:00:00Z") });

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.preferences.freestyleExerciseIds).toEqual([
      // Favourites, the one that was trained before the one that never was.
      idAt(10),
      idAt(11),
      idAt(13),
      idAt(12),
      idAt(14),
    ]);
  });

  it("breaks a tie by name and then by id, so a refresh never reorders the list", async () => {
    const when = new Date("2026-08-20T12:00:00Z");
    // Added out of name order on purpose.
    await prefer(22, { lastPerformedAt: when });
    await prefer(20, { lastPerformedAt: when });
    await prefer(21, { lastPerformedAt: when });

    const snapshot = await getWorkoutSnapshot(userId, NOW);
    const expected = [20, 21, 22]
      .map((index) => ({ id: idAt(index), name: CATALOG[index]!.name }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .map((row) => row.id);

    expect(snapshot.preferences.freestyleExerciseIds).toEqual(expected);
  });

  it("holds at most thirty, keeping the first thirty of the order", async () => {
    const base = Date.parse("2026-08-01T12:00:00Z");
    for (let index = 0; index < 35; index += 1) {
      await prefer(index, { lastPerformedAt: new Date(base + index * 60_000) });
    }

    const snapshot = await getWorkoutSnapshot(userId, NOW);
    const ids = snapshot.preferences.freestyleExerciseIds;

    expect(ids).toHaveLength(30);
    // The newest thirty of thirty-five: indices 34 down to 5.
    expect(ids[0]).toBe(idAt(34));
    expect(ids[29]).toBe(idAt(5));
    expect(snapshot.exerciseNames).toHaveLength(30);
  });

  it("leaves out an inactive exercise, another user's custom one, and a row nobody cared about", async () => {
    const otherId = uuidv7();
    await db
      .insert(users)
      .values({ id: otherId, username: "workout-snapshot-2", displayName: "Other" });
    const foreignId = uuidv7();
    const ownId = uuidv7();
    await db.insert(exercises).values([
      {
        id: foreignId,
        slug: `freestyle-foreign-${foreignId}`,
        name: "Another lifter's movement",
        modality: "strength",
        difficulty: "beginner",
        createdBy: otherId,
      },
      {
        id: ownId,
        slug: `freestyle-own-${ownId}`,
        name: "My own movement",
        modality: "strength",
        difficulty: "beginner",
        createdBy: userId,
      },
    ]);
    const performed = new Date("2026-08-20T12:00:00Z");

    // Index 55 is the first retired exercise of the fixture catalog.
    expect(CATALOG[55]?.active).toBe(false);
    await prefer(55, { favorite: true, lastPerformedAt: performed });
    await db.insert(userExercisePreferences).values([
      { userId, exerciseId: foreignId, favorite: true, lastPerformedAt: performed },
      { userId, exerciseId: ownId, favorite: true },
    ]);
    // Disliked, and neither a favourite nor ever performed.
    await prefer(3, { disliked: true });
    // Somebody else's favourite is not this user's.
    await prefer(4, { favorite: true }, otherId);
    await prefer(5, { favorite: true });

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(new Set(snapshot.preferences.freestyleExerciseIds)).toEqual(
      new Set([ownId, idAt(5)]),
    );
  });

  it("leaves out an exercise marked not for me even when it was trained before", async () => {
    const performed = new Date("2026-08-20T12:00:00Z");
    await prefer(6, { disliked: true, lastPerformedAt: performed });
    await prefer(7, { favorite: true });
    await prefer(8, { lastPerformedAt: performed });

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.preferences.freestyleExerciseIds).toEqual([idAt(7), idAt(8)]);
  });

  it("names every id with what the logger needs to draw its rows, offline", async () => {
    await prefer(0, { favorite: true });
    await prefer(1, { lastPerformedAt: new Date("2026-08-20T12:00:00Z") });
    await prefer(2, { lastPerformedAt: new Date("2026-08-21T12:00:00Z") });

    const snapshot = await getWorkoutSnapshot(userId, NOW);
    const parsed = workoutSnapshotSchema.parse(JSON.parse(JSON.stringify(snapshot)));
    const names = new Map(parsed.exerciseNames.map((row) => [row.id, row]));

    expect(parsed.preferences.freestyleExerciseIds).toEqual(
      snapshot.preferences.freestyleExerciseIds,
    );
    for (const id of snapshot.preferences.freestyleExerciseIds) {
      const row = names.get(id);
      const spec = catalog.specByIndex[catalog.idByIndex.indexOf(id)]!;
      expect(row?.name).toBe(spec.name);
      expect(row?.modality).toBe(spec.modality);
      expect(row?.laterality).toBe(spec.laterality);
      expect(row?.assisted).toBe(false);
      expect(row?.substitutionFor).toEqual([]);
    }
  });

  it("is carried whatever today holds, so a rest day offline still has it", async () => {
    await seedPlanStartingSoThat(1);
    await prefer(30, { favorite: true });

    const rest = await getWorkoutSnapshot(userId, NOW);
    expect(rest.todayPlan?.isRest).toBe(true);
    expect(rest.preferences.freestyleExerciseIds).toEqual([idAt(30)]);

    await db.update(trainingCycles).set({ status: "archived" });
    const none = await getWorkoutSnapshot(userId, NOW);
    expect(none.todayPlan).toBeNull();
    expect(none.preferences.freestyleExerciseIds).toEqual([idAt(30)]);
  });

  it("gives a list-only exercise no shortlist and never names it as a substitute anchor", async () => {
    const equipmentRows = await db.select({ id: equipment.id }).from(equipment);
    for (const row of equipmentRows) {
      await db.insert(userEquipment).values({ userId, equipmentId: row.id });
    }
    const plan = await seedPlanStartingSoThat(0);
    const plannedIds = new Set(plannedForDay(plan, 0).map((row) => row.exerciseId));
    // Four exercises beyond today's plan.
    const listOnly = [40, 41, 42, 43].map(idAt);
    for (const id of listOnly) {
      expect(plannedIds.has(id)).toBe(false);
      await db
        .insert(userExercisePreferences)
        .values({ userId, exerciseId: id, favorite: true });
    }

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.preferences.freestyleExerciseIds).toEqual(
      expect.arrayContaining(listOnly),
    );
    for (const row of snapshot.exerciseNames) {
      for (const anchor of row.substitutionFor) {
        expect(listOnly).not.toContain(anchor);
      }
    }
    // The shortlists exist at all (so the loop above could have failed), and
    // every anchor is one of today's own exercises.
    const anchored = new Set(
      snapshot.exerciseNames.flatMap((row) => row.substitutionFor),
    );
    expect(anchored.size).toBeGreaterThan(0);
    expect([...anchored].every((id) => plannedIds.has(id))).toBe(true);
  });

  it("moves the exercises of a finished workout to the top of the recents", async () => {
    const plan = await seedPlanStartingSoThat(0);
    const [first, second] = plannedForDay(plan, 0);
    if (!first || !second) throw new Error("fixture produced too few exercises");
    const longAgo = new Date("2026-01-05T12:00:00Z");
    await db.insert(userExercisePreferences).values([
      {
        userId,
        exerciseId: idAt(50),
        lastPerformedAt: new Date("2026-08-01T12:00:00Z"),
      },
      { userId, exerciseId: first.exerciseId, lastPerformedAt: longAgo },
      { userId, exerciseId: second.exerciseId, lastPerformedAt: longAgo },
    ]);
    const before = await getWorkoutSnapshot(userId, NOW);
    expect(before.preferences.freestyleExerciseIds[0]).toBe(idAt(50));

    const start = buildStartSession({ plan, dayOffset: 0 });
    expect((await applyWorkoutOperation({ userId, operation: start })).status).toBe(
      "applied",
    );
    // The first exercise only: a skipped exercise is not a performed one.
    const log = start.payload.exerciseLogs[0]!;
    expect(log.exerciseId).toBe(first.exerciseId);
    for (const set of log.setLogs) {
      const completed = await applyWorkoutOperation({
        userId,
        operation: {
          operationId: uuidv7(),
          kind: "complete_set",
          entityId: set.id,
          payload: { completedAt: "2026-08-25T17:10:00Z", loadKg: 60, reps: 8 },
        },
      });
      expect(completed.status).toBe("applied");
    }
    const finished = await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "finish_session",
        entityId: start.entityId,
        payload: { completedAt: "2026-08-25T17:30:00Z" },
      },
    });
    expect(finished.status).toBe("applied");

    const after = await getWorkoutSnapshot(userId, NOW);
    const ids = after.preferences.freestyleExerciseIds;
    expect(ids[0]).toBe(first.exerciseId);
    expect(ids.indexOf(idAt(50))).toBeLessThan(ids.indexOf(second.exerciseId));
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

/**
 * The substitution shortlist the snapshot carries (`snapshot.ts`).
 *
 * Every expectation here is computed by filtering `CATALOG` in JavaScript and
 * then compared against what the SQL returned, which is the cross-check the
 * catalog fixture exists for: a hard-coded number could be "fixed" to match a
 * broken query, whereas two independent implementations of the same predicate
 * disagreeing is a real finding.
 *
 * The fixture gives every exercise exactly one equipment row (role `primary`)
 * and exactly one rank-1 movement pattern, so the pattern-less fallback needs a
 * row deleted to reach — the last case does that.
 */
describe("substitution candidates", () => {
  /** Which slugs the user owns, and therefore which exercises they can perform. */
  async function own(slugs: string[]): Promise<void> {
    const rows = await db
      .select({ id: equipment.id, slug: equipment.slug })
      .from(equipment);

    for (const row of rows.filter((candidate) => slugs.includes(candidate.slug))) {
      await db.insert(userEquipment).values({ userId, equipmentId: row.id });
    }
  }

  /**
   * The shortlist for one anchor, worked out from the spec array alone.
   *
   * Deliberately written as the four narrowings in the same order the service
   * documents them, so a reader can check the two against each other.
   */
  function expectedCandidates(
    anchor: CatalogSpec,
    ownedSlugs: string[],
    cap = 12,
  ): string[] {
    return CATALOG.filter(
      (spec) =>
        spec.active &&
        spec.index !== anchor.index &&
        spec.modality === anchor.modality &&
        spec.laterality === anchor.laterality &&
        spec.patternSlug === anchor.patternSlug &&
        ownedSlugs.includes(spec.equipmentSlug),
    )
      .map((spec) => spec.name)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .slice(0, cap);
  }

  /**
   * Extra exercises that fall squarely in one anchor's bucket.
   *
   * Same modality, laterality, primary muscle, ranked pattern and equipment as
   * the anchor, so every one of them is a legitimate candidate — which is what
   * makes the pool exceed the cap rather than merely look like it does.
   */
  async function seedClonesOf(
    anchor: CatalogSpec,
    count: number,
    options: { active?: boolean; prefix?: string; equipmentSlug?: string } = {},
  ): Promise<string[]> {
    const source = await db.select({ id: exercises.sourceId }).from(exercises).limit(1);
    const [pattern] = await db
      .select({ id: movementPatterns.id })
      .from(movementPatterns)
      .where(eq(movementPatterns.slug, anchor.patternSlug));
    const [muscle] = await db
      .select({ id: muscles.id })
      .from(muscles)
      .where(eq(muscles.slug, anchor.specificSlug));
    const [kit] = await db
      .select({ id: equipment.id })
      .from(equipment)
      .where(eq(equipment.slug, options.equipmentSlug ?? anchor.equipmentSlug));
    const created: string[] = [];

    for (let index = 0; index < count; index += 1) {
      const id = uuidv7();
      created.push(id);
      const suffix = String(index).padStart(3, "0");
      const prefix = options.prefix ?? "Clone";

      await db.insert(exercises).values({
        id,
        name: `${prefix} ${suffix}`,
        slug: `${prefix.toLowerCase()}-${suffix}`,
        modality: anchor.modality,
        difficulty: anchor.difficulty,
        mechanics: anchor.mechanics,
        laterality: anchor.laterality,
        category: anchor.category,
        bodyRegion: anchor.bodyRegion,
        active: options.active ?? true,
        sourceId: source[0]!.id,
        externalSourceId: `${prefix.toLowerCase()}-${suffix}`,
        sourceVersion: "1.0",
        license: "Fixture licence",
        attribution: "Fixture attribution",
      });
      await db
        .insert(exerciseMuscles)
        .values({ exerciseId: id, muscleId: muscle!.id, role: "primary" });
      await db
        .insert(exerciseMovementPatterns)
        .values({ exerciseId: id, movementPatternId: pattern!.id, rank: 1 });
      await db.insert(exerciseEquipment).values({
        exerciseId: id,
        equipmentId: kit!.id,
        role: "primary",
        quantity: 1,
      });
    }

    return created;
  }

  /**
   * Removes exactly the clones a test invented, children first.
   *
   * Explicit rather than left to `resetCatalog`'s wholesale delete, for the
   * reason the fixture states about its own order: a catalog row this suite
   * created and abandoned is state a later suite has to survive, and twenty-one
   * of them made one collide on its own unique names.
   */
  async function removeClones(ids: string[]): Promise<void> {
    if (ids.length === 0) return;

    await db
      .delete(exerciseEquipment)
      .where(inArray(exerciseEquipment.exerciseId, ids));
    await db
      .delete(exerciseMovementPatterns)
      .where(inArray(exerciseMovementPatterns.exerciseId, ids));
    await db.delete(exerciseMuscles).where(inArray(exerciseMuscles.exerciseId, ids));
    await db.delete(exercises).where(inArray(exercises.id, ids));
  }

  function shortlistFor(
    snapshot: Awaited<ReturnType<typeof getWorkoutSnapshot>>,
    anchorId: string,
  ): string[] {
    return snapshot.exerciseNames
      .filter((row) => row.substitutionFor.includes(anchorId))
      .map((row) => row.name);
  }

  it("offers the exercises that share the anchor's pattern and can be performed", async () => {
    const owned = ["barbell", "dumbbell", "bodyweight"];
    await own(owned);
    const plan = await seedPlanStartingSoThat(0);
    const anchorId = plannedForDay(plan, 0)[0]!.exerciseId;
    const anchorIndex = catalog.idByIndex.indexOf(anchorId);
    const anchor = CATALOG[anchorIndex]!;

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(shortlistFor(snapshot, anchorId)).toEqual(expectedCandidates(anchor, owned));
  });

  /**
   * The narrowing that does the real bounding, and the one whose absence would
   * offer a programme the user cannot perform.
   */
  it("leaves out an exercise whose equipment the user does not own", async () => {
    const owned = ["bodyweight"];
    await own(owned);
    const plan = await seedPlanStartingSoThat(0);
    const anchorId = plannedForDay(plan, 0)[0]!.exerciseId;
    const anchor = CATALOG[catalog.idByIndex.indexOf(anchorId)]!;

    const snapshot = await getWorkoutSnapshot(userId, NOW);
    const shortlist = shortlistFor(snapshot, anchorId);

    expect(shortlist).toEqual(expectedCandidates(anchor, owned));
    // Independently of the cross-check: nothing needing kit they lack.
    for (const name of shortlist) {
      const spec = CATALOG.find((candidate) => candidate.name === name)!;
      expect(owned).toContain(spec.equipmentSlug);
    }
  });

  it("offers nothing when the user owns no equipment at all", async () => {
    const plan = await seedPlanStartingSoThat(0);
    const anchorId = plannedForDay(plan, 0)[0]!.exerciseId;

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    // Every exercise in the catalog carries an equipment row, so this is the
    // honest answer rather than a gap — and it only arises before onboarding.
    expect(shortlistFor(snapshot, anchorId)).toEqual([]);
  });

  it("never offers the exercise being replaced", async () => {
    await own(["barbell", "dumbbell", "bodyweight"]);
    const plan = await seedPlanStartingSoThat(0);
    const anchorId = plannedForDay(plan, 0)[0]!.exerciseId;

    const snapshot = await getWorkoutSnapshot(userId, NOW);
    const itself = snapshot.exerciseNames.find((row) => row.id === anchorId);

    expect(itself?.substitutionFor).not.toContain(anchorId);
  });

  it("keeps each candidate to one row, carrying every anchor it serves", async () => {
    await own(["barbell", "dumbbell", "bodyweight"]);
    await seedPlanStartingSoThat(0);

    const snapshot = await getWorkoutSnapshot(userId, NOW);
    const ids = snapshot.exerciseNames.map((row) => row.id);

    // A candidate can serve two anchors, and the logger's name lookup is a Map
    // built by id — a duplicated row would silently let one shadow the other.
    expect(new Set(ids).size).toBe(ids.length);
  });

  /**
   * The cap, tested against a pool that actually exceeds it.
   *
   * The shared catalog spreads 60 exercises across three modalities, five
   * lateralities and three patterns, so no anchor's natural pool reaches twelve
   * — asserting `<= 12` against it passes whether or not the query caps
   * anything. This seeds twenty clones into one anchor's bucket so the
   * assertion has something to bite on.
   */
  it("caps the shortlist rather than carrying the whole pool", async () => {
    const owned = ["barbell", "dumbbell", "bodyweight"];
    await own(owned);
    const plan = await seedPlanStartingSoThat(0);
    const anchorId = plannedForDay(plan, 0)[0]!.exerciseId;
    const anchor = CATALOG[catalog.idByIndex.indexOf(anchorId)]!;
    const clones = 20;

    await seedClonesOf(anchor, clones);

    const snapshot = await getWorkoutSnapshot(userId, NOW);
    const shortlist = shortlistFor(snapshot, anchorId);

    // The pool is provably larger than the cap, so a query that carried the
    // whole thing would return more than twelve rows here.
    expect(
      expectedCandidates(anchor, owned, Number.MAX_SAFE_INTEGER).length + clones,
    ).toBeGreaterThan(12);
    expect(shortlist).toHaveLength(12);
  });

  /**
   * The cap is spread across equipment families, not filled alphabetically.
   *
   * This is the difference between a picker somebody would use in a gym and one
   * they would ignore, and the first shipped version got it wrong: on the real
   * catalog a bench press offered twelve barbell permutations differing only by
   * grip and bench angle, while the first dumbbell alternative ranked 27th and
   * every ring variant ranked past 30. Somebody substitutes because the barbell
   * is taken.
   *
   * Twenty clones on the anchor's own equipment, named to sort FIRST, against one
   * clone on a different equipment named to sort LAST. Filled alphabetically, all
   * twelve slots go to the first family and the outsider never appears.
   *
   * The clones are removed at the end rather than left to the shared reset. They
   * are catalog rows this test invented, and leaving twenty-one of them behind
   * made a later suite's own setup collide.
   */
  it("spreads the cap across equipment families rather than filling it alphabetically", async () => {
    const owned = ["barbell", "dumbbell", "bodyweight"];
    await own(owned);
    const plan = await seedPlanStartingSoThat(0);
    const anchorId = plannedForDay(plan, 0)[0]!.exerciseId;
    const anchor = CATALOG[catalog.idByIndex.indexOf(anchorId)]!;
    const otherKit = owned.find((slug) => slug !== anchor.equipmentSlug)!;

    const sameKit = await seedClonesOf(anchor, 20, { prefix: "Aaa-same-kit" });
    const otherFamily = await seedClonesOf(anchor, 1, {
      prefix: "Zzz-other-kit",
      equipmentSlug: otherKit,
    });

    try {
      const shortlist = shortlistFor(await getWorkoutSnapshot(userId, NOW), anchorId);

      expect(shortlist).toHaveLength(12);
      // Sorts dead last and is carried anyway, because it is the only member of
      // its family and the cap takes every family's best before any family's
      // second.
      expect(shortlist).toContain("Zzz-other-kit 000");
      // And the first family did not take every remaining slot either.
      expect(
        shortlist.filter((name) => name.startsWith("Aaa-same-kit")).length,
      ).toBeLessThan(12);
    } finally {
      await removeClones([...sameKit, ...otherFamily]);
    }
  });

  /**
   * A candidate with TWO primary equipment rows, which the import never makes.
   *
   * `insertCustomExercise` writes every equipment the user picked with
   * `role: 'primary'`, so a custom exercise with two of them is the one shape
   * that makes the equipment-family partition key a choice. Unordered, Postgres
   * is free to make that choice differently across plans and vacuums, and the
   * shortlist would then change on a refresh that changed nothing — the single
   * property the ranking exists to guarantee. The imported catalog cannot
   * exercise this path, so the test builds it.
   */
  it("picks a stable equipment family for a candidate with two primary rows", async () => {
    const owned = ["barbell", "dumbbell", "bodyweight"];
    await own(owned);
    const plan = await seedPlanStartingSoThat(0);
    const anchorId = plannedForDay(plan, 0)[0]!.exerciseId;
    const anchor = CATALOG[catalog.idByIndex.indexOf(anchorId)]!;
    const second = owned.find((slug) => slug !== anchor.equipmentSlug)!;

    const [multiKit] = await seedClonesOf(anchor, 1, { prefix: "Multi-kit" });
    const [extra] = await db
      .select({ id: equipment.id })
      .from(equipment)
      .where(eq(equipment.slug, second));
    await db.insert(exerciseEquipment).values({
      exerciseId: multiKit!,
      equipmentId: extra!.id,
      role: "primary",
      quantity: 1,
    });

    try {
      // Asked repeatedly: an unordered pick can differ between executions of the
      // same statement, so one call proves nothing about stability.
      const shortlists = [
        shortlistFor(await getWorkoutSnapshot(userId, NOW), anchorId),
        shortlistFor(await getWorkoutSnapshot(userId, NOW), anchorId),
        shortlistFor(await getWorkoutSnapshot(userId, NOW), anchorId),
      ];

      expect(shortlists[0]).toContain("Multi-kit 000");
      expect(shortlists[1]).toEqual(shortlists[0]);
      expect(shortlists[2]).toEqual(shortlists[0]);
    } finally {
      await removeClones([multiKit!]);
    }
  });

  /**
   * Retired exercises, seeded INTO the anchor's bucket.
   *
   * The catalog's own inactive rows sit at indices 55-59, which the modality,
   * laterality and pattern strides put in nobody's bucket — so asserting that
   * they are absent passes against a query with no `active` filter at all. These
   * clones match the anchor on everything except being retired.
   */
  it("does not offer an inactive exercise", async () => {
    const owned = ["barbell", "dumbbell", "bodyweight"];
    await own(owned);
    const plan = await seedPlanStartingSoThat(0);
    const anchorId = plannedForDay(plan, 0)[0]!.exerciseId;
    const anchor = CATALOG[catalog.idByIndex.indexOf(anchorId)]!;

    // Named so they would sort to the very front of the shortlist, and few
    // enough that the cap cannot be what excludes them.
    await seedClonesOf(anchor, 3, { active: false, prefix: "Aaa-retired" });

    const snapshot = await getWorkoutSnapshot(userId, NOW);
    const shortlist = shortlistFor(snapshot, anchorId);

    expect(shortlist.length).toBeGreaterThan(0);
    expect(shortlist.some((name) => name.startsWith("Aaa-retired"))).toBe(false);
    expect(shortlist).toEqual(expectedCandidates(anchor, owned));
  });

  /**
   * The 62 exercises in the real catalog that carry no ranked movement pattern.
   *
   * Without the primary-muscle fallback they would offer a control that opens an
   * empty list, so this deletes the anchor's pattern row to reach that branch.
   */
  it("falls back to a shared primary muscle when the anchor has no ranked pattern", async () => {
    const owned = ["barbell", "dumbbell", "bodyweight"];
    await own(owned);
    const plan = await seedPlanStartingSoThat(0);
    const anchorId = plannedForDay(plan, 0)[0]!.exerciseId;
    const anchor = CATALOG[catalog.idByIndex.indexOf(anchorId)]!;

    await db
      .delete(exerciseMovementPatterns)
      .where(eq(exerciseMovementPatterns.exerciseId, anchorId));

    const snapshot = await getWorkoutSnapshot(userId, NOW);
    const shortlist = shortlistFor(snapshot, anchorId);

    expect(shortlist.length).toBeGreaterThan(0);

    // Same primary muscle, and no longer restricted to the pattern — so the
    // pattern-narrowed answer is a subset of this one rather than equal to it.
    const expected = CATALOG.filter(
      (spec) =>
        spec.active &&
        spec.index !== anchor.index &&
        spec.modality === anchor.modality &&
        spec.laterality === anchor.laterality &&
        spec.specificSlug === anchor.specificSlug &&
        owned.includes(spec.equipmentSlug),
    )
      .map((spec) => spec.name)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .slice(0, 12);

    expect(shortlist).toEqual(expected);
  });

  /**
   * How many times the shortlist statement ran while `run` did its work.
   *
   * Counted at the driver rather than by reading the cache, so what is asserted
   * is the thing the cache is for: the database was not asked.
   */
  async function shortlistQueriesDuring(run: () => Promise<unknown>): Promise<number> {
    const spy = vi.spyOn(pg.Client.prototype, "query");
    try {
      await run();
      return spy.mock.calls.filter(([first]) => {
        const text =
          typeof first === "string"
            ? first
            : ((first as { text?: string })?.text ?? "");
        return /with\s+anchor\s+as/i.test(text);
      }).length;
    } finally {
      spy.mockRestore();
    }
  }

  describe("the shortlist cache", () => {
    it("answers a second snapshot of the same workout without asking the database", async () => {
      await own(["barbell", "dumbbell", "bodyweight"]);
      await seedPlanStartingSoThat(0);

      let first: Awaited<ReturnType<typeof getWorkoutSnapshot>> | undefined;
      const initial = await shortlistQueriesDuring(async () => {
        first = await getWorkoutSnapshot(userId, NOW);
      });
      let second: Awaited<ReturnType<typeof getWorkoutSnapshot>> | undefined;
      const repeated = await shortlistQueriesDuring(async () => {
        second = await getWorkoutSnapshot(userId, NOW);
      });

      expect(initial).toBe(1);
      expect(repeated).toBe(0);
      // And the cached answer is the same bytes as the computed one: the
      // snapshot's validator depends on that.
      expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    });

    it("matches a cold computation exactly", async () => {
      await own(["barbell", "dumbbell", "bodyweight"]);
      await seedPlanStartingSoThat(0);

      await getWorkoutSnapshot(userId, NOW);
      const cached = await getWorkoutSnapshot(userId, NOW);
      resetSubstitutionCache();
      const cold = await getWorkoutSnapshot(userId, NOW);

      expect(JSON.stringify(cached)).toBe(JSON.stringify(cold));
    });

    it("recomputes when the user's equipment changes", async () => {
      await own(["bodyweight"]);
      const plan = await seedPlanStartingSoThat(0);
      const anchorId = plannedForDay(plan, 0)[0]!.exerciseId;
      const before = shortlistFor(await getWorkoutSnapshot(userId, NOW), anchorId);

      await own(["barbell", "dumbbell"]);
      let after: string[] = [];
      const queries = await shortlistQueriesDuring(async () => {
        after = shortlistFor(await getWorkoutSnapshot(userId, NOW), anchorId);
      });

      expect(queries).toBe(1);
      expect(after).not.toEqual(before);
    });

    it("recomputes when a new exercise joins the library", async () => {
      await own(["barbell", "dumbbell", "bodyweight"]);
      const plan = await seedPlanStartingSoThat(0);
      const anchorId = plannedForDay(plan, 0)[0]!.exerciseId;
      const anchor = CATALOG[catalog.idByIndex.indexOf(anchorId)]!;
      await getWorkoutSnapshot(userId, NOW);

      const clones = await seedClonesOf(anchor, 1, { prefix: "Aaa Newcomer" });
      try {
        let queries = 0;
        let names: string[] = [];
        queries = await shortlistQueriesDuring(async () => {
          names = shortlistFor(await getWorkoutSnapshot(userId, NOW), anchorId);
        });

        expect(queries).toBe(1);
        expect(names).toContain("Aaa Newcomer 000");
      } finally {
        await removeClones(clones);
      }
    });

    it("serves the active session's exercises from what the plan already filled", async () => {
      await own(["barbell", "dumbbell", "bodyweight"]);
      const plan = await seedPlanStartingSoThat(0);
      await getWorkoutSnapshot(userId, NOW);

      // Starting the workout adds the session's exercises to the snapshot's
      // anchors; they are the plan's own, so nothing new is looked up.
      const start = buildStartSession({
        plan,
        dayOffset: 0,
        startedAt: NOW.toISOString(),
      });
      const queries = await shortlistQueriesDuring(async () => {
        const outcome = await applyWorkoutOperation({ userId, operation: start });
        if (outcome.status === "rejected") throw new Error(outcome.message);
        await getWorkoutSnapshot(userId, NOW);
      });

      expect(queries).toBe(0);
    });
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

describe("today's estimated minutes", () => {
  it("is computed from the plan now, not read back from the stored number", async () => {
    const plan = await seedPlanStartingSoThat(0);
    const day = plan.dayIdByOffset[0];
    if (day === undefined) throw new Error("fixture has no day 0");
    // The number a plan written under the first estimator would carry.
    await db
      .update(workoutDays)
      .set({ estimatedMinutes: 17 })
      .where(eq(workoutDays.id, day));

    const snapshot = await getWorkoutSnapshot(userId, NOW);
    const minutes = snapshot.todayPlan?.estimatedMinutes;

    expect(minutes).toEqual(expect.any(Number));
    expect(minutes).not.toBe(17);
    expect(minutes).toBeGreaterThan(17);
  });

  it("is the number the shorter-workout chooser starts from", async () => {
    await seedPlanStartingSoThat(0);

    const snapshot = await getWorkoutSnapshot(userId, NOW);
    const today = snapshot.todayPlan;
    const facts = today?.preparation ? readPreparationFacts(today.preparation) : null;
    if (!today || !facts) throw new Error("today's plan carries no proof");

    const buckets = new Map(facts.slots.map((slot) => [slot.id, slot.patternBucket]));
    const cardio = new Map(facts.slots.map((slot) => [slot.id, slot.cardio]));
    const lateralities = new Map(
      snapshot.exerciseNames.map((name) => [name.id, name.laterality]),
    );
    const selection = selectTimeBudgetVariant({
      slots: today.plannedExercises.map((row) => ({
        id: row.id,
        position: row.position,
        groupId: row.groupId,
        groupPosition: row.groupPosition,
        laterality: lateralities.get(row.exerciseId) ?? null,
        sets: row.sets,
        repMin: row.repMin,
        repMax: row.repMax,
        targetDurationSeconds: row.targetDurationSeconds,
        restSeconds: row.restSeconds,
        plannedSets: row.plannedSets ?? null,
        patternBucket: buckets.get(row.id) ?? null,
        cardio: cardio.get(row.id) === true,
      })),
      groups: today.groups,
      budgetMinutes: 240,
      versions: {
        selector: facts.selectorVersion,
        protection: facts.protectionPolicyVersion,
        estimator: facts.durationEstimatorVersion,
      },
    });

    if (selection.status !== "full-fits") throw new Error(selection.status);
    expect(today.estimatedMinutes).toBe(selection.estimatedMinutes);
  });

  it("is left alone on a rest day", async () => {
    await seedPlanStartingSoThat(1);

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.todayPlan?.isRest ?? true).toBe(true);
    expect(snapshot.todayPlan?.estimatedMinutes ?? null).toBeNull();
  });
});

/**
 * The signed statement of what today's workout is made of, carried in the same
 * cache the logger already works from.
 *
 * The device decides a shorter version of the day offline; the server re-decides
 * it from this proof when the start syncs. That only works if the proof says
 * exactly what the plan says, if it says the same bytes every time the cache is
 * refreshed, and if it never quietly invents a movement pattern the catalog does
 * not have.
 */
describe("the preparation proof", () => {
  it("verifies, and names exactly the slots and blocks of today's plan", async () => {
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
    const token = snapshot.todayPlan?.preparation;
    if (token == null) throw new Error("today's plan carries no preparation proof");

    const facts = verifyPreparationProof(token);
    expect(facts).not.toBeNull();
    expect(facts).toMatchObject({
      version: 1,
      userId,
      cycleId: plan.cycleId,
      workoutDayId: day,
      planRevision: 0,
      plannedFor: localDateIn("America/Chicago"),
      selectorVersion: 1,
      protectionPolicyVersion: 2,
      durationEstimatorVersion: 3,
    });
    expect(facts?.groups).toEqual([
      { id: groupId, kind: "superset", restSecondsAfter: 90, position: 0 },
    ]);
    // Every planned slot, with the block membership the estimator needs — a
    // proof that described fewer slots than the plan would let an omission
    // travel as if it had been decided.
    expect(facts?.slots.map((slot) => slot.id).sort()).toEqual(
      plannedForDay(plan, 0)
        .map((row) => row.id)
        .sort(),
    );
    expect(facts?.slots.find((slot) => slot.id === first.id)?.groupId).toBe(groupId);
    expect(facts?.slots.find((slot) => slot.id === first.id)?.exerciseId).toBe(
      first.exerciseId,
    );
    expect(facts?.slots.find((slot) => slot.id === first.id)?.patternBucket).toBe(
      bucketFor(catalog.specByIndex[0]?.patternSlug ?? ""),
    );
  });

  it("states which slots are cardio by the exercise's own modality", async () => {
    const plan = await seedPlanStartingSoThat(0);
    const [first, second] = plannedForDay(plan, 0);
    if (!first || !second) throw new Error("fixture is empty");
    await db
      .update(exercises)
      .set({ modality: "cardio" })
      .where(eq(exercises.id, second.exerciseId));

    const snapshot = await getWorkoutSnapshot(userId, NOW);
    const token = snapshot.todayPlan?.preparation;
    if (token == null) throw new Error("today's plan carries no preparation proof");
    const facts = verifyPreparationProof(token);

    expect(facts?.slots.find((slot) => slot.id === first.id)?.cardio).toBe(false);
    expect(facts?.slots.find((slot) => slot.id === second.id)?.cardio).toBe(true);
  });

  it("states the same bytes on every refresh of the same day", async () => {
    await seedPlanStartingSoThat(0);

    const first = await getWorkoutSnapshot(userId, NOW);
    const second = await getWorkoutSnapshot(userId, NOW);

    // A preview the user is looking at must survive a refetch on focus. If the
    // bytes moved, the accepted variant would stop matching the cached proof
    // and the shorter workout would become unstartable mid-decision.
    expect(second.todayPlan?.preparation).toBe(first.todayPlan?.preparation);
    expect(first.todayPlan?.preparation).toEqual(expect.any(String));
  });

  it("says a slot has no pattern rather than guessing one", async () => {
    const plan = await seedPlanStartingSoThat(0);
    const orphan = plannedForDay(plan, 0)[2];
    if (orphan === undefined) throw new Error("fixture is empty");

    await db
      .delete(exerciseMovementPatterns)
      .where(eq(exerciseMovementPatterns.exerciseId, orphan.exerciseId));

    const snapshot = await getWorkoutSnapshot(userId, NOW);
    const facts = verifyPreparationProof(snapshot.todayPlan?.preparation ?? "");

    expect(
      facts?.slots.find((slot) => slot.id === orphan.id)?.patternBucket,
    ).toBeNull();
    // The others keep the bucket the catalog does rank, so the null above is
    // the missing link and not a broken join.
    expect(
      facts?.slots
        .filter((slot) => slot.id !== orphan.id)
        .every((slot) => typeof slot.patternBucket === "string"),
    ).toBe(true);
  });

  it("reads the rank the catalog put first when an exercise has several", async () => {
    const plan = await seedPlanStartingSoThat(0);
    const slot = plannedForDay(plan, 0)[0];
    if (slot === undefined) throw new Error("fixture is empty");

    const before = verifyPreparationProof(
      (await getWorkoutSnapshot(userId, NOW)).todayPlan?.preparation ?? "",
    );
    const primaryBucket = before?.slots.find(
      (entry) => entry.id === slot.id,
    )?.patternBucket;
    expect(primaryBucket).toBe(bucketFor(catalog.specByIndex[0]?.patternSlug ?? ""));

    const [secondary] = await db
      .select({ id: movementPatterns.id })
      .from(movementPatterns)
      .where(eq(movementPatterns.slug, "squat"));
    if (secondary === undefined) throw new Error("fixture has no second pattern");

    await db.insert(exerciseMovementPatterns).values({
      exerciseId: slot.exerciseId,
      movementPatternId: secondary.id,
      rank: 2,
    });

    const after = verifyPreparationProof(
      (await getWorkoutSnapshot(userId, NOW)).todayPlan?.preparation ?? "",
    );

    // Rank two is a secondary pattern. Letting it win would change which work
    // the selector is allowed to defer, for a plan nobody edited.
    expect(after?.slots.find((entry) => entry.id === slot.id)?.patternBucket).toBe(
      primaryBucket,
    );
  });

  it("carries no proof on a rest day, because there is nothing to shorten", async () => {
    await seedPlanStartingSoThat(1);

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.todayPlan?.isRest).toBe(true);
    expect(snapshot.todayPlan?.preparation ?? null).toBeNull();
  });
});
