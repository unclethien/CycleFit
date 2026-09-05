import "server-only";
import { and, asc, desc, eq, gte, inArray, sql } from "drizzle-orm";

import type { MuscleRole } from "@/domain/muscles/body-regions";
import type { HistorySetRow } from "@/domain/progression/from-cyclefit";
import { db } from "@/server/db/client";
import {
  exerciseLogs,
  exercises,
  muscles,
  exerciseMuscles,
  setLogs,
  workoutSessions,
} from "@/server/db/schema";

/**
 * The aggregates behind `/stats`.
 *
 * Every one of them counts COMPLETED, non-warm-up sets. `start_session`
 * materializes a set row for every set the plan asked for, so an aggregate over
 * all rows would shade a heatmap by what was planned and colour a body map by
 * exercises the user opened and walked away from. Warm-ups are excluded for the
 * same reason the progression engine drops them: they are not training the
 * screen is being asked about.
 *
 * The arithmetic happens in SQL rather than in a page of TypeScript over the
 * whole history, per ARCHITECTURE.md — the heatmap alone spans half a year of
 * sessions, and a year of logs is not a payload.
 *
 * Ownership is a WHERE clause on `workout_sessions.user_id`, the same rule the
 * history reads follow: `exercise_logs` and `set_logs` carry no `user_id`, so
 * every query here joins up to the session and filters there.
 */

/** A completed, non-warm-up set of a session belonging to this user. */
const workingSetOf = (userId: string) =>
  and(
    eq(workoutSessions.userId, userId),
    eq(setLogs.completed, true),
    eq(setLogs.isWarmup, false),
  );

/**
 * The local calendar day a session belongs to.
 *
 * Bucketed in the zone the workout was RECORDED in, not the one the reader is
 * in now: `workout_sessions.timezone` is a snapshot for exactly this reason, and
 * a late Tuesday session in Chicago has no business moving to Wednesday because
 * the phone later flew to Berlin. Sessions written before that column existed
 * fall back to UTC, which is where their instants already were.
 */
const localDay = sql<string>`to_char(
  (${workoutSessions.startedAt} at time zone coalesce(${workoutSessions.timezone}, 'UTC'))::date,
  'YYYY-MM-DD'
)`;

export type HeatmapDay = {
  /** `YYYY-MM-DD` in the zone the session was recorded in. */
  date: string;
  sessions: number;
  sets: number;
  /**
   * Completed working volume in kilograms, load × reps.
   *
   * A set with no external load is weighed at the lifter's own bodyweight,
   * which is the same rule the post-workout summary applies
   * (`effectiveLoadKg` in `@/lib/workouts/workout-summary`). Without it a day
   * of pull-ups and dips would report zero volume, and the tile above the grid
   * would contradict the summary the lifter read an hour earlier.
   */
  volumeKg: number;
};

/**
 * Days with training in them, oldest first. Days without are simply absent —
 * the grid draws a square per date and looks each one up, so sending 180 zeroes
 * would only make the payload bigger.
 *
 * `sinceDay` is a local calendar date (`YYYY-MM-DD`), not an instant, because
 * the rows are local days and a window has to be measured in the same units as
 * the thing it bounds. An instant `weeks × 7` days back starts at whatever time
 * of day it happens to be now, which slices the oldest day in half and includes
 * days the grid has no square for — the tiles above the grid then count sets no
 * square shows. `gridStartDay` in `@/lib/stats/heatmap-grid` decides the
 * boundary, and the grid opens on the same date.
 */
export async function readHeatmap(
  userId: string,
  sinceDay: string,
): Promise<HeatmapDay[]> {
  const rows = await db
    .select({
      date: localDay,
      sessions: sql<number>`count(distinct ${workoutSessions.id})::int`,
      sets: sql<number>`count(*)::int`,
      volumeKg: sql<number>`coalesce(sum(
        (
          coalesce(${setLogs.loadKg}, ${setLogs.bodyweightKg}, 0)
            + coalesce(${setLogs.addedLoadKg}, 0)
            - coalesce(${setLogs.assistedLoadKg}, 0)
        ) * coalesce(${setLogs.reps}, 0)
      ), 0)::float8`,
    })
    .from(setLogs)
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .where(
      and(
        workingSetOf(userId),
        // Two filters for one boundary. The local-day comparison is the real
        // one; the instant is an index-friendly prefilter, kept a day wide of
        // it because no zone is more than fourteen hours from UTC, so a day
        // that qualifies can never start earlier than this.
        sql`${workoutSessions.startedAt} >= (${sinceDay}::date - interval '1 day')`,
        gte(localDay, sinceDay),
      ),
    )
    .groupBy(localDay)
    .orderBy(asc(localDay));

  return rows.map((row) => ({
    date: row.date,
    sessions: row.sessions,
    sets: row.sets,
    volumeKg: Math.round(row.volumeKg),
  }));
}

/** One exercise's muscle claim, with the sets it was trained for. */
export type MuscleLoadRow = {
  exerciseId: string;
  exerciseName: string;
  sets: number;
  muscleSlug: string;
  role: MuscleRole;
};

/**
 * Completed working sets per exercise in the window, joined to what each
 * exercise trains.
 *
 * The set count is per EXERCISE and repeats on that exercise's muscle rows, so
 * the caller can weigh the roles and fold them onto body regions without
 * counting one set once per muscle it touches. That folding is
 * `loadByRegion` in `@/domain/muscles/body-regions`, which is where the
 * anatomy lives; this query knows only how to count.
 */
