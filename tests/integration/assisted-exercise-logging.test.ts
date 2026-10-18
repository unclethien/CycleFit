import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  equipment,
  exercises,
  plannedExercises,
  setLogs,
  userEquipment,
  userProfiles,
  users,
} from "@/server/db/schema";
import {
  workoutOperationSchema,
  type WorkoutOperation,
} from "@/lib/workouts/operations";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import {
  getWorkoutSnapshot,
  resetSubstitutionCache,
} from "@/server/services/workout-snapshot";
import { workoutSnapshotSchema } from "@/lib/workouts/snapshot";
import {
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import {
  buildStartSession,
  plannedForDay,
  resetWorkouts,
  seedPlan,
  type SeededPlan,
} from "../fixtures/workout-plan";

/**
 * An exercise flagged assisted records the band's or machine's help and never a
 * load, whatever the plan row says.
 *
 * Catalog index 0 is the day's first exercise: strength, bilateral, and the
 * fixture plans a 60 kg load target for it. Flagging it is what a "Superband
 * Assisted" move looks like, with the stale load target a plan can still hold.
 */

let catalog: SeededCatalog;
let plan: SeededPlan;
let userId: string;
let flaggedId: string;

const NOW = new Date("2026-08-25T18:00:00Z");

beforeEach(async () => {
  resetSubstitutionCache();
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  userId = uuidv7();
  await db
    .insert(users)
    .values({ id: userId, username: "assisted-logging-1", displayName: "Lifter" });
  await db.insert(userProfiles).values({ userId, timezone: "America/Chicago" });

  flaggedId = catalog.idByIndex[0] as string;
  await db.update(exercises).set({ assisted: true }).where(eq(exercises.id, flaggedId));

  plan = await seedPlan({ userId, catalog, startsOn: "2026-08-25" });
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

async function apply(operation: unknown) {
  return applyWorkoutOperation({
    userId,
    operation: workoutOperationSchema.parse(operation) as WorkoutOperation,
  });
}

async function startToday() {
  const operation = buildStartSession({ plan, dayOffset: 0 });
  const outcome = await apply(operation);
  if (outcome.status === "rejected") throw new Error(outcome.message);

  const log = operation.payload.exerciseLogs.find(
    (candidate) => candidate.exerciseId === flaggedId,
  );
  const set = log?.setLogs[0];
  if (!log || !set) throw new Error("fixture produced no flagged log");
  return { operation, log, set };
}

describe("logging a set of an assisted exercise", () => {
  it("starts a planned workout even though its plan row holds a load target", async () => {
    const [row] = await db
      .select({ load: plannedExercises.targetLoadKg })
      .from(plannedExercises)
      .where(eq(plannedExercises.exerciseId, flaggedId));
    // The stale target the plan still carries: it must not block the start.
    expect(row?.load).toBe("60.00");

    await expect(startToday()).resolves.toBeDefined();
  });

  it("records assistance and refuses a load, on complete and on edit", async () => {
    const { set } = await startToday();

    const refused = await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: set.id,
      payload: { completedAt: "2026-08-25T17:10:00Z", loadKg: 45.36, reps: 10 },
    });
    expect(refused).toMatchObject({ status: "rejected", reason: "conflict" });
    expect(refused.status === "rejected" ? refused.message : "").toContain(
      "loadKg is not valid for a assisted exercise",
    );

    const applied = await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: set.id,
      payload: { completedAt: "2026-08-25T17:10:00Z", assistedLoadKg: 45.36, reps: 10 },
    });
    expect(applied.status).toBe("applied");

    const [stored] = await db.select().from(setLogs).where(eq(setLogs.id, set.id));
    expect(stored).toMatchObject({
      loadKg: null,
      assistedLoadKg: "45.36",
      reps: 10,
      completed: true,
    });

    expect(
      await apply({
        operationId: uuidv7(),
        kind: "edit_set",
        entityId: set.id,
        payload: { loadKg: 20 },
      }),
    ).toMatchObject({ status: "rejected", reason: "conflict" });
  });

  it("refuses a load on an added set and accepts its assistance", async () => {
    const { log } = await startToday();

    expect(
      await apply({
        operationId: uuidv7(),
        kind: "add_set",
        entityId: uuidv7(),
        payload: { exerciseLogId: log.id, setNumber: 4, loadKg: 20, reps: 8 },
      }),
    ).toMatchObject({ status: "rejected", reason: "conflict" });

    expect(
      await apply({
        operationId: uuidv7(),
        kind: "add_set",
        entityId: uuidv7(),
        payload: { exerciseLogId: log.id, setNumber: 4, assistedLoadKg: 20, reps: 8 },
      }),
    ).toMatchObject({ status: "applied" });
  });

  it("refuses a start that carries a load for the flagged exercise", async () => {
    const operation = buildStartSession({ plan, dayOffset: 0 });
    const log = operation.payload.exerciseLogs.find(
      (candidate) => candidate.exerciseId === flaggedId,
    );
    if (!log) throw new Error("fixture produced no flagged log");
    const withLoad = {
      ...operation,
      payload: {
        ...operation.payload,
        exerciseLogs: operation.payload.exerciseLogs.map((candidate) =>
          candidate === log
            ? {
                ...candidate,
                setLogs: candidate.setLogs.map((set, index) =>
                  index === 0 ? { ...set, loadKg: 30, reps: 8 } : set,
                ),
              }
            : candidate,
        ),
      },
    };

    expect(await apply(withLoad)).toMatchObject({
      status: "rejected",
      reason: "conflict",
    });
  });

  it("still takes a load on an exercise that is not flagged", async () => {
    await db
      .update(exercises)
      .set({ assisted: false })
      .where(eq(exercises.id, flaggedId));
    const { set } = await startToday();

    expect(
      await apply({
        operationId: uuidv7(),
        kind: "complete_set",
        entityId: set.id,
        payload: { completedAt: "2026-08-25T17:10:00Z", loadKg: 45.36, reps: 10 },
      }),
    ).toMatchObject({ status: "applied" });
  });
});

