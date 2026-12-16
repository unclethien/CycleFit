import "server-only";
import { and, asc, desc, eq, gte, inArray, sql, type SQL } from "drizzle-orm";

import type { MuscleRole } from "@/domain/muscles/body-regions";
import type { HistorySetRow } from "@/domain/progression/from-cyclefit";
import type { StoredFormula } from "@/domain/records/e1rm";
import type { RecordCategory } from "@/domain/records/prs";
import {
  BEST_CATEGORY_ORDER,
  RECORD_UNITS,
  type RecordEntry,
  type RecordHistoryPoint,
} from "@/domain/stats/records";
import { VOLUME_WORKOUT_STATUSES } from "@/domain/stats/volume";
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
 * Every one of them reads COMPLETED sets. `start_session` materializes a set
 * row for every set the plan asked for, so an aggregate over all rows would
 * shade a heatmap by what was planned and colour a body map by exercises the
 * user opened and walked away from.
 *
 * Counts of sets and workouts include warm-ups, by the rule the logger, the
 * finish sheet and History count by (PRODUCT_SPEC "Counting sets"): a warm-up
 * counts like any set, so a day with only warm-ups on it is a day trained.
 * Anything measured by load reads working sets only — volume, records and the
 * estimated-1RM curve — for the reason the progression engine drops warm-ups:
 * their load is not the lift's.
 *
 * The arithmetic happens in SQL rather than in a page of TypeScript over the
 * whole history, per ARCHITECTURE.md — the heatmap alone spans half a year of
 * sessions, and a year of logs is not a payload.
 *
 * Ownership is a WHERE clause on `workout_sessions.user_id`, the same rule the
 * history reads follow: `exercise_logs` and `set_logs` carry no `user_id`, so
 * every query here joins up to the session and filters there.
 */

/** A completed set, warm-ups included, of a session belonging to this user. */
const completedSetOf = (userId: string) =>
  and(eq(workoutSessions.userId, userId), eq(setLogs.completed, true));

/** A working set: what volume and every load-measured figure read. */
const isWorkingSet = eq(setLogs.isWarmup, false);

/**
 * Sets, not rows, among the rows `completedSetOf` keeps: a set is one exercise
 * log's set number, so a one-sided set's left and right rows are one set, and
 * it counts only once no side of it is left undone. The rule `setTally` and
 * `completedSetCount()` count by, so Stats and History agree. Volume still sums
 * the rows: a side that was lifted moved its load.
 *
 * The tables are named literally, as `completedSetCount()` names them: the
 * inner `set_logs` is aliased, and the outer columns must stay qualified.
 */
const wholeSet = sql`not exists (
    select 1 from "set_logs" side
    where side."exercise_log_id" = "set_logs"."exercise_log_id"
      and side."set_number" = "set_logs"."set_number"
      and not side."completed"
  )`;

const setCount = () =>
  sql<number>`count(distinct ("set_logs"."exercise_log_id", "set_logs"."set_number")) filter (where ${wholeSet})::int`;

/**
 * Workouts by the same rule: one counts on a day only with a whole set on it,
 * so a workout left with one side of a set ticked does not add to a day that
 * another workout put on the grid.
 */
const sessionCount = () =>
  sql<number>`count(distinct ${workoutSessions.id}) filter (where ${wholeSet})::int`;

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

/**
 * Kilograms of volume one set contributes: (load + added) × reps.
 *
 * The SQL form of `setVolumeKg` in `@/domain/stats/volume`, which holds the
 * one volume rule and says why bodyweight and assistance add nothing. Summed
 * only together with `countsTowardVolume` and only over working sets
 * (`volumeKgSum`), so every read counts the same sets.
 */
const setVolumeKg = sql`(
  coalesce(${setLogs.loadKg}, 0) + coalesce(${setLogs.addedLoadKg}, 0)
) * coalesce(${setLogs.reps}, 0)`;

/**
 * The workout statuses whose sets count toward volume, as a condition:
 * `VOLUME_WORKOUT_STATUSES`, finished workouts only.
 */
const countsTowardVolume = inArray(workoutSessions.status, [
  ...VOLUME_WORKOUT_STATUSES,
]);

/**
 * The volume of the rows in a group, working sets only: the rows beside them
 * include warm-ups, which the counts take and volume does not. `where` narrows
 * it further, as the grid does to finished workouts.
 */
const volumeKgSum = (where?: SQL) =>
  sql<number>`coalesce(sum(${setVolumeKg}) filter (where ${isWorkingSet}${where ? sql` and ${where}` : sql``}), 0)::float8`;

