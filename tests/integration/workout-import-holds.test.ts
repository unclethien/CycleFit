import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  exerciseLogs,
  exercises,
  personalRecords,
  setLogs,
  users,
  workoutImportRecords,
  workoutSessions,
} from "@/server/db/schema";
import { createCustomExercise } from "@/server/repositories/exercises";
import {
  readWorkoutImport,
  resolveAssistedWeight,
  resolveMapping,
  startWorkoutImport,
} from "@/server/services/workout-import";
import { resetCatalog, seedCatalog } from "../fixtures/exercise-catalog";
import { resetWorkouts } from "../fixtures/workout-plan";

/**
 * A Strong export's weight on a hold, read back from a real database.
 *
 * A history file has one weight column. On a hold it is the added weight, a
 * plate on the back, never a load; the reps Strong writes beside a timed set
 * are dropped, and the seconds stop at the logger's 86,400. The row the file
 * held is kept verbatim on its import record. Every other type imports exactly
 * as before.
 */

const CHICAGO = "America/Chicago";

const HOLD_NAME = "Weighted Plank Hold";
const PLAIN_NAME = "Plain Bench";
const ASSISTED_NAME = "Band Assisted Pull Up";
const UNKNOWN_NAME = "Mystery Hold";

const HEADER =
  "Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,Workout Notes,RPE";

type Row = {
  name: string;
  order: string;
  weight: string;
  reps: number;
  seconds: string;
};

/** One workout of the given rows, as a Strong export spells it. */
function workout(date: string, title: string, rows: readonly Row[]): string[] {
  return rows.map(
    (row) =>
      `${date} 07:00:00,${title},30m,${row.name},${row.order},${row.weight},${String(row.reps)},,${row.seconds},,,`,
  );
}

function file(...workouts: string[][]): string {
  return [HEADER, ...workouts.flat(), ""].join("\n");
}

/** 45 s at +10 kg, 60 s with nothing, and a forgotten timer at +10 kg. */
const holdSets = (name = HOLD_NAME): Row[] => [
  { name, order: "1", weight: "10", reps: 1, seconds: "45" },
  { name, order: "2", weight: "0", reps: 0, seconds: "60" },
  { name, order: "3", weight: "10", reps: 0, seconds: "200000" },
];

const HOLD_WRITTEN = [
  {
    modality: "isometric",
    setNumber: 1,
    loadKg: null,
    addedLoadKg: "10.00",
    assistedLoadKg: null,
    reps: null,
    durationSeconds: 45,
  },
  {
    modality: "isometric",
    setNumber: 2,
    loadKg: null,
    addedLoadKg: null,
    assistedLoadKg: null,
    reps: null,
    durationSeconds: 60,
  },
  {
    modality: "isometric",
    setNumber: 3,
    loadKg: null,
    addedLoadKg: "10.00",
    assistedLoadKg: null,
    reps: null,
    durationSeconds: 86_400,
  },
];

let userId: string;
let holdId: string;
let plainId: string;
let assistedId: string;