export async function readMuscleLoad(
  userId: string,
  since: Date,
): Promise<MuscleLoadRow[]> {
  const perExercise = db
    .select({
      exerciseId: exerciseLogs.exerciseId,
      sets: sql<number>`count(*)::int`.as("sets"),
    })
    .from(setLogs)
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .where(and(workingSetOf(userId), gte(workoutSessions.startedAt, since)))
    .groupBy(exerciseLogs.exerciseId)
    .as("per_exercise");

  return (
    db
      .select({
        exerciseId: perExercise.exerciseId,
        exerciseName: exercises.name,
        sets: perExercise.sets,
        muscleSlug: muscles.slug,
        role: sql<MuscleRole>`${exerciseMuscles.role}`,
      })
      .from(perExercise)
      .innerJoin(exercises, eq(exercises.id, perExercise.exerciseId))
      // Inner, and that is load-bearing: an exercise with no muscle rows
      // contributes nothing to the map and disappears from it without a trace.
      // Two things keep that from silently eating someone's training — the
      // catalog import gives every exercise its muscles, and the custom-exercise
      // form requires at least one (`muscleSlugs` is `.min(1)` in
      // `@/lib/exercises/custom-exercise`). A third way of creating an exercise
      // has to satisfy the same rule or teach this query what to do with a set
      // that trains nothing nameable.
      .innerJoin(
        exerciseMuscles,
        eq(exerciseMuscles.exerciseId, perExercise.exerciseId),
      )
      .innerJoin(muscles, eq(muscles.id, exerciseMuscles.muscleId))
  );
}

export type LoggedExercise = {
  id: string;
  name: string;
  slug: string;
  modality: string;
  /** Sessions this exercise has completed working sets in. */
  sessions: number;
  /** ISO instant of the most recent of them, for "most recent first". */
  lastPerformedAt: string;
};

/**
 * The exercises this user has actually trained, most recently first.
 *
 * The progress chart's picker reads from here rather than from the catalog: a
 * curve of an exercise that was never performed is an empty chart, and offering
 * three thousand of them to find the four that have a line is not a picker.
 */
export async function readLoggedExercises(userId: string): Promise<LoggedExercise[]> {
  const rows = await db
    .select({
      id: exercises.id,
      name: exercises.name,
      slug: exercises.slug,
      modality: sql<string>`${exercises.modality}`,
      sessions: sql<number>`count(distinct ${workoutSessions.id})::int`,
      lastPerformedAt: sql<Date>`max(${workoutSessions.startedAt})`,
    })
    .from(setLogs)
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .innerJoin(exercises, eq(exercises.id, exerciseLogs.exerciseId))
    .where(workingSetOf(userId))
    .groupBy(exercises.id, exercises.name, exercises.slug, exercises.modality)
    .orderBy(sql`max(${workoutSessions.startedAt}) desc`);

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    slug: row.slug,
    modality: row.modality,
    sessions: row.sessions,
    lastPerformedAt: new Date(row.lastPerformedAt).toISOString(),
  }));
}

/**
 * How many sessions of one exercise a chart will read.
 *
 * A staple lift trained twice a week for three years is around three hundred
 * sessions and a few thousand set rows, and the curve is drawn on a phone. The
 * cap is on SESSIONS rather than rows so it maps onto what the chart plots —
 * one point each — and it matches the bound `findExerciseHistory` already puts
 * on the other per-exercise read.
 */
const MAX_CHART_SESSIONS = 200;

/**
 * Every completed set of one exercise, oldest first, over its most recent
 * `MAX_CHART_SESSIONS` sessions.
 *
 * Warm-ups included and flagged, unlike the aggregates above: the estimate
 * reader drops them itself through `toLoggedEntry`, and returning the same row
 * shape the progression engine already consumes is what lets the chart reuse
 * Phase 4's estimator rather than growing a second one.
 */
export async function readExerciseSets(
  userId: string,
  exerciseId: string,
): Promise<HistorySetRow[]> {
  // The sessions themselves first, newest back, so the cap counts workouts
  // rather than cutting one in half at an arbitrary set.
  const recent = db
    .selectDistinct({
      id: workoutSessions.id,
      startedAt: workoutSessions.startedAt,
    })
    .from(exerciseLogs)
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .where(
      and(eq(workoutSessions.userId, userId), eq(exerciseLogs.exerciseId, exerciseId)),
    )
    .orderBy(desc(workoutSessions.startedAt))
    .limit(MAX_CHART_SESSIONS)
    .as("recent");

  const rows = await db
    .select({
      exerciseId: exerciseLogs.exerciseId,
      sessionId: workoutSessions.id,
      startedAt: workoutSessions.startedAt,
      setNumber: setLogs.setNumber,
      isWarmup: setLogs.isWarmup,
      completed: setLogs.completed,
      loadKg: setLogs.loadKg,
      addedLoadKg: setLogs.addedLoadKg,
      assistedLoadKg: setLogs.assistedLoadKg,
      reps: setLogs.reps,
      durationSeconds: setLogs.durationSeconds,
      painFlag: exerciseLogs.painFlag,
    })
    .from(setLogs)
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .where(
      and(
        eq(workoutSessions.userId, userId),
        eq(exerciseLogs.exerciseId, exerciseId),
        eq(setLogs.completed, true),
        inArray(workoutSessions.id, db.select({ id: recent.id }).from(recent)),
      ),
    )
    .orderBy(asc(workoutSessions.startedAt), asc(setLogs.setNumber));

  return rows.map((row) => ({
    ...row,
    startedAt: new Date(row.startedAt).toISOString(),
  }));
}
