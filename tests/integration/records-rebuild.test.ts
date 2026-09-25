import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, getTableColumns, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  estimated1rms,
  exerciseLogs,
  exercises,
  importRuns,
  personalRecords,
  setLogs,
  users,
  workoutSessions,
} from "@/server/db/schema";
import type { WorkoutOperation } from "@/lib/workouts/operations";
import { createCustomExercise } from "@/server/repositories/exercises";
import type * as recordsService from "@/server/services/records";
import { RECORDS_LOCK_KEY, refreshSessionRecords } from "@/server/services/records";
import {
  deleteWorkoutImport,
  readWorkoutImport,
  resolveMapping,
  startWorkoutImport,
} from "@/server/services/workout-import";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import { countsBalance } from "@/lib/imports/contract";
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
 * Discarding an import gives its personal records back, and every write of a
 * person's records queues on one lock.
 *
 * A record is the current best, so an imported set that beat an older one
 * replaced it. Deleting the import cascades that record away with its set; the
 * discard then fills the slot again from what remains, with the same formula a
 * finish uses. These cases write the remaining history directly — a completed
 * session, its logs and its sets, refreshed exactly as a finish refreshes it —
 * and the imports through the real upload, so the record the discard removes
 * is the one an upload wrote.
 *
 * The concurrency cases hold the owner's records lock from a separate
 * connection, start the competing writes one at a time, wait until Postgres
 * reports each of them queued on that advisory lock, and only then let go.
 * That fixes the order they run in without relying on timing, and proves each
 * of them waited on the owner lock before touching a record row — the order
 * whose absence let two of them deadlock on `personal_records`.
 */

/** Lets one test fail the discard after its rebuild has written its rows. */
const failRebuild = { next: false };
vi.mock("@/server/services/records", async (importOriginal) => {
  const actual = await importOriginal<typeof recordsService>();
  return {
    ...actual,
    rebuildVacatedRecords: async (
      ...args: Parameters<typeof actual.rebuildVacatedRecords>
    ) => {
      const written = await actual.rebuildVacatedRecords(...args);
      if (failRebuild.next) {
        failRebuild.next = false;
        throw new Error("Injected failure after the records were rebuilt");
      }
      return written;
    },
  };
});

const HEADER =
  "Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,Workout Notes,RPE";
const CHICAGO = "America/Chicago";

const PRESS = "Rebuild Press";
const PLANK = "Rebuild Plank";
const ROW = "Rebuild Row";
const CURL = "Rebuild Curl";
const SQUAT = "Rebuild Squat";

let catalog: SeededCatalog;
let userId: string;
let otherId: string;
let pressId: string;
let plankId: string;
let rowId: string;
let curlId: string;
let squatId: string;

async function seedUser(username: string): Promise<string> {
  const id = uuidv7();
  await db.insert(users).values({ id, username, displayName: "Lifter" });
  return id;
}

async function exercise(
  name: string,
  modality: "strength" | "isometric" | "distance",
): Promise<string> {
  const created = await createCustomExercise({
    name,
    modality,
    muscleSlugs: ["chest"],
    equipmentSlugs: ["barbell"],
    createdBy: userId,
  });
  if (!created.ok) throw new Error(`the ${name} fixture exercise was refused`);
  return created.id;
}

beforeEach(async () => {
  failRebuild.next = false;
  await resetWorkouts();
  await db.delete(users);
  await resetCatalog();
  catalog = await seedCatalog();

  userId = await seedUser("records-rebuild-1");
  otherId = await seedUser("records-rebuild-2");

  pressId = await exercise(PRESS, "strength");
  plankId = await exercise(PLANK, "isometric");
  rowId = await exercise(ROW, "distance");
  curlId = await exercise(CURL, "strength");
  squatId = await exercise(SQUAT, "strength");
});

afterAll(async () => {
  await resetWorkouts();
  await db.delete(users);
  await resetCatalog();
  await pool.end();
});

function csv(rows: string[]): string {
  return [HEADER, ...rows, ""].join("\n");
}

async function upload(owner: string, rows: string[]): Promise<string> {
  const outcome = await startWorkoutImport(owner, {
    fileName: "strong.csv",
    text: csv(rows),
    unit: "kg",
    timeZone: CHICAGO,
  });
  if (!outcome.ok) throw new Error(`the import was refused: ${outcome.reason}`);
  return outcome.runId;
}

