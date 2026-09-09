import "server-only";
import { and, asc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, type TransactionRunner } from "@/server/db/client";
import {
  exerciseLogs,
  exerciseNameMappings,
  exercises,
  importRuns,
  setLogs,
  workoutImportRecords,
  workoutSessions,
} from "@/server/db/schema";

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
      ),
    )
    .limit(1);

  return row;
}

/** One run of this user's, or undefined — which is what another user's is. */
export async function findOwnedRun(
  userId: string,
  runId: string,
  tx: TransactionRunner = db,
): Promise<ImportRunRow | undefined> {
  const [row] = await tx
    .select({
      id: importRuns.id,
      status: importRuns.status,
      sourceName: importRuns.sourceName,
      startedAt: importRuns.startedAt,
      rowsSeen: importRuns.rowsSeen,
      rowsCreated: importRuns.rowsCreated,
      rowsSkipped: importRuns.rowsSkipped,
      rowsFailed: importRuns.rowsFailed,
      report: importRuns.report,
    })
    .from(importRuns)
    .where(
      and(
        eq(importRuns.id, runId),
        eq(importRuns.userId, userId),
        eq(importRuns.kind, "workout_history"),
      ),
    )
    .limit(1);

  return row;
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
  if (rows.length === 0) return;

  await tx.insert(workoutImportRecords).values(
    rows.map((row) => ({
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

/** Moves a set of records onto their session and set logs. */
export async function markRecordsImported(
  tx: TransactionRunner,
  updates: readonly {
    recordId: string;
    exerciseId: string;
    sessionId: string;
    setLogId: string;
  }[],
): Promise<void> {
  for (const update of updates) {
    await tx
      .update(workoutImportRecords)
      .set({
        status: "imported",
        exerciseId: update.exerciseId,
        sessionId: update.sessionId,
        setLogId: update.setLogId,
        error: null,
      })
      .where(eq(workoutImportRecords.id, update.recordId));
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
  if (recordIds.length === 0) return;

  await tx
    .update(workoutImportRecords)
    .set({ status: "skipped_duplicate", error })
    .where(inArray(workoutImportRecords.id, [...recordIds]));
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

/** Every answer this person has already given, by normalized source name. */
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
    .where(eq(exerciseNameMappings.userId, userId));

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
): Promise<Set<string>> {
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
  loadKg: string | null;
  reps: number | null;
  durationSeconds: number | null;
  distanceM: string | null;
  rpe: string | null;
  entryUnit: "kg" | "lb";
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
 * `day_name_snapshot` is written by a follow-up UPDATE rather than by the
 * INSERT because the insert trigger forces it to null for a session with no
 * planned day (migration 0008). The label the history list shows for an
 * imported workout is the file's workout name, which is exactly the
 * performed-history label that column holds — `startRecoveredSession` corrects
 * the same column the same way, for the same reason.
 *
 * Every set is `completed`: the file records what was done, and a set that was
 * not done is not in it. That is also what makes the sets visible to
 * `refreshSessionRecords`, which counts completed working sets only.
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
          .where(inArray(exercises.id, exerciseIds));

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
  });

  await tx
    .update(workoutSessions)
    .set({ dayNameSnapshot: input.title, dayNameSnapshotCaptured: true })
    .where(eq(workoutSessions.id, sessionId));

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

    if (exercise.sets.length === 0) continue;

    await tx.insert(setLogs).values(
      exercise.sets.map((set) => {
        const setLogId = uuidv7();
        setLogByRecord.set(set.recordId, setLogId);

        return {
          id: setLogId,
          exerciseLogId,
          setNumber: set.setNumber,
          isWarmup: set.isWarmup,
          completed: true,
          side: "both" as const,
          loadKg: set.loadKg,
          reps: set.reps,
          durationSeconds: set.durationSeconds,
          distanceM: set.distanceM,
          rpe: set.rpe,
          // Only ever RPE: the export has no notion of reps in reserve, and
          // storing a value under the wrong scale would misread the effort.
          effortScale: set.rpe === null ? null : ("rpe" as const),
          entryUnit: set.entryUnit,
          completedAt: input.completedAt,
        };
      }),
    );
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
 * Deletes a run: its sessions, then the run itself.
 *
 * The sessions go explicitly rather than by cascade — `workout_sessions
 * .import_run_id` is `set null`, so dropping the run alone would leave the
 * workouts behind, unattributed, in the history. Deleting the sessions cascades
 * to their logs, sets and estimates, and the records go with the run.
 *
 * Personal records are left alone. They are the current best per category, and
 * recomputing the whole history to unwind one is a different operation from
 * discarding an import; a record whose set is gone reads as a record from a
 * session the user removed, which is what actually happened.
 */
export async function deleteImportRun(
  tx: TransactionRunner,
  userId: string,
  runId: string,
): Promise<void> {
  const sessions = await tx
    .select({ id: workoutSessions.id })
    .from(workoutSessions)
    .where(
      and(eq(workoutSessions.importRunId, runId), eq(workoutSessions.userId, userId)),
    );

  if (sessions.length > 0) {
    await tx.delete(workoutSessions).where(
      inArray(
        workoutSessions.id,
        sessions.map((session) => session.id),
      ),
    );
  }

  await tx
    .delete(importRuns)
    .where(and(eq(importRuns.id, runId), eq(importRuns.userId, userId)));
}
