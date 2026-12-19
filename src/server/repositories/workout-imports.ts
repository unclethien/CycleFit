import "server-only";
import {
  and,
  asc,
  desc,
  eq,
  getTableName,
  inArray,
  isNotNull,
  ne,
  sql,
} from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { z } from "zod";

import { bindBatches, insertBatches } from "@/server/db/bind-batches";
import { db, type TransactionRunner } from "@/server/db/client";
import {
  exerciseLogs,
  exerciseNameMappings,
  estimated1rms,
  exercises,
  importRuns,
  personalRecords,
  setLogs,
  workoutImportRecords,
  workoutSessions,
} from "@/server/db/schema";
import { importedSetMeasurements } from "@/server/imports/workouts/imported-set-measurements";
import { visibleExercisesFor } from "@/server/repositories/exercises";
import {
  lockOwnerRecords,
  rebuildVacatedRecords,
  recordsHeldByRun,
} from "@/server/services/records";

/**
 * Every write and read a workout-history import needs
 * (docs/WORKOUT_IMPORT.md, DATA_MODEL.md "Domain: imports").
 *
 * The service decides what a row became; this module is where that decision
 * meets SQL. Two things here are load-bearing rather than incidental:
 *
 * An imported session is an ORDINARY session. `cycle_id` and `workout_day_id`
 * are null, `import_run_id` names the run, and everything downstream — history,
 * records, the heatmap, the muscle balance — reads it through the same tables
 * as a workout logged in the gym. Nothing in the app asks "was this imported?"
 * except the chip that says so.
 *
 * Every function takes the transaction runner, because the run row, the records
 * and the sessions have to commit together: a session with no record explaining
 * where it came from, or a record pointing at a session that was rolled back,
 * are both worse than no import.
 */

export type WorkoutImportRecordStatus =
  (typeof workoutImportRecords.status.enumValues)[number];

export type WorkoutRecordInsert = {
  /**
   * Minted by the caller, so a set log and the record explaining it can be
   * linked in one pass instead of by reading the rows back.
   */
  id: string;
  rowNumber: number;
  rawData: unknown;
  status: WorkoutImportRecordStatus;
  exerciseNameRaw: string | null;
  exerciseId: string | null;
  sessionId: string | null;
  setLogId: string | null;
  error: string | null;
};

export type ImportRunRow = {
  id: string;
  status: (typeof importRuns.status.enumValues)[number];
  sourceName: string;
  startedAt: Date;
  rowsSeen: number;
  rowsCreated: number;
  rowsSkipped: number;
  rowsFailed: number;
  report: unknown;
};

/** How many rows a status accounts for, for the counts identity. */
export type StatusCounts = Record<WorkoutImportRecordStatus, number>;

export function emptyStatusCounts(): StatusCounts {
  return { imported: 0, pending_mapping: 0, skipped_duplicate: 0, failed: 0 };
}

/**
 * A repeat of the same file by the same person.
 *
 * Keyed on (user, source, hash) rather than on the hash alone: two people
 * exporting from the same app on the same day can legitimately upload
 * byte-identical files, and one of them must not be told their own history
 * already exists.
 */
export async function findRunByHash(
  userId: string,
  sourceName: string,
  fileHash: string,
): Promise<{ id: string } | undefined> {
  const [row] = await db
    .select({ id: importRuns.id })
    .from(importRuns)
    .where(
      and(
        eq(importRuns.userId, userId),
        eq(importRuns.sourceName, sourceName),
        eq(importRuns.fileHash, fileHash),
        eq(importRuns.kind, "workout_history"),
        // A run that died part way is not an earlier upload of this file: it
        // carries whatever it managed to write, and sending the file again is
        // how the rest arrives (the sessions it did write are skipped as repeats).
        ne(importRuns.status, "failed"),
      ),
    )
    .limit(1);

  return row;
}

const OWNED_RUN_COLUMNS = {
  id: importRuns.id,
  status: importRuns.status,
  sourceName: importRuns.sourceName,
  startedAt: importRuns.startedAt,
  rowsSeen: importRuns.rowsSeen,
  rowsCreated: importRuns.rowsCreated,
  rowsSkipped: importRuns.rowsSkipped,
  rowsFailed: importRuns.rowsFailed,
  report: importRuns.report,
};

function ownedRun(userId: string, runId: string) {
  return and(
    eq(importRuns.id, runId),
    eq(importRuns.userId, userId),
    eq(importRuns.kind, "workout_history"),
  );
}

