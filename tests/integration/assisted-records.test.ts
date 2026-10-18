import { readFileSync } from "node:fs";

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, asc, eq, sql } from "drizzle-orm";
import type { QueryResult } from "pg";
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
import {
  rebuildVacatedRecords,
  refreshSessionRecords,
} from "@/server/services/records";
import { resetCatalog, seedCatalog } from "../fixtures/exercise-catalog";
import { resetWorkouts } from "../fixtures/workout-plan";

/**
 * "Least assistance": the record an assisted lift sets, written by the same
 * path as every other record, and the one-off SQL that writes it for sets that
 * were logged before it existed.
 *
 * Records are read from the columns a set filled, not from the exercise's
 * flag, so these sessions are inserted straight into the tables: the cases need
 * sets the appliers would not let a test arrange, such as a warm-up beside a
 * working set, or assistance on an exercise that is not flagged. What is proved
 * is the arithmetic and the wiring of `refreshSessionRecords`, the rebuild of a
 * vacated slot, and that `scripts/repair-assisted-records.sql` writes exactly
 * the rows the app would, once.
 */

const CHICAGO = "America/Chicago";

const repairScript = readFileSync(
  new URL("../../scripts/repair-assisted-records.sql", import.meta.url),
  "utf8",
);

let userId: string;
let otherId: string;
let chinUpId: string;
let dipId: string;
let plankId: string;
let otherChinUpId: string;

async function seedUser(username: string): Promise<string> {
  const id = uuidv7();
  await db.insert(users).values({ id, username, displayName: "Lifter" });
  return id;
}

async function exercise(
  owner: string,
  name: string,
  modality: "strength" | "isometric",
  assisted: boolean,
): Promise<string> {
  const created = await createCustomExercise({
    name,
    modality,
    muscleSlugs: ["chest"],
    equipmentSlugs: ["barbell"],
    assisted,
    createdBy: owner,
  });
  if (!created.ok) throw new Error(`the ${name} fixture exercise was refused`);
  return created.id;
}

type Spec = {
  loadKg?: number;
  addedLoadKg?: number;
  assistedLoadKg?: number;
  reps?: number;
  isWarmup?: boolean;
  completed?: boolean;
};

type Logged = { sessionId: string; setIds: string[] };

/**
 * One workout with one exercise's sets, written straight to the tables. Each
 * set is ticked a minute after the one before. Not refreshed: a case decides
 * when, and whether, the records are written.
 */
async function logWorkout(
  owner: string,
  startedAt: string,
  exerciseId: string,
  sets: Spec[],
  status: "completed" | "active" = "completed",
): Promise<Logged> {
  const sessionId = uuidv7();
  const start = new Date(startedAt).getTime();
  const setIds: string[] = [];

  await db.transaction(async (tx) => {
    await tx.insert(workoutSessions).values({
      id: sessionId,
      userId: owner,
      status,
      startedAt: new Date(start),
      completedAt: status === "completed" ? new Date(start + 3_600_000) : null,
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
        isWarmup: set.isWarmup ?? false,
        completed: set.completed ?? true,
        loadKg: set.loadKg === undefined ? null : set.loadKg.toFixed(2),
        addedLoadKg: set.addedLoadKg === undefined ? null : set.addedLoadKg.toFixed(2),
        assistedLoadKg:
          set.assistedLoadKg === undefined ? null : set.assistedLoadKg.toFixed(2),
        reps: set.reps ?? null,
        completedAt: new Date(start + (index + 1) * 60_000),
      });
    }
  });

  return { sessionId, setIds };
}

/** The records a finish writes for these sessions, one transaction per finish. */
async function finish(owner: string, sessions: Logged[]): Promise<void> {
  for (const { sessionId } of sessions) {
    await db.transaction((tx) => refreshSessionRecords(tx, owner, sessionId));
  }
}

async function recordsOf(owner: string, exerciseId: string) {
  const rows = await db
    .select({
      category: personalRecords.category,
      value: personalRecords.value,
      secondaryValue: personalRecords.secondaryValue,
      setLogId: personalRecords.setLogId,
      achievedAt: personalRecords.achievedAt,
    })
    .from(personalRecords)
    .where(
      and(
        eq(personalRecords.userId, owner),
        eq(personalRecords.exerciseId, exerciseId),
      ),
    );
  return new Map(rows.map(({ category, ...row }) => [category, row]));
}

