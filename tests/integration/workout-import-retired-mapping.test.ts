import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import { exerciseNameMappings, exercises, users } from "@/server/db/schema";
import { findNameMappings } from "@/server/repositories/workout-imports";
import {
  readWorkoutImport,
  startWorkoutImport,
} from "@/server/services/workout-import";
import { resetCatalog, seedCatalog } from "../fixtures/exercise-catalog";
import { resetWorkouts } from "../fixtures/workout-plan";

/**
 * A remembered import name only answers for an exercise the catalog still
 * offers. When the catalog swap retires the row a name was mapped to, the next
 * export asks about that name again instead of logging onto a retired row.
 */

const CHICAGO = "America/Chicago";
const SOURCE_NAME = "Cable Woodchopper Pro";
const NORMALIZED = "cable-woodchopper-pro";

let userId: string;
let mappedId: string;

beforeEach(async () => {
  await resetWorkouts();
  // Users first: remembered names cascade from the user, and the catalog
  // cannot be deleted while a mapping points into it.
  await db.delete(users);
  await resetCatalog();
  const catalog = await seedCatalog();

  userId = uuidv7();
  await db
    .insert(users)
    .values({ id: userId, username: "retired-mapping-1", displayName: "Lifter" });

  // Index 0 is an active, unassisted strength row.
  mappedId = catalog.idByIndex[0] as string;
  await db
    .insert(exerciseNameMappings)
    .values({ userId, sourceName: NORMALIZED, exerciseId: mappedId });
});

afterAll(async () => {
  await resetWorkouts();
  await db.delete(users);
  await resetCatalog();
  await pool.end();
});

async function importOneSet(day: string) {
  const outcome = await startWorkoutImport(userId, {
    fileName: `strong-${day}.csv`,
    text: [
      "Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Notes",
      `2026-08-${day} 07:00:00,Extra Day,30m,${SOURCE_NAME},1,30,10,`,
      "",
    ].join("\n"),
    unit: "lb",
    timeZone: CHICAGO,
  });
  if (!outcome.ok) throw new Error(`the import was refused: ${outcome.reason}`);

  const run = await readWorkoutImport(userId, outcome.runId);
  if (run === null) throw new Error("the run is missing");
  return run;
}

describe("remembered import names and retired exercises", () => {
  it("answers with a mapping whose exercise is active", async () => {
    expect(await findNameMappings(userId)).toEqual(new Map([[NORMALIZED, mappedId]]));

    const run = await importOneSet("10");

    expect(run.counts).toMatchObject({ imported: 1, pending: 0 });
    expect(run.pendingNames).toEqual([]);
  });

  it("ignores a mapping whose exercise was retired and asks for the name again", async () => {
    await db.update(exercises).set({ active: false }).where(eq(exercises.id, mappedId));

    expect(await findNameMappings(userId)).toEqual(new Map());

    const run = await importOneSet("11");

    expect(run.counts).toMatchObject({ imported: 0, pending: 1 });
    expect(run.pendingNames.map((name) => name.sourceName)).toEqual([SOURCE_NAME]);
  });

  it("keeps the stored mapping itself, so re-activating the row restores it", async () => {
    await db.update(exercises).set({ active: false }).where(eq(exercises.id, mappedId));
    await importOneSet("12");

    const stored = await db
      .select({ exerciseId: exerciseNameMappings.exerciseId })
      .from(exerciseNameMappings)
      .where(eq(exerciseNameMappings.userId, userId));
    expect(stored).toEqual([{ exerciseId: mappedId }]);

    await db.update(exercises).set({ active: true }).where(eq(exercises.id, mappedId));
    expect(await findNameMappings(userId)).toEqual(new Map([[NORMALIZED, mappedId]]));
  });
});
