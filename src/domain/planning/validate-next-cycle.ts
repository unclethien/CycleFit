import type { Unit } from "@/domain/progression/policies";
import type { AllowedActionKind } from "@/lib/reviews/contract";

import type { PlanDraftPayload } from "./contract";
import type { TargetBundle } from "./edit-permissions";
import {
  validateFirstCycle,
  type FirstCycleContext,
  type FirstCycleResult,
  type GateError,
  type GateId,
} from "./validate-first-cycle";

/**
 * The gates a draft planned from a cycle review has to pass, on top of the ones
 * every draft passes (docs/AI_SAFETY.md, gates 11 to 13).
 *
 * The first cycle is generated from onboarding answers and judged against the
 * user; this one is generated from a review and judged against the engine's own
 * decisions. The model is not trusted to progress anybody: the review already
 * decided what may move and by how much, and every row of the draft has to name
 * the decision it enacted and match it exactly. A number the model chose for
 * itself — one more set, a wider rep range, a new exercise nothing authorised —
 * is refused here rather than argued with in the prompt.
 *
 * Loads are absent from these gates on purpose. The model is never offered the
 * field, and the weight is copied in afterwards from the action the row named
 * (`apply-action-loads.ts`), so there is nothing for a load gate to catch.
 *
 * Pure, and running the same rules the activation re-check runs: a draft that
 * sat unapproved while the review went stale is checked again against the same
 * actions before it goes live.
 */

/**
 * One allowed action as the gates read it.
 *
 * The subset of `AllowedActionView` these rules need, so the caller may hand
 * over stored rows or a computed review without either side depending on the
 * other's full shape. `proposed` arrives parsed: the stored column is jsonb and
 * the view types it as unknown, but a bundle that could not be read is a review
 * nobody can plan from, and the failure belongs at the parse, not in a gate.
 *
 * `blocked` travels because "allowed" means unblocked. A blocked action is the
 * review saying "not yet, and here is why"; a draft that named one would be
 * enacting a decision the engine explicitly withheld.
 */
export type ReviewAction = {
  id: string;
  action: AllowedActionKind;
  /** Null for the day- and cycle-scope actions, which no draft row may name. */
  exerciseId: string | null;
  workoutDayId: string | null;
  blocked: boolean;
  /** Null when the action proposes no targets at all, as a substitution does. */
  proposed: TargetBundle | null;
};

/** One row of the reviewed cycle, with the targets it actually carried. */
export type PreviousCycleExercise = {
  exerciseId: string;
  sets: number | null;
  repMin: number | null;
  repMax: number | null;
  targetDurationSeconds: number | null;
  /** Kilograms, as the plan column stores it; null on a row that carried none. */
  targetLoadKg: number | null;
};

export type PreviousCycleDay = {
  /** Already rotated onto the new cycle's start, like the prompt's copy. */
  dayOffset: number;
  isRest: boolean;
  exercises: readonly PreviousCycleExercise[];
};

export type PreviousCycleForGates = {
  /**
   * The unit every `TargetBundle.targetLoad` in the actions is expressed in.
   *
   * Read only by the load rule, which is the one place a proposed number
   * crosses into the kilograms a plan row stores; the gates compare integers
   * the unit cannot change.
   */
  unit: Unit;
  days: readonly PreviousCycleDay[];
};

export type NextCycleContext = FirstCycleContext & {
  actions: readonly ReviewAction[];
  previous: PreviousCycleForGates;
};

/** The targets an action may move, and the only ones gate 11 compares. */
const GATED_TARGETS = [
  "sets",
  "repMin",
  "repMax",
  "targetDurationSeconds",
] as const satisfies readonly (keyof TargetBundle)[];

type GatedTarget = (typeof GATED_TARGETS)[number];

const ALLOWED_SOURCE_TYPES = ["established", "progression"] as const;

