import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  exerciseLogs,
  exerciseNameMappings,
  exercises,
  importRuns,
  personalRecords,
  setLogs,
  users,
  workoutSessions,
} from "@/server/db/schema";
import { createCustomExercise } from "@/server/repositories/exercises";
import {
  deleteWorkoutImport,
  readWorkoutImport,
  resolveAssistedWeight,
  resolveMapping,
  startWorkoutImport,
} from "@/server/services/workout-import";
import { resetCatalog, seedCatalog } from "../fixtures/exercise-catalog";
import { resetWorkouts } from "../fixtures/workout-plan";

/**
 * A Strong export's weight for an assisted exercise, against a real database.
 *
 * Strong's sign convention for assisted exercises is not known, so a name that
 * resolves to an assisted exercise and carries a weight is asked about once per
 * run: the number is the help, or the weight is left out. It is never written
 * as a load, which is what polluted records, estimates and volume before.
 */

const CHICAGO = "America/Chicago";

const ASSISTED_NAME = "Band Assisted Pull Up";
const PLAIN_NAME = "Plain Bench";
const UNKNOWN_NAME = "Mystery Machine Pull";

const HEADER =
  "Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,Workout Notes,RPE";

type Row = { name: string; order: string; weight: string; reps: number };

/** One workout of the given rows, as a Strong export spells it. */
function workout(date: string, title: string, rows: readonly Row[]): string[] {
  return rows.map(
    (row) =>
      `${date} 07:00:00,${title},30m,${row.name},${row.order},${row.weight},${String(row.reps)},,,,,`,
  );
}

function file(...workouts: string[][]): string {
  return [HEADER, ...workouts.flat(), ""].join("\n");
}

const assistedSets = (name = ASSISTED_NAME): Row[] => [
  { name, order: "1", weight: "20", reps: 8 },
  { name, order: "2", weight: "-15", reps: 6 },
  { name, order: "3", weight: "0", reps: 5 },
];

let userId: string;
let assistedId: string;
let plainId: string;

async function customExercise(
  owner: string,
  name: string,
  assisted: boolean,
): Promise<string> {
  const created = await createCustomExercise({
    name,
    modality: "strength",
    muscleSlugs: ["chest"],
    equipmentSlugs: ["barbell"],
    createdBy: owner,
  });
  if (!created.ok) throw new Error(`the ${name} fixture was refused`);

  if (assisted) {
    await db
      .update(exercises)
      .set({ assisted: true })
      .where(eq(exercises.id, created.id));
  }

  return created.id;
}

beforeEach(async () => {
  await resetWorkouts();
  await db.delete(users);
  await resetCatalog();
  await seedCatalog();

  userId = uuidv7();
  await db
    .insert(users)
    .values({ id: userId, username: "workout-import-assisted", displayName: "Lifter" });

  // Both are matched by their exact name, the way the ladder auto-maps.
  assistedId = await customExercise(userId, ASSISTED_NAME, true);
  plainId = await customExercise(userId, PLAIN_NAME, false);
});

afterAll(async () => {
  await resetWorkouts();
  await db.delete(users);
  await resetCatalog();
  await pool.end();
});

async function importText(text: string, unit: "kg" | "lb" = "kg"): Promise<string> {
  const outcome = await startWorkoutImport(userId, {
    fileName: "strong.csv",
    text,
    unit,
    timeZone: CHICAGO,
  });
  if (!outcome.ok) throw new Error(`the import was refused: ${outcome.reason}`);
  return outcome.runId;
}

/** Every written set of a run, in workout, exercise and set order. */
async function writtenSets(runId: string) {
  return db
    .select({
      title: workoutSessions.dayNameSnapshot,
      exerciseId: exerciseLogs.exerciseId,
      setNumber: setLogs.setNumber,
      loadKg: setLogs.loadKg,
      assistedLoadKg: setLogs.assistedLoadKg,
      reps: setLogs.reps,
      entryUnit: setLogs.entryUnit,
    })
    .from(setLogs)
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .where(eq(workoutSessions.importRunId, runId))
    .orderBy(
      asc(workoutSessions.startedAt),
      asc(exerciseLogs.position),
      asc(setLogs.setNumber),
    );
}

async function mustRead(runId: string) {
  const run = await readWorkoutImport(userId, runId);
  if (run === null) throw new Error("the run is missing");
  return run;
}

async function answer(runId: string, name: string, choice: "help" | "omit") {
  return resolveAssistedWeight(userId, runId, { sourceName: name, answer: choice });
}