type NativeSet = {
  loadKg?: number;
  reps?: number;
  durationSeconds?: number;
  distanceM?: number;
  isWarmup?: boolean;
  completed?: boolean;
};

/**
 * One workout logged in the app rather than imported: a session with no run,
 * its logs and its sets, refreshed in the same transaction the way a finish
 * refreshes it. Each set is ticked a minute after the one before.
 */
async function nativeSession(
  owner: string,
  startedAt: string,
  performed: { exerciseId: string; sets: NativeSet[] }[],
  status: "completed" | "abandoned" = "completed",
): Promise<string[]> {
  const sessionId = uuidv7();
  const start = new Date(startedAt).getTime();
  const setIds: string[] = [];

  await db.transaction(async (tx) => {
    await tx.insert(workoutSessions).values({
      id: sessionId,
      userId: owner,
      status,
      startedAt: new Date(start),
      completedAt: new Date(start + 3_600_000),
      timezone: CHICAGO,
    });

    let minute = 0;
    for (const [position, entry] of performed.entries()) {
      const [snapshot] = await tx
        .select()
        .from(exercises)
        .where(eq(exercises.id, entry.exerciseId));
      if (!snapshot) throw new Error("fixture names an unknown exercise");

      const exerciseLogId = uuidv7();
      await tx.insert(exerciseLogs).values({
        id: exerciseLogId,
        sessionId,
        exerciseId: entry.exerciseId,
        position,
        exerciseNameSnapshot: snapshot.name,
        exerciseSlugSnapshot: snapshot.slug,
        exerciseModalitySnapshot: snapshot.modality,
        exerciseLateralitySnapshot: snapshot.laterality ?? "none",
      });

      for (const [index, set] of entry.sets.entries()) {
        minute += 1;
        const id = uuidv7();
        setIds.push(id);
        await tx.insert(setLogs).values({
          id,
          exerciseLogId,
          setNumber: index + 1,
          isWarmup: set.isWarmup ?? false,
          completed: set.completed ?? true,
          loadKg: set.loadKg === undefined ? null : set.loadKg.toFixed(2),
          reps: set.reps ?? null,
          durationSeconds: set.durationSeconds ?? null,
          distanceM: set.distanceM === undefined ? null : set.distanceM.toFixed(2),
          completedAt: new Date(start + minute * 60_000),
        });
      }
    }

    if (status === "completed") await refreshSessionRecords(tx, owner, sessionId);
  });

  return setIds;
}

type StoredRecord = {
  id: string;
  value: string;
  secondaryValue: string | null;
  setLogId: string;
  achievedAt: Date;
  createdAt: Date;
};