/** One run of this user's, or undefined — which is what another user's is. */
export async function findOwnedRun(
  userId: string,
  runId: string,
  tx: TransactionRunner = db,
): Promise<ImportRunRow | undefined> {
  const [row] = await tx
    .select(OWNED_RUN_COLUMNS)
    .from(importRuns)
    .where(ownedRun(userId, runId))
    .limit(1);

  return row;
}

/**
 * The same run, locked `FOR UPDATE` for the rest of the transaction.
 *
 * Every mutation of an existing run takes this lock FIRST, before it reads a
 * record or writes a session, so two mutations of one run are serialised on
 * this row and each sees what the other committed. The ownership predicate is
 * part of the locking read: a caller that waited behind a deletion gets
 * undefined back, the same answer another user's run gives.
 *
 * Lock order, documented in docs/WORKOUT_IMPORT.md "Concurrency": this row,
 * then the owner's records lock (`lockOwnerRecords`), the remembered name, the
 * sessions with their logs and sets, the personal records and estimates a
 * session refresh or a discard touches, and last the run's import records.
 * Nothing may take this lock while holding any of those. The records lock is
 * what orders two runs of one person, and a run against a workout finish.
 */
export async function lockOwnedRun(
  tx: TransactionRunner,
  userId: string,
  runId: string,
): Promise<ImportRunRow | undefined> {
  const [row] = await tx
    .select(OWNED_RUN_COLUMNS)
    .from(importRuns)
    .where(ownedRun(userId, runId))
    .for("update")
    .limit(1);

  return row;
}

/** Where a discovery page resumes: strictly after this run in list order. */
export type RunPosition = {
  /** `started_at` at full microsecond precision, as Postgres prints it in UTC. */
  startedAt: string;
  id: string;
};

export type RunSummaryRow = {
  id: string;
  status: ImportRunRow["status"];
  fileName: string | null;
  startedAt: Date;
  position: RunPosition;
  rowsSeen: number;
  counts: StatusCounts;
  workouts: number;
  sets: number;
};

/**
 * One page of the owner's workout-history runs, newest first.
 *
 * Keyset-paged on (`started_at`, `id`), both descending: `id` breaks ties
 * between runs started in the same instant, so a page boundary inside a tie
 * neither repeats nor skips a run. The position is carried as Postgres' own
 * microsecond text rather than a JavaScript `Date`, which would round to the
 * millisecond and misplace a run whose start was not written from one.
 *
 * `pendingOnly` keeps runs with a record still waiting on a name, whether
 * `running` or `completed`: that is what makes a run resumable. A `failed` run is
 * left out, because its names can no longer be answered. Only the file name is
 * read out of `report`, and nothing out of the records but their counts.
 */