describe("an assisted exercise matched by name", () => {
  it("holds the workout and asks, writing nothing, while a weight is unanswered", async () => {
    const runId = await importText(
      file(workout("2026-08-03", "Pull Day", assistedSets())),
    );

    const run = await mustRead(runId);

    expect(run.pendingNames).toEqual([]);
    expect(run.pendingAssisted).toEqual([
      {
        sourceName: ASSISTED_NAME,
        slug: "band-assisted-pull-up",
        exerciseName: ASSISTED_NAME,
        // The zero set carries no weight to read.
        rows: 2,
        sampleWeight: { kg: 20, unit: "kg" },
      },
    ]);
    expect(run.counts).toEqual({
      rowsSeen: 3,
      imported: 0,
      pending: 3,
      skipped: 0,
      failed: 0,
    });
    expect(run.sessions).toEqual([]);
    expect(await writtenSets(runId)).toEqual([]);
  });

  it("writes a positive and a negative number as help when it is read as help", async () => {
    const runId = await importText(
      file(workout("2026-08-03", "Pull Day", assistedSets())),
    );

    const outcome = await answer(runId, ASSISTED_NAME, "help");

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    expect(outcome.run.pendingAssisted).toEqual([]);
    expect(outcome.run.counts).toEqual({
      rowsSeen: 3,
      imported: 3,
      pending: 0,
      skipped: 0,
      failed: 0,
    });

    expect(await writtenSets(runId)).toEqual([
      expect.objectContaining({
        setNumber: 1,
        loadKg: null,
        assistedLoadKg: "20.00",
        reps: 8,
        entryUnit: "kg",
      }),
      // The sign is not the help's size: -15 is 15 of help.
      expect.objectContaining({
        setNumber: 2,
        loadKg: null,
        assistedLoadKg: "15.00",
        reps: 6,
      }),
      // Zero is no weight at all, so it is neither a load nor help.
      expect.objectContaining({
        setNumber: 3,
        loadKg: null,
        assistedLoadKg: null,
        reps: 5,
      }),
    ]);
  });

  it("converts the number from the unit it was read in before saving it as help", async () => {
    const runId = await importText(
      file(
        workout("2026-08-03", "Pull Day", [
          { name: ASSISTED_NAME, order: "1", weight: "45", reps: 8 },
        ]),
      ),
      "lb",
    );

    await answer(runId, ASSISTED_NAME, "help");

    expect(await writtenSets(runId)).toEqual([
      expect.objectContaining({
        loadKg: null,
        assistedLoadKg: "20.41",
        entryUnit: "lb",
      }),
    ]);
  });

  it("asks with the weight in the unit the file stated, not the unit the upload chose", async () => {
    const runId = await importText(
      [
        "Date,Workout Name,Exercise Name,Set Order,Weight,Weight Unit,Reps",
        `2026-08-03 07:00:00,Pull Day,${ASSISTED_NAME},1,45,lb,8`,
        "",
      ].join("\n"),
      "kg",
    );

    const run = await mustRead(runId);
    expect(run.pendingAssisted[0]?.sampleWeight).toEqual({ kg: 20.41, unit: "lb" });

    await answer(runId, ASSISTED_NAME, "help");

    expect(await writtenSets(runId)).toEqual([
      expect.objectContaining({ assistedLoadKg: "20.41", entryUnit: "lb" }),
    ]);
  });

  it("leaves the weight out, keeping the reps, when it is read as no weight", async () => {
    const runId = await importText(
      file(workout("2026-08-03", "Pull Day", assistedSets())),
    );

    const outcome = await answer(runId, ASSISTED_NAME, "omit");
    expect(outcome.ok).toBe(true);

    expect(await writtenSets(runId)).toEqual([
      expect.objectContaining({ loadKg: null, assistedLoadKg: null, reps: 8 }),
      expect.objectContaining({ loadKg: null, assistedLoadKg: null, reps: 6 }),
      expect.objectContaining({ loadKg: null, assistedLoadKg: null, reps: 5 }),
    ]);
  });

  it("sets a least-assistance record and no load record when read as help", async () => {
    const runId = await importText(
      file(workout("2026-08-03", "Pull Day", assistedSets())),
    );
    await answer(runId, ASSISTED_NAME, "help");

    const records = await db
      .select({
        category: personalRecords.category,
        value: personalRecords.value,
      })
      .from(personalRecords)
      .where(eq(personalRecords.userId, userId));

    expect(records.map((record) => record.category)).toEqual(["least_assistance"]);
    // The least help of the sets that had any: the negative one is 15.
    expect(Number(records[0]?.value)).toBe(15);
  });

  it("does not ask when every set of the name has zero or no weight", async () => {
    const runId = await importText(
      file(
        workout("2026-08-03", "Pull Day", [
          { name: ASSISTED_NAME, order: "1", weight: "0", reps: 8 },
          { name: ASSISTED_NAME, order: "2", weight: "", reps: 6 },
        ]),
      ),
    );

    const run = await mustRead(runId);

    expect(run.pendingAssisted).toEqual([]);
    expect(run.counts.imported).toBe(2);
    expect(await writtenSets(runId)).toEqual([
      expect.objectContaining({ loadKg: null, assistedLoadKg: null, reps: 8 }),
      expect.objectContaining({ loadKg: null, assistedLoadKg: null, reps: 6 }),
    ]);
  });

  it("never writes a load to an assisted exercise, even for a weight that rounds to zero", async () => {
    const runId = await importText(
      file(
        workout("2026-08-03", "Pull Day", [
          { name: ASSISTED_NAME, order: "1", weight: "0.004", reps: 8 },
          { name: ASSISTED_NAME, order: "2", weight: "-0.004", reps: 6 },
        ]),
      ),
    );

    const run = await mustRead(runId);

    expect(run.pendingAssisted).toEqual([]);
    expect(run.counts.imported).toBe(2);
    expect(await writtenSets(runId)).toEqual([
      expect.objectContaining({ loadKg: null, assistedLoadKg: null, reps: 8 }),
      expect.objectContaining({ loadKg: null, assistedLoadKg: null, reps: 6 }),
    ]);
  });

  it("imports a name that is not assisted exactly as before, load included", async () => {
    const runId = await importText(
      file(
        workout("2026-08-03", "Push Day", [
          { name: PLAIN_NAME, order: "1", weight: "60", reps: 8 },
        ]),
      ),
    );

    const run = await mustRead(runId);

    expect(run.pendingAssisted).toEqual([]);
    expect(run.counts.imported).toBe(1);
    expect(await writtenSets(runId)).toEqual([
      expect.objectContaining({
        exerciseId: plainId,
        loadKg: "60.00",
        assistedLoadKg: null,
      }),
    ]);
  });

  it("asks only about the assisted name of a workout that also holds a plain one", async () => {
    const runId = await importText(
      file(
        workout("2026-08-03", "Mixed Day", [
          { name: PLAIN_NAME, order: "1", weight: "60", reps: 8 },
          { name: ASSISTED_NAME, order: "1", weight: "25", reps: 8 },
        ]),
      ),
    );

    const run = await mustRead(runId);
    expect(run.pendingAssisted.map((question) => question.sourceName)).toEqual([
      ASSISTED_NAME,
    ]);
    // A workout is written whole, so the plain set waits with it.
    expect(run.counts.imported).toBe(0);

    await answer(runId, ASSISTED_NAME, "help");

    expect(await writtenSets(runId)).toEqual([
      expect.objectContaining({
        exerciseId: plainId,
        loadKg: "60.00",
        assistedLoadKg: null,
      }),
      expect.objectContaining({
        exerciseId: assistedId,
        loadKg: null,
        assistedLoadKg: "25.00",
      }),
    ]);
  });
});

