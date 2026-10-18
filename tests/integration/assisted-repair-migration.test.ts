import { readFileSync } from "node:fs";

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  estimated1rms,
  exerciseLogs,
  exercises,
  personalRecords,
  setLogs,
  users,
  workoutSessions,
} from "@/server/db/schema";
import { createCustomExercise } from "@/server/repositories/exercises";
import { refreshSessionRecords } from "@/server/services/records";
import { resetCatalog, seedCatalog } from "../fixtures/exercise-catalog";
import { resetWorkouts } from "../fixtures/workout-plan";

/**
 * The migration that flags band- and machine-assisted exercises and repairs the
 * sets that recorded their assistance as a load.
 *
 * The statements are read from the migration file and run inside a transaction
 * that is always rolled back, so what is proved is the SQL that will be
 * deployed and the shared test database is left exactly as it was found.
 */

const migrationStatements = readFileSync(
  new URL("../../drizzle/0034_assisted-exercises.sql", import.meta.url),
  "utf8",
)
  .split("--> statement-breakpoint")
  .map((statement) => statement.trim())
  .filter((statement) => statement.length > 0);

/** The backfill of the flag, and the repair of the sets. */
const flagBackfill = migrationStatements.find((statement) =>
  /(^|\n)UPDATE "exercises"/.test(statement),
);
const repair = migrationStatements.find((statement) =>
  /(^|\n)WITH "repaired"/.test(statement),
);

class Rollback extends Error {}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function inRolledBackTransaction(body: (tx: Tx) => Promise<void>): Promise<void> {
  await expect(
    db.transaction(async (tx) => {
      await body(tx);
      throw new Rollback();
    }),
  ).rejects.toBeInstanceOf(Rollback);
}

const CHICAGO = "America/Chicago";

let userId: string;
let otherId: string;
let chinUpId: string;
let curlId: string;

async function seedUser(username: string): Promise<string> {
  const id = uuidv7();
  await db.insert(users).values({ id, username, displayName: "Lifter" });
  return id;
}

async function exercise(
  owner: string,
  name: string,
  assisted: boolean,
): Promise<string> {
  const created = await createCustomExercise({
    name,
    modality: "strength",
    muscleSlugs: ["chest"],
    equipmentSlugs: ["barbell"],
    assisted,
    createdBy: owner,
  });
  if (!created.ok) throw new Error(`the ${name} fixture exercise was refused`);
  return created.id;
}

type Sets = {
  loadKg?: number;
  assistedLoadKg?: number;
  addedLoadKg?: number;
  reps?: number;
  completed?: boolean;
}[];

/** A completed workout with its records and estimates refreshed, as a finish writes them. */
async function workout(
  owner: string,
  startedAt: string,
  exerciseId: string,
  sets: Sets,
): Promise<string[]> {
  const sessionId = uuidv7();
  const start = new Date(startedAt).getTime();
  const setIds: string[] = [];

  await db.transaction(async (tx) => {
    await tx.insert(workoutSessions).values({
      id: sessionId,
      userId: owner,
      status: "completed",
      startedAt: new Date(start),
      completedAt: new Date(start + 3_600_000),
      timezone: CHICAGO,
    });

    const [snapshot] = await tx
      .select()
      .from(exercises)
      .where(eq(exercises.id, exerciseId));
    if (!snapshot) throw new Error("fixture names an unknown exercise");

    const exerciseLogId = uuidv7();
    await tx.insert(exerciseLogs).values({
      id: exerciseLogId,
      sessionId,
      exerciseId,
      position: 0,
      exerciseNameSnapshot: snapshot.name,
      exerciseSlugSnapshot: snapshot.slug,
      exerciseModalitySnapshot: snapshot.modality,
      exerciseLateralitySnapshot: snapshot.laterality ?? "none",
    });

    for (const [index, set] of sets.entries()) {
      const id = uuidv7();
      setIds.push(id);
      await tx.insert(setLogs).values({
        id,
        exerciseLogId,
        setNumber: index + 1,
        completed: set.completed ?? true,
        loadKg: set.loadKg === undefined ? null : set.loadKg.toFixed(2),
        assistedLoadKg:
          set.assistedLoadKg === undefined ? null : set.assistedLoadKg.toFixed(2),
        addedLoadKg: set.addedLoadKg === undefined ? null : set.addedLoadKg.toFixed(2),
        reps: set.reps ?? null,
        completedAt: new Date(start + (index + 1) * 60_000),
      });
    }

    await refreshSessionRecords(tx, owner, sessionId);
  });

  return setIds;
}