describe("substituting an assisted exercise", () => {
  /** Strength and bilateral like the flagged one, so only the flag differs. */
  function plainSubstituteId(): string {
    const id = catalog.idByIndex[15];
    const spec = catalog.specByIndex[15];
    if (!id || spec?.modality !== "strength" || spec.laterality !== "bilateral") {
      throw new Error("fixture index 15 is not a bilateral strength exercise");
    }
    return id;
  }

  it("refuses a substitute that is not assisted, and accepts one that is", async () => {
    const { log } = await startToday();
    const substituteId = plainSubstituteId();

    const refused = await apply({
      operationId: uuidv7(),
      kind: "substitute_exercise",
      entityId: log.id,
      payload: { exerciseId: substituteId },
    });
    expect(refused).toMatchObject({ status: "rejected", reason: "conflict" });

    await db
      .update(exercises)
      .set({ assisted: true })
      .where(eq(exercises.id, substituteId));
    expect(
      await apply({
        operationId: uuidv7(),
        kind: "substitute_exercise",
        entityId: log.id,
        payload: { exerciseId: substituteId },
      }),
    ).toMatchObject({ status: "applied" });
  });
});

describe("the snapshot of an assisted exercise", () => {
  async function ownEverything(): Promise<void> {
    const rows = await db.select({ id: equipment.id }).from(equipment);
    await db
      .insert(userEquipment)
      .values(rows.map((row) => ({ userId, equipmentId: row.id })));
  }

  // The fixture plan starts on the 25th, so day 0 is today at NOW in Chicago.
  async function snapshotToday() {
    return getWorkoutSnapshot(userId, NOW);
  }

  it("names the flag on the exercise and leaves the stale load target out of the plan", async () => {
    const snapshot = await snapshotToday();

    expect(workoutSnapshotSchema.safeParse(snapshot).success).toBe(true);
    const names = new Map(snapshot.exerciseNames.map((row) => [row.id, row]));
    expect(names.get(flaggedId)?.assisted).toBe(true);

    const planned = snapshot.todayPlan?.plannedExercises ?? [];
    const flagged = planned.find((row) => row.exerciseId === flaggedId);
    expect(flagged).toBeDefined();
    expect(flagged?.targetLoadKg).toBeNull();

    // Every other exercise of the day is not flagged and says so.
    const others = planned.filter((row) => row.exerciseId !== flaggedId);
    expect(others.length).toBeGreaterThan(0);
    for (const row of others) {
      expect(names.get(row.exerciseId)?.assisted).toBe(false);
    }
  });

  it("offers an assisted exercise only substitutes that are assisted too", async () => {
    await ownEverything();
    const anchorId = plannedForDay(plan, 0)[0]?.exerciseId as string;
    expect(anchorId).toBe(flaggedId);

    // Unflagged, the anchor's shortlist holds ordinary exercises.
    await db
      .update(exercises)
      .set({ assisted: false })
      .where(eq(exercises.id, anchorId));
    resetSubstitutionCache();
    const plain = await snapshotToday();
    const candidates = plain.exerciseNames.filter((row) =>
      row.substitutionFor.includes(anchorId),
    );
    expect(candidates.length).toBeGreaterThan(0);

    // Flagged, none of them qualifies any longer.
    await db
      .update(exercises)
      .set({ assisted: true })
      .where(eq(exercises.id, anchorId));
    resetSubstitutionCache();
    const flagged = await snapshotToday();
    expect(
      flagged.exerciseNames.filter((row) => row.substitutionFor.includes(anchorId)),
    ).toEqual([]);

    // And one flagged candidate that shares everything else is offered.
    const twin = candidates[0];
    if (!twin) throw new Error("no candidate to flag");
    await db.update(exercises).set({ assisted: true }).where(eq(exercises.id, twin.id));
    resetSubstitutionCache();
    const withTwin = await snapshotToday();
    expect(
      withTwin.exerciseNames
        .filter((row) => row.substitutionFor.includes(anchorId))
        .map((row) => row.id),
    ).toEqual([twin.id]);
  });
});