describe("how the name reached the assisted exercise", () => {
  it("asks for a name the person mapped by hand", async () => {
    const runId = await importText(
      file(
        workout("2026-08-03", "Pull Day", [
          { name: UNKNOWN_NAME, order: "1", weight: "30", reps: 8 },
        ]),
      ),
    );

    // The name itself comes first: nothing can be asked about its weight yet.
    const before = await mustRead(runId);
    expect(before.pendingNames.map((name) => name.sourceName)).toEqual([UNKNOWN_NAME]);
    expect(before.pendingAssisted).toEqual([]);

    const mapped = await resolveMapping(userId, runId, {
      sourceName: UNKNOWN_NAME,
      exerciseId: assistedId,
    });
    expect(mapped.ok).toBe(true);
    if (!mapped.ok) return;

    // Matched, so it is no longer a name to match, and the weight is the question.
    expect(mapped.run.pendingNames).toEqual([]);
    expect(mapped.run.pendingAssisted.map((question) => question.sourceName)).toEqual([
      UNKNOWN_NAME,
    ]);
    expect(mapped.run.sessions).toEqual([]);
    expect(await writtenSets(runId)).toEqual([]);

    await answer(runId, UNKNOWN_NAME, "help");

    expect(await writtenSets(runId)).toEqual([
      expect.objectContaining({ loadKg: null, assistedLoadKg: "30.00" }),
    ]);
  });

  it("asks for a name an earlier answer remembered, and again in the next run", async () => {
    await db
      .insert(exerciseNameMappings)
      .values({ userId, sourceName: "mystery-machine-pull", exerciseId: assistedId });

    const first = await importText(
      file(
        workout("2026-08-03", "Pull Day", [
          { name: UNKNOWN_NAME, order: "1", weight: "30", reps: 8 },
        ]),
      ),
    );

    const run = await mustRead(first);
    expect(run.pendingNames).toEqual([]);
    expect(run.pendingAssisted.map((question) => question.sourceName)).toEqual([
      UNKNOWN_NAME,
    ]);

    await answer(first, UNKNOWN_NAME, "omit");
    expect(await writtenSets(first)).toHaveLength(1);

    // The answer belongs to the first run: another file asks again.
    const second = await importText(
      file(
        workout("2026-08-10", "Pull Day", [
          { name: UNKNOWN_NAME, order: "1", weight: "35", reps: 8 },
        ]),
      ),
    );

    expect((await mustRead(second)).pendingAssisted).toHaveLength(1);
    expect(await writtenSets(second)).toEqual([]);
  });
});

