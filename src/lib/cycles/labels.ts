import type {
  EXERCISE_GROUP_KINDS,
  PROGRESSION_STRATEGIES,
  TRAINING_CYCLE_SOURCES,
  TRAINING_CYCLE_STATUSES,
} from "@/lib/cycles/plan-input";

/**
 * What a person reads for the cycle builder's enum values. The wire values
 * (`normal`, `superset`) are not for showing; a rename of either tuple lands
 * here as a type error rather than as a new word on screen.
 */

export const EXERCISE_GROUP_KIND_LABELS: Record<
  (typeof EXERCISE_GROUP_KINDS)[number],
  string
> = {
  normal: "Straight sets",
  superset: "Superset",
  circuit: "Circuit",
};

/** Completes "This cycle is …". */
export const TRAINING_CYCLE_STATUS_LABELS: Record<
  (typeof TRAINING_CYCLE_STATUSES)[number],
  string
> = {
  draft: "a draft",
  active: "active",
  completed: "completed",
  archived: "archived",
};

/**
 * Where a cycle came from, said plainly.
 *
 * A person needs to know whether a plan was written for them or by them
 * before they agree to train on it, and "deterministic" is not a word this
 * app puts in front of anyone. A manual cycle has no label at all — the user
 * wrote it and does not need telling.
 */
export const TRAINING_CYCLE_SOURCE_LABELS: Record<
  (typeof TRAINING_CYCLE_SOURCES)[number],
  string | null
> = {
  manual: null,
  deterministic: "Starter template",
  ai: "Suggested by AI",
};

/**
 * The progression rules in a lifter's words, with a one-line hint each: what
 * the rule makes the next workout ask for, never the engine's name for it.
 */
export const PROGRESSION_STRATEGY_LABELS: Record<
  (typeof PROGRESSION_STRATEGIES)[number],
  string
> = {
  manual: "Set by you",
  linear: "Add weight",
  double_progression: "Reps, then weight",
  amrap_based: "Last set all out",
  time_progression: "Longer holds",
  bodyweight_progression: "Reps, sets, then weight",
  repetition_progression: "More reps",
  percentage_based: "Share of your max",
  training_max: "Training max",
  volume_progression: "More sets",
  wave_531: "5/3/1 waves",
};

export const PROGRESSION_STRATEGY_HINTS: Record<
  (typeof PROGRESSION_STRATEGIES)[number],
  string
> = {
  manual: "Targets never move on their own.",
  linear: "Add load once every set hits its reps.",
  double_progression: "Fill the rep range, then add load.",
  amrap_based: "The last set is open; beat the threshold to add load.",
  time_progression: "Hold a little longer each time.",
  bodyweight_progression: "More reps, then more sets, then added load.",
  repetition_progression: "Fixed load; the reps climb.",
  percentage_based: "Work at a share of your best estimated max.",
  training_max: "Percentages of a training max you set.",
  volume_progression: "Add a set each time, then add load.",
  wave_531: "Fives, threes, a single, then a light week.",
};

/** Said where the four loaded-reps rules are offered, and where they are not. */
export const LOADED_REPS_STRATEGY_NOTE =
  "Share of your max, Training max, More sets and 5/3/1 waves need an exercise logged with a weight and reps.";

/** One line under each group kind in the builder's picker. */
export const EXERCISE_GROUP_KIND_HINTS: Record<
  (typeof EXERCISE_GROUP_KINDS)[number],
  string
> = {
  normal: "Sets with rest between, as usual.",
  superset: "Back-to-back exercises, rest after the pair.",
  circuit: "Rounds through every exercise in turn.",
};
