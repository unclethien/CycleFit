import {
  type AllowedActionKind,
  type AllowedActionScope,
  type ReviewExerciseStatus,
  type REVIEW_MISSING_DATA,
} from "@/lib/reviews/contract";
import { KIND_CHIP } from "@/lib/progression/why-copy";

/**
 * The words the review screen puts on the engine's vocabulary.
 *
 * Every map here is a total `Record`, so a kind, scope, status or missing-datum
 * added to the contract lands as a type error rather than as a blank row on
 * screen. The explanations themselves are never written here — they come from
 * the review, because they carry numbers only the engine knows.
 */

/**
 * One move, named as a person would ask for it.
 *
 * `decrease_weight` reads as "Deload" rather than "take weight off" because a
 * timed exercise's deload is reported under the same kind (the engine shortens
 * the hold), and "take weight off" would be a lie about a plank.
 */
export const ALLOWED_ACTION_LABELS: Record<AllowedActionKind, string> = {
  keep: "Keep the same targets",
  increase_repetitions: "Add reps",
  increase_weight: "Add weight",
  decrease_weight: "Deload",
  increase_sets: "Add a set",
  decrease_sets: "Drop a set",
  change_rep_range: "Change the rep range",
  substitute_exercise: "Swap the exercise",
  move_workout: "Move the workout",
  shorten_workout: "Shorten the workout",
  add_recovery: "Add a recovery day",
  introduce_inspiration_exercise: "Try something new",
  refresh_exercise: "Refresh this exercise",
  no_change: "Leave it as it is",
};

/** What an action applies to, as the heading above its group. */
export const ALLOWED_ACTION_SCOPE_LABELS: Record<AllowedActionScope, string> = {
  exercise: "Per exercise",
  workout_day: "Per workout day",
  cycle: "The whole cycle",
};

/**
 * The chip beside an exercise's name.
 *
 * The four progression kinds keep the logger's own glyphs so the same word
 * means the same thing in both places; `off` has no chip there and none here.
 * Pain is not a prescription — a pain flag stops the engine being consulted at
 * all — so it gets its own chip rather than being dressed up as a hold.
 */
export function statusChip(status: ReviewExerciseStatus): string | null {
  return status === "pain" ? "Pain" : KIND_CHIP[status];
}

/** What the user never recorded, as the sentence that says so. */
export const MISSING_DATA_LABELS: Record<(typeof REVIEW_MISSING_DATA)[number], string> =
  {
    effort: "how hard your sets felt",
    load: "the weight you used",
    checkins: "your daily check-ins",
  };

/** Which numbers a trend was drawn from. */
export const TREND_METRIC_LABELS = {
  e1rm: "Estimated 1RM",
  load: "Heaviest set",
  duration: "Longest hold",
  reps: "Total reps",
} as const;