async function customExercise(
  owner: string,
  name: string,
  modality: "strength" | "isometric",
  assisted = false,
): Promise<string> {
  const created = await createCustomExercise({
    name,
    modality,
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
    .values({ id: userId, username: "workout-import-holds", displayName: "Lifter" });

  // Each is matched by its exact name, the way the ladder auto-maps.
  holdId = await customExercise(userId, HOLD_NAME, "isometric");
  plainId = await customExercise(userId, PLAIN_NAME, "strength");
  assistedId = await customExercise(userId, ASSISTED_NAME, "strength", true);
});

afterAll(async () => {
  await resetWorkouts();
  await db.delete(users);
  await resetCatalog();
  await pool.end();
});

async function importText(text: string): Promise<string> {
  const outcome = await startWorkoutImport(userId, {
    fileName: "strong.csv",
    text,
    unit: "kg",
    timeZone: CHICAGO,
  });
  if (!outcome.ok) throw new Error(`the import was refused: ${outcome.reason}`);
  return outcome.runId;
}

/** Every stored set of one exercise in a run, in set order, as the database holds it. */
async function storedSets(runId: string, exerciseId: string) {
  return db
    .select({
      modality: exerciseLogs.exerciseModalitySnapshot,
      setNumber: setLogs.setNumber,
      loadKg: setLogs.loadKg,
      addedLoadKg: setLogs.addedLoadKg,
      assistedLoadKg: setLogs.assistedLoadKg,
      reps: setLogs.reps,
      durationSeconds: setLogs.durationSeconds,
    })
    .from(setLogs)
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .where(
      and(
        eq(workoutSessions.importRunId, runId),
        eq(exerciseLogs.exerciseId, exerciseId),
      ),
    )
    .orderBy(asc(workoutSessions.startedAt), asc(setLogs.setNumber));
}

/** The verbatim file row each written set of a run came from, keyed by set log. */
async function rawRowsBySet(runId: string): Promise<Map<string, unknown>> {
  const rows = await db
    .select({
      setLogId: workoutImportRecords.setLogId,
      rawData: workoutImportRecords.rawData,
    })
    .from(workoutImportRecords)
    .where(eq(workoutImportRecords.importRunId, runId));
  return new Map(
    rows.flatMap((row) => (row.setLogId === null ? [] : [[row.setLogId, row.rawData]])),
  );
}

async function holdSetLogIds(runId: string): Promise<string[]> {
  const rows = await db
    .select({ id: setLogs.id })
    .from(setLogs)
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .where(
      and(eq(workoutSessions.importRunId, runId), eq(exerciseLogs.exerciseId, holdId)),
    )
    .orderBy(asc(setLogs.setNumber));
  return rows.map((row) => row.id);
}

describe("a Strong import onto a hold", () => {
  it("stores the weight as added weight, drops reps and caps the seconds", async () => {
    const runId = await importText(file(workout("2026-08-03", "Core", holdSets())));

    expect(await storedSets(runId, holdId)).toEqual(HOLD_WRITTEN);
  });

  it("keeps the file's row as it was on the import record", async () => {
    const runId = await importText(file(workout("2026-08-03", "Core", holdSets())));

    const raw = await rawRowsBySet(runId);
    const [first, , third] = await holdSetLogIds(runId);
    expect(raw.get(first!)).toMatchObject({
      set: { weightKg: 10, reps: 1, seconds: 45 },
    });
    expect(raw.get(third!)).toMatchObject({
      set: { weightKg: 10, reps: 0, seconds: 200_000 },
    });
  });

  it("retains a reps-only source row without turning its reps into a hold time", async () => {
    const runId = await importText(
      file(
        workout("2026-08-03", "Core", [
          { name: HOLD_NAME, order: "1", weight: "0", reps: 8, seconds: "" },
        ]),
      ),
    );
    expect(await storedSets(runId, holdId)).toEqual([
      { ...HOLD_WRITTEN[0], durationSeconds: null, addedLoadKg: null },
    ]);
    const [id] = await holdSetLogIds(runId);
    expect((await rawRowsBySet(runId)).get(id!)).toMatchObject({
      set: { reps: 8, seconds: null },
    });
    expect(
      await db
        .select()
        .from(personalRecords)
        .where(
          and(
            eq(personalRecords.userId, userId),
            eq(personalRecords.exerciseId, holdId),
          ),
        ),
    ).toHaveLength(0);
  });

  it("sets the longest hold as its only record", async () => {
    await importText(file(workout("2026-08-03", "Core", holdSets())));

    const records = await db
      .select({ category: personalRecords.category, value: personalRecords.value })
      .from(personalRecords)
      .where(
        and(eq(personalRecords.userId, userId), eq(personalRecords.exerciseId, holdId)),
      );
    expect(records).toEqual([{ category: "longest_duration", value: "86400.00" }]);
  });

  it("writes the same sets once a pending name is mapped to the hold", async () => {
    const runId = await importText(
      file(workout("2026-08-04", "Core", holdSets(UNKNOWN_NAME))),
    );

    const waiting = await readWorkoutImport(userId, runId);
    expect(waiting?.pendingNames.map((name) => name.sourceName)).toEqual([
      UNKNOWN_NAME,
    ]);
    expect(await storedSets(runId, holdId)).toEqual([]);

    const mapped = await resolveMapping(userId, runId, {
      sourceName: UNKNOWN_NAME,
      exerciseId: holdId,
    });
    expect(mapped.ok).toBe(true);

    expect(await storedSets(runId, holdId)).toEqual(HOLD_WRITTEN);
  });

  it("imports the other types of the same workout exactly as before", async () => {
    const runId = await importText(
      file(
        workout("2026-08-05", "Mixed", [
          ...holdSets(),
          { name: PLAIN_NAME, order: "1", weight: "60", reps: 5, seconds: "" },
          { name: ASSISTED_NAME, order: "1", weight: "20", reps: 8, seconds: "" },
        ]),
      ),
    );

    // The assisted weight is asked about first; the workout is written whole.
    const answered = await resolveAssistedWeight(userId, runId, {
      sourceName: ASSISTED_NAME,
      answer: "help",
    });
    expect(answered.ok).toBe(true);

    expect(await storedSets(runId, holdId)).toEqual(HOLD_WRITTEN);
    expect(await storedSets(runId, plainId)).toEqual([
      {
        modality: "strength",
        setNumber: 1,
        loadKg: "60.00",
        addedLoadKg: null,
        assistedLoadKg: null,
        reps: 5,
        durationSeconds: null,
      },
    ]);
    expect(await storedSets(runId, assistedId)).toEqual([
      {
        modality: "strength",
        setNumber: 1,
        loadKg: null,
        addedLoadKg: null,
        assistedLoadKg: "20.00",
        reps: 8,
        durationSeconds: null,
      },
    ]);
  });
});
