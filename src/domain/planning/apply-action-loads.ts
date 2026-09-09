import { toKilograms } from "@/lib/workouts/load-units";

import type { PlanDraftPayload } from "./contract";
import {
  previousExerciseFor,
  type PreviousCycleForGates,
  type ReviewAction,
} from "./validate-next-cycle";

/**
 * The weight on every row of a planned next cycle, put there by the app rather
 * than by the model.
 *
 * The model is never shown the field and never asked for a number: a weight is
 * the one target where a plausible guess is a hazard, and the progression
 * engine has already read the log and decided. So a row gets the load its
 * action prescribed when that action is the one that moves load, and last
 * cycle's load otherwise.
 *
 * A row the previous cycle did not load gets nothing — not the action's number,
 * not a zero. That covers both the movements with nowhere to put a weight (a
 * plank, a treadmill interval, a pull-up whose prescribed load would hang from
 * a belt) and every exercise new to the plan, which by definition has no
 * history to read a weight off. The previous cycle's own `targetLoadKg` is the
 * whole test, because it was written by the same rule one cycle earlier.
 *
 * Pure, and applied after the gates rather than before: the gates compare the
 * targets the model chose, and a load the app inserted is not one of them.
 */

/** The two actions whose whole purpose is to move the weight. */
const LOAD_MOVING = ["increase_weight", "decrease_weight"] as const;

export function applyActionLoads(
  draft: PlanDraftPayload,
  actions: readonly ReviewAction[],
  previous: PreviousCycleForGates,
): PlanDraftPayload {
  const actionsById = new Map(actions.map((action) => [action.id, action]));

  return {
    ...draft,
    days: draft.days.map((day) => ({
      ...day,
      exercises: day.exercises.map((exercise) => {
        const before = previousExerciseFor(
          previous,
          day.dayOffset,
          exercise.exerciseId,
        );

        if (before === null || before.targetLoadKg === null) {
          return { ...exercise, targetLoadKg: null };
        }

        const action =
          exercise.allowedActionId === null
            ? undefined
            : actionsById.get(exercise.allowedActionId);
        const moved =
          action !== undefined &&
          !action.blocked &&
          LOAD_MOVING.some((kind) => kind === action.action)
            ? (action.proposed?.targetLoad ?? null)
            : null;

        return {
          ...exercise,
          /*
           * A bundle states its load in the unit the review was framed in; the
           * column stores kilograms. Converted here, once, the same way the
           * deterministic draft converts it.
           */
          targetLoadKg:
            moved === null ? before.targetLoadKg : toKilograms(moved, previous.unit),
        };
      }),
    })),
  };
}