beforeEach(async () => {
  await resetWorkouts();
  await db.delete(users);
  await resetCatalog();
  await seedCatalog();

  userId = await seedUser("assisted-records-1");
  otherId = await seedUser("assisted-records-2");

  chinUpId = await exercise(userId, "Records Chin Up", "strength", true);
  dipId = await exercise(userId, "Records Dip", "strength", true);
  plankId = await exercise(userId, "Records Plank", "isometric", false);
  otherChinUpId = await exercise(otherId, "Other Records Chin Up", "strength", true);
});

afterAll(async () => {
  await resetWorkouts();
  await db.delete(users);
  await resetCatalog();
  await pool.end();
});

describe("finishing a workout of assisted sets", () => {
  it("writes only a least-assistance record, with the reps at that assistance", async () => {
    const first = await logWorkout(userId, "2026-10-01T15:00:00Z", chinUpId, [
      { assistedLoadKg: 45.36, reps: 10 },
      { assistedLoadKg: 36.29, reps: 8 },
    ]);
    await finish(userId, [first]);

    const records = await recordsOf(userId, chinUpId);
    expect([...records.keys()]).toEqual(["least_assistance"]);
    expect(records.get("least_assistance")).toMatchObject({
      value: "36.29",
      secondaryValue: "8.00",
      setLogId: first.setIds[1],
      achievedAt: new Date("2026-10-01T15:02:00Z"),
    });

    // No estimate either: assistance takes load off, so there is none to read.
    expect(await db.select().from(estimated1rms)).toEqual([]);
  });

  it("is beaten by less help, then by more reps at the same help, and never by a tie", async () => {
    const one = await logWorkout(userId, "2026-10-01T15:00:00Z", chinUpId, [
      { assistedLoadKg: 36.29, reps: 8 },
    ]);
    await finish(userId, [one]);

    // More help is worse, however many reps.
    const worse = await logWorkout(userId, "2026-10-02T15:00:00Z", chinUpId, [
      { assistedLoadKg: 45.36, reps: 20 },
    ]);
    await finish(userId, [worse]);
    expect((await recordsOf(userId, chinUpId)).get("least_assistance")?.setLogId).toBe(
      one.setIds[0],
    );

    // The same help for the same reps is a tie: the first set keeps the title.
    const tie = await logWorkout(userId, "2026-10-03T15:00:00Z", chinUpId, [
      { assistedLoadKg: 36.29, reps: 8 },
    ]);
    await finish(userId, [tie]);
    expect((await recordsOf(userId, chinUpId)).get("least_assistance")?.setLogId).toBe(
      one.setIds[0],
    );

    // The same help for more reps wins.
    const reps = await logWorkout(userId, "2026-10-04T15:00:00Z", chinUpId, [
      { assistedLoadKg: 36.29, reps: 9 },
    ]);
    await finish(userId, [reps]);
    expect(await recordsOf(userId, chinUpId)).toEqual(
      new Map([
        [
          "least_assistance",
          {
            value: "36.29",
            secondaryValue: "9.00",
            setLogId: reps.setIds[0],
            achievedAt: new Date("2026-10-04T15:01:00Z"),
          },
        ],
      ]),
    );

    // Less help wins outright.
    const less = await logWorkout(userId, "2026-10-05T15:00:00Z", chinUpId, [
      { assistedLoadKg: 31.75, reps: 3 },
    ]);
    await finish(userId, [less]);
    expect((await recordsOf(userId, chinUpId)).get("least_assistance")).toMatchObject({
      value: "31.75",
      secondaryValue: "3.00",
      setLogId: less.setIds[0],
    });
  });

  it("changes nothing when the session is refreshed again", async () => {
    const one = await logWorkout(userId, "2026-10-01T15:00:00Z", chinUpId, [
      { assistedLoadKg: 36.29, reps: 8 },
    ]);
    await finish(userId, [one]);

    const versions = () =>
      db
        .select({ id: personalRecords.id, version: sql<string>`xmin::text` })
        .from(personalRecords)
        .orderBy(asc(personalRecords.id));
    const before = await versions();
    await finish(userId, [one]);

    expect(await versions()).toEqual(before);
  });

  it("offers nothing for a set with no reps, a warm-up, an unticked set or a net load", async () => {
    const mixed = await logWorkout(userId, "2026-10-01T15:00:00Z", chinUpId, [
      { assistedLoadKg: 20 },
      { assistedLoadKg: 20, reps: 10, isWarmup: true },
      { assistedLoadKg: 20, reps: 10, completed: false },
      // Net of the help this is a 10 kg load, so it is a load record.
      { loadKg: 20, assistedLoadKg: 10, reps: 5 },
      { addedLoadKg: 20, assistedLoadKg: 10, reps: 5 },
    ]);
    await finish(userId, [mixed]);

    const records = await recordsOf(userId, chinUpId);
    expect(records.has("least_assistance")).toBe(false);
    expect(records.has("highest_load")).toBe(true);
  });

  it("is read from the set's columns, not from the exercise's flag", async () => {
    const unflagged = await exercise(
      userId,
      "Records Unflagged Row",
      "strength",
      false,
    );
    const logged = await logWorkout(userId, "2026-10-01T15:00:00Z", unflagged, [
      { assistedLoadKg: 20, reps: 6 },
    ]);
    await finish(userId, [logged]);

    expect((await recordsOf(userId, unflagged)).get("least_assistance")).toMatchObject({
      value: "20.00",
      secondaryValue: "6.00",
    });
  });

  it("is given back to the best remaining set when its own set is deleted", async () => {
    const early = await logWorkout(userId, "2026-10-01T15:00:00Z", chinUpId, [
      { assistedLoadKg: 45.36, reps: 10 },
      { assistedLoadKg: 40.82, reps: 6 },
    ]);
    const late = await logWorkout(userId, "2026-10-08T15:00:00Z", chinUpId, [
      { assistedLoadKg: 27.22, reps: 4 },
    ]);
    await finish(userId, [early, late]);
    expect((await recordsOf(userId, chinUpId)).get("least_assistance")?.setLogId).toBe(
      late.setIds[0],
    );

    // The record's set cascades the record away; the slot is then rebuilt from
    // what remains.
    await db.delete(setLogs).where(eq(setLogs.id, late.setIds[0] as string));
    expect((await recordsOf(userId, chinUpId)).size).toBe(0);

    const written = await db.transaction((tx) =>
      rebuildVacatedRecords(tx, userId, [
        { exerciseId: chinUpId, category: "least_assistance" },
      ]),
    );

    expect(written).toBe(1);
    expect((await recordsOf(userId, chinUpId)).get("least_assistance")).toMatchObject({
      value: "40.82",
      secondaryValue: "6.00",
      setLogId: early.setIds[1],
      // The set's own instant, not the moment of the rebuild.
      achievedAt: new Date("2026-10-01T15:02:00Z"),
    });
  });
});

