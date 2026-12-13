import {
  readExerciseTargetSnapshot,
  type ExerciseTargetSnapshot,
} from "@/domain/workouts/exercise-target-snapshot";
import {
  readSessionStartContext,
  type SessionStartContext,
} from "@/domain/workouts/session-start-context";
import "server-only";
import { and, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { takesLoad } from "@/server/repositories/exercise-load";
import { z } from "zod";

import { db } from "@/server/db/client";
import {
  exerciseLogs,
  exercises,
  setLogs,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import { completedSetCount } from "@/server/repositories/trained-sessions";

/**
 * Reading past workouts back (PRODUCT_SPEC §13 history routes, §27 journey 14).
 *
 * A SERVER read, and deliberately not part of the offline snapshot. §14 puts the
 * offline scope at the active workout rather than a replica of the database, and
 * a new snapshot key would make every snapshot cached by an earlier build read
 * back as "no cached workout" until one online refresh — a real cost, paid by
 * someone force-quitting into airplane mode, in exchange for a screen nobody
 * reads in a gym basement.
 *
 * The consequence is handled rather than accepted: a workout finished with no
 * network is on the phone and not here, so the history screen counts the queue
 * and says so. See `unsyncedEndedSessionIds`.
 *
 * Ownership is a WHERE clause on `user_id`, the same rule the appliers follow.
 * The detail read scopes the SESSION by user and every later query hangs off the
 * session id it returned, so there is no path to another user's logs even though
 * `exercise_logs` carries no `user_id` of its own.
 */

/** How many workouts one page of the history list holds. */
export const HISTORY_PAGE_SIZE = 50;

export type SessionSummary = {
  id: string;
  status: "active" | "completed" | "abandoned";
  startedAt: Date;
  completedAt: Date | null;
  /** The zone the workout happened in, not the current setting. */
  timezone: string | null;
  energy: number | null;
  soreness: number | null;
  /** The planned day's name, absent for an ad-hoc workout. */
  dayName: string | null;
  exerciseCount: number;
  completedSetCount: number;
  painFlagCount: number;
  /**
   * Read out of an export rather than logged here (`import_run_id` set).
   *
   * The list says so, because a workout the app never watched happen carries
   * whatever the exporting app recorded and nothing it did not — no check-in,
   * no pain flag, no rest timings. Everything else about it is an ordinary
   * session, which is why this is a label rather than a branch.
   */
  imported: boolean;
};

export type SessionDetailExercise = {
  id: string;
  targetSnapshot?: ExerciseTargetSnapshot | null;
  exerciseId: string;
  name: string;
  slug: string;
  modality: string;
  laterality: string | null;
  /**
   * The exercise's own assisted flag and whether its equipment puts a load on
   * it (`takesLoad`), read the way the logger reads them, so History says "No
   * weight" exactly where the logger did. Absent reads as not assisted and
   * loaded.
   */
  assisted?: boolean;
  takesLoad?: boolean;
  position: number;
  substituted: boolean;
  substitutionReason: string | null;
  /**
   * When the latest swap was made, on the clock a set's `completedAt` uses.
   * Only the latest: a later swap moves it forward, a swap back to the plan
   * keeps it, and none of them clears it. Null for a swap saved before the
   * moment was kept; absent reads the same.
   */
  substitutedAt?: Date | null;
  /**
   * The name of the exercise the captured targets were set for, when that is
   * not the exercise performed: after a swap, the one the plan asked for. Null
   * when no swap separates them or the exercise cannot be read.
   */
  plannedExerciseName?: string | null;
  painFlag: boolean;
  notes: string | null;
  sets: SessionDetailSet[];
};

export type SessionDetailSet = {
  id: string;
  setNumber: number;
  isWarmup: boolean;
  completed: boolean;
  side: "both" | "left" | "right";
  loadKg: string | null;
  addedLoadKg: string | null;
  assistedLoadKg: string | null;
  bodyweightKg: string | null;
  reps: number | null;
  durationSeconds: number | null;
  distanceM: string | null;
  speedKmh: string | null;
  inclinePct: string | null;
  rir: number | null;
  rpe: string | null;
  effortScale: "rir" | "rpe" | null;
  entryUnit: "lb" | "kg" | null;
  completedAt: Date | null;
};

export type SessionDetail = {
  id: string;
  status: "active" | "completed" | "abandoned";
  startedAt: Date;
  completedAt: Date | null;
  timezone: string | null;
  energy: number | null;
  soreness: number | null;
  notes: string | null;
  dayName: string | null;
  /**
   * The plan this workout froze when it began, when it recorded one.
   *
   * Read back here rather than re-derived from the logs, because it is the only
   * place that says what the day originally asked for: a session started with
   * an accepted time budget logs a subset on purpose, and without the context
   * the missing blocks are indistinguishable from work that was skipped. Null
   * for a workout started before contexts existed, or one that stored an
   * unreadable value.
   */
  startContext: SessionStartContext | null;
  exercises: SessionDetailExercise[];
};

/**
 * One page of the history list: workouts newest first, and the cursor of the
 * page after it, or null when this was the last.
 */
export type SessionPage = {
  sessions: SessionSummary[];
  nextCursor: string | null;
};

/**
 * The history cursor: `base64url(JSON { t, i })`, the last row's `started_at` as
 * Postgres' microsecond UTC text and its id.
 *
 * The instant is text out of SQL rather than a `Date` because a JavaScript date
 * stops at the millisecond and `started_at` does not: rounding it would make the
 * next page's `<` comparison skip or repeat the rows that share that
 * millisecond. It is opaque to the client and unsigned on purpose. It names a
 * position in the caller's own list, the query is filtered by owner regardless,
 * and the worst a forged one can do is start the caller's own list somewhere
 * else.
 */
const MAX_CURSOR_LENGTH = 256;
const CURSOR_SHAPE = /^[A-Za-z0-9_-]+$/;
const CURSOR_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.\d{6}Z$/;

const cursorSchema = z.strictObject({
  t: z.string().regex(CURSOR_INSTANT),
  i: z.uuid(),
});

type SessionPosition = z.infer<typeof cursorSchema>;

/**
 * Whether the instant names a real calendar moment. The shape alone admits the
 * 30th of February and hour 24, which `timestamptz` refuses with a driver error
 * or rolls into the next day; rebuilding the date and reading it back unchanged
 * refuses both before anything reaches SQL.
 */
function isCalendarInstant(value: string): boolean {
  if (!CURSOR_INSTANT.test(value)) return false;

  const rebuilt = new Date(`${value.slice(0, 19)}Z`);
  return (
    !Number.isNaN(rebuilt.getTime()) &&
    rebuilt.toISOString().slice(0, 19) === value.slice(0, 19)
  );
}

function writeCursor(position: SessionPosition): string {
  return Buffer.from(JSON.stringify(position)).toString("base64url");
}

/** The position a cursor names, or null for one the server could not have issued. */
function readCursor(cursor: string): SessionPosition | null {
  if (cursor.length > MAX_CURSOR_LENGTH || !CURSOR_SHAPE.test(cursor)) return null;

  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    return null;
  }

  const parsed = cursorSchema.safeParse(decoded);
  if (!parsed.success || !isCalendarInstant(parsed.data.t)) return null;

  // Re-encoded and compared, so a cursor that decodes to something valid by way
  // of padding or alternate spellings is still one the server did not write.
  return writeCursor(parsed.data) === cursor ? parsed.data : null;
}

/**
 * One page of the user's workouts, newest first, from `cursor` on.
 *
 * Keyset paging on `(started_at, id)`, the order the list is shown in and the
 * order `workout_sessions_user_started_at_idx` is built in, so each page costs
 * the page and not the history before it. An offset would also shift under the
 * reader as a workout finishes between two taps of "Load more".
 *
 * One row past the page is read to learn whether another page exists, and
 * dropped. `invalid_cursor` is a cursor the server could not have issued; it is
 * a refusal rather than a thrown driver error because the client holds one for
 * as long as the screen is open.
 */
export async function listSessionPage(
  userId: string,
  input: { cursor?: string | undefined; limit?: number } = {},
): Promise<{ ok: true; page: SessionPage } | { ok: false; reason: "invalid_cursor" }> {
  const limit = input.limit ?? HISTORY_PAGE_SIZE;

  let after: SessionPosition | null = null;
  if (input.cursor !== undefined) {
    after = readCursor(input.cursor);
    if (after === null) return { ok: false, reason: "invalid_cursor" };
  }

  const rows = await readSessionRows(userId, after, limit + 1);
  const kept = rows.slice(0, limit);
  const last = kept.at(-1);

  return {
    ok: true,
    page: {
      sessions: kept.map(({ cursorInstant: _cursorInstant, ...summary }) => summary),
      nextCursor:
        rows.length > limit && last !== undefined
          ? writeCursor({ t: last.cursorInstant, i: last.id })
          : null,
    },
  };
}

/**
 * The read behind a page: workouts newest first, strictly after `after`
 * when given, each carrying its position as `cursorInstant`.
 *
 * Served by `workout_sessions_user_started_at_idx`. Ordered by `started_at`
 * rather than `completed_at` because an abandoned workout may carry either and
 * a workout still under way carries no completion at all — and the question the
 * screen asks is "when did I train", which is when it began. The order and the
 * keyset comparison are written in the index's own terms (descending, nulls
 * last, the id as the final column) so the planner can walk the index and stop.
 *
 * An ACTIVE session is included rather than filtered out. It is a workout that
 * happened; hiding it would mean a user who force-quit mid-session and never
 * returned has no record of it anywhere, and the status column already says what
 * it is. The list is what the screen labels, not what it decides.
 *
 * The three counts are correlated subqueries rather than joins with a GROUP BY:
 * counting sets and exercises in one grouped query multiplies the exercise rows
 * by their sets, and the fix — count(distinct) over both — reads worse than
 * asking twice against an index. Table names are spelled out because Drizzle
 * renders a schema column reference bare inside raw SQL, which Postgres then
 * calls ambiguous; `listCycles` documents the same trap.
 */
async function readSessionRows(
  userId: string,
  after: SessionPosition | null,
  limit: number,
): Promise<Array<SessionSummary & { cursorInstant: string }>> {
  const beforeCursor: SQL | undefined =
    after === null
      ? undefined
      : sql`(${workoutSessions.startedAt}, ${workoutSessions.id}) < (${after.t}::timestamptz, ${after.i}::uuid)`;

  return db
    .select({
      id: workoutSessions.id,
      status: workoutSessions.status,
      startedAt: workoutSessions.startedAt,
      cursorInstant: sql<string>`to_char(
        ${workoutSessions.startedAt} at time zone 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
      )`,
      completedAt: workoutSessions.completedAt,
      timezone: workoutSessions.timezone,
      energy: workoutSessions.energy,
      soreness: workoutSessions.soreness,
      dayName: sql<string | null>`case
        when ${workoutSessions.dayNameSnapshotCaptured}
          then ${workoutSessions.dayNameSnapshot}
        else ${workoutDays.name}
      end`,
      exerciseCount: sql<number>`(
        select count(*)::int from "exercise_logs" el
        where el."session_id" = "workout_sessions"."id"
      )`,
      /**
       * Completed sets only, which is the honest number.
       *
       * `start_session` materializes a row for every set the plan asked for, so
       * counting them all would report a workout where one set was performed as
       * a workout of five.
       */
      completedSetCount: completedSetCount(),
      /** Surfaced in the list because §17 makes pain the thing not to bury. */
      painFlagCount: sql<number>`(
        select count(*)::int from "exercise_logs" el
        where el."session_id" = "workout_sessions"."id" and el."pain_flag"
      )`,
      /** A boolean rather than the run id: the list labels, it does not link. */
      imported: sql<boolean>`${workoutSessions.importRunId} is not null`,
    })
    .from(workoutSessions)
    .leftJoin(workoutDays, eq(workoutDays.id, workoutSessions.workoutDayId))
    .where(and(eq(workoutSessions.userId, userId), beforeCursor))
    .orderBy(
      sql`${workoutSessions.startedAt} desc nulls last`,
      sql`${workoutSessions.id} desc nulls last`,
    )
    .limit(limit);
}

/**
 * One workout in full, or null when it is not this user's.
 *
 * Three queries rather than one join, because a single query returning session
 * columns beside set rows repeats the session on every set and repeats the
 * exercise on every set of it. The session read is the one that carries
 * `user_id`, and it runs first: the other two key off the id it returned, so a
 * session belonging to someone else returns null here and no log query is ever
 * issued.
 */
export async function findSessionDetail(
  userId: string,
  sessionId: string,
): Promise<SessionDetail | null> {
  const [session] = await db
    .select({
      id: workoutSessions.id,
      status: workoutSessions.status,
      startedAt: workoutSessions.startedAt,
      completedAt: workoutSessions.completedAt,
      timezone: workoutSessions.timezone,
      energy: workoutSessions.energy,
      soreness: workoutSessions.soreness,
      notes: workoutSessions.notes,
      startContext: workoutSessions.startContext,
      dayName: sql<string | null>`case
        when ${workoutSessions.dayNameSnapshotCaptured}
          then ${workoutSessions.dayNameSnapshot}
        else ${workoutDays.name}
      end`,
    })
    .from(workoutSessions)
    .leftJoin(workoutDays, eq(workoutDays.id, workoutSessions.workoutDayId))
    .where(and(eq(workoutSessions.id, sessionId), eq(workoutSessions.userId, userId)))
    .limit(1);

  if (session === undefined) return null;

  /**
   * The exercise is joined rather than looked up per row, and INNER rather than
   * LEFT: `exercise_logs.exercise_id` is NOT NULL and its exercise is never
   * deleted (custom exercises deactivate), so a log with no exercise would be a
   * broken row rather than an unnamed one.
   */
  const logs = await db
    .select({
      id: exerciseLogs.id,
      exerciseId: exerciseLogs.exerciseId,
      name: sql<string>`coalesce(${exerciseLogs.exerciseNameSnapshot}, ${exercises.name})`,
      slug: sql<string>`coalesce(${exerciseLogs.exerciseSlugSnapshot}, ${exercises.slug})`,
      modality: sql<string>`coalesce(${exerciseLogs.exerciseModalitySnapshot}, ${exercises.modality})`,
      laterality: sql<
        string | null
      >`coalesce(${exerciseLogs.exerciseLateralitySnapshot}, ${exercises.laterality})`,
      assisted: exercises.assisted,
      takesLoad: takesLoad(sql`${exercises.id}`),
      position: exerciseLogs.position,
      substituted: exerciseLogs.substituted,
      substitutionReason: exerciseLogs.substitutionReason,
      substitutedAt: exerciseLogs.substitutedAt,
      targetSnapshot: exerciseLogs.targetSnapshot,
      painFlag: exerciseLogs.painFlag,
      notes: exerciseLogs.notes,
    })
    .from(exerciseLogs)
    .innerJoin(exercises, eq(exercises.id, exerciseLogs.exerciseId))
    .where(eq(exerciseLogs.sessionId, session.id))
    .orderBy(exerciseLogs.position, exerciseLogs.id);

  const sets = await db
    .select({
      id: setLogs.id,
      exerciseLogId: setLogs.exerciseLogId,
      setNumber: setLogs.setNumber,
      isWarmup: setLogs.isWarmup,
      completed: setLogs.completed,
      side: setLogs.side,
      loadKg: setLogs.loadKg,
      addedLoadKg: setLogs.addedLoadKg,
      assistedLoadKg: setLogs.assistedLoadKg,
      bodyweightKg: setLogs.bodyweightKg,
      reps: setLogs.reps,
      durationSeconds: setLogs.durationSeconds,
      distanceM: setLogs.distanceM,
      speedKmh: setLogs.speedKmh,
      inclinePct: setLogs.inclinePct,
      rir: setLogs.rir,
      rpe: setLogs.rpe,
      effortScale: setLogs.effortScale,
      entryUnit: setLogs.entryUnit,
      completedAt: setLogs.completedAt,
    })
    .from(setLogs)
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .where(eq(exerciseLogs.sessionId, session.id))
    // Side after set number, so a unilateral pair sharing a number reads
    // left-then-right rather than in whichever order they were inserted.
    .orderBy(setLogs.setNumber, setLogs.side, setLogs.id);

  const setsByLog = new Map<string, SessionDetailSet[]>();
  for (const { exerciseLogId, ...set } of sets) {
    const existing = setsByLog.get(exerciseLogId);
    if (existing === undefined) setsByLog.set(exerciseLogId, [set]);
    else existing.push(set);
  }

  const readLogs = logs.map((log) => ({
    ...log,
    targetSnapshot: readExerciseTargetSnapshot(log.targetSnapshot),
  }));
  const plannedNames = await findPlannedExerciseNames(userId, readLogs);

  return {
    ...session,
    startContext: readSessionStartContext(session.startContext),
    exercises: readLogs.map((log) => ({
      ...log,
      plannedExerciseName:
        log.targetSnapshot && log.targetSnapshot.exerciseId !== log.exerciseId
          ? (plannedNames.get(log.targetSnapshot.exerciseId) ?? null)
          : null,
      sets: setsByLog.get(log.id) ?? [],
    })),
  };
}

/**
 * The names of the exercises a workout's captured targets were set for where a
 * swap put another exercise in the slot. The capture names the planned
 * exercise by id, and exercises are never deleted (a custom one deactivates),
 * so it can still be read after the plan row it came from is gone. Only
 * built-in exercises and the user's own are read.
 */
async function findPlannedExerciseNames(
  userId: string,
  logs: readonly {
    exerciseId: string;
    targetSnapshot: ExerciseTargetSnapshot | null;
  }[],
): Promise<Map<string, string>> {
  const ids = [
    ...new Set(
      logs.flatMap((log) =>
        log.targetSnapshot && log.targetSnapshot.exerciseId !== log.exerciseId
          ? [log.targetSnapshot.exerciseId]
          : [],
      ),
    ),
  ];
  if (ids.length === 0) return new Map();

  const rows = await db
    .select({ id: exercises.id, name: exercises.name })
    .from(exercises)
    .where(
      and(
        inArray(exercises.id, ids),
        or(isNull(exercises.createdBy), eq(exercises.createdBy, userId)),
      ),
    );
  return new Map(rows.map((row) => [row.id, row.name]));
}

/**
 * One performed set of a finished or abandoned workout, with the exercise and
 * workout it belongs to: a row of the history download.
 *
 * Numeric columns stay as Postgres' text, as everywhere else in this file;
 * the export turns them into numbers.
 */
export type ExportedSet = {
  sessionId: string;
  sessionStatus: "completed" | "abandoned";
  startedAt: Date;
  /** The zone the workout happened in, not the current setting. */
  timezone: string | null;
  /** The planned day's name, absent for an ad-hoc workout. */
  dayName: string | null;
  sessionNotes: string | null;
  exerciseName: string;
  exercisePosition: number;
  exerciseNotes: string | null;
  setNumber: number;
  side: "both" | "left" | "right";
  isWarmup: boolean;
  loadKg: string | null;
  addedLoadKg: string | null;
  assistedLoadKg: string | null;
  bodyweightKg: string | null;
  entryUnit: "lb" | "kg" | null;
  reps: number | null;
  durationSeconds: number | null;
  distanceM: string | null;
  speedKmh: string | null;
  inclinePct: string | null;
  rir: number | null;
  rpe: string | null;
};

/**
 * Every set the user performed in a finished or abandoned workout, oldest
 * workout first: what the history download writes out.
 *
 * One query over the whole history rather than the list's pages and the
 * detail's three reads per workout. A household's entire set history is tens
 * of thousands of rows at most, which one query and one string hold easily,
 * and a single statement reads one consistent snapshot, so the file cannot mix
 * a workout from before an edit with one from after it.
 *
 * Ownership is the session's `user_id`, and the logs and sets are reached only
 * by joining from it, the same rule `findSessionDetail` follows.
 *
 * A workout still under way is left out: it is not finished, and its sets may
 * still change. So is a set with `completed = false`, which is a row the plan
 * materialized at the start and nobody performed. An abandoned workout's
 * performed sets are kept; they were trained.
 *
 * The order is stable from one download to the next: workout start, then the
 * session id for two workouts that share an instant, exercise position, set
 * number, and side, so a unilateral pair reads left then right as the detail
 * screen shows it. The ids at the end only break ties the data should not have.
 */
export async function listExportedSets(userId: string): Promise<ExportedSet[]> {
  const rows = await db
    .select({
      sessionId: workoutSessions.id,
      sessionStatus: workoutSessions.status,
      startedAt: workoutSessions.startedAt,
      timezone: workoutSessions.timezone,
      dayName: sql<string | null>`case
        when ${workoutSessions.dayNameSnapshotCaptured}
          then ${workoutSessions.dayNameSnapshot}
        else ${workoutDays.name}
      end`,
      sessionNotes: workoutSessions.notes,
      exerciseName: exerciseLogs.exerciseNameSnapshot,
      exercisePosition: exerciseLogs.position,
      exerciseNotes: exerciseLogs.notes,
      setNumber: setLogs.setNumber,
      side: setLogs.side,
      isWarmup: setLogs.isWarmup,
      loadKg: setLogs.loadKg,
      addedLoadKg: setLogs.addedLoadKg,
      assistedLoadKg: setLogs.assistedLoadKg,
      bodyweightKg: setLogs.bodyweightKg,
      entryUnit: setLogs.entryUnit,
      reps: setLogs.reps,
      durationSeconds: setLogs.durationSeconds,
      distanceM: setLogs.distanceM,
      speedKmh: setLogs.speedKmh,
      inclinePct: setLogs.inclinePct,
      rir: setLogs.rir,
      rpe: setLogs.rpe,
    })
    .from(workoutSessions)
    .innerJoin(exerciseLogs, eq(exerciseLogs.sessionId, workoutSessions.id))
    .innerJoin(setLogs, eq(setLogs.exerciseLogId, exerciseLogs.id))
    .leftJoin(workoutDays, eq(workoutDays.id, workoutSessions.workoutDayId))
    .where(
      and(
        eq(workoutSessions.userId, userId),
        inArray(workoutSessions.status, ["completed", "abandoned"]),
        eq(setLogs.completed, true),
      ),
    )
    .orderBy(
      workoutSessions.startedAt,
      workoutSessions.id,
      exerciseLogs.position,
      exerciseLogs.id,
      setLogs.setNumber,
      setLogs.side,
      setLogs.id,
    );

  return rows.map((row) => {
    // The WHERE clause already says so; narrowed here so the type says it too.
    if (row.sessionStatus === "active") {
      throw new Error("The export read returned a workout still under way.");
    }
    return { ...row, sessionStatus: row.sessionStatus };
  });
}