export async function listRunSummaries(
  tx: TransactionRunner,
  userId: string,
  input: { pendingOnly: boolean; after: RunPosition | null; limit: number },
): Promise<RunSummaryRow[]> {
  const runs = await tx
    .select({
      id: importRuns.id,
      status: importRuns.status,
      rowsSeen: importRuns.rowsSeen,
      startedAt: importRuns.startedAt,
      fileName: sql<string | null>`case
        when jsonb_typeof(${importRuns.report} -> 'fileName') = 'string'
        then ${importRuns.report} ->> 'fileName'
      end`,
      position: sql<string>`to_char(
        ${importRuns.startedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
      )`,
    })
    .from(importRuns)
    .where(
      and(
        eq(importRuns.userId, userId),
        eq(importRuns.kind, "workout_history"),
        input.pendingOnly
          ? and(
              // A failed run holds records for only the batches that committed,
              // so its names cannot be answered (`resolveMapping` refuses it).
              ne(importRuns.status, "failed"),
              sql`exists (
                select 1 from "workout_import_records" r
                where r."import_run_id" = ${importRuns.id}
                  and r."status" = 'pending_mapping'
              )`,
            )
          : undefined,
        input.after === null
          ? undefined
          : sql`(${importRuns.startedAt}, ${importRuns.id}) <
              (${input.after.startedAt}::timestamptz, ${input.after.id}::uuid)`,
      ),
    )
    .orderBy(desc(importRuns.startedAt), desc(importRuns.id))
    .limit(input.limit);

  if (runs.length === 0) return [];

  const runIds = runs.map((run) => run.id);

  // One after the other rather than together: a transaction is one
  // connection, and the caller reads the page inside one snapshot.
  const statusRows = await tx
    .select({
      runId: workoutImportRecords.importRunId,
      status: workoutImportRecords.status,
      total: sql<number>`count(*)::int`,
    })
    .from(workoutImportRecords)
    .where(inArray(workoutImportRecords.importRunId, runIds))
    .groupBy(workoutImportRecords.importRunId, workoutImportRecords.status);

  const sessionRows = await tx
    .select({
      runId: workoutSessions.importRunId,
      workouts: sql<number>`count(distinct ${workoutSessions.id})::int`,
      sets: sql<number>`count(${setLogs.id})::int`,
    })
    .from(workoutSessions)
    .leftJoin(exerciseLogs, eq(exerciseLogs.sessionId, workoutSessions.id))
    .leftJoin(setLogs, eq(setLogs.exerciseLogId, exerciseLogs.id))
    .where(
      and(
        inArray(workoutSessions.importRunId, runIds),
        eq(workoutSessions.userId, userId),
      ),
    )
    .groupBy(workoutSessions.importRunId);

  const countsByRun = new Map<string, StatusCounts>();
  for (const row of statusRows) {
    const counts = countsByRun.get(row.runId) ?? emptyStatusCounts();
    counts[row.status] = row.total;
    countsByRun.set(row.runId, counts);
  }

  const writtenByRun = new Map(
    sessionRows.map((row) => [row.runId, { workouts: row.workouts, sets: row.sets }]),
  );

  return runs.map((run) => ({
    id: run.id,
    status: run.status,
    fileName: run.fileName,
    startedAt: run.startedAt,
    position: { startedAt: run.position, id: run.id },
    rowsSeen: run.rowsSeen,
    counts: countsByRun.get(run.id) ?? emptyStatusCounts(),
    workouts: writtenByRun.get(run.id)?.workouts ?? 0,
    sets: writtenByRun.get(run.id)?.sets ?? 0,
  }));
}

export async function createWorkoutImportRun(
  tx: TransactionRunner,
  input: {
    userId: string;
    sourceName: string;
    fileHash: string;
    rowsSeen: number;
    startedAt: Date;
    report: unknown;
  },
): Promise<string> {
  const id = uuidv7();

  await tx.insert(importRuns).values({
    id,
    userId: input.userId,
    sourceName: input.sourceName,
    fileHash: input.fileHash,
    kind: "workout_history",
    status: "running",
    startedAt: input.startedAt,
    rowsSeen: input.rowsSeen,
    report: input.report,
  });

  return id;
}

/**
 * How long a run may go without writing a batch before it is taken to have died.
 *
 * An upload writes its batches one transaction at a time and stamps the run
 * (`progressAt`) as each one commits, so a process that is killed between two of
 * them leaves a run that will never finish. One batch takes seconds and a
 * statement is cut off at thirty, so this is far above the longest gap a live
 * upload leaves, and short enough that a person is not left waiting on a run
 * nobody is writing.
 */
export const IMPORT_RUN_STALE_MS = 5 * 60_000;

const progressReportSchema = z.object({ progressAt: z.string().nullish() });

/** When the run last made progress: its newest committed batch, else its start. */
export function importRunProgressAt(run: { startedAt: Date; report: unknown }): Date {
  const parsed = progressReportSchema.safeParse(run.report);
  const stamped = parsed.success ? parsed.data.progressAt : null;
  if (stamped == null) return run.startedAt;

  const at = new Date(stamped);
  return Number.isNaN(at.getTime()) ? run.startedAt : at;
}

/** Whether a run is still being written by an upload that has not returned. */
export function isImportRunInProgress(
  run: { status: ImportRunRow["status"]; startedAt: Date; report: unknown },
  now: Date,
): boolean {
  return (
    run.status === "running" &&
    now.getTime() - importRunProgressAt(run).getTime() < IMPORT_RUN_STALE_MS
  );
}

/**
 * Marks the owner's runs that stopped writing as failed, so their file can be
 * sent again and they can be discarded like any other run.
 *
 * What such a run did write stays, as the sessions it belongs to; a second upload
 * of the file skips those as repeats and writes the rest.
 */
