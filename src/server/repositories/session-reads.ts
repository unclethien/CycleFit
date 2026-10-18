import { chooseRowHistory, type RowHistory } from "@/domain/progression/starting-load";
import type { ExerciseTargetSnapshot } from "@/domain/workouts/exercise-target-snapshot";
import {
  readSessionStartContext,
  type SessionStartContext,
} from "@/domain/workouts/session-start-context";
import "server-only";
import {
  type AnyColumn,
  and,
  asc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { db, type TransactionRunner } from "@/server/db/client";
import {
  exerciseLogs,
  setLogs,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import { completedSetCount } from "@/server/repositories/trained-sessions";

export type PreviousSetRow = {
  exerciseId: string;
  sessionId: string;
  startedAt: Date;
  setLogId: string;
  setNumber: number;
  side: "both" | "left" | "right";
  isWarmup: boolean;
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
};

/**
 * The completed sets of each exercise's most recent COMPLETED session
 * (DATA_MODEL.md "Cross-cutting queries").
 *
 * `dense_rank` rather than a per-exercise query: the logger asks about every
 * exercise on today's plan at once, and one ranked pass is what keeps that a
 * single round trip. Ties break on the session id, matching the tiebreak every
 * other sort in this codebase carries — without it, two sessions started in the
 * same instant would return an arbitrary mixture of both.
 *
 * Active and abandoned sessions are excluded. Prefilling today's targets from a
 * workout that was walked out of halfway would quietly propose the abandoned
 * numbers as the standard to beat.
 */
export async function findPreviousPerformance(
  userId: string,
  exerciseIds: string[],
  tx: TransactionRunner = db,
): Promise<PreviousSetRow[]> {
  if (exerciseIds.length === 0) return [];

  const ranked = tx
    .select({
      exerciseId: exerciseLogs.exerciseId,
      // Aliased explicitly: `workout_sessions.id` and `set_logs.id` both
      // project as a bare "id", which the enclosing select cannot tell apart.
      sessionId: sql<string>`${workoutSessions.id}`.as("session_id"),
      startedAt: workoutSessions.startedAt,
      setLogId: sql<string>`${setLogs.id}`.as("set_log_id"),
      setNumber: setLogs.setNumber,
      side: setLogs.side,
      isWarmup: setLogs.isWarmup,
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
      rank: sql<number>`dense_rank() over (
        partition by ${exerciseLogs.exerciseId}
        order by ${workoutSessions.startedAt} desc, ${workoutSessions.id} desc
      )`.as("session_rank"),
    })
    .from(setLogs)
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .where(
      and(
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.status, "completed"),
        // An unticked set row carries no numbers to prefill from.
        eq(setLogs.completed, true),
        inArray(exerciseLogs.exerciseId, exerciseIds),
      ),
    )
    .as("ranked");

  // Selected wholesale rather than by re-listing all twenty columns. The
  // duplicate list was a drift hazard: adding a measurement to the inner select
  // and forgetting the outer one would drop it from every prefill silently. The
  // extra ranking column rides along unused.
  return tx
    .select()
    .from(ranked)
    .where(eq(ranked.rank, 1))
    .orderBy(ranked.exerciseId, ranked.setNumber, ranked.setLogId);
}

/** One set of one finished session, as the progression engine reads history. */
export type HistorySetRow = {
  exerciseLogId?: string;
  targetSnapshot?: unknown;
  side?: "both" | "left" | "right";
  exerciseId: string;
  sessionId: string;
  startedAt: Date;
  setNumber: number;
  isWarmup: boolean;
  completed: boolean;
  loadKg: string | null;
  addedLoadKg: string | null;
  assistedLoadKg: string | null;
  reps: number | null;
  durationSeconds: number | null;
  painFlag: boolean;
  /** Effort the set was rated with; RPE is converted from its numeric column. */
  rir: number | null;
  rpe: number | null;
};

/**
 * Every set of each exercise's last `sessionsPerExercise` COMPLETED sessions.
 *
 * The same ranked pass as `findPreviousPerformance`, differing in two ways
 * that are the whole point. It keeps several sessions, because a progression
 * rule that deloads after three misses has to see three sessions. And it keeps
 * UNTICKED working sets: "planned three, did two" is a miss the engine must
 * count, whereas the prefill query drops those rows because an unticked row has
 * no numbers to prefill from.
 */
export async function findExerciseHistory(
  userId: string,
  exerciseIds: string[],
  sessionsPerExercise: number,
  tx: TransactionRunner = db,
): Promise<HistorySetRow[]> {
  if (exerciseIds.length === 0 || sessionsPerExercise < 1) return [];

  const ranked = tx
    .select({
      ...historyColumns(),
      rank: sql<number>`dense_rank() over (
        partition by ${exerciseLogs.exerciseId}
        order by ${workoutSessions.startedAt} desc, ${workoutSessions.id} desc
      )`.as("session_rank"),
    })
    .from(exerciseLogs)
    .leftJoin(setLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .where(
      and(
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.status, "completed"),
        inArray(exerciseLogs.exerciseId, exerciseIds),
        latestOfRepeatedDay(tx),
      ),
    )
    .as("ranked");

  const rows = await tx
    .select()
    .from(ranked)
    .where(lte(ranked.rank, sessionsPerExercise))
    .orderBy(
      ranked.exerciseId,
      ranked.startedAt,
      ranked.sessionId,
      ranked.setNumber,
      ranked.setLogId,
    );

  return rows.map(({ rank: _rank, setLogId: _setLogId, rpe, ...row }) => ({
    ...row,
    rpe: rpe === null ? null : Number(rpe),
    setNumber: row.setNumber ?? 0,
    side: row.side ?? "both",
    isWarmup: row.isWarmup ?? false,
    completed: row.completed ?? false,
  }));
}

/**
 * Keeps one session per exercise, plan day and local date: when a day was
 * trained more than once on one date, only the latest finished session speaks
 * for it in the progression engine's history.
 *
 * "Start another" makes a same-day repeat a normal thing, and the engine reads
 * history as "the last N sessions". Without this a repeat would fill two of
 * three deload or miss slots with one day's work, and could set Kai's anchor to
 * a second, tired attempt. Both history queries share this one predicate so the
 * prescription and the coach cannot disagree about which session counts.
 *
 * The date is the plan date written when the session started, so a repeat that
 * runs past local midnight is still the same day of training, and a plan day
 * trained again on a later date once a plan edit moved it is another one. A
 * session that predates that column falls back to the date in the zone it
 * recorded. A session with no plan day (an ad-hoc workout) is its own day and
 * is never folded. Rank is by start time with the id as the tiebreak, the order
 * every other history sort here uses, and the later session must have
 * performed the same exercise to displace this one: a completed working set of
 * it, since every planned exercise gets a log row the moment a session starts.
 * A repeat that was ended with that exercise untouched is not a second go at
 * the day, and must not erase the real one.
 */
function latestOfRepeatedDay(tx: TransactionRunner) {
  const later = alias(workoutSessions, "later_session");
  const laterLog = alias(exerciseLogs, "later_exercise_log");
  const laterSet = alias(setLogs, "later_set_log");

  return or(
    isNull(workoutSessions.workoutDayId),
    notExists(
      tx
        .select({ one: sql`1` })
        .from(later)
        .innerJoin(laterLog, eq(laterLog.sessionId, later.id))
        .innerJoin(laterSet, eq(laterSet.exerciseLogId, laterLog.id))
        .where(
          and(
            eq(later.userId, workoutSessions.userId),
            eq(laterSet.completed, true),
            eq(laterSet.isWarmup, false),
            eq(later.workoutDayId, workoutSessions.workoutDayId),
            eq(later.status, "completed"),
            eq(laterLog.exerciseId, exerciseLogs.exerciseId),
            sql`(${later.startedAt}, ${later.id}) > (${workoutSessions.startedAt}, ${workoutSessions.id})`,
            sql`${trainedOn(later)} = ${trainedOn(workoutSessions)}`,
          ),
        ),
    ),
  );
}

/**
 * The calendar day a session counts as, for deciding whether two sessions of a
 * plan day are one training day.
 *
 * `coalesce` evaluates left to right and stops at the first value, so the zone
 * is only read for a session with no recorded plan date. There the zone is free
 * text from the device, and `at time zone` raises on a name Postgres does not
 * know, which would take the whole snapshot down with it; an unrecognised name
 * reads as UTC instead. The list of known names is an uncorrelated subquery,
 * built when first needed and not at all while every session has a plan date.
 */
function trainedOn(session: {
  originalPlannedFor: AnyColumn;
  startedAt: AnyColumn;
  timezone: AnyColumn;
}) {
  return sql`coalesce(
    ${session.originalPlannedFor},
    (${session.startedAt} at time zone case
      when ${session.timezone} = any(array(select name from pg_timezone_names))
      then ${session.timezone}
      else 'UTC'
    end)::date
  )`;
}

/**
 * The columns both history queries return, listed once. A measurement added to
 * one list and forgotten in the other would drop out of the progression engine's
 * view silently, which is the failure that kept the prefill query from sharing a
 * hand-copied list.
 */
function historyColumns() {
  return {
    exerciseId: exerciseLogs.exerciseId,
    exerciseLogId: exerciseLogs.id,
    targetSnapshot: exerciseLogs.targetSnapshot,
    side: setLogs.side,
    sessionId: sql<string>`${workoutSessions.id}`.as("session_id"),
    startedAt: workoutSessions.startedAt,
    setLogId: sql<string>`${setLogs.id}`.as("set_log_id"),
    setNumber: setLogs.setNumber,
    isWarmup: setLogs.isWarmup,
    completed: setLogs.completed,
    loadKg: setLogs.loadKg,
    addedLoadKg: setLogs.addedLoadKg,
    assistedLoadKg: setLogs.assistedLoadKg,
    reps: setLogs.reps,
    durationSeconds: setLogs.durationSeconds,
    rir: setLogs.rir,
    rpe: setLogs.rpe,
    painFlag: exerciseLogs.painFlag,
  };
}

/**
 * Each exercise's history as a planned row on a day called `dayName` reads it:
 * the last `sessionsPerExercise` finished sessions on a day of that name, or
 * when none of them performed the exercise, the last that many on any day. Only
 * sessions that started at or after `since` count, so an exercise last done
 * months ago has no history here at all.
 *
 * Ranked per exercise inside the name filter. `findExerciseHistory` takes the
 * newest eight of an exercise across every day, so filtering its result by name
 * could leave a day that was last run nine sessions ago with nothing. Two ranks
 * are computed instead — over all days, and over the same-named ones — and a row
 * is kept when it is inside either window.
 *
 * The day name is the one the session recorded when it ran (`captured` says the
 * column was written, since null is also a legitimate recorded name), falling
 * back to the day row for a session that predates the snapshot. Compared trimmed
 * and case-insensitively; "Pull" and "Pull A" are different days. A blank name
 * matches nothing. The clock is the caller's, never `now()`.
 */
export async function findRowHistory(
  userId: string,
  dayName: string | null,
  exerciseIds: string[],
  window: { since: Date; sessionsPerExercise: number },
  tx: TransactionRunner = db,
): Promise<Map<string, RowHistory>> {
  if (exerciseIds.length === 0 || window.sessionsPerExercise < 1) return new Map();

  const wanted = dayName?.trim() ?? "";
  const recordedName = sql`lower(trim(case
    when ${workoutSessions.dayNameSnapshotCaptured} then ${workoutSessions.dayNameSnapshot}
    else ${workoutDays.name}
  end))`;
  const sameDay = sql<boolean>`coalesce(${
    wanted === "" ? sql`false` : sql`${recordedName} = lower(${wanted})`
  }, false)`;

  const ranked = tx
    .select({
      ...historyColumns(),
      sameDay: sameDay.as("same_day"),
      rankAny: sql<number>`dense_rank() over (
        partition by ${exerciseLogs.exerciseId}
        order by ${workoutSessions.startedAt} desc, ${workoutSessions.id} desc
      )`.as("rank_any"),
      rankSame: sql<number>`dense_rank() over (
        partition by ${exerciseLogs.exerciseId}, ${sameDay}
        order by ${workoutSessions.startedAt} desc, ${workoutSessions.id} desc
      )`.as("rank_same"),
    })
    .from(exerciseLogs)
    .leftJoin(setLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .leftJoin(workoutDays, eq(workoutDays.id, workoutSessions.workoutDayId))
    .where(
      and(
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.status, "completed"),
        gte(workoutSessions.startedAt, window.since),
        inArray(exerciseLogs.exerciseId, exerciseIds),
        latestOfRepeatedDay(tx),
      ),
    )
    .as("ranked");

  const rows = await tx
    .select()
    .from(ranked)
    .where(
      or(
        lte(ranked.rankAny, window.sessionsPerExercise),
        and(ranked.sameDay, lte(ranked.rankSame, window.sessionsPerExercise)),
      ),
    )
    .orderBy(
      ranked.exerciseId,
      ranked.startedAt,
      ranked.sessionId,
      ranked.setNumber,
      ranked.setLogId,
    );

  return chooseRowHistory(
    rows.map(
      ({ rankAny: _any, rankSame: _same, setLogId: _setLogId, rpe, ...row }) => ({
        ...row,
        rpe: rpe === null ? null : Number(rpe),
        setNumber: row.setNumber ?? 0,
        side: row.side ?? "both",
        isWarmup: row.isWarmup ?? false,
        completed: row.completed ?? false,
      }),
    ),
  );
}

/** One exercise log of a finished session, as the pain read sees it. */
export type PainFlagRow = {
  exerciseId: string;
  sessionId: string;
  startedAt: Date;
  painFlag: boolean;
};

/**
 * The pain flag of every finished session in the window that logged one of
 * these exercises, with no regard for whether any set was ticked off. A user who
 * flags pain and stops has a flagged session with nothing performed, which
 * `findRowHistory` drops; this read keeps it, so the newest flag per exercise is
 * never lost to an empty session. A repeated plan day folds to its latest
 * session through the same predicate the history reads use.
 */
export async function findPainFlagRows(
  userId: string,
  exerciseIds: string[],
  since: Date,
  tx: TransactionRunner = db,
): Promise<PainFlagRow[]> {
  if (exerciseIds.length === 0) return [];
  return tx
    .select({
      exerciseId: exerciseLogs.exerciseId,
      sessionId: workoutSessions.id,
      startedAt: workoutSessions.startedAt,
      painFlag: exerciseLogs.painFlag,
    })
    .from(exerciseLogs)
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .where(
      and(
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.status, "completed"),
        gte(workoutSessions.startedAt, since),
        inArray(exerciseLogs.exerciseId, exerciseIds),
        latestOfRepeatedDay(tx),
      ),
    );
}