export type HeatmapDay = {
  /** `YYYY-MM-DD` in the zone the session was recorded in. */
  date: string;
  sessions: number;
  sets: number;
  /**
   * Volume in kilograms by the one rule in `@/domain/stats/volume`: finished
   * workouts only, even though `sessions` and `sets` count every workout of the
   * day, because the grid shows activity and an abandoned or open workout was
   * still activity. The post-workout summary, the weekly bars and the trend
   * apply the same rule, so the tile agrees with each of them.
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
      sessions: sessionCount(),
      sets: setCount(),
      volumeKg: volumeKgSum(countsTowardVolume),
    })
    .from(setLogs)
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .where(
      and(
        completedSetOf(userId),
        // Two filters for one boundary. The local-day comparison is the real
        // one; the instant is an index-friendly prefilter, kept a day wide of
        // it because no zone is more than fourteen hours from UTC, so a day
        // that qualifies can never start earlier than this.
        sql`${workoutSessions.startedAt} >= (${sinceDay}::date - interval '1 day')`,
        gte(localDay, sinceDay),
      ),
    )
    .groupBy(localDay)
    // A day whose ticked rows are only lone sides holds no whole set: it is
    // not a day with training in it, so its square, the Sessions tile and the
    // week streak all leave it out alike.
    .having(sql`${setCount()} > 0`)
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
 * Completed sets per exercise in the window, warm-ups included, joined to what
 * each exercise trains. An exercise with no whole set in the window is left
 * out, so a lone side ticked shows on no region and in no region's list.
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
      sets: setCount().as("sets"),
    })
    .from(setLogs)
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .where(and(completedSetOf(userId), gte(workoutSessions.startedAt, since)))
    .groupBy(exerciseLogs.exerciseId)
    .having(sql`${setCount()} > 0`)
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
  /**
   * Workouts with a whole set of this exercise in them, warm-ups included: the
   * rule every other workout count on Stats follows.
   */
  sessions: number;
  /** ISO instant of the most recent of them, for "most recent first". */
  lastPerformedAt: string;
};

/**
 * How many lifts the progress picker lists.
 *
 * The picker answers "what am I training" and is read at the top of the screen,
 * so it stops at the most recently trained lifts rather than listing every lift
 * a long history has ever touched. No lift is hidden by its age: only the ones
 * past this many, and the response says so (`truncated`) so the screen can. A
 * lift outside the list is still charted by anything that already knows its id:
 * the series route is not capped this way.
 */
export const MAX_LOGGED_EXERCISES = 300;

export type LoggedExercises = {
  exercises: LoggedExercise[];
  /** More lifts were trained than the list holds; the oldest are left out. */
  truncated: boolean;
};

/**
 * The exercises this user has trained, most recently first, capped at
 * `MAX_LOGGED_EXERCISES`.
 *
 * The progress chart's picker reads from here rather than from the catalog: a
 * curve of an exercise that was never performed is an empty chart, and offering
 * three thousand of them to find the four that have a line is not a picker. So
 * a lift is listed only once it has a completed working row (a lone side
 * counts), the only kind the curve plots; a lift only ever warmed up has no
 * line to show. Once listed,
 * `sessions` counts every workout of the lift's history by the counting rule,
 * warm-ups included, so a workout where it was only warmed up still counts.
 */