beforeEach(async () => {
  await resetWorkouts();
  await db.delete(users);
  await resetCatalog();
  await seedCatalog();

  userId = await seedUser("assisted-repair-1");
  otherId = await seedUser("assisted-repair-2");

  chinUpId = await exercise(userId, "Repair Chin Up", true);
  curlId = await exercise(userId, "Repair Curl", false);
});

afterAll(async () => {
  await resetWorkouts();
  await db.delete(users);
  await resetCatalog();
  await pool.end();
});

describe("the flag backfill", () => {
  it("flags the band- and machine-assisted built-in moves and nothing else", async () => {
    if (flagBackfill === undefined)
      throw new Error("the backfill statement is missing");

    const sourceRows = [
      ["Superband Assisted Bar Chin Up", "strength", true],
      ["Superband Assisted Dips", "bodyweight", true],
      ["Machine Assisted Pull Up", "strength", true],
      ["Band Assisted Row", "strength", true],
      ["Bodyweight Hand Assisted Pistol Squat", "bodyweight", false],
      ["Bodyweight Wall Assisted Hip Airplane", "bodyweight", false],
      ["Bodyweight Plate Assisted Hip Airplane", "bodyweight", false],
      // The pattern needs the word break: a name that merely ends in "band".
      ["Resistance Wristband Assisted Curl", "strength", false],
      // Assistance does not apply to a hold, and the migration only reads strength
      // and bodyweight rows.
      ["Superband Assisted Plank", "isometric", false],
    ] as const;

    await db.insert(exercises).values(
      sourceRows.map(([name, modality], index) => ({
        id: uuidv7(),
        name,
        slug: `backfill-fixture-${String(index)}`,
        modality,
      })),
    );
    // A person's own exercise with a matching name is theirs to flag.
    const ownId = await exercise(userId, "Superband Assisted Custom", false);

    await inRolledBackTransaction(async (tx) => {
      await tx.update(exercises).set({ assisted: false });
      await tx.execute(sql.raw(flagBackfill));

      const flagged = await tx
        .select({ name: exercises.name })
        .from(exercises)
        .where(eq(exercises.assisted, true))
        .orderBy(asc(exercises.name));

      expect(flagged.map((row) => row.name)).toEqual(
        sourceRows
          .filter(([, , expected]) => expected)
          .map(([name]) => name)
          .sort(),
      );

      const [own] = await tx
        .select({ assisted: exercises.assisted })
        .from(exercises)
        .where(eq(exercises.id, ownId));
      expect(own?.assisted).toBe(false);
    });
  });
});