export async function failStaleImportRuns(
  userId: string,
  now: Date,
  tx: TransactionRunner = db,
): Promise<void> {
  const running = await tx
    .select({
      id: importRuns.id,
      startedAt: importRuns.startedAt,
      report: importRuns.report,
    })
    .from(importRuns)
    .where(
      and(
        eq(importRuns.userId, userId),
        eq(importRuns.kind, "workout_history"),
        eq(importRuns.status, "running"),
      ),
    );

  // Judged in code, by the one reading `isImportRunInProgress` uses, rather than
  // in SQL: a stamp that is not a time would make a cast fail the whole sweep.
  const stale = running
    .filter((run) => !isImportRunInProgress({ ...run, status: "running" }, now))
    .map((run) => run.id);
  if (stale.length === 0) return;

  await tx
    .update(importRuns)
    .set({ status: "failed", completedAt: now })
    .where(and(inArray(importRuns.id, stale), eq(importRuns.status, "running")));
}

/** The tables an upload fills and a later answer or discard reads back in bulk. */
const IMPORT_TABLES = [
  importRuns,
  workoutImportRecords,
  workoutSessions,
  exerciseLogs,
  setLogs,
  estimated1rms,
  personalRecords,
] as const;

/**
 * Refreshes the planner statistics of the tables a large upload just filled.
 *
 * Autovacuum does the same about a minute after a big insert or delete, but the
 * first answer or discard of a run can come inside that minute, and a plan chosen
 * from the rows an earlier file left behind can outlast the statement timeout.
 * Outside any transaction, and never fatal: the upload has already succeeded, and
 * the statistics catch up on their own if this is refused.
 */
export async function refreshImportStatistics(): Promise<void> {
  try {
    const names = IMPORT_TABLES.map((table) => sql.identifier(getTableName(table)));
    await db.execute(sql`analyze ${sql.join(names, sql`, `)}`);
  } catch (error) {
    console.error("Could not refresh planner statistics after an import.", error);
  }
}

/** Marks one run failed, for an upload that could neither finish nor be rolled back. */
export async function markImportRunFailed(
  userId: string,
  runId: string,
  now: Date,
): Promise<void> {
  await db
    .update(importRuns)
    .set({ status: "failed", completedAt: now })
    .where(and(eq(importRuns.id, runId), eq(importRuns.userId, userId)));
}

/**
 * Adds one committed batch to the run's own counters, so a run that is still
 * being written says how far it has got and when. The final counts are read back
 * from the records when the run closes, which is what the identity is checked
 * against.
 */
export async function addWorkoutImportProgress(
  tx: TransactionRunner,
  runId: string,
  delta: { created: number; skipped: number; at: Date },
): Promise<void> {
  await tx
    .update(importRuns)
    .set({
      rowsCreated: sql`${importRuns.rowsCreated} + ${delta.created}`,
      rowsSkipped: sql`${importRuns.rowsSkipped} + ${delta.skipped}`,
      // The run's heartbeat: `isImportRunInProgress` and the stale sweep read it.
      report: sql`jsonb_set(
        coalesce(${importRuns.report}, '{}'::jsonb),
        '{progressAt}',
        to_jsonb(${delta.at.toISOString()}::text)
      )`,
    })
    .where(eq(importRuns.id, runId));
}

/** Closes a run, with the counts read back from its own records. */
export async function completeWorkoutImportRun(
  tx: TransactionRunner,
  runId: string,
  input: { counts: StatusCounts; completedAt: Date },
): Promise<void> {
  await tx
    .update(importRuns)
    .set({
      status: "completed",
      completedAt: input.completedAt,
      rowsCreated: input.counts.imported,
      rowsSkipped: input.counts.skipped_duplicate,
      rowsFailed: input.counts.failed,
      // Nothing an import of a history can update: a row either becomes a set,
      // waits for a name, repeats an earlier upload, or is reported.
      rowsUpdated: 0,
    })
    .where(eq(importRuns.id, runId));
}

export async function insertWorkoutRecords(
  tx: TransactionRunner,
  runId: string,
  rows: readonly WorkoutRecordInsert[],
): Promise<void> {
  // In batches, in file order: a large upload has more rows than one
  // statement can bind, and the caller's transaction still commits all or none.
  for (const batch of insertBatches(workoutImportRecords, rows)) {
    await tx.insert(workoutImportRecords).values(
      batch.map((row) => ({
        id: row.id,
        importRunId: runId,
        rowNumber: row.rowNumber,
        rawData: row.rawData,
        status: row.status,
        exerciseNameRaw: row.exerciseNameRaw,
        exerciseId: row.exerciseId,
        sessionId: row.sessionId,
        setLogId: row.setLogId,
        error: row.error,
      })),
    );
  }
}

