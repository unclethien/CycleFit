import "server-only";
import { and, asc, desc, eq, gte, inArray, sql } from "drizzle-orm";

import type { MuscleRole } from "@/domain/muscles/body-regions";
import type { HistorySetRow } from "@/domain/progression/from-cyclefit";
import type { StoredFormula } from "@/domain/records/e1rm";
import type { RecordCategory } from "@/domain/records/prs";
import {
  RECORD_UNITS,
  type RecordEntry,
  type RecordHistoryPoint,
} from "@/domain/stats/records";
import {
  bucketWeeklyVolume,
  type ExerciseWeekRow,
  type WeeklyVolumeRow,
} from "@/domain/stats/weekly-volume";
import { db } from "@/server/db/client";
import {
  bodyweightEntries,
  estimated1rms,
  exerciseLogs,
  exercises,
  muscles,
  exerciseMuscles,
  personalRecords,
  setLogs,
  workoutSessions,
} from "@/server/db/schema";
import { visibleExercisesFor } from "@/server/repositories/exercises";
import { parseNumeric } from "@/lib/numeric";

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
 * How far back the progress picker looks, in days, and how many lifts it lists.
 *
 * The picker answers "what am I training", and it used to answer by aggregating
 * every set the user had ever logged, so its cost grew with the whole history
 * for a list that is read at the top. A lift not trained for two years is not
 * one to chart from a picker, and the window keeps the read the size of recent
 * training. A lift outside it is still charted by anything that already knows
 * its id: the series route is not windowed. The row cap is a second guard for a
 * user who has trained an unusual number of distinct lifts inside the window.
 */
export const LOGGED_EXERCISE_WINDOW_DAYS = 730;
export const MAX_LOGGED_EXERCISES = 300;

/**
 * The exercises this user has trained within `LOGGED_EXERCISE_WINDOW_DAYS`, most
 * recently first, capped at `MAX_LOGGED_EXERCISES`.
 *
 * The progress chart's picker reads from here rather than from the catalog: a
 * curve of an exercise that was never performed is an empty chart, and offering
 * three thousand of them to find the four that have a line is not a picker.
 * `sessions` counts the sessions inside the window.
 */