describe("the repair of mis-logged assisted sets", () => {
  it("moves the load to assistance on flagged exercises and clears what was built from it", async () => {
    if (repair === undefined) throw new Error("the repair statement is missing");

    const [wrongA, wrongB, alreadyAssisted] = await workout(
      userId,
      "2026-10-01T15:00:00Z",
      chinUpId,
      [
        { loadKg: 45.36, reps: 10 },
        { loadKg: 40, reps: 8, completed: false },
        { assistedLoadKg: 30, reps: 12 },
      ],
    );
    const [belted] = await workout(userId, "2026-10-02T15:00:00Z", chinUpId, [
      { loadKg: 20, assistedLoadKg: 10, reps: 5 },
    ]);
    const [curlA, curlB] = await workout(userId, "2026-10-01T15:00:00Z", curlId, [
      { loadKg: 30, reps: 10 },
      { loadKg: 32.5, reps: 6 },
    ]);
    // Another person's flagged exercise is repaired the same way, but their
    // records are theirs: only their own are cleared.
    const otherChinUp = await exercise(otherId, "Other Chin Up", true);
    const otherSets = await workout(otherId, "2026-10-03T15:00:00Z", otherChinUp, [
      { loadKg: 50, reps: 9 },
    ]);
    const otherCurl = await exercise(otherId, "Other Curl", false);
    await workout(otherId, "2026-10-03T15:00:00Z", otherCurl, [
      { loadKg: 25, reps: 12 },
    ]);

    if (!wrongA || !wrongB || !alreadyAssisted || !belted || !curlA || !curlB) {
      throw new Error("fixture produced too few sets");
    }

    // The bogus state the repair exists for: records and estimates from a load
    // that was assistance.
    const before = await db.select().from(personalRecords);
    expect(
      before.filter((row) => row.exerciseId === chinUpId).map((row) => row.category),
    ).toEqual(expect.arrayContaining(["highest_load", "highest_e1rm"]));
    const estimatesBefore = await db.select().from(estimated1rms);
    expect(estimatesBefore.some((row) => row.setLogId === wrongA)).toBe(true);

    await inRolledBackTransaction(async (tx) => {
      await tx.execute(sql.raw(repair));

      const moved = await tx
        .select({
          id: setLogs.id,
          loadKg: setLogs.loadKg,
          assistedLoadKg: setLogs.assistedLoadKg,
          reps: setLogs.reps,
          completed: setLogs.completed,
        })
        .from(setLogs)
        .where(
          inArray(setLogs.id, [wrongA, wrongB, alreadyAssisted, belted, ...otherSets]),
        );
      const byId = new Map(moved.map((row) => [row.id, row]));

      // Load to assistance, nothing else about the set touched.
      expect(byId.get(wrongA)).toMatchObject({
        loadKg: null,
        assistedLoadKg: "45.36",
        reps: 10,
        completed: true,
      });
      // Including a set that was never completed.
      expect(byId.get(wrongB)).toMatchObject({
        loadKg: null,
        assistedLoadKg: "40.00",
        completed: false,
      });
      // A set that already recorded assistance, or both, is left as it is.
      expect(byId.get(alreadyAssisted)).toMatchObject({
        loadKg: null,
        assistedLoadKg: "30.00",
      });
      expect(byId.get(belted)).toMatchObject({
        loadKg: "20.00",
        assistedLoadKg: "10.00",
      });
      expect(byId.get(otherSets[0] as string)).toMatchObject({
        loadKg: null,
        assistedLoadKg: "50.00",
      });

      // A lift that is not assisted is not touched.
      const curls = await tx
        .select({
          id: setLogs.id,
          loadKg: setLogs.loadKg,
          assisted: setLogs.assistedLoadKg,
        })
        .from(setLogs)
        .where(inArray(setLogs.id, [curlA, curlB]));
      expect(curls.map((row) => [row.loadKg, row.assisted]).sort()).toEqual([
        ["30.00", null],
        ["32.50", null],
      ]);

      // The estimates of the repaired sets are gone; every other estimate stays.
      const estimates = await tx.select().from(estimated1rms);
      const estimated = new Set(estimates.map((row) => row.setLogId));
      for (const repaired of [wrongA, wrongB, ...otherSets]) {
        expect(estimated.has(repaired)).toBe(false);
      }
      expect(estimated.has(curlA) || estimated.has(curlB)).toBe(true);
      expect(estimated.has(belted)).toBe(
        estimatesBefore.some((row) => row.setLogId === belted),
      );

      // The three load-based records of the repaired (person, exercise) pairs are
      // gone, and no one else's are.
      const records = await tx.select().from(personalRecords);
      const loadBased = ["highest_load", "highest_e1rm", "most_reps_at_load"];
      for (const row of records) {
        const repairedPair =
          (row.userId === userId && row.exerciseId === chinUpId) ||
          (row.userId === otherId && row.exerciseId === otherChinUp);
        expect(repairedPair && loadBased.includes(row.category)).toBe(false);
      }
      for (const [owner, id] of [
        [userId, curlId],
        [otherId, otherCurl],
      ] as const) {
        const kept = records
          .filter((row) => row.userId === owner && row.exerciseId === id)
          .map((row) => row.category);
        expect(kept).toEqual(expect.arrayContaining(loadBased));
      }
    });
  });

  it("changes nothing when no flagged set carries a load", async () => {
    if (repair === undefined) throw new Error("the repair statement is missing");

    await workout(userId, "2026-10-04T15:00:00Z", chinUpId, [
      { assistedLoadKg: 25, reps: 10 },
    ]);
    await workout(userId, "2026-10-04T16:00:00Z", curlId, [{ loadKg: 30, reps: 10 }]);

    const sets = await db.select().from(setLogs).orderBy(asc(setLogs.id));
    const records = await db
      .select()
      .from(personalRecords)
      .orderBy(asc(personalRecords.id));
    const estimates = await db
      .select()
      .from(estimated1rms)
      .orderBy(asc(estimated1rms.id));

    await inRolledBackTransaction(async (tx) => {
      await tx.execute(sql.raw(repair));

      expect(await tx.select().from(setLogs).orderBy(asc(setLogs.id))).toEqual(sets);
      expect(
        await tx.select().from(personalRecords).orderBy(asc(personalRecords.id)),
      ).toEqual(records);
      expect(
        await tx.select().from(estimated1rms).orderBy(asc(estimated1rms.id)),
      ).toEqual(estimates);
    });
  });
});