/** Rows counted by outcome, which is where the run's counts come from. */
export async function countRecordsByStatus(
  tx: TransactionRunner,
  runId: string,
): Promise<StatusCounts> {
  const rows = await tx
    .select({
      status: workoutImportRecords.status,
      total: sql<number>`count(*)::int`,
    })
    .from(workoutImportRecords)
    .where(eq(workoutImportRecords.importRunId, runId))
    .groupBy(workoutImportRecords.status);

  const counts = emptyStatusCounts();
  for (const row of rows) counts[row.status] = row.total;

  return counts;
}

export type PendingRecordRow = {
  id: string;
  rowNumber: number;
  rawData: unknown;
  exerciseNameRaw: string | null;
  /**
   * Set when this row's own name IS known and the row is waiting on a different
   * name in the same workout. A workout is written whole, so one unanswered
   * exercise holds back every set of it — and the screen must not ask about a
   * name it already has an answer for.
   */
  exerciseId: string | null;
};

/**
 * Every row still waiting on a name, oldest first.
 *
 * Ordered by row number because the sets of one exercise have to be rebuilt in
 * the order the file listed them: the set numbers a resolution writes are
 * positions, and positions are only meaningful in file order.
 */
export async function listPendingRecords(
  tx: TransactionRunner,
  runId: string,
): Promise<PendingRecordRow[]> {
  return tx
    .select({
      id: workoutImportRecords.id,
      rowNumber: workoutImportRecords.rowNumber,
      rawData: workoutImportRecords.rawData,
      exerciseNameRaw: workoutImportRecords.exerciseNameRaw,
      exerciseId: workoutImportRecords.exerciseId,
    })
    .from(workoutImportRecords)
    .where(
      and(
        eq(workoutImportRecords.importRunId, runId),
        eq(workoutImportRecords.status, "pending_mapping"),
      ),
    )
    .orderBy(asc(workoutImportRecords.rowNumber));
}

export type FailedRecordRow = {
  rowNumber: number;
  error: string | null;
};

export async function listFailedRecords(
  tx: TransactionRunner,
  runId: string,
): Promise<FailedRecordRow[]> {
  return tx
    .select({
      rowNumber: workoutImportRecords.rowNumber,
      error: workoutImportRecords.error,
    })
    .from(workoutImportRecords)
    .where(
      and(
        eq(workoutImportRecords.importRunId, runId),
        eq(workoutImportRecords.status, "failed"),
      ),
    )
    .orderBy(asc(workoutImportRecords.rowNumber));
}

/**
 * Moves a set of records onto their session and set logs.
 *
 * One UPDATE per batch, joined to the answers as a VALUES list, because an
 * answered name can release tens of thousands of rows and this runs while the
 * owner's records lock is held. A record named twice takes its last answer, as
 * it did when every answer was a statement of its own.
 */
export async function markRecordsImported(
  tx: TransactionRunner,
  updates: readonly {
    recordId: string;
    exerciseId: string;
    sessionId: string;
    setLogId: string;
  }[],
): Promise<void> {
  const latest = [
    ...new Map(updates.map((update) => [update.recordId, update])).values(),
  ];

  // Four parameters per record, and two for the status and the cleared error.
  for (const batch of bindBatches(latest, 4, 2)) {
    const answers = sql.join(
      batch.map(
        (update) =>
          sql`(${update.recordId}::uuid, ${update.exerciseId}::uuid, ${update.sessionId}::uuid, ${update.setLogId}::uuid)`,
      ),
      sql`, `,
    );

    await tx
      .update(workoutImportRecords)
      .set({
        status: "imported",
        exerciseId: sql`answer.exercise_id`,
        sessionId: sql`answer.session_id`,
        setLogId: sql`answer.set_log_id`,
        error: null,
      })
      .from(
        sql`(values ${answers}) as answer(record_id, exercise_id, session_id, set_log_id)`,
      )
      .where(eq(workoutImportRecords.id, sql`answer.record_id`));
  }
}

/**
 * Marks records as repeating a workout an earlier run already imported.
 *
 * Reached from a mapping resolution: a waiting row can turn out to belong to a
 * session that another upload has since covered, and leaving it pending would
 * ask the person to answer a name for a workout that is already in their
 * history.
 */
export async function markRecordsSkipped(
  tx: TransactionRunner,
  recordIds: readonly string[],
  error: string,
): Promise<void> {
  // Two parameters for the SET, one per id.
  for (const batch of bindBatches(recordIds, 1, 2)) {
    await tx
      .update(workoutImportRecords)
      .set({ status: "skipped_duplicate", error })
      .where(inArray(workoutImportRecords.id, batch));
  }
}