export function validateNextCycle(
  draft: PlanDraftPayload,
  context: NextCycleContext,
): FirstCycleResult {
  const first = validateFirstCycle(draft, context);

  // A draft that is not a plan for this user cannot usefully be asked whether
  // it progressed them correctly, and two walls of errors would bury the ones
  // the caller can act on.
  if (!first.ok) return first;

  const errors: GateError[] = [];
  const fail = (gate: GateId, path: string, message: string) => {
    errors.push({ gate, path, message });
  };

  const actionsById = new Map(context.actions.map((action) => [action.id, action]));
  const previousByOffset = new Map(
    context.previous.days.map((day) => [day.dayOffset, day]),
  );
  const draftExerciseIds = new Set(
    draft.days.flatMap((day) => day.exercises.map((exercise) => exercise.exerciseId)),
  );

  for (const [dayIndex, day] of draft.days.entries()) {
    const usedActionIds = new Set<string>();
    /** A substitution authorises one replacement, not a day of them. */
    const spentSubstitutions = new Set<string>();
    const previousDay = previousByOffset.get(day.dayOffset) ?? null;

    for (const [index, row] of day.exercises.entries()) {
      const path = `days[${String(dayIndex)}].exercises[${String(index)}]`;

      if (!ALLOWED_SOURCE_TYPES.some((source) => source === row.sourceType)) {
        fail(
          13,
          `${path}.sourceType`,
          `Exercise ${row.exerciseId} has source type "${row.sourceType}"; a planned cycle may only carry established or progression exercises.`,
        );
      }

      if (row.allowedActionId === null) {
        // The review offered this exercise nothing it could enact — every
        // action blocked, or none issued — so the draft may only carry it
        // forward as it was. Only a row with no baseline at all is a new
        // exercise, and that is a substitution or nothing.
        const carried = previousExerciseFor(
          context.previous,
          day.dayOffset,
          row.exerciseId,
        );
        if (carried !== null) {
          checkTargets({ row, path, action: null, previous: carried, fail });
          continue;
        }

        checkReplacement({
          row,
          path,
          previousDay,
          actions: context.actions,
          draftExerciseIds,
          spentSubstitutions,
          fail,
        });
        continue;
      }

      const action = actionsById.get(row.allowedActionId);

      if (!action || action.blocked) {
        fail(
          12,
          `${path}.allowedActionId`,
          `Action ${row.allowedActionId} is not one this review offers for exercise ${row.exerciseId}.`,
        );
        continue;
      }

      if (action.exerciseId !== row.exerciseId) {
        fail(
          12,
          `${path}.allowedActionId`,
          `Action ${action.id} belongs to exercise ${action.exerciseId ?? "no exercise"}, not to ${row.exerciseId}.`,
        );
        continue;
      }

      if (usedActionIds.has(action.id)) {
        fail(
          12,
          `${path}.allowedActionId`,
          `Action ${action.id} is already enacted earlier on this day; one decision authorises one row per day.`,
        );
      }
      usedActionIds.add(action.id);

      checkTargets({
        row,
        path,
        action,
        previous: previousExerciseFor(context.previous, day.dayOffset, row.exerciseId),
        fail,
      });
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  return first;
}

/**
 * The previous cycle's row for one exercise, as the gates and the load rule
 * both read it.
 *
 * The same day first, because an exercise trained twice a fortnight can carry
 * different targets on its two days and the row being judged is the one on this
 * day. Its first appearance otherwise: a row that moved to another day still
 * has a baseline, and the alternative — treating it as new — would let a move
 * launder a target change past gate 11.
 */
export function previousExerciseFor(
  previous: PreviousCycleForGates,
  dayOffset: number,
  exerciseId: string,
): PreviousCycleExercise | null {
  const sameDay = previous.days
    .find((day) => day.dayOffset === dayOffset)
    ?.exercises.find((exercise) => exercise.exerciseId === exerciseId);
  if (sameDay) return sameDay;

  for (const day of [...previous.days].sort((a, b) => a.dayOffset - b.dayOffset)) {
    const match = day.exercises.find((exercise) => exercise.exerciseId === exerciseId);
    if (match) return match;
  }

  return null;
}

type Fail = (gate: GateId, path: string, message: string) => void;

type DraftRow = PlanDraftPayload["days"][number]["exercises"][number];

/**
 * Gate 11 for a row that named an action: every gated target is the action's
 * proposal, or last cycle's value where the action proposes nothing.
 *
 * Both halves matter. Without the first, a `increase_sets` action becomes
 * permission to set any number of sets; without the second, an action that
 * moves reps becomes permission to quietly reshape everything else.
 */
function checkTargets(args: {
  row: DraftRow;
  path: string;
  /** Null for a row the review offered nothing for: every target is held. */
  action: ReviewAction | null;
  previous: PreviousCycleExercise | null;
  fail: Fail;
}): void {
  const { row, path, action, previous, fail } = args;

  for (const field of GATED_TARGETS) {
    const proposed = action?.proposed?.[field] ?? null;
    const baseline = previous === null ? null : previous[field];

    // Nothing named a value for this target: the action is silent about it and
    // the exercise has no history on file, so there is nothing to hold it to.
    if (proposed === null && previous === null) continue;

    const expected = proposed ?? baseline;
    const actual = valueOf(row, field);
    if (actual === expected) continue;

    fail(
      11,
      `${path}.${field}`,
      action === null
        ? `Exercise ${row.exerciseId} was offered no action and must keep ${label(expected)} for ${field}, not ${label(actual)}.`
        : `Exercise ${row.exerciseId} may only carry ${label(expected)} for ${field} under its ${action.action} action, not ${label(actual)}.`,
    );
  }
}

/**
 * Gate 11 for a row that named no action: a new exercise is only ever a
 * substitution the review offered and the draft actually carried out.
 *
 * Two conditions, because either alone is a hole. Without an offered
 * `substitute_exercise` the model may add whatever it likes; without the
 * replaced exercise being gone from the draft it may keep the old row and pocket
 * the new one as extra volume.
 */
function checkReplacement(args: {
  row: DraftRow;
  path: string;
  previousDay: PreviousCycleDay | null;
  actions: readonly ReviewAction[];
  draftExerciseIds: ReadonlySet<string>;
  spentSubstitutions: Set<string>;
  fail: Fail;
}): void {
  const {
    row,
    path,
    previousDay,
    actions,
    draftExerciseIds,
    spentSubstitutions,
    fail,
  } = args;

  const replaced = (previousDay?.exercises ?? []).find(
    (exercise) =>
      !spentSubstitutions.has(exercise.exerciseId) &&
      !draftExerciseIds.has(exercise.exerciseId) &&
      actions.some(
        (action) =>
          !action.blocked &&
          action.action === "substitute_exercise" &&
          action.exerciseId === exercise.exerciseId,
      ),
  );

  if (!replaced) {
    fail(
      11,
      `${path}.allowedActionId`,
      `Exercise ${row.exerciseId} names no action, and this day offers no substitution it could be replacing.`,
    );
    return;
  }

  spentSubstitutions.add(replaced.exerciseId);

  if (replaced.sets !== null && row.sets > replaced.sets) {
    fail(
      11,
      `${path}.sets`,
      `Exercise ${row.exerciseId} replaces ${replaced.exerciseId} and may not carry more than ${String(replaced.sets)} sets.`,
    );
  }

  if (replaced.repMax !== null && (row.repMax ?? 0) > replaced.repMax) {
    fail(
      11,
      `${path}.repMax`,
      `Exercise ${row.exerciseId} replaces ${replaced.exerciseId} and may not reach past ${String(replaced.repMax)} repetitions.`,
    );
  }
}

/** A draft row's value for a gated target; `sets` is the one that is never null. */
function valueOf(row: DraftRow, field: GatedTarget): number | null {
  if (field === "sets") return row.sets;
  return row[field];
}

function label(value: number | null): string {
  return value === null ? "no value" : String(value);
}
