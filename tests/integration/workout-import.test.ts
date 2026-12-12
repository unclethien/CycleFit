import { readFileSync } from "node:fs";

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  estimated1rms,
  exerciseAliases,
  exerciseLogs,
  exerciseNameMappings,
  exercises,
  importRuns,
  personalRecords,
  setLogs,
  users,
  workoutImportRecords,
  workoutSessions,
} from "@/server/db/schema";
import { countsBalance } from "@/lib/imports/contract";
import { createCustomExercise } from "@/server/repositories/exercises";
import {
  deleteWorkoutImport,
  readWorkoutImport,
  resolveMapping,
  startWorkoutImport,
} from "@/server/services/workout-import";
import {
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import { listRecentSessions } from "../fixtures/recent-sessions";
import { resetWorkouts } from "../fixtures/workout-plan";

/**
 * A Strong export becoming this user's history, against a real database.
 *
 * The promise under test is that no row disappears: every data row of the file
 * ends up as a set, a row waiting for a name, a repeat of an earlier upload, or
 * a row with a sentence about why it is none of those. The counts on
 * `import_runs` are counts of stored `workout_import_records`, so asserting the
 * identity here asserts it about rows rather than about a tally the code kept.
 *
 * The fixture catalog's names are nothing like a Strong export's, so two rows
 * are added on top of it: an exercise whose NAME is exactly what the file says,
 * and an ALIAS on a catalog row matching another. That exercises both rungs the
 * ladder is allowed to answer for the person with, and leaves exactly one name
 * — "Cable Woodchopper Pro" — that nothing in the library resembles.
 */

const COMMA = readFileSync("tests/fixtures/strong-comma.csv", "utf8");
const SEMICOLON = readFileSync("tests/fixtures/strong-semicolon.csv", "utf8");

const CHICAGO = "America/Chicago";

/** The name the file spells exactly, and the one it reaches through an alias. */
const EXACT_NAME = "Bench Variation 00";
const ALIASED_NAME = "Air Squat Variation 18";
const UNKNOWN_NAME = "Cable Woodchopper Pro";

let catalog: SeededCatalog;
let userId: string;
let exactId: string;
let aliasedId: string;

beforeEach(async () => {
  await resetWorkouts();
  // Users first: import runs, records and remembered names all cascade from
  // the user, and the catalog cannot be deleted while a mapping points into it.
  await db.delete(users);
  await resetCatalog();
  catalog = await seedCatalog();

  userId = uuidv7();
  await db
    .insert(users)
    .values({ id: userId, username: "workout-import-1", displayName: "Lifter" });

  const created = await createCustomExercise({
    name: EXACT_NAME,
    modality: "strength",
    muscleSlugs: ["chest"],
    equipmentSlugs: ["barbell"],
    createdBy: userId,
  });
  if (!created.ok) throw new Error("the exact-name fixture exercise was refused");
  exactId = created.id;

  aliasedId = catalog.idByIndex[0] as string;
  await db.insert(exerciseAliases).values({
    id: uuidv7(),
    exerciseId: aliasedId,
    alias: ALIASED_NAME,
    normalizedAlias: "air-squat-variation-18",
    source: "fixture",
  });
});

afterAll(async () => {
  await resetWorkouts();
  await db.delete(users);
  await resetCatalog();
  await pool.end();
});

async function importComma(text = COMMA): Promise<string> {
  const outcome = await startWorkoutImport(userId, {
    fileName: "strong.csv",
    text,
    unit: "lb",
    timeZone: CHICAGO,
  });

  if (!outcome.ok) throw new Error(`the import was refused: ${outcome.reason}`);
  return outcome.runId;
}

/** Every stored record of a run, by row number. */
async function recordsOf(runId: string) {
  return db
    .select({
      rowNumber: workoutImportRecords.rowNumber,
      status: workoutImportRecords.status,
      exerciseNameRaw: workoutImportRecords.exerciseNameRaw,
      exerciseId: workoutImportRecords.exerciseId,
      sessionId: workoutImportRecords.sessionId,
      setLogId: workoutImportRecords.setLogId,
      error: workoutImportRecords.error,
    })
    .from(workoutImportRecords)
    .where(eq(workoutImportRecords.importRunId, runId))
    .orderBy(asc(workoutImportRecords.rowNumber));
}

async function runRow(runId: string) {
  const [row] = await db.select().from(importRuns).where(eq(importRuns.id, runId));
  if (row === undefined) throw new Error("the run row is missing");
  return row;
}

/**
 * A file that differs from the fixture in one note, so its hash differs.
 *
 * The substitution carries no delimiter of either shape: adding one would
 * shift the columns of that row and turn the case from "the same workouts
 * arriving twice" into "a malformed row".
 */
function variantOf(text: string): string {
  return text.replace("Short session", "Short session again");
}

describe("the counts identity", () => {
  it("accounts for every data row of the comma export", async () => {
    const runId = await importComma();
    const run = await readWorkoutImport(userId, runId);

    expect(run?.counts).toEqual({
      rowsSeen: 13,
      imported: 5,
      pending: 5,
      skipped: 0,
      failed: 3,
    });
    expect(countsBalance(run!.counts)).toBe(true);
  });

  it("accounts for every data row of the semicolon export", async () => {
    const outcome = await startWorkoutImport(userId, {
      fileName: "strong-de.csv",
      text: SEMICOLON,
      unit: "lb",
      timeZone: CHICAGO,
    });
    if (!outcome.ok) throw new Error(outcome.reason);

    const run = await readWorkoutImport(userId, outcome.runId);

    expect(run?.counts).toEqual({
      rowsSeen: 13,
      imported: 5,
      pending: 5,
      skipped: 0,
      failed: 3,
    });
  });

  it("stores one record per data row and nothing else", async () => {
    const runId = await importComma();
    const records = await recordsOf(runId);

    expect(records.map((record) => record.rowNumber)).toEqual([
      2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14,
    ]);
  });

  it("leaves no set of the file in neither set_logs nor the records", async () => {
    const runId = await importComma();
    const records = await recordsOf(runId);

    const imported = records.filter((record) => record.status === "imported");
    const sets = await db
      .select({ id: setLogs.id })
      .from(setLogs)
      .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
      .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
      .where(eq(workoutSessions.importRunId, runId));

    // Every set that was written is a record, and every record that says
    // "imported" names the set it became.
    expect(sets).toHaveLength(imported.length);
    expect(imported.every((record) => record.setLogId !== null)).toBe(true);
    expect(new Set(imported.map((record) => record.setLogId)).size).toBe(sets.length);
  });

  it("mirrors the record counts onto the run row", async () => {
    const runId = await importComma();
    const row = await runRow(runId);

    expect(row.status).toBe("completed");
    expect(row.rowsSeen).toBe(13);
    expect(row.rowsCreated).toBe(5);
    expect(row.rowsSkipped).toBe(0);
    expect(row.rowsFailed).toBe(3);
    expect(row.completedAt).not.toBeNull();
  });
});

describe("what a row became", () => {
  it("imports the workouts whose every name the ladder could answer", async () => {
    const runId = await importComma();
    const run = await readWorkoutImport(userId, runId);

    expect(run?.sessions.map((session) => [session.title, session.setCount])).toEqual([
      ["Leg Day", 3],
      ["Conditioning", 2],
    ]);
  });

  it("holds back a whole workout for one name it could not answer", async () => {
    // Push Day's bench sets are answerable and its woodchopper sets are not.
    // Writing half of it would put a workout in the history that says the
    // person did three sets when they did five.
    const runId = await importComma();
    const records = await recordsOf(runId);

    const pending = records.filter((record) => record.status === "pending_mapping");
    expect(pending.map((record) => record.rowNumber)).toEqual([2, 3, 4, 6, 7]);
    expect(pending.every((record) => record.sessionId === null)).toBe(true);
  });

  it("matches a name the catalog spells exactly", async () => {
    const runId = await importComma();
    const records = await recordsOf(runId);

    const bench = records.find((record) => record.rowNumber === 12);
    expect(bench?.exerciseNameRaw).toBe(EXACT_NAME);
    expect(bench?.exerciseId).toBe(exactId);
  });

  it("matches a name the catalog answers to through an alias", async () => {
    const runId = await importComma();
    const records = await recordsOf(runId);

    const squat = records.find((record) => record.rowNumber === 8);
    expect(squat?.exerciseNameRaw).toBe(ALIASED_NAME);
    expect(squat?.exerciseId).toBe(aliasedId);
  });

  it("reports the rows that produced no set, with the row number", async () => {
    const runId = await importComma();
    const run = await readWorkoutImport(userId, runId);

    expect(run?.problems.map((problem) => problem.row)).toEqual([5, 11, 14]);
    expect(run?.problems.every((problem) => problem.error !== "")).toBe(true);
  });

  it("keeps the row verbatim on the record, so a report can be read", async () => {
    const runId = await importComma();

    const [record] = await db
      .select({ rawData: workoutImportRecords.rawData })
      .from(workoutImportRecords)
      .where(
        and(
          eq(workoutImportRecords.importRunId, runId),
          eq(workoutImportRecords.rowNumber, 11),
        ),
      );

    expect(record?.rawData).toMatchObject({ cells: { Weight: "heavy" } });
  });

  it("names the one exercise nothing in the library resembles", async () => {
    const runId = await importComma();
    const run = await readWorkoutImport(userId, runId);

    // One question, not two: the bench sets of the same workout are also
    // waiting, but their own name is answered and asking about it again would
    // be asking the person to repeat themselves.
    expect(run?.pendingNames).toHaveLength(1);
    expect(run?.pendingNames[0]?.sourceName).toBe(UNKNOWN_NAME);
    expect(run?.pendingNames[0]?.slug).toBe("cable-woodchopper-pro");
    expect(run?.pendingNames[0]?.rows).toBe(2);
  });

  it("suggests something for a name it could not answer for", async () => {
    const runId = await importComma();
    const run = await readWorkoutImport(userId, runId);

    const matches = run?.pendingNames[0]?.matches ?? [];
    // Suggestions, never applied: only the exact and alias rungs may answer
    // for the person, and neither reached this name.
    expect(matches.every((match) => match.name !== "")).toBe(true);
    expect(matches.every((match) => !["exact", "alias"].includes(match.rung))).toBe(
      true,
    );
  });
});

describe("an imported workout", () => {
  it("is an ordinary session with no cycle and no planned day", async () => {
    const runId = await importComma();

    const sessions = await db
      .select()
      .from(workoutSessions)
      .where(eq(workoutSessions.importRunId, runId))
      .orderBy(asc(workoutSessions.startedAt));

    expect(sessions).toHaveLength(2);
    for (const session of sessions) {
      expect(session.userId).toBe(userId);
      expect(session.cycleId).toBeNull();
      expect(session.workoutDayId).toBeNull();
      expect(session.status).toBe("completed");
      expect(session.timezone).toBe(CHICAGO);
      expect(session.completedAt).not.toBeNull();
    }
  });

  it("carries the file's workout name as the performed label", async () => {
    // The insert trigger nulls the snapshot for a session with no planned day,
    // so this is the corrective update landing.
    const runId = await importComma();

    const [legs] = await db
      .select({
        dayName: workoutSessions.dayNameSnapshot,
        captured: workoutSessions.dayNameSnapshotCaptured,
        notes: workoutSessions.notes,
      })
      .from(workoutSessions)
      .where(eq(workoutSessions.importRunId, runId))
      .orderBy(asc(workoutSessions.startedAt));

    expect(legs?.dayName).toBe("Leg Day");
    expect(legs?.captured).toBe(true);
    expect(legs?.notes).toBe("Legs only");
  });

  it("starts and ends at the instants the file's wall clock names", async () => {
    const runId = await importComma();

    const [legs] = await db
      .select({
        startedAt: workoutSessions.startedAt,
        completedAt: workoutSessions.completedAt,
      })
      .from(workoutSessions)
      .where(eq(workoutSessions.importRunId, runId))
      .orderBy(asc(workoutSessions.startedAt));

    // 18:03 in Chicago in August, plus the 48 minutes the file recorded.
    expect(legs?.startedAt.toISOString()).toBe("2026-08-05T23:03:00.000Z");
    expect(legs?.completedAt?.toISOString()).toBe("2026-08-05T23:51:00.000Z");
  });

  it("writes every set as completed, in the unit the upload was read in", async () => {
    const runId = await importComma();

    const sets = await db
      .select({
        setNumber: setLogs.setNumber,
        isWarmup: setLogs.isWarmup,
        completed: setLogs.completed,
        loadKg: setLogs.loadKg,
        reps: setLogs.reps,
        rpe: setLogs.rpe,
        effortScale: setLogs.effortScale,
        entryUnit: setLogs.entryUnit,
        durationSeconds: setLogs.durationSeconds,
      })
      .from(setLogs)
      .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
      .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
      .where(eq(workoutSessions.importRunId, runId))
      .orderBy(asc(setLogs.completedAt), asc(setLogs.setNumber));

    expect(sets.every((set) => set.completed)).toBe(true);
    expect(sets.every((set) => set.entryUnit === "lb")).toBe(true);

    // Leg Day: bodyweight squats, so no external load and no effort scale.
    expect(sets.slice(0, 3).map((set) => [set.loadKg, set.reps])).toEqual([
      [null, 20],
      [null, 18],
      [null, 12],
    ]);
    expect(sets.slice(0, 3).every((set) => set.effortScale === null)).toBe(true);

    // Conditioning: 155 lb for five at RPE 9, then a sixty-second hold.
    const bench = sets.find((set) => set.rpe !== null);
    expect(bench?.loadKg).toBe("70.31");
    expect(bench?.rpe).toBe("9.0");
    expect(bench?.effortScale).toBe("rpe");
    expect(sets.some((set) => set.durationSeconds === 60)).toBe(true);
  });

  it("keeps a set note on the exercise log", async () => {
    const runId = await importComma();

    const logs = await db
      .select({ notes: exerciseLogs.notes })
      .from(exerciseLogs)
      .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
      .where(eq(workoutSessions.importRunId, runId));

    const notes = logs.map((log) => log.notes ?? "").join("\n");
    expect(notes).toContain('Grip felt "narrow" today.');
    expect(notes).toContain("Held the bottom");
  });

  it("shows up in history labelled as imported", async () => {
    const runId = await importComma();
    const summaries = await listRecentSessions(userId);

    expect(summaries).toHaveLength(2);
    expect(summaries.every((summary) => summary.imported)).toBe(true);
    expect(summaries.map((summary) => summary.dayName)).toEqual([
      "Conditioning",
      "Leg Day",
    ]);
    void runId;
  });

  it("refreshes the records the imported sets set", async () => {
    const runId = await importComma();

    const estimates = await db
      .select({ exerciseId: estimated1rms.exerciseId })
      .from(estimated1rms)
      .where(eq(estimated1rms.userId, userId));
    const records = await db
      .select({ exerciseId: personalRecords.exerciseId })
      .from(personalRecords)
      .where(eq(personalRecords.userId, userId));

    // The one loaded working set in the two written workouts is the bench
    // single at 155 lb; the bodyweight squats carry no load to estimate from.
    expect(estimates.map((row) => row.exerciseId)).toEqual([exactId]);
    expect(records.some((row) => row.exerciseId === exactId)).toBe(true);
    void runId;
  });
});

describe("answering a waiting name", () => {
  it("writes the workout that was waiting and balances the counts", async () => {
    const runId = await importComma();

    const outcome = await resolveMapping(userId, runId, {
      sourceName: UNKNOWN_NAME,
      exerciseId: exactId,
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    expect(outcome.run.counts).toEqual({
      rowsSeen: 13,
      imported: 10,
      pending: 0,
      skipped: 0,
      failed: 3,
    });
    expect(outcome.run.pendingNames).toEqual([]);
    expect(outcome.run.sessions.map((session) => session.title)).toEqual([
      "Push Day",
      "Leg Day",
      "Conditioning",
    ]);
  });

  it("writes the held-back workout whole, warm-up set included", async () => {
    const runId = await importComma();
    await resolveMapping(userId, runId, {
      sourceName: UNKNOWN_NAME,
      exerciseId: exactId,
    });

    const [push] = await db
      .select({ id: workoutSessions.id })
      .from(workoutSessions)
      .where(
        and(
          eq(workoutSessions.importRunId, runId),
          eq(workoutSessions.dayNameSnapshot, "Push Day"),
        ),
      );

    const sets = await db
      .select({ isWarmup: setLogs.isWarmup, reps: setLogs.reps })
      .from(setLogs)
      .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
      .where(eq(exerciseLogs.sessionId, push?.id ?? ""))
      .orderBy(asc(exerciseLogs.position), asc(setLogs.setNumber));

    expect(sets).toHaveLength(5);
    expect(sets.map((set) => set.isWarmup)).toEqual([true, false, false, false, false]);
  });

  it("remembers the answer, so the next export never asks again", async () => {
    const runId = await importComma();
    await resolveMapping(userId, runId, {
      sourceName: UNKNOWN_NAME,
      exerciseId: exactId,
    });

    const mappings = await db
      .select()
      .from(exerciseNameMappings)
      .where(eq(exerciseNameMappings.userId, userId));

    expect(mappings).toEqual([
      expect.objectContaining({
        userId,
        sourceName: "cable-woodchopper-pro",
        exerciseId: exactId,
      }),
    ]);

    const second = await startWorkoutImport(userId, {
      fileName: "later.csv",
      text: [
        "Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Notes",
        `2026-08-10 07:00:00,Extra Day,30m,${UNKNOWN_NAME},1,30,10,`,
        "",
      ].join("\n"),
      unit: "lb",
      timeZone: CHICAGO,
    });
    if (!second.ok) throw new Error(second.reason);

    const run = await readWorkoutImport(userId, second.runId);
    expect(run?.counts).toEqual({
      rowsSeen: 1,
      imported: 1,
      pending: 0,
      skipped: 0,
      failed: 0,
    });
    expect(run?.pendingNames).toEqual([]);
  });

  it("creates the exercise when that is the answer", async () => {
    const runId = await importComma();

    const outcome = await resolveMapping(userId, runId, {
      sourceName: UNKNOWN_NAME,
      createNew: {
        name: "Cable Woodchopper Pro",
        modality: "strength",
        muscleSlugs: ["back"],
        equipmentSlugs: ["dumbbell"],
      },
    });

    expect(outcome.ok).toBe(true);

    const [created] = await db
      .select({ id: exercises.id, createdBy: exercises.createdBy })
      .from(exercises)
      .where(eq(exercises.name, "Cable Woodchopper Pro"));

    expect(created?.createdBy).toBe(userId);

    const mappings = await db
      .select({ exerciseId: exerciseNameMappings.exerciseId })
      .from(exerciseNameMappings)
      .where(eq(exerciseNameMappings.userId, userId));
    expect(mappings[0]?.exerciseId).toBe(created?.id);
  });

  it("refuses a muscle the taxonomy does not contain", async () => {
    const runId = await importComma();

    const outcome = await resolveMapping(userId, runId, {
      sourceName: UNKNOWN_NAME,
      createNew: {
        name: "Cable Woodchopper Pro",
        modality: "strength",
        muscleSlugs: ["gizzard"],
        equipmentSlugs: ["dumbbell"],
      },
    });

    expect(outcome).toEqual({ ok: false, reason: "unknown_taxonomy" });

    const created = await db
      .select({ id: exercises.id })
      .from(exercises)
      .where(eq(exercises.name, "Cable Woodchopper Pro"));
    expect(created).toEqual([]);
  });

  it("refuses an exercise that does not exist", async () => {
    const runId = await importComma();

    const outcome = await resolveMapping(userId, runId, {
      sourceName: UNKNOWN_NAME,
      exerciseId: uuidv7(),
    });

    expect(outcome).toEqual({ ok: false, reason: "unknown_exercise" });
  });

  it("refuses to answer a name on another user's run", async () => {
    const runId = await importComma();

    const otherId = uuidv7();
    await db.insert(users).values({
      id: otherId,
      username: "workout-import-2",
      displayName: "Someone else",
    });

    const outcome = await resolveMapping(otherId, runId, {
      sourceName: UNKNOWN_NAME,
      exerciseId: exactId,
    });

    expect(outcome).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("uploading the same history twice", () => {
  it("refuses the identical file", async () => {
    await importComma();

    const again = await startWorkoutImport(userId, {
      fileName: "strong.csv",
      text: COMMA,
      unit: "lb",
      timeZone: CHICAGO,
    });

    expect(again).toEqual({ ok: false, reason: "already_imported" });
  });

  it("skips the workouts an earlier run already imported", async () => {
    await importComma();

    // A different file — one changed note — carrying the same three workouts.
    const second = await startWorkoutImport(userId, {
      fileName: "strong-again.csv",
      text: variantOf(COMMA),
      unit: "lb",
      timeZone: CHICAGO,
    });
    if (!second.ok) throw new Error(second.reason);

    const run = await readWorkoutImport(userId, second.runId);

    expect(run?.counts).toEqual({
      rowsSeen: 13,
      imported: 0,
      pending: 5,
      skipped: 5,
      failed: 3,
    });
    expect(run?.sessions).toEqual([]);
  });

  it("says why a skipped row was skipped", async () => {
    await importComma();
    const second = await startWorkoutImport(userId, {
      fileName: "strong-again.csv",
      text: variantOf(COMMA),
      unit: "lb",
      timeZone: CHICAGO,
    });
    if (!second.ok) throw new Error(second.reason);

    const records = await recordsOf(second.runId);
    const skipped = records.filter((record) => record.status === "skipped_duplicate");

    expect(skipped.map((record) => record.rowNumber)).toEqual([8, 9, 10, 12, 13]);
    expect(skipped.every((record) => (record.error ?? "") !== "")).toBe(true);
  });

  it("keeps the unit each row states as its entry unit, whatever the upload chose", async () => {
    // Each row states its own unit; the upload said kilograms.
    const text = [
      "Date,Workout Name,Exercise Name,Set Order,Weight,Weight Unit,Reps",
      "2026-08-03 07:12:00,Push Day,Bench Variation 00,1,135,lb,8",
      "2026-08-03 07:12:00,Push Day,Bench Variation 00,2,60,kg,8",
      "",
    ].join("\n");
    const outcome = await startWorkoutImport(userId, {
      fileName: "strong-mixed.csv",
      text,
      unit: "kg",
      timeZone: CHICAGO,
    });
    if (!outcome.ok) throw new Error(outcome.reason);

    const sets = await db
      .select({ loadKg: setLogs.loadKg, entryUnit: setLogs.entryUnit })
      .from(setLogs)
      .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
      .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
      .where(eq(workoutSessions.importRunId, outcome.runId))
      .orderBy(asc(setLogs.setNumber));

    // The kilograms are what the file's own unit made of the number; the entry
    // unit says which unit that was, so the logger shows 135 lb back.
    expect(sets).toEqual([
      { loadKg: "61.23", entryUnit: "lb" },
      { loadKg: "60.00", entryUnit: "kg" },
    ]);
  });

  it("lets another user import the same file", async () => {
    await importComma();

    const otherId = uuidv7();
    await db.insert(users).values({
      id: otherId,
      username: "workout-import-3",
      displayName: "Someone else",
    });

    const outcome = await startWorkoutImport(otherId, {
      fileName: "strong.csv",
      text: COMMA,
      unit: "lb",
      timeZone: CHICAGO,
    });

    expect(outcome.ok).toBe(true);
  });
});

describe("refusals", () => {
  it("refuses a file no importer recognises", async () => {
    const outcome = await startWorkoutImport(userId, {
      fileName: "notes.csv",
      text: "name,slug\nBench,bench\n",
      unit: "kg",
      timeZone: CHICAGO,
    });

    expect(outcome).toEqual({ ok: false, reason: "unknown_format" });
  });

  it("refuses an export with a header and no workouts", async () => {
    const outcome = await startWorkoutImport(userId, {
      fileName: "empty.csv",
      text: "Date,Workout Name,Exercise Name,Set Order\n",
      unit: "kg",
      timeZone: CHICAGO,
    });

    expect(outcome).toEqual({ ok: false, reason: "empty" });
  });

  it("writes nothing at all for a refused upload", async () => {
    await startWorkoutImport(userId, {
      fileName: "notes.csv",
      text: "name,slug\nBench,bench\n",
      unit: "kg",
      timeZone: CHICAGO,
    });

    expect(await db.select().from(importRuns)).toEqual([]);
  });
});

describe("reading a run", () => {
  it("answers null for another user's run", async () => {
    const runId = await importComma();

    const otherId = uuidv7();
    await db.insert(users).values({
      id: otherId,
      username: "workout-import-4",
      displayName: "Someone else",
    });

    expect(await readWorkoutImport(otherId, runId)).toBeNull();
  });

  it("answers null for a run that does not exist", async () => {
    expect(await readWorkoutImport(userId, uuidv7())).toBeNull();
  });

  it("names the file the run came from", async () => {
    const runId = await importComma();
    const run = await readWorkoutImport(userId, runId);

    expect(run?.fileName).toBe("strong.csv");
  });
});

describe("discarding a run", () => {
  it("removes the run, its records and the workouts it wrote", async () => {
    const runId = await importComma();

    expect(await deleteWorkoutImport(userId, runId)).toEqual({ ok: true });

    expect(await db.select().from(importRuns)).toEqual([]);
    expect(await db.select().from(workoutImportRecords)).toEqual([]);
    expect(
      await db
        .select({ id: workoutSessions.id })
        .from(workoutSessions)
        .where(eq(workoutSessions.userId, userId)),
    ).toEqual([]);
    expect(await listRecentSessions(userId)).toEqual([]);
  });

  it("removes the run when the given counts match what it would delete", async () => {
    const runId = await importComma();

    expect(await deleteWorkoutImport(userId, runId, { workouts: 2, sets: 5 })).toEqual({
      ok: true,
    });

    expect(await db.select().from(importRuns)).toEqual([]);
  });

  it("deletes nothing when another tab's answer changed what a discard would remove", async () => {
    const runId = await importComma();
    // Read as the sheet would, before the other tab answers the waiting name.
    const stale = { workouts: 2, sets: 5 };

    const answered = await resolveMapping(userId, runId, {
      sourceName: UNKNOWN_NAME,
      exerciseId: exactId,
    });
    if (!answered.ok) throw new Error("the mapping was refused");
    expect(answered.run.sessions).toHaveLength(3);

    expect(await deleteWorkoutImport(userId, runId, stale)).toEqual({
      ok: false,
      reason: "changed",
    });

    expect(await db.select().from(importRuns)).toHaveLength(1);
    expect(await recordsOf(runId)).toHaveLength(13);
    expect(
      await db
        .select({ id: workoutSessions.id })
        .from(workoutSessions)
        .where(eq(workoutSessions.userId, userId)),
    ).toHaveLength(3);
  });

  it("deletes nothing when only the workouts, or only the sets, differ", async () => {
    const runId = await importComma();

    for (const expected of [
      { workouts: 2, sets: 6 },
      { workouts: 3, sets: 5 },
    ]) {
      expect(await deleteWorkoutImport(userId, runId, expected)).toEqual({
        ok: false,
        reason: "changed",
      });
    }

    expect(await db.select().from(importRuns)).toHaveLength(1);
  });

  it("leaves the remembered names alone", async () => {
    // The answer outlives the run: it was the person's, not the file's.
    const runId = await importComma();
    await resolveMapping(userId, runId, {
      sourceName: UNKNOWN_NAME,
      exerciseId: exactId,
    });

    await deleteWorkoutImport(userId, runId);

    expect(
      await db
        .select({ sourceName: exerciseNameMappings.sourceName })
        .from(exerciseNameMappings)
        .where(eq(exerciseNameMappings.userId, userId)),
    ).toEqual([{ sourceName: "cable-woodchopper-pro" }]);
  });

  it("refuses to discard another user's run", async () => {
    const runId = await importComma();

    const otherId = uuidv7();
    await db.insert(users).values({
      id: otherId,
      username: "workout-import-5",
      displayName: "Someone else",
    });

    expect(await deleteWorkoutImport(otherId, runId)).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(await db.select().from(importRuns)).toHaveLength(1);
  });

  it("refuses another user's run as not found whatever the expectation says", async () => {
    const runId = await importComma();

    const otherId = uuidv7();
    await db.insert(users).values({
      id: otherId,
      username: "workout-import-6",
      displayName: "Someone else again",
    });

    // A count that matches the owner's own run, and one that never could —
    // neither reaches the comparison, because the run is not this user's.
    expect(await deleteWorkoutImport(otherId, runId, { workouts: 2, sets: 5 })).toEqual(
      { ok: false, reason: "not_found" },
    );
    expect(await deleteWorkoutImport(otherId, runId, { workouts: 0, sets: 0 })).toEqual(
      { ok: false, reason: "not_found" },
    );
    expect(await db.select().from(importRuns)).toHaveLength(1);
  });
});
