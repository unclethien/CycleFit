import type {
  EXERCISE_GROUP_KINDS,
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