/**
 * Records how a run's weight for one name is read.
 *
 * Kept on the run's own `report`, not on the user: the answer belongs to this
 * file's numbers, and the next upload of the same name asks again. The caller
 * holds the run's lock, so the read-merge-write below cannot lose a concurrent
 * answer for another name.
 */
export async function setAssistedWeightAnswer(
  tx: TransactionRunner,
  runId: string,
  normalizedName: string,
  answer: "help" | "omit",
): Promise<void> {
  await tx
    .update(importRuns)
    .set({
      report: sql`jsonb_set(
        coalesce(${importRuns.report}, '{}'::jsonb),
        '{assistedWeight}',
        coalesce(${importRuns.report} -> 'assistedWeight', '{}'::jsonb)
          || jsonb_build_object(${normalizedName}::text, ${answer}::text)
      )`,
    })
    .where(eq(importRuns.id, runId));
}

export type ImportTargetExercise = {
  id: string;
  name: string;
  modality: string;
  assisted: boolean;
};

/** The traits of the exercises names resolved to that decide how a set is written. */
export async function findImportTargetExercises(
  userId: string,
  ids: readonly string[],
  tx: TransactionRunner = db,
): Promise<ImportTargetExercise[]> {
  const rows: ImportTargetExercise[] = [];

  for (const batch of bindBatches([...new Set(ids)], 1, 8)) {
    rows.push(
      ...(await tx
        .select({
          id: exercises.id,
          name: exercises.name,
          modality: exercises.modality,
          assisted: exercises.assisted,
        })
        .from(exercises)
        .where(and(inArray(exercises.id, batch), visibleExercisesFor(userId)))),
    );
  }

  return rows;
}

/** Records a name the person answered, so the next upload never asks again. */
export async function rememberNameMapping(
  tx: TransactionRunner,
  userId: string,
  normalizedName: string,
  exerciseId: string,
): Promise<void> {
  await tx
    .insert(exerciseNameMappings)
    .values({ userId, sourceName: normalizedName, exerciseId })
    .onConflictDoUpdate({
      target: [exerciseNameMappings.userId, exerciseNameMappings.sourceName],
      set: { exerciseId },
    });
}

/**
 * Every answer this person has already given, by normalized source name.
 *
 * Only answers that name an active exercise count. A mapping to a retired
 * catalog row is ignored, so the name is asked again instead of resolving to
 * an exercise the catalog no longer offers.
 */
export async function findNameMappings(
  userId: string,
  tx: TransactionRunner = db,
): Promise<Map<string, string>> {
  const rows = await tx
    .select({
      sourceName: exerciseNameMappings.sourceName,
      exerciseId: exerciseNameMappings.exerciseId,
    })
    .from(exerciseNameMappings)
    .innerJoin(exercises, eq(exercises.id, exerciseNameMappings.exerciseId))
    .where(and(eq(exerciseNameMappings.userId, userId), eq(exercises.active, true)));

  return new Map(rows.map((row) => [row.sourceName, row.exerciseId]));
}

/**
 * The (start, title) pairs this person has already imported in EARLIER runs.
 *
 * The duplicate key is the instant plus the workout's name, because that is
 * what a re-export of an overlapping window repeats: the same file refused by
 * its hash covers the identical upload, and this covers the far commoner case
 * of an export that starts a month earlier than the last one.
 */
export async function findImportedSessionKeys(
  tx: TransactionRunner,
  userId: string,
  exceptRunId: string,
  /**
   * Only the sessions that start at one of these instants. A batch asks about
   * its own workouts, so the read follows the batch and not the person's whole
   * imported history.
   */
  startedAts?: readonly Date[],
): Promise<Set<string>> {
  if (startedAts?.length === 0) return new Set();

  const rows = await tx
    .select({
      startedAt: workoutSessions.startedAt,
      title: workoutSessions.dayNameSnapshot,
    })
    .from(workoutSessions)
    .where(
      and(
        eq(workoutSessions.userId, userId),
        isNotNull(workoutSessions.importRunId),
        ne(workoutSessions.importRunId, exceptRunId),
        startedAts === undefined
          ? undefined
          : inArray(workoutSessions.startedAt, [...startedAts]),
      ),
    );

  return new Set(rows.map((row) => sessionKey(row.startedAt, row.title ?? "")));
}