describe("a workout is written whole", () => {
  const twoNames = () =>
    file(
      workout("2026-08-03", "Pull Day", [
        { name: ASSISTED_NAME, order: "1", weight: "20", reps: 8 },
        { name: UNKNOWN_NAME, order: "1", weight: "30", reps: 8 },
      ]),
    );

  it("keeps waiting for the name after the weight has been answered", async () => {
    const runId = await importText(twoNames());

    const outcome = await answer(runId, ASSISTED_NAME, "help");
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    // Answered, so it is not asked again; the other name still holds the workout.
    expect(outcome.run.pendingAssisted).toEqual([]);
    expect(outcome.run.pendingNames.map((name) => name.sourceName)).toEqual([
      UNKNOWN_NAME,
    ]);
    expect(outcome.run.counts.imported).toBe(0);
    expect(await writtenSets(runId)).toEqual([]);

    const mapped = await resolveMapping(userId, runId, {
      sourceName: UNKNOWN_NAME,
      exerciseId: plainId,
    });
    expect(mapped.ok).toBe(true);

    expect(await writtenSets(runId)).toEqual([
      expect.objectContaining({ exerciseId: assistedId, assistedLoadKg: "20.00" }),
      expect.objectContaining({ exerciseId: plainId, loadKg: "30.00" }),
    ]);
  });

  it("keeps waiting for the weight after the name has been answered", async () => {
    const runId = await importText(twoNames());

    const mapped = await resolveMapping(userId, runId, {
      sourceName: UNKNOWN_NAME,
      exerciseId: plainId,
    });
    expect(mapped.ok).toBe(true);
    if (!mapped.ok) return;

    expect(mapped.run.pendingNames).toEqual([]);
    expect(mapped.run.pendingAssisted).toHaveLength(1);
    expect(mapped.run.counts.imported).toBe(0);
    expect(await writtenSets(runId)).toEqual([]);

    await answer(runId, ASSISTED_NAME, "omit");
    expect(await writtenSets(runId)).toHaveLength(2);
  });
});

describe("a name that only matches after the upload", () => {
  it("is still asked, so its waiting rows can be written", async () => {
    const runId = await importText(
      file(
        workout("2026-08-04", "Pull Day", [
          { name: UNKNOWN_NAME, order: "1", weight: "30", reps: 8 },
        ]),
      ),
    );

    // An exercise created for the name now matches it by itself, but nothing
    // was answered, so nothing was written.
    const created = await customExercise(userId, UNKNOWN_NAME, false);
    const waiting = await mustRead(runId);
    expect(waiting.pendingNames.map((name) => name.sourceName)).toEqual([UNKNOWN_NAME]);
    expect(waiting.counts.pending).toBe(1);
    expect(await writtenSets(runId)).toEqual([]);

    const mapped = await resolveMapping(userId, runId, {
      sourceName: UNKNOWN_NAME,
      exerciseId: created,
    });
    expect(mapped.ok).toBe(true);
    expect(await writtenSets(runId)).toEqual([
      expect.objectContaining({ exerciseId: created, loadKg: "30.00" }),
    ]);
  });
});