describe("the one-off repair of least-assistance records", () => {
  /**
   * Sets for every rule the script must follow as the app does: ties across
   * sessions and inside one, sets that must not count, a hold, a workout still
   * under way, and a second person.
   */
  async function seedHistory(): Promise<Logged[]> {
    const finished: Logged[] = [];

    finished.push(
      await logWorkout(userId, "2026-10-01T15:00:00Z", chinUpId, [
        { assistedLoadKg: 45.36, reps: 10 },
        { assistedLoadKg: 36.29, reps: 8 },
        { assistedLoadKg: 10, reps: 15, isWarmup: true },
        { assistedLoadKg: 5, reps: 12, completed: false },
        { assistedLoadKg: 20 },
        { loadKg: 20, assistedLoadKg: 10, reps: 5 },
      ]),
      await logWorkout(userId, "2026-10-02T15:00:00Z", dipId, [
        { assistedLoadKg: 22.68, reps: 6 },
        { assistedLoadKg: 22.68, reps: 9 },
      ]),
      await logWorkout(userId, "2026-10-03T15:00:00Z", plankId, [
        { assistedLoadKg: 5, reps: 10 },
      ]),
      await logWorkout(otherId, "2026-10-04T15:00:00Z", otherChinUpId, [
        { assistedLoadKg: 31.75, reps: 4 },
      ]),
      // More reps at the same help beats the first session's set.
      await logWorkout(userId, "2026-10-05T15:00:00Z", chinUpId, [
        { assistedLoadKg: 36.29, reps: 10 },
        { assistedLoadKg: 36.29, reps: 10 },
      ]),
      // A full tie with an earlier set: the earlier one keeps it.
      await logWorkout(userId, "2026-10-09T15:00:00Z", chinUpId, [
        { assistedLoadKg: 36.29, reps: 10 },
      ]),
    );

    return finished;
  }

  const run = async () => {
    // A script of several statements comes back as one result per statement.
    const results = (await pool.query(repairScript)) as unknown as QueryResult[];
    const insert = results.find((result) => result.command === "INSERT");
    if (!insert) throw new Error("the repair script ran no INSERT");
    return insert.rowCount ?? 0;
  };

  const leastAssistance = () =>
    db
      .select({
        userId: personalRecords.userId,
        exerciseId: personalRecords.exerciseId,
        value: personalRecords.value,
        secondaryValue: personalRecords.secondaryValue,
        setLogId: personalRecords.setLogId,
        achievedAt: personalRecords.achievedAt,
        version: sql<string>`xmin::text`,
      })
      .from(personalRecords)
      .where(eq(personalRecords.category, "least_assistance"))
      .orderBy(asc(personalRecords.userId), asc(personalRecords.exerciseId));

  it("writes the rows the app writes, and a second run changes nothing", async () => {
    const finished = await seedHistory();
    // A workout still under way is never refreshed, and the script skips it.
    await logWorkout(
      userId,
      "2026-10-12T15:00:00Z",
      chinUpId,
      [{ assistedLoadKg: 5, reps: 10 }],
      "active",
    );

    for (const logged of finished) {
      const owner = logged.sessionId === finished[3]?.sessionId ? otherId : userId;
      await finish(owner, [logged]);
    }

    // What the app wrote, without the row version, which only the idempotence
    // check below cares about.
    const withoutVersion = (rows: Awaited<ReturnType<typeof leastAssistance>>) =>
      rows.map((row) => ({
        userId: row.userId,
        exerciseId: row.exerciseId,
        value: row.value,
        secondaryValue: row.secondaryValue,
        setLogId: row.setLogId,
        achievedAt: row.achievedAt,
      }));
    const fromApp = withoutVersion(await leastAssistance());

    // Guard against both sides being empty: three lifts hold a record, each the
    // set the rules name.
    expect(fromApp).toHaveLength(3);
    const chinUp = fromApp.find((row) => row.exerciseId === chinUpId);
    expect(chinUp).toMatchObject({
      userId,
      value: "36.29",
      secondaryValue: "10.00",
      setLogId: finished[4]?.setIds[0],
    });
    expect(fromApp.find((row) => row.exerciseId === dipId)).toMatchObject({
      value: "22.68",
      secondaryValue: "9.00",
    });
    expect(fromApp.find((row) => row.exerciseId === otherChinUpId)).toMatchObject({
      userId: otherId,
      value: "31.75",
    });
    expect(fromApp.some((row) => row.exerciseId === plankId)).toBe(false);

    // The state the script exists for: the sets are there, the records are not.
    await db
      .delete(personalRecords)
      .where(eq(personalRecords.category, "least_assistance"));
    expect(await leastAssistance()).toEqual([]);

    expect(await run()).toBe(3);
    const fromScript = await leastAssistance();
    expect(withoutVersion(fromScript)).toEqual(fromApp);

    // Idempotent: no row inserted, none rewritten.
    expect(await run()).toBe(0);
    expect(await leastAssistance()).toEqual(fromScript);
  });

  it("leaves a record the app already wrote exactly as it is", async () => {
    const finished = await seedHistory();
    await finish(
      userId,
      finished.filter((_, index) => index !== 3),
    );

    const before = await leastAssistance();
    expect(before.length).toBeGreaterThan(0);

    // The other person's record is the only one missing.
    const inserted = await run();
    expect(inserted).toBe(1);

    const after = await leastAssistance();
    for (const row of before) {
      expect(after).toContainEqual(row);
    }
  });
});