/** The duplicate key, in one place so the read and the write cannot differ. */
export function sessionKey(startedAt: Date, title: string): string {
  return `${String(startedAt.getTime())} ${title}`;
}

export type ImportedSetInput = {
  setNumber: number;
  isWarmup: boolean;
  /**
   * The file's weight, read as a load. The writer moves it to the added weight
   * on a hold (`importedSetMeasurements`), once the modality is read beside it.
   */
  loadKg: string | null;
  reps: number | null;
  durationSeconds: number | null;
  distanceM: string | null;
  rpe: string | null;
  entryUnit: "kg" | "lb";
  /** Help taken off the movement, for an assisted exercise; never alongside a load. */
  assistedLoadKg: string | null;
  /** The record this set answers, so the two can be linked afterwards. */
  recordId: string;
};

export type ImportedExerciseInput = {
  exerciseId: string;
  /** Strong records a note per set; the log keeps them together. */
  notes: string | null;
  sets: ImportedSetInput[];
};

export type ImportedSessionInput = {
  userId: string;
  importRunId: string;
  startedAt: Date;
  completedAt: Date;
  timezone: string;
  title: string;
  notes: string | null;
  exercises: ImportedExerciseInput[];
};

export type WrittenSession = {
  sessionId: string;
  /** Which set log each record became. */
  setLogByRecord: Map<string, string>;
};

/**
 * One imported workout: the session, its exercise logs and its sets.
 *
 * `day_name_snapshot` is the file's workout name, set in the insert itself.
 * The label the history list shows for an imported workout is exactly the
 * performed-history label that column holds, and the insert trigger keeps a name
 * given for a session with no planned day (migration 0033; before it, the
 * trigger forced the column to null and the name needed a follow-up UPDATE).
 *
 * Every set is `completed`: the file records what was done, and a set that was
 * not done is not in it. That is also what makes the sets visible to
 * `refreshRecordsForSessions`, which counts completed working sets only.
 *
 * The exercise snapshots are read here, in the transaction, rather than carried
 * in by the caller. They are what history shows after a custom exercise is
 * renamed, so they have to be the row as it stands at the moment the log is
 * written — and reading them beside the insert is the only place that is true.
 */
export async function writeImportedSession(
  tx: TransactionRunner,
  input: ImportedSessionInput,
): Promise<WrittenSession> {
  const sessionId = uuidv7();

  const exerciseIds = input.exercises.map((exercise) => exercise.exerciseId);

  const snapshotRows =
    exerciseIds.length === 0
      ? []
      : await tx
          .select({
            id: exercises.id,
            name: exercises.name,
            slug: exercises.slug,
            modality: exercises.modality,
            laterality: exercises.laterality,
          })
          .from(exercises)
          .where(
            and(
              inArray(exercises.id, [...new Set(exerciseIds)]),
              visibleExercisesFor(input.userId),
            ),
          );

  const snapshots = new Map(snapshotRows.map((row) => [row.id, row] as const));

  await tx.insert(workoutSessions).values({
    id: sessionId,
    userId: input.userId,
    cycleId: null,
    workoutDayId: null,
    importRunId: input.importRunId,
    status: "completed",
    startedAt: input.startedAt,
    completedAt: input.completedAt,
    timezone: input.timezone,
    notes: input.notes,
    // The file's workout name is the performed-history label this column holds.
    // The insert trigger keeps a name given for a session with no plan day.
    dayNameSnapshot: input.title,
    dayNameSnapshotCaptured: true,
  });

  const setLogByRecord = new Map<string, string>();

  for (const [position, exercise] of input.exercises.entries()) {
    const exerciseLogId = uuidv7();
    const snapshot = snapshots.get(exercise.exerciseId);

    // Not reachable through the service, which resolves every name against the
    // catalog before it gets here, and `exercise_logs.exercise_id` restricts
    // deletion. Thrown rather than defaulted because a log naming an exercise
    // that does not exist is a broken row, and the transaction should take the
    // whole import down with it rather than write it.
    if (snapshot === undefined) {
      throw new Error(`Import referenced an unknown exercise ${exercise.exerciseId}`);
    }

    await tx.insert(exerciseLogs).values({
      id: exerciseLogId,
      sessionId,
      plannedExerciseId: null,
      exerciseId: exercise.exerciseId,
      position,
      notes: exercise.notes,
      exerciseNameSnapshot: snapshot.name,
      exerciseSlugSnapshot: snapshot.slug,
      exerciseModalitySnapshot: snapshot.modality,
      // "none" for an exercise with no stated laterality, the way a
      // substitution records it: the column is not null and the log has to say
      // something about a movement the catalog does not distinguish sides for.
      exerciseLateralitySnapshot: snapshot.laterality ?? "none",
    });

    const rows = exercise.sets.map((set) => {
      const setLogId = uuidv7();
      setLogByRecord.set(set.recordId, setLogId);

      // Read against the modality the log just recorded, so a hold's set holds
      // its seconds and added weight and never a load or reps.
      const measured = importedSetMeasurements(snapshot.modality, {
        loadKg: set.loadKg,
        addedLoadKg: null,
        reps: set.reps,
        durationSeconds: set.durationSeconds,
      });

      return {
        id: setLogId,
        exerciseLogId,
        setNumber: set.setNumber,
        isWarmup: set.isWarmup,
        completed: true,
        side: "both" as const,
        loadKg: measured.loadKg,
        addedLoadKg: measured.addedLoadKg,
        assistedLoadKg: set.assistedLoadKg,
        reps: measured.reps,
        durationSeconds: measured.durationSeconds,
        distanceM: set.distanceM,
        rpe: set.rpe,
        // Only ever RPE: the export has no notion of reps in reserve, and
        // storing a value under the wrong scale would misread the effort.
        effortScale: set.rpe === null ? null : ("rpe" as const),
        entryUnit: set.entryUnit,
        completedAt: input.completedAt,
      };
    });

    // Batched: one exercise of one workout can hold more sets than a statement
    // can bind.
    for (const batch of insertBatches(setLogs, rows)) {
      await tx.insert(setLogs).values(batch);
    }
  }

  return { sessionId, setLogByRecord };
}

