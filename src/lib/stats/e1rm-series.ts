import {
  groupHistory,
  toLoggedEntry,
  type HistorySetRow,
} from "@/domain/progression/from-cyclefit";
import type { LoggedSet } from "@/domain/progression/next-prescription";
import { bestEstimateOf } from "@/domain/progression/one-rm";

/**
 * One exercise's progress curve, session by session.
 *
 * Pure and browser-safe, so the route can compute it and a unit test can hand
 * in literals. Everything about the estimate itself comes from Phase 4:
 * `toLoggedEntry` drops warm-ups and resolves added and assisted load, and
 * `bestEstimateOf` applies Epley under its rep cap. Nothing here re-derives a
 * one-rep max.
 *
 * Loads stay in KILOGRAMS. The database stores kilograms, the estimator is
 * linear in the load, and the reader's unit is a display preference the chart
 * already knows — converting here would push a second unit into an endpoint
 * that has no business having an opinion about it.
 */

/**
 * What the curve is actually plotting.
 *
 * Chosen from the sets rather than from `exercises.modality`: an exercise filed
 * as bodyweight but logged with a dumbbell has an estimate, and one filed as
 * strength but only ever held has a duration. The order is the strength of the
 * reading — an estimated max says more than a rep count, and a rep count says
 * more than nothing.
 */
export type SeriesMetric = "e1rm" | "duration" | "reps";

export type SeriesPoint = {
  sessionId: string;
  /** ISO instant the session started. */
  performedAt: string;
  /** Kilograms for `e1rm`, seconds for `duration`, a count for `reps`. */
  value: number;
  /** The set behind an `e1rm` point, so the chart can say what produced it. */
  weightKg?: number;
  reps?: number;
  /** This point beat every point before it. */
  record: boolean;
};

export type ExerciseSeries = {
  metric: SeriesMetric;
  points: SeriesPoint[];
  /** The best point of the series, or null when there is none. */
  best: SeriesPoint | null;
};

/** The best completed rep count in one session, or null. */
function bestReps(sets: readonly LoggedSet[]): number | null {
  let best: number | null = null;
  for (const set of sets) {
    if (!set.done) continue;
    const reps = Number(set.reps);
    if (!Number.isFinite(reps) || reps <= 0) continue;
    if (best === null || reps > best) best = reps;
  }
  return best;
}

/** The longest completed hold in one session, or null. */
function bestSeconds(sets: readonly LoggedSet[]): number | null {
  let best: number | null = null;
  for (const set of sets) {
    if (!set.done) continue;
    const seconds = Number(set.seconds);
    if (!Number.isFinite(seconds) || seconds <= 0) continue;
    if (best === null || seconds > best) best = seconds;
  }
  return best;
}

/**
 * The metric the most sessions can actually supply.
 *
 * Not "any session has one": a single weighted entry — a mis-typed load, one
 * afternoon of loaded pull-ups in a year of bodyweight ones — would otherwise
 * flip the whole curve to estimated maxima and then plot the one point it can,
 * hiding a history the lifter really does have. Not "the newest session"
 * either, which fails the same way in the other direction. Counting sessions
 * means one anomaly stays one anomaly.
 *
 * Ties go to the stronger reading, so an exercise logged half with weight and
 * half without still plots the estimates.
 */
function pickMetric(sessions: readonly (readonly LoggedSet[])[]): SeriesMetric {
  const votes: Record<SeriesMetric, number> = { e1rm: 0, duration: 0, reps: 0 };
  for (const sets of sessions) {
    // One vote each, for the strongest reading that session supports. Counting
    // a weighted session under `reps` as well would make rep work win every
    // time, since almost every weighted set also has a rep count.
    if (bestEstimateOf(sets) !== null) votes.e1rm += 1;
    else if (bestSeconds(sets) !== null) votes.duration += 1;
    else if (bestReps(sets) !== null) votes.reps += 1;
  }
  if (votes.e1rm > 0 && votes.e1rm >= votes.duration && votes.e1rm >= votes.reps) {
    return "e1rm";
  }
  if (votes.duration > 0 && votes.duration >= votes.reps) return "duration";
  return "reps";
}

/**
 * Build the curve for one exercise from its history rows.
 *
 * Sessions that produce nothing for the chosen metric are left out rather than
 * plotted as zero: a session where every set was abandoned is not a session
 * where the lifter's max was nothing.
 */
export function buildExerciseSeries(
  rows: readonly HistorySetRow[],
  exerciseId: string,
): ExerciseSeries {
  const sessions = groupHistory(rows).get(exerciseId) ?? [];
  // "kg" because the rows are kilograms; `toLoggedEntry` converts, and metric
  // is the identity conversion.
  const entries = sessions.map((session) => ({
    session,
    sets: toLoggedEntry(session, "kg").sets,
  }));

  const metric = pickMetric(entries.map(({ sets }) => sets));

  const points: SeriesPoint[] = [];
  let running = 0;

  for (const { session, sets } of entries) {
    let point: Omit<SeriesPoint, "record"> | null = null;

    if (metric === "e1rm") {
      const best = bestEstimateOf(sets);
      if (best) {
        point = {
          sessionId: session.sessionId,
          performedAt: session.performedAt,
          value: best.estimate,
          weightKg: best.weight,
          reps: best.reps,
        };
      }
    } else {
      const value = metric === "duration" ? bestSeconds(sets) : bestReps(sets);
      if (value !== null) {
        point = {
          sessionId: session.sessionId,
          performedAt: session.performedAt,
          value,
        };
      }
    }

    if (!point) continue;
    // A record is strictly better than everything before it, so the first point
    // is always one and a repeat of the current best is not.
    const record = point.value > running;
    if (record) running = point.value;
    points.push({ ...point, record });
  }

  const best = points.reduce<SeriesPoint | null>(
    (winner, point) => (winner === null || point.value > winner.value ? point : winner),
    null,
  );

  return { metric, points, best };
}
