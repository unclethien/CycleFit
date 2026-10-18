import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import { users, workoutImportRecords } from "@/server/db/schema";
import { MAX_BIND_PARAMETERS } from "@/server/db/bind-batches";
import { createCustomExercise } from "@/server/repositories/exercises";
import { markRecordsImported } from "@/server/repositories/workout-imports";
import { resolveMapping, startWorkoutImport } from "@/server/services/workout-import";
import { resetCatalog, seedCatalog } from "../fixtures/exercise-catalog";
import { resetWorkouts } from "../fixtures/workout-plan";

/**
 * How many statements an upload and an answered name send while they hold
 * the owner's records lock.
 *
 * Everything that finishes a workout for the same person waits for that lock,
 * so the work done under it has to follow the size of the result, not the
 * number of workouts in the file: the sets are read for records once per
 * upload, each record slot is written once, and the records a name releases
 * are marked in one statement per bind-limited batch. Statements are counted
 * at the driver, where every one Drizzle sends passes.
 */

const HEADER =
  "Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,Workout Notes,RPE";
const CHICAGO = "America/Chicago";
const PRESS = "Statements Press";
const MYSTERY = "Statements Mystery";

let userId: string;
let pressId: string;

async function clearImports(): Promise<void> {
  await db.delete(workoutImportRecords);
  await resetWorkouts();
  await db.delete(users);
}

/**
 * Refreshes the planner statistics of the tables an upload just filled, as
 * autovacuum does a little after a real one. Without it the plan of the large
 * record update comes from the rows an earlier file deleted from the same
 * tables, and one statement outlasts the pool's ceiling.
 */
async function analyzeImportTables(): Promise<void> {
  await pool.query(
    `analyze import_runs, workout_import_records, workout_sessions, exercise_logs,
       set_logs, estimated_1rms, personal_records`,
  );
}

beforeEach(async () => {
  await clearImports();
  await resetCatalog();
  await seedCatalog();

  userId = uuidv7();
  await db
    .insert(users)
    .values({ id: userId, username: "import-statements", displayName: "Lifter" });

  const created = await createCustomExercise({
    name: PRESS,
    modality: "strength",
    muscleSlugs: ["chest"],
    equipmentSlugs: ["barbell"],
    createdBy: userId,
  });
  if (!created.ok) throw new Error("the press fixture exercise was refused");
  pressId = created.id;
});

afterAll(async () => {
  await clearImports();
  await resetCatalog();
  await pool.end();
});