export async function readLoggedExercises(
  userId: string,
  now: Date = new Date(),
): Promise<LoggedExercise[]> {
  const since = new Date(now.getTime() - LOGGED_EXERCISE_WINDOW_DAYS * 86_400_000);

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
    .where(
      and(
        workingSetOf(userId),
        visibleExercisesFor(userId),
        gte(workoutSessions.startedAt, since),
      ),
    )
    .groupBy(exercises.id, exercises.name, exercises.slug, exercises.modality)
    .orderBy(sql`max(${workoutSessions.startedAt}) desc`, asc(exercises.id))
    .limit(MAX_LOGGED_EXERCISES);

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

/**
 * The external load on one set: what was on the bar, what a belt added, less
 * what a machine took off. Null when the set carried no load column at all,
 * which is how a bodyweight set is told from one loaded to zero.
 */
function externalLoad(row: {
  loadKg: string | null;
  addedLoadKg: string | null;
  assistedLoadKg: string | null;
}): number | null {
  if (row.loadKg === null && row.addedLoadKg === null && row.assistedLoadKg === null) {
    return null;
  }
  return (
    (parseNumeric(row.loadKg) ?? 0) +
    (parseNumeric(row.addedLoadKg) ?? 0) -
    (parseNumeric(row.assistedLoadKg) ?? 0)
  );
}

/** How many records the timeline reads when the caller names no limit. */
const DEFAULT_RECORD_LIMIT = 50;

/**
 * This user's personal records, newest first, with the set that got there.
 *
 * `personal_records` holds the CURRENT best per exercise per category, so this
 * is a list of standing records ordered by when each was set — not an event
 * log. A record that was beaten is not here, because the row that held it was
 * replaced (DATA_MODEL.md "progression & records"); the timeline says "this is
 * where you are", which is the reading a lifter asks a records screen for.
 *
 * Nothing is recomputed. The value, its qualifier and the instant all come off
 * the stored row, and the achieving set is joined for its own numbers rather
 * than re-derived from the session around it.
 */
export async function readRecordTimeline(
  userId: string,
  options: { limit?: number } = {},
): Promise<RecordEntry[]> {
  const rows = await db
    .select({
      id: personalRecords.id,
      category: sql<RecordCategory>`${personalRecords.category}`,
      value: personalRecords.value,
      secondaryValue: personalRecords.secondaryValue,
      achievedAt: personalRecords.achievedAt,
      exerciseId: personalRecords.exerciseId,
      exerciseName: exercises.name,
      loadKg: setLogs.loadKg,
      addedLoadKg: setLogs.addedLoadKg,
      assistedLoadKg: setLogs.assistedLoadKg,
      reps: setLogs.reps,
      durationSeconds: setLogs.durationSeconds,
      distanceM: setLogs.distanceM,
    })
    .from(personalRecords)
    .innerJoin(exercises, eq(exercises.id, personalRecords.exerciseId))
    .innerJoin(setLogs, eq(setLogs.id, personalRecords.setLogId))
    .where(eq(personalRecords.userId, userId))
    .orderBy(desc(personalRecords.achievedAt))
    .limit(options.limit ?? DEFAULT_RECORD_LIMIT);

  return rows.map((row) => ({
    id: row.id,
    category: row.category,
    value: parseNumeric(row.value) ?? 0,
    secondaryValue: parseNumeric(row.secondaryValue),
    unit: RECORD_UNITS[row.category],
    achievedAt: new Date(row.achievedAt).toISOString(),
    exerciseId: row.exerciseId,
    exerciseName: row.exerciseName,
    setSummary: {
      loadKg: externalLoad(row),
      reps: row.reps,
      durationSeconds: row.durationSeconds,
      distanceM: parseNumeric(row.distanceM),
    },
  }));
}

/**
 * Every stored estimate for one exercise, oldest first.
 *
 * The progress curve marks its records from THIS, not from a running maximum
 * over the points it happens to be plotting: the curve is capped at
 * `MAX_CHART_SESSIONS`, so a record set before the cap exists in the data and
 * not in the series, and a maximum over a truncated series would mark its first
 * point as a record. `estimated_1rms` carries one row per qualifying set since
 * the day it was logged, which is the longer memory the markers need.
 *
 * Scoped twice on purpose — the estimate's own `user_id` and the session's.
 * They cannot disagree today, and the second predicate is what keeps that true
 * if a set is ever moved between sessions.
 */
export async function readExerciseRecordHistory(
  userId: string,
  exerciseId: string,
): Promise<RecordHistoryPoint[]> {
  const rows = await db
    .select({
      // The set's own instant, falling back to the session's: `completed_at` is
      // null on a row a backfill wrote from an older build.
      achievedAt: sql<Date>`coalesce(
        ${setLogs.completedAt}, ${workoutSessions.completedAt}, ${workoutSessions.startedAt}
      )`,
      e1rm: estimated1rms.valueKg,
      formula: sql<StoredFormula>`${estimated1rms.formula}`,
      loadKg: setLogs.loadKg,
      addedLoadKg: setLogs.addedLoadKg,
      assistedLoadKg: setLogs.assistedLoadKg,
      reps: setLogs.reps,
    })
    .from(estimated1rms)
    .innerJoin(setLogs, eq(setLogs.id, estimated1rms.setLogId))
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .where(
      and(
        eq(estimated1rms.userId, userId),
        eq(workoutSessions.userId, userId),
        eq(estimated1rms.exerciseId, exerciseId),
      ),
    )
    .orderBy(
      asc(
        sql`coalesce(${setLogs.completedAt}, ${workoutSessions.completedAt}, ${workoutSessions.startedAt})`,
      ),
    );

  return rows.map((row) => ({
    achievedAt: new Date(row.achievedAt).toISOString(),
    e1rm: parseNumeric(row.e1rm) ?? 0,
    weightKg: externalLoad(row) ?? 0,
    reps: row.reps,
    formula: row.formula,
  }));
}

/**
 * The Monday of the ISO week a session belongs to, in the zone it was recorded
 * in — the same reading `localDay` takes, one bucket wider. Postgres opens its
 * weeks on Monday, which is the ISO week the chart's columns are.
 */
const localWeek = sql<string>`to_char(
  date_trunc(
    'week',
    (${workoutSessions.startedAt} at time zone coalesce(${workoutSessions.timezone}, 'UTC'))::date
  ),
  'YYYY-MM-DD'
)`;

/**
 * Weekly training volume per body region, over completed sessions.
 *
 * Volume is load × reps in kilograms and the external load only — bodyweight is
 * NOT folded in, unlike the activity grid's tile. The two answer different
 * questions: the tile reports how much work a day held, while these bars are
 * compared week against week, and weighing a pull-up at the lifter's own mass
 * would put a hundred kilograms of "volume" into a week that added no load. So
 * a bodyweight set counts as a SET with no volume, and a hold or a run counts
 * as a set too — their reps are null, so their volume is zero without a special
 * case.
 *
 * `sinceDay` is a local calendar date, for the reason `readHeatmap` gives: a
 * window over local weeks measured as an instant slices the oldest week.
 *
 * Assisted work is floored at zero rather than subtracted from the week: a
 * machine taking 30 kg off a lifter is not negative training, and a stack of
 * bars is read as a total.
 */
export async function readWeeklyVolume(
  userId: string,
  sinceDay: string,
): Promise<WeeklyVolumeRow[]> {
  const perExercise = db
    .select({
      weekStart: localWeek.as("week_start"),
      exerciseId: exerciseLogs.exerciseId,
      volumeKg: sql<number>`coalesce(sum(
        greatest(
          coalesce(${setLogs.loadKg}, 0)
            + coalesce(${setLogs.addedLoadKg}, 0)
            - coalesce(${setLogs.assistedLoadKg}, 0),
          0
        ) * coalesce(${setLogs.reps}, 0)
      ), 0)::float8`.as("volume_kg"),
      sets: sql<number>`count(*)::int`.as("sets"),
    })
    .from(setLogs)
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .where(
      and(
        workingSetOf(userId),
        // Finished workouts only: an open session's sets are still being
        // logged, and a bar that grows while it is being read is not a trend.
        eq(workoutSessions.status, "completed"),
        // The instant is an index-friendly prefilter, a day wide of the real
        // local-day comparison — see `readHeatmap`.
        sql`${workoutSessions.startedAt} >= (${sinceDay}::date - interval '1 day')`,
        gte(localDay, sinceDay),
      ),
    )
    .groupBy(localWeek, exerciseLogs.exerciseId)
    .as("per_exercise");

  const rows: ExerciseWeekRow[] = await db
    .select({
      weekStart: perExercise.weekStart,
      exerciseId: perExercise.exerciseId,
      volumeKg: perExercise.volumeKg,
      sets: perExercise.sets,
      muscleSlug: muscles.slug,
      role: sql<MuscleRole>`${exerciseMuscles.role}`,
    })
    .from(perExercise)
    // Inner, with the same consequence `readMuscleLoad` documents: an exercise
    // with no muscle rows contributes nothing and vanishes without a trace.
    .innerJoin(exerciseMuscles, eq(exerciseMuscles.exerciseId, perExercise.exerciseId))
    .innerJoin(muscles, eq(muscles.id, exerciseMuscles.muscleId));

  return bucketWeeklyVolume(rows);
}

/** One weigh-in: the local calendar day it was taken on, and the kilograms. */
export type BodyweightPoint = { measuredOn: string; weightKg: number };

/**
 * The weigh-ins behind the Body tab's weight card, oldest first.
 *
 * Read newest-first and reversed once here, so a `limit` over a long history
 * keeps the recent end — the end the card is a reading of. `measured_on` is a
 * plain date written by the check-in applier in the writer's own zone, and it
 * is passed through as text for that reason: it is a calendar day, not an
 * instant, and turning it into one would move it.
 *
 * `weight_kg` is `parseNumeric(5,2)`, which Postgres hands back as text, so it is
 * cast in SQL the way the volume sums are — one place knows the column's type,
 * instead of every screen parsing its own numbers.
 */
export async function readBodyweightSeries(
  userId: string,
  limit: number,
): Promise<BodyweightPoint[]> {
  const rows = await db
    .select({
      measuredOn: bodyweightEntries.measuredOn,
      weightKg: sql<number>`${bodyweightEntries.weightKg}::float8`,
    })
    .from(bodyweightEntries)
    .where(eq(bodyweightEntries.userId, userId))
    .orderBy(desc(bodyweightEntries.measuredOn))
    .limit(limit);

  return rows.reverse();
}