async function recordsOf(
  owner: string,
  exerciseId: string,
): Promise<Map<string, StoredRecord>> {
  const rows = await db
    .select({
      category: personalRecords.category,
      id: personalRecords.id,
      value: personalRecords.value,
      secondaryValue: personalRecords.secondaryValue,
      setLogId: personalRecords.setLogId,
      achievedAt: personalRecords.achievedAt,
      createdAt: personalRecords.createdAt,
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

async function allRecords(owner: string) {
  return db
    .select()
    .from(personalRecords)
    .where(eq(personalRecords.userId, owner))
    .orderBy(asc(personalRecords.exerciseId), asc(personalRecords.category));
}

async function allEstimates(owner: string) {
  return db
    .select()
    .from(estimated1rms)
    .where(eq(estimated1rms.userId, owner))
    .orderBy(asc(estimated1rms.setLogId));
}

/**
 * Every record of the owner with its row version. `xmin` changes whenever the
 * row is rewritten, even with the values it already had.
 */
async function recordVersions(owner: string) {
  return db
    .select({ ...getTableColumns(personalRecords), version: sql<string>`xmin::text` })
    .from(personalRecords)
    .where(eq(personalRecords.userId, owner))
    .orderBy(asc(personalRecords.exerciseId), asc(personalRecords.category));
}

/** The set ids an import run wrote, read before it is discarded. */
async function setIdsOfRun(runId: string): Promise<string[]> {
  const rows = await db
    .select({ id: setLogs.id })
    .from(setLogs)
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .where(eq(workoutSessions.importRunId, runId));
  return rows.map((row) => row.id);
}

describe("discarding an import that held a record", () => {
  it("gives the title back to the best set that remains", async () => {
    const [native100] = await nativeSession(userId, "2026-06-01T12:00:00Z", [
      { exerciseId: pressId, sets: [{ loadKg: 100, reps: 5 }] },
    ]);

    const runId = await upload(userId, [
      "2026-07-01 07:00:00,Heavy,1h,Rebuild Press,1,150,5,,,,,",
    ]);
    expect((await recordsOf(userId, pressId)).get("highest_load")?.value).toBe(
      "150.00",
    );

    expect(await deleteWorkoutImport(userId, runId)).toEqual({ ok: true });

    const records = await recordsOf(userId, pressId);
    expect(records.get("highest_load")).toMatchObject({
      value: "100.00",
      setLogId: native100,
      // The set's own instant, not the moment of the discard.
      achievedAt: new Date("2026-06-01T12:01:00Z"),
    });
    // 100 × (1 + 5/30) = 116.67 → 116.7.
    expect(records.get("highest_e1rm")).toMatchObject({
      value: "116.70",
      setLogId: native100,
    });
    expect(records.get("most_reps_at_load")).toMatchObject({
      value: "5.00",
      secondaryValue: "100.00",
      setLogId: native100,
    });
  });

  it("does not crown a later, lighter set", async () => {
    const [native100] = await nativeSession(userId, "2026-06-01T12:00:00Z", [
      { exerciseId: pressId, sets: [{ loadKg: 100, reps: 5 }] },
    ]);
    await nativeSession(userId, "2026-08-01T12:00:00Z", [
      { exerciseId: pressId, sets: [{ loadKg: 90, reps: 5 }] },
    ]);

    const runId = await upload(userId, [
      "2026-07-01 07:00:00,Heavy,1h,Rebuild Press,1,150,5,,,,,",
    ]);
    await deleteWorkoutImport(userId, runId);

    expect((await recordsOf(userId, pressId)).get("highest_load")).toMatchObject({
      value: "100.00",
      setLogId: native100,
    });
  });

  it("rebuilds all six categories, each from its own best set", async () => {
    // Four sessions of the press, a day apart. The two 100 kg sets tie on load,
    // so the earlier keeps it; the estimate is 90 × 8 = 114; and the rep record
    // is decided by load first, so twelve reps at 60 kg lose to four at 100.
    const [first100] = await nativeSession(userId, "2026-06-01T12:00:00Z", [
      { exerciseId: pressId, sets: [{ loadKg: 100, reps: 3 }] },
    ]);
    const [second100] = await nativeSession(userId, "2026-06-02T12:00:00Z", [
      { exerciseId: pressId, sets: [{ loadKg: 100, reps: 4 }] },
    ]);
    const [ninetyByEight] = await nativeSession(userId, "2026-06-03T12:00:00Z", [
      { exerciseId: pressId, sets: [{ loadKg: 90, reps: 8 }] },
    ]);
    await nativeSession(userId, "2026-06-04T12:00:00Z", [
      { exerciseId: pressId, sets: [{ loadKg: 60, reps: 12 }] },
    ]);

    const [hold60] = await nativeSession(userId, "2026-06-01T15:00:00Z", [
      { exerciseId: plankId, sets: [{ durationSeconds: 60 }, { durationSeconds: 45 }] },
    ]);

    // 5 km in 25 min is the longest; 3 km in 14 min is the fastest, at 280 s
    // per km against 300. Lower is faster, so the shorter row keeps the pace.
    const [longRow] = await nativeSession(userId, "2026-06-01T18:00:00Z", [
      { exerciseId: rowId, sets: [{ distanceM: 5000, durationSeconds: 1500 }] },
    ]);
    const [fastRow] = await nativeSession(userId, "2026-06-02T18:00:00Z", [
      { exerciseId: rowId, sets: [{ distanceM: 3000, durationSeconds: 840 }] },
    ]);

    const runId = await upload(userId, [
      "2026-07-01 07:00:00,Big Day,1h,Rebuild Press,1,150,10,,,,,",
      "2026-07-01 07:00:00,Big Day,1h,Rebuild Plank,1,0,,,120,,,",
      "2026-07-01 07:00:00,Big Day,1h,Rebuild Row,1,0,,10,2400,,,",
    ]);

    const imported = new Set(await setIdsOfRun(runId));
    const held = [
      ...(await recordsOf(userId, pressId)).values(),
      ...(await recordsOf(userId, plankId)).values(),
      ...(await recordsOf(userId, rowId)).values(),
    ];
    // The import holds every one of the six before it is discarded.
    expect(held).toHaveLength(6);
    expect(held.every((record) => imported.has(record.setLogId))).toBe(true);

    await deleteWorkoutImport(userId, runId);

    const press = await recordsOf(userId, pressId);
    expect(press.get("highest_load")).toMatchObject({
      value: "100.00",
      setLogId: first100,
    });
    expect(press.get("highest_e1rm")).toMatchObject({
      value: "114.00",
      setLogId: ninetyByEight,
    });
    expect(press.get("most_reps_at_load")).toMatchObject({
      value: "4.00",
      secondaryValue: "100.00",
      setLogId: second100,
    });

    const plank = await recordsOf(userId, plankId);
    expect([...plank.keys()]).toEqual(["longest_duration"]);
    expect(plank.get("longest_duration")).toMatchObject({
      value: "60.00",
      setLogId: hold60,
    });

    const row = await recordsOf(userId, rowId);
    expect([...row.keys()].sort()).toEqual(["fastest_pace", "longest_distance"]);
    expect(row.get("longest_distance")).toMatchObject({
      value: "5000.00",
      setLogId: longRow,
    });
    expect(row.get("fastest_pace")).toMatchObject({
      value: "280.00",
      setLogId: fastRow,
    });
  });

  it("leaves no record where nothing eligible remains", async () => {
    // A warm-up, an unticked set, and a ticked set of an abandoned workout:
    // none of them is a performance a record can name.
    await nativeSession(userId, "2026-06-01T12:00:00Z", [
      {
        exerciseId: pressId,
        sets: [
          { loadKg: 120, reps: 5, isWarmup: true },
          { loadKg: 120, reps: 5, completed: false },
        ],
      },
    ]);
    await nativeSession(
      userId,
      "2026-06-02T12:00:00Z",
      [{ exerciseId: pressId, sets: [{ loadKg: 120, reps: 5 }] }],
      "abandoned",
    );

    const runId = await upload(userId, [
      "2026-07-01 07:00:00,Heavy,1h,Rebuild Press,1,150,5,,,,,",
    ]);
    expect((await recordsOf(userId, pressId)).size).toBe(3);

    await deleteWorkoutImport(userId, runId);

    expect((await recordsOf(userId, pressId)).size).toBe(0);
  });

  it("scores the remaining sets by the modality their logs recorded", async () => {
    const [native100] = await nativeSession(userId, "2026-06-01T12:00:00Z", [
      { exerciseId: pressId, sets: [{ loadKg: 100, reps: 5 }] },
    ]);
    const runId = await upload(userId, [
      "2026-07-01 07:00:00,Heavy,1h,Rebuild Press,1,150,5,,,,,",
    ]);

    // A later correction to the exercise does not reinterpret what was logged.
    await db
      .update(exercises)
      .set({ modality: "isometric" })
      .where(eq(exercises.id, pressId));

    await deleteWorkoutImport(userId, runId);

    const records = await recordsOf(userId, pressId);
    expect([...records.keys()].sort()).toEqual([
      "highest_e1rm",
      "highest_load",
      "most_reps_at_load",
    ]);
    expect(records.get("highest_load")).toMatchObject({
      value: "100.00",
      setLogId: native100,
    });
  });

  it("changes nothing it did not have to", async () => {
    // The curl is never in the discarded run; the squat is, but the kept run
    // holds its record; the press record the discarded run holds falls back to
    // the kept run's set, because imported history counts like any other.
    await nativeSession(userId, "2026-06-01T12:00:00Z", [
      { exerciseId: curlId, sets: [{ loadKg: 30, reps: 10 }] },
      { exerciseId: pressId, sets: [{ loadKg: 100, reps: 5 }] },
    ]);
    const keptRun = await upload(userId, [
      "2026-07-01 07:00:00,Kept,1h,Rebuild Squat,1,120,5,,,,,",
      "2026-07-01 07:00:00,Kept,1h,Rebuild Press,1,130,5,,,,,",
    ]);
    const discarded = await upload(userId, [
      "2026-07-08 07:00:00,Discarded,1h,Rebuild Squat,1,110,5,,,,,",
      "2026-07-08 07:00:00,Discarded,1h,Rebuild Press,1,150,5,,,,,",
    ]);

    // Another person with the same exercises and a record of their own.
    await nativeSession(otherId, "2026-06-01T12:00:00Z", [
      { exerciseId: pressId, sets: [{ loadKg: 80, reps: 5 }] },
    ]);
    await upload(otherId, [
      "2026-07-08 07:00:00,Discarded,1h,Rebuild Press,1,150,5,,,,,",
    ]);

    const deletedSets = new Set(await setIdsOfRun(discarded));

    const recordsBefore = await allRecords(userId);
    const estimatesBefore = await allEstimates(userId);
    const otherRecordsBefore = await allRecords(otherId);
    const otherEstimatesBefore = await allEstimates(otherId);

    await deleteWorkoutImport(userId, discarded);

    const recordsAfter = await allRecords(userId);
    const untouched = (rows: typeof recordsBefore) =>
      rows.filter((row) => row.exerciseId !== pressId);

    // Every record but the press's is the same row, id and timestamps included.
    expect(untouched(recordsAfter)).toEqual(untouched(recordsBefore));

    const pressLoad = (await recordsOf(userId, pressId)).get("highest_load");
    expect(pressLoad?.value).toBe("130.00");
    const [keptLog] = await db
      .select({ id: setLogs.id })
      .from(setLogs)
      .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
      .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
      .where(
        and(
          eq(workoutSessions.importRunId, keptRun),
          eq(exerciseLogs.exerciseId, pressId),
        ),
      );
    expect(pressLoad?.setLogId).toBe(keptLog?.id);

    // Estimates are per-set history: only the discarded sets' rows are gone.
    expect(await allEstimates(userId)).toEqual(
      estimatesBefore.filter((row) => !deletedSets.has(row.setLogId)),
    );

    expect(await allRecords(otherId)).toEqual(otherRecordsBefore);
    expect(await allEstimates(otherId)).toEqual(otherEstimatesBefore);
  });

  it("keeps every record the discarded run did not hold, row for row", async () => {
    // The native press set holds all three press titles. The kept run ties it
    // on each of them earlier in time, which never replaces a record, so a
    // rebuild of those slots from history would crown the kept set instead.
    // The discarded run holds only the press estimate, 90 × 10 = 120, and
    // presses and squats less than what stands otherwise.
    const [native100] = await nativeSession(userId, "2026-06-10T12:00:00Z", [
      { exerciseId: pressId, sets: [{ loadKg: 100, reps: 5 }] },
    ]);
    const keptRun = await upload(userId, [
      "2026-06-01 07:00:00,Kept,1h,Rebuild Press,1,100,5,,,,,",
      "2026-06-01 07:00:00,Kept,1h,Rebuild Squat,1,120,5,,,,,",
    ]);
    const discarded = await upload(userId, [
      "2026-07-01 07:00:00,Discarded,1h,Rebuild Press,1,90,10,,,,,",
      "2026-07-01 07:00:00,Discarded,1h,Rebuild Squat,1,110,5,,,,,",
    ]);

    const keptSets = new Set(await setIdsOfRun(keptRun));
    const discardedSets = new Set(await setIdsOfRun(discarded));
    const before = await recordVersions(userId);
    const held = before.filter((row) => discardedSets.has(row.setLogId));
    expect(held.map((row) => [row.exerciseId, row.category])).toEqual([
      [pressId, "highest_e1rm"],
    ]);
    expect(
      before
        .filter((row) => row.exerciseId === pressId && row.category !== "highest_e1rm")
        .map((row) => row.setLogId),
    ).toEqual([native100, native100]);

    await deleteWorkoutImport(userId, discarded);

    const after = await recordVersions(userId);
    const survivors = (rows: typeof before) =>
      rows.filter(
        (row) => !(row.exerciseId === pressId && row.category === "highest_e1rm"),
      );

    // Same row, set, instant, value and version: none of them was written.
    expect(survivors(after)).toEqual(survivors(before));
    expect(survivors(after)).toHaveLength(before.length - 1);

    // The vacated estimate goes to the earliest of the two tied 100 × 5 sets.
    const estimate = after.find(
      (row) => row.exerciseId === pressId && row.category === "highest_e1rm",
    );
    expect(estimate?.value).toBe("116.70");
    expect(keptSets.has(estimate?.setLogId ?? "")).toBe(true);
  });

  it("rolls the whole discard back when the rebuild fails", async () => {
    await nativeSession(userId, "2026-06-01T12:00:00Z", [
      { exerciseId: pressId, sets: [{ loadKg: 100, reps: 5 }] },
    ]);
    const runId = await upload(userId, [
      "2026-07-01 07:00:00,Heavy,1h,Rebuild Press,1,150,5,,,,,",
    ]);

    const recordsBefore = await allRecords(userId);
    const estimatesBefore = await allEstimates(userId);
    const setsBefore = await setIdsOfRun(runId);

    failRebuild.next = true;
    await expect(deleteWorkoutImport(userId, runId)).rejects.toThrow(
      "Injected failure after the records were rebuilt",
    );

    // The run, its sessions, the imported record and every estimate are back
    // exactly as they were: the rebuilt 100 kg row went down with the delete.
    expect(await readWorkoutImport(userId, runId)).not.toBeNull();
    expect(await setIdsOfRun(runId)).toEqual(setsBefore);
    expect(await allRecords(userId)).toEqual(recordsBefore);
    expect(await allEstimates(userId)).toEqual(estimatesBefore);

    // And the next attempt, with nothing injected, completes.
    expect(await deleteWorkoutImport(userId, runId)).toEqual({ ok: true });
    expect((await recordsOf(userId, pressId)).get("highest_load")?.value).toBe(
      "100.00",
    );
  });
});

/**
 * Holds the owner's records lock from its own connection while `body` starts
 * the competing writes, then releases it.
 *
 * `waitForQueued(n)` returns once Postgres reports `n` backends of this
 * database waiting on this owner's records lock, and on no other.
 */
async function holdingOwnerRecords<T>(
  owner: string,
  body: (waitForQueued: (count: number) => Promise<void>) => Promise<T>,
): Promise<T> {
  const holder = await pool.connect();

  const waitForQueued = async (count: number): Promise<void> => {
    const deadline = Date.now() + 10_000;

    while (Date.now() < deadline) {
      // A two-key advisory lock is (classid, objid) with objsubid 2; the key
      // pair is computed the way `lockOwnerRecords` computes it.
      const result = await pool.query<{ waiting: number }>(
        `select count(*)::int as waiting from pg_locks
          where locktype = 'advisory'
            and database = (select oid from pg_database where datname = current_database())
            and classid = $1::int::oid
            and objid = hashtext($2)::oid
            and objsubid = 2
            and not granted`,
        [RECORDS_LOCK_KEY, owner],
      );
      if ((result.rows[0]?.waiting ?? 0) >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    throw new Error(
      `fewer than ${String(count)} writes ever queued on the records lock`,
    );
  };

  try {
    await holder.query("begin");
    await holder.query("select pg_advisory_xact_lock($1::int, hashtext($2))", [
      RECORDS_LOCK_KEY,
      owner,
    ]);

    try {
      return await body(waitForQueued);
    } finally {
      await holder.query("commit");
    }
  } finally {
    holder.release();
  }
}

/** Every run of the owner still accounts for every one of its rows. */
async function expectRunsBalanced(owner: string): Promise<void> {
  const runs = await db
    .select({ id: importRuns.id })
    .from(importRuns)
    .where(eq(importRuns.userId, owner));

  for (const run of runs) {
    const read = await readWorkoutImport(owner, run.id);
    expect(read && countsBalance(read.counts)).toBe(true);
  }
}

describe("writes of one person's records", () => {
  /** A run waiting on one unknown name, in a workout that also presses. */
  const waitingRun = (day: string, load: number, unknown: string) =>
    upload(userId, [
      `2026-08-${day} 07:00:00,Waiting ${day},1h,Rebuild Press,1,${String(load)},5,,,,,`,
      `2026-08-${day} 07:00:00,Waiting ${day},1h,Rebuild Squat,1,${String(load)},5,,,,,`,
      `2026-08-${day} 07:00:00,Waiting ${day},1h,${unknown},1,10,5,,,,,`,
    ]);

  it("queues two answers on two runs of one person instead of deadlocking", async () => {
    await upload(userId, [
      "2026-07-01 07:00:00,Base,1h,Rebuild Press,1,50,5,,,,,",
      "2026-07-01 07:00:00,Base,1h,Rebuild Squat,1,50,5,,,,,",
    ]);
    const first = await waitingRun("01", 100, "Mystery One");
    const second = await waitingRun("03", 110, "Mystery Two");

    const outcomes = await holdingOwnerRecords(userId, async (waitForQueued) => {
      const a = resolveMapping(userId, first, {
        sourceName: "Mystery One",
        exerciseId: curlId,
      });
      await waitForQueued(1);
      const b = resolveMapping(userId, second, {
        sourceName: "Mystery Two",
        exerciseId: plankId,
      });
      await waitForQueued(2);
      return [a, b] as const;
    }).then((pending) => Promise.all(pending));

    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, true]);
    expect((await recordsOf(userId, pressId)).get("highest_load")?.value).toBe(
      "110.00",
    );
    expect((await recordsOf(userId, squatId)).get("highest_load")?.value).toBe(
      "110.00",
    );
    await expectRunsBalanced(userId);
  });

  it("queues two uploads, an answer and a discard of another run", async () => {
    const discarded = await upload(userId, [
      "2026-07-01 07:00:00,Base,1h,Rebuild Press,1,150,5,,,,,",
      "2026-07-01 07:00:00,Base,1h,Rebuild Squat,1,150,5,,,,,",
    ]);
    const waiting = await waitingRun("01", 100, "Mystery One");

    const outcomes = await holdingOwnerRecords(userId, async (waitForQueued) => {
      const answer = resolveMapping(userId, waiting, {
        sourceName: "Mystery One",
        exerciseId: curlId,
      });
      await waitForQueued(1);
      const firstUpload = upload(userId, [
        "2026-08-05 07:00:00,Upload A,1h,Rebuild Press,1,105,5,,,,,",
        "2026-08-06 07:00:00,Upload B,1h,Rebuild Squat,1,105,5,,,,,",
      ]);
      await waitForQueued(2);
      const secondUpload = upload(userId, [
        "2026-08-07 07:00:00,Upload C,1h,Rebuild Squat,1,120,5,,,,,",
        "2026-08-08 07:00:00,Upload D,1h,Rebuild Press,1,90,5,,,,,",
      ]);
      await waitForQueued(3);
      const discard = deleteWorkoutImport(userId, discarded);
      await waitForQueued(4);
      return [answer, firstUpload, secondUpload, discard] as const;
    }).then((pending) => Promise.all(pending));

    expect(outcomes[0].ok).toBe(true);
    expect(outcomes[3]).toEqual({ ok: true });

    // The 150 kg run is gone, so each title is the best of what is left: 105
    // from the first upload for the press, 120 from the second for the squat.
    expect((await recordsOf(userId, pressId)).get("highest_load")?.value).toBe(
      "105.00",
    );
    expect((await recordsOf(userId, squatId)).get("highest_load")?.value).toBe(
      "120.00",
    );
    await expectRunsBalanced(userId);
  });

  it("imports a workout two overlapping uploads carry once", async () => {
    const shared = "2026-08-10 07:00:00,Shared,1h,Rebuild Press,1,100,5,,,,,";

    const [first, second] = await holdingOwnerRecords(userId, async (waitForQueued) => {
      const a = upload(userId, [shared]);
      await waitForQueued(1);
      const b = upload(userId, [
        shared,
        "2026-08-12 07:00:00,Extra,1h,Rebuild Press,1,90,5,,,,,",
      ]);
      await waitForQueued(2);
      return [a, b] as const;
    }).then((pending) => Promise.all(pending));

    // The second upload's duplicate check ran after the first committed.
    const sharedSessions = await db
      .select({ id: workoutSessions.id })
      .from(workoutSessions)
      .where(
        and(
          eq(workoutSessions.userId, userId),
          eq(workoutSessions.dayNameSnapshot, "Shared"),
        ),
      );
    expect(sharedSessions).toHaveLength(1);

    expect((await readWorkoutImport(userId, first))?.counts).toMatchObject({
      imported: 1,
      skipped: 0,
    });
    expect((await readWorkoutImport(userId, second))?.counts).toMatchObject({
      imported: 1,
      skipped: 1,
    });
  });

  it("imports a workout an upload and an answer both carry once", async () => {
    const waiting = await upload(userId, [
      "2026-08-10 07:00:00,Shared,1h,Mystery One,1,100,5,,,,,",
    ]);

    const [uploaded, answered] = await holdingOwnerRecords(
      userId,
      async (waitForQueued) => {
        const u = upload(userId, [
          "2026-08-10 07:00:00,Shared,1h,Rebuild Press,1,100,5,,,,,",
        ]);
        await waitForQueued(1);
        const a = resolveMapping(userId, waiting, {
          sourceName: "Mystery One",
          exerciseId: pressId,
        });
        await waitForQueued(2);
        return [u, a] as const;
      },
    ).then((pending) => Promise.all(pending));

    expect(answered.ok).toBe(true);

    // The answer's duplicate check ran after the upload committed.
    const sharedSessions = await db
      .select({ id: workoutSessions.id })
      .from(workoutSessions)
      .where(
        and(
          eq(workoutSessions.userId, userId),
          eq(workoutSessions.dayNameSnapshot, "Shared"),
        ),
      );
    expect(sharedSessions).toHaveLength(1);

    expect((await readWorkoutImport(userId, uploaded))?.counts).toMatchObject({
      imported: 1,
      skipped: 0,
    });
    expect((await readWorkoutImport(userId, waiting))?.counts).toMatchObject({
      imported: 0,
      skipped: 1,
    });
    await expectRunsBalanced(userId);
  });
});

describe("a workout finishing beside a discard", () => {
  let plan: SeededPlan;

  async function apply(operation: WorkoutOperation): Promise<void> {
    const outcome = await applyWorkoutOperation({ userId, operation });
    if (outcome.status === "rejected") {
      throw new Error(`${operation.kind} rejected: ${outcome.message}`);
    }
  }

  /**
   * A workout of day 0 with every set of its strength exercise ticked at
   * 120 kg × 5, left open: the returned finish is what closes it.
   */
  async function openWorkout(): Promise<{
    exerciseId: string;
    setIds: string[];
    finish: WorkoutOperation;
  }> {
    const strength = plannedForDay(plan, 0)[0];
    if (!strength || strength.modality !== "strength") {
      throw new Error("fixture day 0 does not open with a strength exercise");
    }

    const start = buildStartSession({
      plan,
      dayOffset: 0,
      startedAt: "2026-08-25T17:00:00Z",
    });
    await apply(start);

    const log = start.payload.exerciseLogs.find(
      (candidate) => candidate.plannedExerciseId === strength.id,
    );
    if (!log) throw new Error("fixture produced no log for the strength exercise");

    for (const [index, set] of log.setLogs.entries()) {
      await apply({
        operationId: uuidv7(),
        kind: "complete_set",
        entityId: set.id,
        payload: {
          completedAt: new Date(
            Date.parse("2026-08-25T17:00:00Z") + (index + 1) * 60_000,
          ).toISOString(),
          loadKg: 120,
          reps: 5,
        },
      });
    }

    return {
      exerciseId: strength.exerciseId,
      setIds: log.setLogs.map((set) => set.id),
      finish: {
        operationId: uuidv7(),
        kind: "finish_session",
        entityId: start.entityId,
        payload: { completedAt: "2026-08-25T18:00:00Z" },
      },
    };
  }

  async function heavierImportOf(exerciseId: string): Promise<string> {
    const [row] = await db
      .select({ name: exercises.name })
      .from(exercises)
      .where(eq(exercises.id, exerciseId));
    if (!row) throw new Error("the planned exercise is missing");

    return upload(userId, [`2026-07-01 07:00:00,Heavy,1h,${row.name},1,150,5,,,,,`]);
  }

  beforeEach(async () => {
    plan = await seedPlan({ userId, catalog });
  });

  for (const first of ["finish", "discard"] as const) {
    it(`keeps the finish's record when the ${first} goes first`, async () => {
      const workout = await openWorkout();
      const runId = await heavierImportOf(workout.exerciseId);
      expect(
        (await recordsOf(userId, workout.exerciseId)).get("highest_load")?.value,
      ).toBe("150.00");

      const finish = () => applyWorkoutOperation({ userId, operation: workout.finish });
      const discard = () => deleteWorkoutImport(userId, runId);

      const [finished, discarded] = await holdingOwnerRecords(
        userId,
        async (waitForQueued) => {
          if (first === "finish") {
            const f = finish();
            await waitForQueued(1);
            const d = discard();
            await waitForQueued(2);
            return [f, d] as const;
          }
          const d = discard();
          await waitForQueued(1);
          const f = finish();
          await waitForQueued(2);
          return [f, d] as const;
        },
      ).then((pending) => Promise.all(pending));

      expect(finished.status).toBe("applied");
      expect(discarded).toEqual({ ok: true });

      // Either way round the 150 kg import is gone and the finish's 120 kg set
      // holds the title: written by the finish after the discard, or rebuilt by
      // the discard from the finish it waited for.
      const record = (await recordsOf(userId, workout.exerciseId)).get("highest_load");
      expect(record?.value).toBe("120.00");
      expect(workout.setIds).toContain(record?.setLogId);
    });
  }
});
