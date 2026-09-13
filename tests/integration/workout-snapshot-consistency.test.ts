import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { db, pool } from "@/server/db/client";
import {
  bodyweightEntries,
  exerciseGroups,
  exercises,
  plannedExercises,
  trainingCycles,
  userProfiles,
  users,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import * as profileReads from "@/server/repositories/profile";
import * as cycleReads from "@/server/repositories/cycles";
import { getWorkoutSnapshot } from "@/server/services/workout-snapshot";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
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

const NOW = new Date("2026-08-24T18:00:00Z");
let catalog: SeededCatalog;
let userId: string;
let plan: SeededPlan;

beforeEach(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();
  userId = uuidv7();
  await db.insert(users).values({
    id: userId,
    username: "workout-snapshot-consist-1",
    displayName: "Snapshot owner",
  });
  await db
    .insert(userProfiles)
    .values({ userId, timezone: "America/Chicago", unitSystem: "metric" });
  plan = await seedPlan({ userId, catalog });
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

function barrier() {
  let signal!: () => void;
  const reached = new Promise<void>((resolve) => {
    signal = resolve;
  });
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    reached,
    release,
    pause: async () => {
      signal();
      await released;
    },
  };
}

describe("a workout snapshot uses one committed database view", () => {
  it("keeps profile and complete plan on the same side of a concurrent rest-day rotation", async () => {
    const before = await getWorkoutSnapshot(userId, NOW);
    const gate = barrier();
    const original = profileReads.findProfileSnapshotSettings;
    vi.spyOn(profileReads, "findProfileSnapshotSettings").mockImplementationOnce(
      async (...args) => {
        const row = await original(...args);
        await gate.pause();
        return row;
      },
    );
    const reading = getWorkoutSnapshot(userId, NOW);
    await gate.reached;
    try {
      await db.transaction(async (tx) => {
        await tx
          .update(userProfiles)
          .set({ unitSystem: "imperial" })
          .where(eq(userProfiles.userId, userId));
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
        await tx
          .update(trainingCycles)
          .set({ revision: 1 })
          .where(eq(trainingCycles.id, plan.cycleId));
      });
    } finally {
      gate.release();
    }
    expect(await reading).toEqual(before);
    const after = await getWorkoutSnapshot(userId, NOW);
    expect(after.preferences.unitSystem).toBe("imperial");
    expect(after.todayPlan).toMatchObject({
      planRevision: 1,
      workoutDayId: plan.dayIdByOffset[1],
      isRest: true,
      plannedExercises: [],
    });
  });

  it("keeps an archived plan's original tree while a replacement activates during its read", async () => {
    const replacement = await seedPlan({ userId, catalog, status: "draft" });
    const before = await getWorkoutSnapshot(userId, NOW);
    const gate = barrier();
    const original = cycleReads.findActiveCycle;
    vi.spyOn(cycleReads, "findActiveCycle").mockImplementationOnce(async (...args) => {
      const row = await original(...args);
      await gate.pause();
      return row;
    });
    const reading = getWorkoutSnapshot(userId, NOW);
    await gate.reached;
    try {
      await db.transaction(async (tx) => {
        await tx
          .update(trainingCycles)
          .set({ status: "archived", revision: 1 })
          .where(eq(trainingCycles.id, plan.cycleId));
        await tx
          .update(trainingCycles)
          .set({ status: "active", revision: 1 })
          .where(eq(trainingCycles.id, replacement.cycleId));
        await tx
          .update(userProfiles)
          .set({ restTimerDefaultSeconds: 90 })
          .where(eq(userProfiles.userId, userId));
        await tx
          .update(exercises)
          .set({ name: "Updated catalog name" })
          .where(eq(exercises.id, plan.planned[0]!.exerciseId));
      });
    } finally {
      gate.release();
    }
    expect(await reading).toEqual(before);
    const after = await getWorkoutSnapshot(userId, NOW);
    expect(after.todayPlan).toMatchObject({
      cycleId: replacement.cycleId,
      planRevision: 1,
    });
    expect(after.preferences.restTimerDefaultSeconds).toBe(90);
    expect(after.exerciseNames.some((row) => row.name === "Updated catalog name")).toBe(
      true,
    );
  });

  it("does not mix old plan metadata with changed prescriptions, groups, session history or bodyweight", async () => {
    const operation = buildStartSession({
      plan,
      dayOffset: 0,
      startedAt: "2026-08-24T17:00:00Z",
    });
    expect(await applyWorkoutOperation({ userId, operation })).toMatchObject({
      status: "applied",
    });
    const before = await getWorkoutSnapshot(userId, NOW);
    const gate = barrier();
    const original = cycleReads.findActiveCycle;
    vi.spyOn(cycleReads, "findActiveCycle").mockImplementationOnce(async (...args) => {
      const row = await original(...args);
      await gate.pause();
      return row;
    });
    const reading = getWorkoutSnapshot(userId, NOW);
    await gate.reached;
    try {
      await db.transaction(async (tx) => {
        const groupId = uuidv7();
        await tx.insert(exerciseGroups).values({
          id: groupId,
          workoutDayId: plan.dayIdByOffset[0]!,
          kind: "superset",
          position: 0,
          label: "A",
        });
        await tx
          .update(plannedExercises)
          .set({
            sets: 4,
            groupId,
            groupPosition: 0,
            progressionConfig: { incrementKg: 7.5 },
            progressionStrategy: "linear",
          })
          .where(eq(plannedExercises.id, plan.planned[0]!.id));
        await tx
          .update(workoutDays)
          .set({ name: "Changed day" })
          .where(eq(workoutDays.id, plan.dayIdByOffset[0]!));
        await tx
          .update(trainingCycles)
          .set({ revision: 1 })
          .where(eq(trainingCycles.id, plan.cycleId));
        await tx
          .update(workoutSessions)
          .set({ status: "completed", completedAt: NOW })
          .where(eq(workoutSessions.id, operation.entityId));
        await tx
          .insert(bodyweightEntries)
          .values({ userId, measuredOn: "2026-08-24", weightKg: "82.50" });
      });
    } finally {
      gate.release();
    }
    expect(await reading).toEqual(before);
    const after = await getWorkoutSnapshot(userId, NOW);
    expect(after.activeSession).toBeNull();
    expect(after.todayPlan).toMatchObject({
      planRevision: 1,
      name: "Changed day",
      progress: { sessionsDone: 1 },
    });
    expect(after.todayPlan?.plannedExercises[0]).toMatchObject({
      sets: 4,
      progressionStrategy: "linear",
    });
    expect(after.todayPlan?.groups).toHaveLength(1);
    expect(after.preferences.bodyweightKg).toBe("82.50");
  });
});
