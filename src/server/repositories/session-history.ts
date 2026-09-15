import {
  readExerciseTargetSnapshot,
  type ExerciseTargetSnapshot,
} from "@/domain/workouts/exercise-target-snapshot";
import {
  readSessionStartContext,
  type SessionStartContext,
} from "@/domain/workouts/session-start-context";
import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";

import { db } from "@/server/db/client";
import {
  exerciseLogs,
  exercises,
  setLogs,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";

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

/** Bounded rather than paginated: fourteen-day cycles, and MVP has no filters. */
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
  position: number;
  substituted: boolean;
  substitutionReason: string | null;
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
 * The user's workouts, newest first.
 *
 * Served by `workout_sessions_user_started_at_idx`, which exists for this query.
 * Ordered by `started_at` rather than `completed_at` because an abandoned
 * workout may carry either and a workout still under way carries no completion
 * at all — and the question the screen asks is "when did I train", which is when
 * it began.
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
export async function listRecentSessions(
  userId: string,
  limit: number = HISTORY_PAGE_SIZE,
): Promise<SessionSummary[]> {
  return db
    .select({
      id: workoutSessions.id,
      status: workoutSessions.status,
      startedAt: workoutSessions.startedAt,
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
      completedSetCount: sql<number>`(
        select count(*)::int from "set_logs" sl
        join "exercise_logs" el on el."id" = sl."exercise_log_id"
        where el."session_id" = "workout_sessions"."id" and sl."completed"
      )`,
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
    .where(eq(workoutSessions.userId, userId))
    .orderBy(desc(workoutSessions.startedAt), desc(workoutSessions.id))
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
      position: exerciseLogs.position,
      substituted: exerciseLogs.substituted,
      substitutionReason: exerciseLogs.substitutionReason,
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

  return {
    ...session,
    startContext: readSessionStartContext(session.startContext),
    exercises: logs.map((log) => ({
      ...log,
      targetSnapshot: readExerciseTargetSnapshot(log.targetSnapshot),
      sets: setsByLog.get(log.id) ?? [],
    })),
  };
}
