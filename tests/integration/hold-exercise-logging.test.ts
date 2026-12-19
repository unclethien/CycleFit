import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import { setLogs, userProfiles, users } from "@/server/db/schema";
import {
  workoutOperationSchema,
  type WorkoutOperation,
} from "@/lib/workouts/operations";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import { resetSubstitutionCache } from "@/server/services/workout-snapshot";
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
 * A hold records how long it was held and, optionally, the weight added to it:
 * a plate on the back, a bell in the hands. The server takes `addedLoadKg` on
 * an isometric set and still refuses what a hold never shows: reps, a load
 * moved, and the bodyweight snapshot that only bodyweight and assisted work
 * carry.
 *
 * Catalog index 2 is the day's third exercise: isometric and contralateral, so
 * one row per set, and the fixture plans it at 60 s with no reps.
 */

let catalog: SeededCatalog;
let plan: SeededPlan;
let userId: string;
let holdId: string;

beforeEach(async () => {
  resetSubstitutionCache();
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  userId = uuidv7();
  await db
    .insert(users)
    .values({ id: userId, username: "hold-logging-1", displayName: "Lifter" });
  await db.insert(userProfiles).values({ userId, timezone: "America/Chicago" });

  holdId = catalog.idByIndex[2] as string;
  if (catalog.specByIndex[2]?.modality !== "isometric") {
    throw new Error("fixture index 2 is not an isometric exercise");
  }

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
    (candidate) => candidate.exerciseId === holdId,
  );
  const set = log?.setLogs[0];
  if (!log || !set) throw new Error("fixture produced no hold log");
  return { log, set };
}

async function storedSet(id: string) {
  const [row] = await db.select().from(setLogs).where(eq(setLogs.id, id));
  return row;
}

function complete(setId: string, payload: Record<string, unknown>) {
  return apply({
    operationId: uuidv7(),
    kind: "complete_set",
    entityId: setId,
    payload: { completedAt: "2026-08-25T17:10:00Z", ...payload },
  });
}

describe("logging a set of a hold", () => {
  it("records the seconds and the added weight", async () => {
    const { set } = await startToday();

    expect(
      await complete(set.id, { durationSeconds: 45, addedLoadKg: 10, entryUnit: "kg" }),
    ).toMatchObject({ status: "applied" });

    expect(await storedSet(set.id)).toMatchObject({
      completed: true,
      durationSeconds: 45,
      addedLoadKg: "10.00",
      loadKg: null,
      reps: null,
      bodyweightKg: null,
      entryUnit: "kg",
    });
  });

  it("stores no added weight as null, not 0", async () => {
    const { set } = await startToday();

    expect(await complete(set.id, { durationSeconds: 45 })).toMatchObject({
      status: "applied",
    });

    expect(await storedSet(set.id)).toMatchObject({
      completed: true,
      durationSeconds: 45,
      addedLoadKg: null,
      entryUnit: null,
    });
  });

  it.for([
    ["reps", { reps: 10 }],
    ["loadKg", { loadKg: 20, entryUnit: "kg" }],
    ["bodyweightKg", { bodyweightKg: 82.5 }],
  ] as const)(
    "refuses %s on a hold, with the existing message",
    async ([key, extra]) => {
      const { set } = await startToday();

      const refused = await complete(set.id, { durationSeconds: 45, ...extra });

      expect(refused).toMatchObject({ status: "rejected", reason: "conflict" });
      expect(refused.status === "rejected" ? refused.message : "").toBe(
        `${key} is not valid for a isometric exercise.`,
      );
      expect(await storedSet(set.id)).toMatchObject({ completed: false });
    },
  );

  it("corrects and clears the added weight of a done hold, and refuses a load", async () => {
    const { set } = await startToday();
    await complete(set.id, { durationSeconds: 45, addedLoadKg: 10, entryUnit: "kg" });

    expect(
      await apply({
        operationId: uuidv7(),
        kind: "edit_set",
        entityId: set.id,
        payload: { addedLoadKg: 12.5, entryUnit: "kg" },
      }),
    ).toMatchObject({ status: "applied" });
    expect(await storedSet(set.id)).toMatchObject({
      addedLoadKg: "12.50",
      durationSeconds: 45,
    });

    expect(
      await apply({
        operationId: uuidv7(),
        kind: "edit_set",
        entityId: set.id,
        payload: { addedLoadKg: null },
      }),
    ).toMatchObject({ status: "applied" });
    expect(await storedSet(set.id)).toMatchObject({
      addedLoadKg: null,
      durationSeconds: 45,
    });

    expect(
      await apply({
        operationId: uuidv7(),
        kind: "edit_set",
        entityId: set.id,
        payload: { loadKg: 20, entryUnit: "kg" },
      }),
    ).toMatchObject({ status: "rejected", reason: "conflict" });
  });

  it("accepts an added set with seconds and added weight, and refuses one with reps", async () => {
    const { log } = await startToday();

    expect(
      await apply({
        operationId: uuidv7(),
        kind: "add_set",
        entityId: uuidv7(),
        payload: { exerciseLogId: log.id, setNumber: 4, reps: 8 },
      }),
    ).toMatchObject({ status: "rejected", reason: "conflict" });

    expect(
      await apply({
        operationId: uuidv7(),
        kind: "add_set",
        entityId: uuidv7(),
        payload: {
          exerciseLogId: log.id,
          setNumber: 4,
          durationSeconds: 30,
          addedLoadKg: 5,
          entryUnit: "kg",
        },
      }),
    ).toMatchObject({ status: "applied" });
  });
});