/** `workouts` workouts of `perWorkout` sets of `name`, heavier each workout. */
function history(workouts: number, perWorkout: number, name: string): string {
  const lines = [HEADER];

  for (let workout = 0; workout < workouts; workout += 1) {
    const at = new Date(Date.UTC(2026, 0, 1 + workout, 13)).toISOString().slice(0, 10);
    for (let set = 1; set <= perWorkout; set += 1) {
      lines.push(
        `${at} 07:00:00,Day ${String(workout)},1h,${name},${String(set)},${String(60 + workout)},5,,,,,`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}

async function upload(text: string): Promise<string> {
  const outcome = await startWorkoutImport(userId, {
    fileName: "strong.csv",
    text,
    unit: "kg",
    timeZone: CHICAGO,
  });
  if (!outcome.ok) throw new Error(`the import was refused: ${outcome.reason}`);
  await analyzeImportTables();
  return outcome.runId;
}

/** The SQL of every statement sent while `body` runs. */
async function statementsDuring(body: () => Promise<unknown>): Promise<string[]> {
  const spy = vi.spyOn(pg.Client.prototype, "query");
  try {
    await body();
    return spy.mock.calls.map((call) => {
      const first: unknown = call[0];
      if (typeof first === "string") return first;
      return (first as { text?: string } | undefined)?.text ?? "";
    });
  } finally {
    spy.mockRestore();
  }
}

/** The read of completed working sets a records refresh starts from. */
const readsSetsForRecords = (text: string) =>
  /"exercise_modality_snapshot"/.test(text) && /from "set_logs"/.test(text);

async function count(query: string, params: unknown[]): Promise<number> {
  const result = await pool.query<{ n: number }>(query, params);
  return result.rows[0]?.n ?? -1;
}

describe("an upload of many workouts", () => {
  it("reads its sets for records once and writes each record once", async () => {
    // Every workout is heavier than the last, so a refresh after each one
    // would replace all three of the press's records forty times over.
    const workouts = 40;
    const statements = await statementsDuring(() =>
      upload(history(workouts, 3, PRESS)),
    );

    expect(statements.filter(readsSetsForRecords)).toHaveLength(1);
    expect(
      statements.filter((text) => text.startsWith('insert into "personal_records"')),
    ).toHaveLength(3);

    expect(
      await count(
        `select count(*)::int as n from personal_records
            where user_id = $1 and exercise_id = $2`,
        [userId, pressId],
      ),
    ).toBe(3);
    expect(
      await count(
        `select value::int as n from personal_records
            where user_id = $1 and category = 'highest_load'`,
        [userId],
      ),
    ).toBe(60 + workouts - 1);
  });
});

describe("answering a name", () => {
  it("reads the sets once and marks every released record in one statement", async () => {
    const runId = await upload(history(30, 2, MYSTERY));

    // A reason left on a waiting row must not survive its import.
    await pool.query(
      `update workout_import_records set error = 'stale'
          where import_run_id = $1 and row_number = 2`,
      [runId],
    );

    let answered: Awaited<ReturnType<typeof resolveMapping>> | undefined;
    const statements = await statementsDuring(async () => {
      answered = await resolveMapping(userId, runId, {
        sourceName: MYSTERY,
        exerciseId: pressId,
      });
    });

    expect(answered?.ok).toBe(true);
    expect(statements.filter(readsSetsForRecords)).toHaveLength(1);
    expect(
      statements.filter((text) => text.startsWith('update "workout_import_records"')),
    ).toHaveLength(1);

    // Every record names its exercise, its session and a set of that session
    // logged against that exercise, and nothing else is left on it.
    expect(
      await count(
        `select count(*)::int as n
             from workout_import_records r
             join set_logs sl on sl.id = r.set_log_id
             join exercise_logs el on el.id = sl.exercise_log_id
            where r.import_run_id = $1 and r.status = 'imported'
              and r.error is null
              and r.session_id = el.session_id
              and r.exercise_id = el.exercise_id and el.exercise_id = $2`,
        [runId, pressId],
      ),
    ).toBe(60);
    expect(
      await count(
        `select count(distinct set_log_id)::int as n from workout_import_records
            where import_run_id = $1`,
        [runId],
      ),
    ).toBe(60);
  });

  it("marks more records than one statement can bind, in batches", async () => {
    // Four parameters a record: one statement holds 16,383 of them.
    const rows = Math.floor((MAX_BIND_PARAMETERS - 2) / 4) + 1;
    const runId = await upload(history(2, rows / 2, MYSTERY));

    const statements = await statementsDuring(() =>
      resolveMapping(userId, runId, { sourceName: MYSTERY, exerciseId: pressId }),
    );

    expect(
      statements.filter((text) => text.startsWith('update "workout_import_records"')),
    ).toHaveLength(2);
    expect(
      await count(
        `select count(*)::int as n from workout_import_records
            where import_run_id = $1 and status = 'imported' and set_log_id is not null`,
        [runId],
      ),
    ).toBe(rows);
  }, 120_000);

  it("gives a record named twice its last answer", async () => {
    const runId = await upload(history(2, 1, PRESS));

    const { rows } = await pool.query<{
      id: string;
      session_id: string;
      set_log_id: string;
    }>(
      `select id, session_id, set_log_id from workout_import_records
          where import_run_id = $1 order by row_number`,
      [runId],
    );
    const [first, second] = rows;
    if (first === undefined || second === undefined)
      throw new Error("two rows expected");

    await db.transaction((tx) =>
      markRecordsImported(tx, [
        {
          recordId: first.id,
          exerciseId: pressId,
          sessionId: first.session_id,
          setLogId: first.set_log_id,
        },
        {
          recordId: first.id,
          exerciseId: pressId,
          sessionId: second.session_id,
          setLogId: second.set_log_id,
        },
      ]),
    );

    const [row] = (
      await pool.query<{ session_id: string; set_log_id: string }>(
        "select session_id, set_log_id from workout_import_records where id = $1",
        [first.id],
      )
    ).rows;
    expect(row).toEqual({
      session_id: second.session_id,
      set_log_id: second.set_log_id,
    });
  });
});
