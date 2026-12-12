import type { StoredFormula } from "@/domain/records/e1rm";
import type { RecordCategory } from "@/domain/records/prs";

/**
 * Personal records as a screen reads them.
 *
 * Pure and browser-safe: the repository builds these rows out of stored
 * `personal_records` and `estimated_1rms`, and nothing here recomputes a
 * record. `@/domain/records/prs` owns what beats what; this module owns only
 * how a stored best is labelled, ranked and marked on a curve.
 *
 * Values stay in the unit their column stores — kilograms, reps, seconds,
 * metres, seconds per kilometre — because the reader's unit is a display
 * preference. `unit` on each row says which one, so the screen can convert the
 * loads and leave the rep counts alone.
 */

/** What the number on a record row is measured in, as stored. */
export type RecordUnit = "kg" | "reps" | "s" | "m" | "s/km" | "kg-assist";

export const RECORD_UNITS: Record<RecordCategory, RecordUnit> = {
  highest_load: "kg",
  highest_e1rm: "kg",
  most_reps_at_load: "reps",
  longest_duration: "s",
  longest_distance: "m",
  fastest_pace: "s/km",
  least_assistance: "kg-assist",
};

/**
 * What each category is called on screen.
 *
 * Said as an achievement rather than as a column name: the timeline is read as
 * a list of things that happened, so "Heaviest set" beats "highest_load" and
 * "Best estimate" keeps the promise §15 makes — an estimate is never presented
 * as a tested max.
 */
export const RECORD_LABELS: Record<RecordCategory, string> = {
  highest_load: "Heaviest set",
  highest_e1rm: "Best estimated 1RM",
  most_reps_at_load: "Most reps at a load",
  longest_duration: "Longest hold",
  longest_distance: "Furthest distance",
  fastest_pace: "Fastest pace",
  least_assistance: "Least assistance",
};

/**
 * Which standing best stands for a lift when only one is shown: the estimate
 * first, since that is what the progress chart draws, then whatever the lift
 * is measured by. The per-lift read ranks by this list in SQL; it lives here,
 * beside the categories it orders, so the screen and the query cannot each keep
 * an order of their own.
 */
export const BEST_CATEGORY_ORDER: readonly RecordCategory[] = [
  "highest_e1rm",
  "highest_load",
  "most_reps_at_load",
  "least_assistance",
  "longest_duration",
  "longest_distance",
  "fastest_pace",
];

/**
 * The set that got there, as its columns hold it.
 *
 * A formatted string would have to pick a unit, and the one unit a server read
 * cannot know is the reader's. So the pieces travel and the screen writes the
 * sentence, the same division `@/lib/stats/e1rm-series` keeps.
 */
export type RecordSetSummary = {
  /** External load: what was on the bar, belt included, assistance deducted. */
  loadKg: number | null;
  reps: number | null;
  durationSeconds: number | null;
  distanceM: number | null;
};

export type RecordEntry = {
  id: string;
  category: RecordCategory;
  /** In `unit`. Compare against nothing else — categories are incomparable. */
  value: number;
  /**
   * The qualifier a category needs: the load of `most_reps_at_load`, the reps
   * of `least_assistance`.
   */
  secondaryValue: number | null;
  unit: RecordUnit;
  /** ISO instant the set was performed. */
  achievedAt: string;
  exerciseId: string;
  exerciseName: string;
  setSummary: RecordSetSummary;
};

/** One stored estimate, as `readExerciseRecordHistory` returns it. */
export type RecordHistoryPoint = {
  /** ISO instant the set was performed. */
  achievedAt: string;
  /** The stored estimate in kilograms. */
  e1rm: number;
  weightKg: number;
  reps: number | null;
  /** Which formula produced it, kept per row so history is never rewritten. */
  formula: StoredFormula;
};

/**
 * The days on which a stored estimate beat every earlier one.
 *
 * Read from `estimated_1rms` rather than recomputed over the plotted points,
 * which is the whole reason the history is fetched: the curve is capped at the
 * most recent sessions, so a record set before that cap exists in the data and
 * not in the series — and a running maximum over a truncated series marks the
 * first plotted point as a record it is not.
 *
 * Days, because an estimate belongs to a set and a plotted point belongs to the
 * session around it; the two share a calendar day and not an instant. Ties do
 * not count, matching `beats`: repeating your best is not a new record.
 */
export function recordDaysOf(
  history: readonly Pick<RecordHistoryPoint, "achievedAt" | "e1rm">[],
): Set<string> {
  const days = new Set<string>();
  let running = 0;

  for (const point of [...history].sort((a, b) =>
    a.achievedAt.localeCompare(b.achievedAt),
  )) {
    if (!Number.isFinite(point.e1rm) || point.e1rm <= running) continue;
    running = point.e1rm;
    days.add(point.achievedAt.slice(0, 10));
  }

  return days;
}
