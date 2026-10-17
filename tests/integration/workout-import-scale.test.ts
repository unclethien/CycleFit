import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import { users, workoutImportRecords } from "@/server/db/schema";
import { countsBalance, MAX_IMPORT_ROWS } from "@/lib/imports/contract";
import { MAX_BIND_PARAMETERS } from "@/server/db/bind-batches";
import { createCustomExercise } from "@/server/repositories/exercises";
import {
  deleteWorkoutImport,
  readWorkoutImport,
  resolveMapping,
  startWorkoutImport,
} from "@/server/services/workout-import";
import { resetCatalog, seedCatalog } from "../fixtures/exercise-catalog";
import { resetWorkouts } from "../fixtures/workout-plan";

/**
 * An import at the sizes the contract allows.
 *
 * Postgres refuses a statement that binds more than 65,535 parameters, and an
 * upload of `MAX_IMPORT_ROWS` rows writes far more values than that. These
 * cases are shaped so every write whose size follows the file — the import
 * records, one exercise's sets, one workout's estimates, the ids a mapping
 * marks skipped, and the sessions a discard deletes — would cross the limit in
 * a single statement, and so has to be split or bound by reference instead.
 *
 * Teardown deletes the import records before the sets, so a missing index on
 * `set_log_id` could only slow the tests down, not hang them. Setup analyzes
 * every table an import writes, so the plans follow what the tables hold now
 * rather than statistics left by an earlier, larger run, and the timeouts
 * leave room for a database still carrying that run's dead rows.
 */

const HEADER =
  "Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,Workout Notes,RPE";
const CHICAGO = "America/Chicago";
const PRESS = "Scale Press";
const MYSTERY = "Scale Mystery";

let userId: string;
let pressId: string;

async function clearImports(): Promise<void> {
  await db.delete(workoutImportRecords);
  await resetWorkouts();
  await db.delete(users);
}

/** Refreshes the planner statistics of every table an import writes. */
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
  await analyzeImportTables();

  userId = uuidv7();
  await db
    .insert(users)
    .values({ id: userId, username: "import-scale", displayName: "Lifter" });

  const created = await createCustomExercise({
    name: PRESS,
    modality: "strength",
    muscleSlugs: ["chest"],
    equipmentSlugs: ["barbell"],
    createdBy: userId,
  });
  if (!created.ok) throw new Error("the press fixture exercise was refused");
  pressId = created.id;
}, 60_000);

afterAll(async () => {
  await clearImports();
  await resetCatalog();
  await pool.end();
});