export type RunSessionRow = {
  id: string;
  title: string | null;
  startedAt: Date;
  setCount: number;
};

/** The sessions a run produced, newest first, for its summary. */
export async function listRunSessions(
  tx: TransactionRunner,
  runId: string,
): Promise<RunSessionRow[]> {
  return tx
    .select({
      id: workoutSessions.id,
      title: workoutSessions.dayNameSnapshot,
      startedAt: workoutSessions.startedAt,
      setCount: sql<number>`(
        select count(*)::int from "set_logs" sl
        join "exercise_logs" el on el."id" = sl."exercise_log_id"
        where el."session_id" = "workout_sessions"."id"
      )`,
    })
    .from(workoutSessions)
    .where(eq(workoutSessions.importRunId, runId))
    .orderBy(asc(workoutSessions.startedAt));
}

/**
 * Deletes a run: its sessions, then the run itself, and puts back the records
 * its sets held.
 *
 * The caller holds the run's lock (`lockOwnedRun`), so no mapping of this run
 * can be between reading its records and writing a session while this deletes
 * the sessions. Then this takes the owner's records lock itself, second in the
 * order and a no-op when the caller already holds it, so no finish or other
 * import of the same person can write a record between the capture and the
 * rebuild below.
 *
 * The sessions go explicitly rather than by cascade — `workout_sessions
 * .import_run_id` is `set null`, so dropping the run alone would leave the
 * workouts behind, unattributed, in the history. Deleting the sessions cascades
 * to their logs, sets, estimates and the personal records those sets held, and
 * the import records go with the run.
 *
 * A record an imported set held is not simply lost with it. The slots are read
 * before the delete, and once the sessions are gone each one is filled again
 * from the person's remaining completed history of that exercise
 * (`rebuildVacatedRecords`), so discarding a heavier imported set gives the
 * title back to the best set that is left, or to nobody when none is. Records
 * the import never held, and every surviving estimate, are not touched. It all
 * commits with the delete or not at all.
 */
export async function deleteImportRun(
  tx: TransactionRunner,
  userId: string,
  runId: string,
): Promise<void> {
  await lockOwnerRecords(tx, userId);

  const vacated = await recordsHeldByRun(tx, userId, runId);

  // By the run rather than by a list of its session ids, so a run of any size
  // is one statement with two parameters.
  await tx
    .delete(workoutSessions)
    .where(
      and(eq(workoutSessions.importRunId, runId), eq(workoutSessions.userId, userId)),
    );

  await rebuildVacatedRecords(tx, userId, vacated);

  await tx
    .delete(importRuns)
    .where(and(eq(importRuns.id, runId), eq(importRuns.userId, userId)));
}