export type ActiveSessionRow = {
  startContext?: SessionStartContext | null | undefined;
  id: string;
  cycleId: string | null;
  workoutDayId: string | null;
  startedAt: Date;
  timezone: string | null;
  energy: number | null;
  soreness: number | null;
  notes: string | null;
};

export type SessionExerciseLogRow = {
  targetSnapshot?: ExerciseTargetSnapshot | null | undefined;
  id: string;
  plannedExerciseId: string | null;
  exerciseId: string;
  position: number;
  substituted: boolean;
  substitutionReason: string | null;
  painFlag: boolean;
  notes: string | null;
};

export type SessionSetLogRow = {
  id: string;
  exerciseLogId: string;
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

/**
 * Days of one cycle that were trained and brought to an end rather than
 * abandoned. A day done twice counts once: "sessions done" is how much of the
 * plan is behind the person, and a repeat is the same slice of it again. A
 * session with no day left (a plan edit removed it) still counts on its own.
 */
export async function countCompletedSessions(
  cycleId: string,
  tx: TransactionRunner = db,
): Promise<number> {
  const [row] = await tx
    .select({
      count: sql<number>`count(distinct coalesce(${workoutSessions.workoutDayId}::text, ${workoutSessions.id}::text))::int`,
    })
    .from(workoutSessions)
    .where(
      and(
        eq(workoutSessions.cycleId, cycleId),
        eq(workoutSessions.status, "completed"),
      ),
    );

  return row?.count ?? 0;
}

/**
 * When the user's finished sessions began, with the zone each was logged in,
 * so a caller can place them on the user's own calendar. Bounded by `since`:
 * the streak that reads these looks back a year at most.
 */
export async function findCompletedSessionStarts(
  userId: string,
  since: Date,
  tx: TransactionRunner = db,
): Promise<{ startedAt: Date; timezone: string | null }[]> {
  return tx
    .select({
      startedAt: workoutSessions.startedAt,
      timezone: workoutSessions.timezone,
    })
    .from(workoutSessions)
    .where(
      and(
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.status, "completed"),
        gte(workoutSessions.startedAt, since),
      ),
    );
}