describe("answering the weight", () => {
  it("writes each workout once when the same answer arrives twice", async () => {
    const runId = await importText(
      file(workout("2026-08-03", "Pull Day", assistedSets())),
    );

    expect((await answer(runId, ASSISTED_NAME, "help")).ok).toBe(true);
    const repeat = await answer(runId, ASSISTED_NAME, "help");

    expect(repeat.ok).toBe(true);
    expect(await writtenSets(runId)).toHaveLength(3);
    expect(await db.select().from(workoutSessions)).toHaveLength(1);
  });

  it("writes each workout once when the same answer arrives at once", async () => {
    const runId = await importText(
      file(workout("2026-08-03", "Pull Day", assistedSets())),
    );

    const outcomes = await Promise.all([
      answer(runId, ASSISTED_NAME, "help"),
      answer(runId, ASSISTED_NAME, "help"),
    ]);

    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, true]);
    expect(await writtenSets(runId)).toHaveLength(3);
    expect(await db.select().from(workoutSessions)).toHaveLength(1);
  });

  it("refuses a different answer to a name that is already answered", async () => {
    const runId = await importText(
      file(workout("2026-08-03", "Pull Day", assistedSets())),
    );
    await answer(runId, ASSISTED_NAME, "help");

    const outcome = await answer(runId, ASSISTED_NAME, "omit");

    expect(outcome).toEqual({ ok: false, reason: "answered_differently" });
    expect(await writtenSets(runId)).toEqual([
      expect.objectContaining({ assistedLoadKg: "20.00" }),
      expect.objectContaining({ assistedLoadKg: "15.00" }),
      expect.objectContaining({ assistedLoadKg: null }),
    ]);
  });

  it("refuses a name that is not waiting on a weight", async () => {
    const runId = await importText(
      file(
        workout("2026-08-03", "Push Day", [
          { name: PLAIN_NAME, order: "1", weight: "60", reps: 8 },
        ]),
      ),
    );

    expect(await answer(runId, PLAIN_NAME, "help")).toEqual({
      ok: false,
      reason: "unknown_name",
    });
    expect(await answer(runId, "Never In The File", "help")).toEqual({
      ok: false,
      reason: "unknown_name",
    });
    // Nothing was stored for it: the plain set kept its load.
    expect(await writtenSets(runId)).toEqual([
      expect.objectContaining({ loadKg: "60.00", assistedLoadKg: null }),
    ]);
  });

  it("refuses a name with nothing but zero weights, which was never asked", async () => {
    const runId = await importText(
      file(
        workout("2026-08-03", "Pull Day", [
          { name: ASSISTED_NAME, order: "1", weight: "0", reps: 8 },
        ]),
      ),
    );

    expect(await answer(runId, ASSISTED_NAME, "help")).toEqual({
      ok: false,
      reason: "unknown_name",
    });
  });

  it("is not found for another person's run, and stores nothing there", async () => {
    const runId = await importText(
      file(workout("2026-08-03", "Pull Day", assistedSets())),
    );

    const otherId = uuidv7();
    await db
      .insert(users)
      .values({ id: otherId, username: "workout-import-other", displayName: "Other" });

    expect(
      await resolveAssistedWeight(otherId, runId, {
        sourceName: ASSISTED_NAME,
        answer: "help",
      }),
    ).toEqual({ ok: false, reason: "not_found" });

    expect((await mustRead(runId)).pendingAssisted).toHaveLength(1);
    expect(await writtenSets(runId)).toEqual([]);
  });

  it("is not found for a run that is not a run id", async () => {
    expect(
      await resolveAssistedWeight(userId, "not-a-uuid", {
        sourceName: ASSISTED_NAME,
        answer: "help",
      }),
    ).toEqual({ ok: false, reason: "not_found" });
  });

  it("keeps the answer on the run, so a discard takes it away with the sessions", async () => {
    const runId = await importText(
      file(workout("2026-08-03", "Pull Day", assistedSets())),
    );
    await answer(runId, ASSISTED_NAME, "help");

    const [stored] = await db.select().from(importRuns).where(eq(importRuns.id, runId));
    expect(stored?.report).toEqual(
      expect.objectContaining({ assistedWeight: { "band-assisted-pull-up": "help" } }),
    );

    expect(await deleteWorkoutImport(userId, runId)).toEqual({ ok: true });
    expect(await db.select().from(workoutSessions)).toEqual([]);
    expect(await db.select().from(importRuns)).toEqual([]);
    expect(await db.select().from(personalRecords)).toEqual([]);
  });

  it("writes a discarded file's weights again only when the file is sent again", async () => {
    const text = file(workout("2026-08-03", "Pull Day", assistedSets()));
    const first = await importText(text);
    await answer(first, ASSISTED_NAME, "help");
    await deleteWorkoutImport(userId, first);

    const second = await importText(text);

    expect((await mustRead(second)).pendingAssisted).toHaveLength(1);
    expect(await writtenSets(second)).toEqual([]);
  });
});