export async function readLoggedExercises(userId: string): Promise<LoggedExercises> {
  const rows = await db
    .select({
      id: exercises.id,
      name: exercises.name,
      slug: exercises.slug,
      modality: sql<string>`${exercises.modality}`,
      sessions: sessionCount(),
      lastPerformedAt: sql<Date>`max(${workoutSessions.startedAt}) filter (where ${wholeSet})`,
    })
    .from(setLogs)
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .innerJoin(exercises, eq(exercises.id, exerciseLogs.exerciseId))
    .where(and(completedSetOf(userId), visibleExercisesFor(userId)))
    .groupBy(exercises.id, exercises.name, exercises.slug, exercises.modality)
    .having(and(sql`bool_or(${isWorkingSet})`, sql`${setCount()} > 0`))
    .orderBy(
      sql`max(${workoutSessions.startedAt}) filter (where ${wholeSet}) desc`,
      asc(exercises.id),
    )
    // One past the cap says whether the list was cut, without a second count.
    .limit(MAX_LOGGED_EXERCISES + 1);

  return {
    exercises: rows.slice(0, MAX_LOGGED_EXERCISES).map((row) => ({
      id: row.id,
      name: row.name,
      slug: row.slug,
      modality: row.modality,
      sessions: row.sessions,
      lastPerformedAt: new Date(row.lastPerformedAt).toISOString(),
    })),
    truncated: rows.length > MAX_LOGGED_EXERCISES,
  };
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

/** A stored record and the set that got there, as both readers select them. */
const recordColumns = {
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
};

type RecordRow = {
  id: string;
  category: RecordCategory;
  value: string;
  secondaryValue: string | null;
  achievedAt: Date;
  exerciseId: string;
  exerciseName: string;
  loadKg: string | null;
  addedLoadKg: string | null;
  assistedLoadKg: string | null;
  reps: number | null;
  durationSeconds: number | null;
  distanceM: string | null;
};

function toRecordEntry(row: RecordRow): RecordEntry {
  return {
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
  };
}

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
 *
 * The list is capped, so nothing that needs every record may be derived from
 * it: the count is `countRecordsSince` and each lift's best `readBestPerLift`.
 */
export async function readRecordTimeline(
  userId: string,
  options: { limit?: number } = {},
): Promise<RecordEntry[]> {
  const rows = await db
    .select(recordColumns)
    .from(personalRecords)
    .innerJoin(exercises, eq(exercises.id, personalRecords.exerciseId))
    .innerJoin(setLogs, eq(setLogs.id, personalRecords.setLogId))
    .where(eq(personalRecords.userId, userId))
    .orderBy(desc(personalRecords.achievedAt))
    .limit(options.limit ?? DEFAULT_RECORD_LIMIT);

  return rows.map(toRecordEntry);
}

/**
 * How many standing records this user set on or after `sinceDay`.
 *
 * The day is compared as the record's UTC calendar date, which is what the
 * timeline's ISO strings show (`achievedAt.slice(0, 10)`), so the count and
 * the list beside it agree about every record. "UTC date on or after D" is
 * written as the instant midnight UTC opening D: the same boundary, compared
 * with the stored instant as it is. Only this user's rows are read, through the
 * user prefix of the table's unique key. The window itself comes from the activity
 * grid and is measured in whole local days, so a record set within hours of
 * the boundary can fall on either side of it by a day — the honest cost of
 * counting days in a table of instants, and invisible in a count of records.
 */
export async function countRecordsSince(
  userId: string,
  sinceDay: string,
): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(personalRecords)
    .where(
      and(
        eq(personalRecords.userId, userId),
        sql`${personalRecords.achievedAt} >= (${sinceDay}::date::timestamp at time zone 'UTC')`,
      ),
    );

  return row?.count ?? 0;
}

/** A category's place in `BEST_CATEGORY_ORDER`, one-based, for ranking in SQL. */
const bestCategoryRank = sql`array_position(
  array[${sql.join(
    BEST_CATEGORY_ORDER.map((category) => sql`${category}`),
    sql`, `,
  )}]::text[],
  ${personalRecords.category}::text
)`;

/**
 * One standing best per lift this user holds a record for: the one ranked
 * first by `BEST_CATEGORY_ORDER`, however long ago it was set.
 *
 * Read on its own rather than picked out of the timeline, because the timeline
 * is capped at the newest records and a lift's best estimate can be older than
 * all of them while a lighter single set last week still is not. A lift has at
 * most one row per category, so the rank alone decides; the list is bounded by
 * the lifts this user has records for.
 */
export async function readBestPerLift(userId: string): Promise<RecordEntry[]> {
  const rows = await db
    .selectDistinctOn([personalRecords.exerciseId], recordColumns)
    .from(personalRecords)
    .innerJoin(exercises, eq(exercises.id, personalRecords.exerciseId))
    .innerJoin(setLogs, eq(setLogs.id, personalRecords.setLogId))
    .where(eq(personalRecords.userId, userId))
    .orderBy(personalRecords.exerciseId, bestCategoryRank);

  return rows.map(toRecordEntry);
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
 * Weekly training volume per body region, by the one rule in
 * `@/domain/stats/volume`: finished workouts only.
 *
 * Volume is (load + added) × reps in kilograms, the same `setVolumeKg` the
 * activity grid's tile sums, so the bars and the tile cannot disagree. Bodyweight
 * is not folded in and assistance is not subtracted: a bodyweight or assisted
 * set counts as a SET with no volume, and a hold or a run counts as a set too —
 * their reps are null, so their volume is zero without a special case. A
 * warm-up counts as a set and adds no volume, as the volume rule says.
 *
 * `sinceDay` is a local calendar date, for the reason `readHeatmap` gives: a
 * window over local weeks measured as an instant slices the oldest week.
 */
export async function readWeeklyVolume(
  userId: string,
  sinceDay: string,
): Promise<WeeklyVolumeRow[]> {
  const perExercise = db
    .select({
      weekStart: localWeek.as("week_start"),
      exerciseId: exerciseLogs.exerciseId,
      volumeKg: volumeKgSum().as("volume_kg"),
      sets: setCount().as("sets"),
    })
    .from(setLogs)
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .where(
      and(
        completedSetOf(userId),
        // The volume rule's workouts: finished ones only.
        countsTowardVolume,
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
 * `weight_kg` is `numeric(5,2)`, which Postgres hands back as text, so it is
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