/**
 * Every session of the user that began on one calendar day of their zone,
 * whatever it was logged against: a planned day of any cycle, or an ad-hoc
 * workout with none. The cycle-scoped plan context has neither another cycle's
 * sessions nor ad-hoc ones, so a question about a whole day has to read here.
 * Each carries its completed sets, so the caller can tell a workout that was
 * trained from one discarded with nothing logged.
 */
export async function findSessionsOn(
  userId: string,
  day: string,
  timeZone: string,
  tx: TransactionRunner = db,
): Promise<{ id: string; status: string; completedSets: number }[]> {
  return tx
    .select({
      id: workoutSessions.id,
      status: workoutSessions.status,
      completedSets: completedSetCount(),
    })
    .from(workoutSessions)
    .where(
      and(
        eq(workoutSessions.userId, userId),
        sql`(${workoutSessions.startedAt} at time zone ${timeZone})::date = ${day}::date`,
      ),
    )
    .orderBy(asc(workoutSessions.id));
}

export async function findActiveSession(
  userId: string,
  tx: TransactionRunner = db,
): Promise<ActiveSessionRow | undefined> {
  const [row] = await tx
    .select({
      id: workoutSessions.id,
      startContext: workoutSessions.startContext,
      cycleId: workoutSessions.cycleId,
      workoutDayId: workoutSessions.workoutDayId,
      startedAt: workoutSessions.startedAt,
      timezone: workoutSessions.timezone,
      energy: workoutSessions.energy,
      soreness: workoutSessions.soreness,
      notes: workoutSessions.notes,
    })
    .from(workoutSessions)
    .where(
      and(eq(workoutSessions.userId, userId), eq(workoutSessions.status, "active")),
    )
    .limit(1);

  return row
    ? { ...row, startContext: readSessionStartContext(row.startContext) }
    : row;
}

export async function findSessionExerciseLogs(
  sessionId: string,
  tx: TransactionRunner = db,
): Promise<SessionExerciseLogRow[]> {
  return tx
    .select({
      id: exerciseLogs.id,
      targetSnapshot: exerciseLogs.targetSnapshot,
      plannedExerciseId: exerciseLogs.plannedExerciseId,
      exerciseId: exerciseLogs.exerciseId,
      position: exerciseLogs.position,
      substituted: exerciseLogs.substituted,
      substitutionReason: exerciseLogs.substitutionReason,
      painFlag: exerciseLogs.painFlag,
      notes: exerciseLogs.notes,
    })
    .from(exerciseLogs)
    .where(eq(exerciseLogs.sessionId, sessionId))
    .orderBy(asc(exerciseLogs.position), asc(exerciseLogs.id));
}

/** Every set of a session, ordered so the client can group them as they come. */
export async function findSessionSetLogs(
  sessionId: string,
  tx: TransactionRunner = db,
): Promise<SessionSetLogRow[]> {
  return tx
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
    .where(eq(exerciseLogs.sessionId, sessionId))
    .orderBy(asc(setLogs.setNumber), asc(setLogs.side), asc(setLogs.id));
}