/** `workouts` workouts of `perWorkout` sets each, one exercise per workout. */
function history(input: {
  workouts: number;
  perWorkout: number;
  name: string;
  load: (set: number) => number;
}): string {
  const lines = [HEADER];

  for (let workout = 0; workout < input.workouts; workout += 1) {
    const day = String(workout + 1).padStart(2, "0");
    for (let set = 1; set <= input.perWorkout; set += 1) {
      lines.push(
        `2026-07-${day} 07:00:00,Scale ${day},1h,${input.name},${String(set)},${String(input.load(set))},5,,,,,`,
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
  return outcome.runId;
}

/**
 * A verification read over every imported row. These scan far more than any
 * request does, and under a full parallel suite one took longer than the
 * pool's statement ceiling, so each runs with its own ceiling for its own
 * transaction. The import under test keeps the configured one.
 */
async function count(query: string, params: unknown[]): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("set local statement_timeout = 300000");
    const result = await client.query<{ n: number }>(query, params);
    await client.query("commit");
    return result.rows[0]?.n ?? -1;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

describe("a set deleted from an imported workout", () => {
  it("finds the import record naming it through an index", async () => {
    // The lookup the `set null` foreign key runs for every deleted set. With
    // sequential scans off, a plan without an index on `set_log_id` still
    // scans the whole table, every owner's records included.
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("set local enable_seqscan = off");
      const plan = await client.query<{ "QUERY PLAN": string }>(
        `explain update workout_import_records set set_log_id = null
          where set_log_id = $1`,
        [uuidv7()],
      );
      const text = plan.rows.map((row) => row["QUERY PLAN"]).join("\n");

      expect(text).not.toMatch(/Seq Scan/);
      expect(text).toMatch(/Index Cond: \(set_log_id = /);
    } finally {
      await client.query("rollback");
      client.release();
    }
  });
});

describe("an upload of the largest history the contract allows", () => {
  // 12,500 sets of one exercise per workout. A set binds fourteen values and
  // an estimate seven, so neither fits one insert (12,500 × 7 = 87,500), and
  // 100,000 import records at ten values each are fifteen times the limit.
  const WORKOUTS = 8;
  const PER_WORKOUT = MAX_IMPORT_ROWS / WORKOUTS;

  it("writes every row, set and estimate", async () => {
    expect(PER_WORKOUT * 7).toBeGreaterThan(MAX_BIND_PARAMETERS);

    const runId = await upload(
      history({
        workouts: WORKOUTS,
        perWorkout: PER_WORKOUT,
        name: PRESS,
        load: (set) => 40 + (set % 100),
      }),
    );

    const run = await readWorkoutImport(userId, runId);
    expect(run?.counts).toMatchObject({
      rowsSeen: MAX_IMPORT_ROWS,
      imported: MAX_IMPORT_ROWS,
    });
    expect(run && countsBalance(run.counts)).toBe(true);

    // Every record names its own set, and every set is named by one record.
    expect(
      await count(
        `select count(distinct r.set_log_id)::int as n
             from workout_import_records r
             join set_logs sl on sl.id = r.set_log_id
            where r.import_run_id = $1 and r.status = 'imported'`,
        [runId],
      ),
    ).toBe(MAX_IMPORT_ROWS);

    // The file's set order survives the split: the sets are numbered 1 to
    // 12,500 within each workout, one each.
    expect(
      await count(
        `select count(*)::int as n from (
             select el.session_id from set_logs sl
               join exercise_logs el on el.id = sl.exercise_log_id
               join workout_sessions s on s.id = el.session_id
              where s.import_run_id = $1
              group by el.session_id
             having count(*) = $2 and count(distinct sl.set_number) = $2
                and min(sl.set_number) = 1 and max(sl.set_number) = $2
           ) full_workouts`,
        [runId, PER_WORKOUT],
      ),
    ).toBe(WORKOUTS);

    expect(
      await count("select count(*)::int as n from estimated_1rms where user_id = $1", [
        userId,
      ]),
    ).toBe(MAX_IMPORT_ROWS);

    expect(
      await count(
        `select value::int as n from personal_records
            where user_id = $1 and exercise_id = $2 and category = 'highest_load'`,
        [userId, pressId],
      ),
    ).toBe(139);
  }, 300_000);
});

describe("answering a name for a very large waiting run", () => {
  it("marks more duplicates than one statement can bind", async () => {
    const WORKOUTS = 6;
    const PER_WORKOUT = 11_000;
    const rows = WORKOUTS * PER_WORKOUT;
    expect(rows).toBeGreaterThan(MAX_BIND_PARAMETERS);

    // Every workout waits on an unknown name, and a second export then
    // imports the same workouts, so answering the name finds all of them
    // already in the history.
    const waiting = await upload(
      history({
        workouts: WORKOUTS,
        perWorkout: PER_WORKOUT,
        name: MYSTERY,
        load: () => 50,
      }),
    );
    await upload(
      history({ workouts: WORKOUTS, perWorkout: 1, name: PRESS, load: () => 50 }),
    );

    const answered = await resolveMapping(userId, waiting, {
      sourceName: MYSTERY,
      exerciseId: pressId,
    });

    expect(answered.ok).toBe(true);
    if (!answered.ok) return;
    expect(answered.run.counts).toMatchObject({
      rowsSeen: rows,
      skipped: rows,
      pending: 0,
    });
    expect(countsBalance(answered.run.counts)).toBe(true);
  }, 300_000);
});

describe("discarding a run of more workouts than one statement can bind", () => {
  it("deletes every workout and gives the record back", async () => {
    await upload(`${HEADER}\n2026-06-01 07:00:00,Kept,1h,${PRESS},1,100,5,,,,,\n`);
    const discarded = await upload(
      `${HEADER}\n2026-07-01 07:00:00,Heavy,1h,${PRESS},1,150,5,,,,,\n`,
    );

    // Written directly: an upload of this many workouts would take minutes,
    // and the discard only needs them to exist and belong to the run.
    const extra = MAX_BIND_PARAMETERS + 1;
    await pool.query(
      `insert into workout_sessions
           (id, user_id, import_run_id, status, started_at, completed_at, timezone)
         select gen_random_uuid(), $1, $2, 'completed', at, at + interval '1 hour', $3
           from generate_series(1, $4::int) as g,
                lateral (select timestamptz '1990-01-01 07:00:00Z' + g * interval '1 hour' as at) as t`,
      [userId, discarded, CHICAGO, extra],
    );

    expect(
      await count(
        "select count(*)::int as n from workout_sessions where import_run_id = $1",
        [discarded],
      ),
    ).toBe(extra + 1);

    expect(await deleteWorkoutImport(userId, discarded)).toEqual({ ok: true });

    expect(
      await count(
        "select count(*)::int as n from workout_sessions where user_id = $1",
        [userId],
      ),
    ).toBe(1);
    expect(
      await count(
        `select value::int as n from personal_records
            where user_id = $1 and exercise_id = $2 and category = 'highest_load'`,
        [userId, pressId],
      ),
    ).toBe(100);
  }, 300_000);
});
