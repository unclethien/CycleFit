import { PLANNED_EXERCISE_SOURCES } from "@/lib/cycles/plan-input";
import {
  DIFF_TARGET_FIELDS,
  isShownTargetField,
  PLAN_DIFF_SCHEMA_VERSION,
  type ShownTargetField,
  type DiffTargets,
  type PlanDiff,
  type PlanDiffChange,
  type PlanDiffDay,
} from "@/lib/cycles/plan-diff";

import type { PlanDraftDay, PlanDraftExercise, PlanDraftPayload } from "./contract";

/**
 * The new cycle held against the old one, exercise by exercise.
 *
 * Pure, and over two payloads rather than over stored rows, so the same
 * function compares a model's draft and a deterministic one — the plan screen
 * renders both from the same shape and a second implementation for the second
 * producer is how the two would come to disagree.
 *
 * The previous payload arrives already rotated onto the new cycle's start, so
 * "day offset 3" means the same day in both inputs. Rotating here instead would
 * put the phase rule in a third place after the prompt and the deterministic
 * builder.
 *
 * Names come in through a map because a payload carries exercise ids and
 * nothing else; the caller has already read the catalog to build the prompt.
 */

/** A week is the unit a user's available weekdays are stated in. */
const WEEK_DAYS = 7;

/** What authorised a change: the move and the reason the review gave for it. */
export type DiffAction = { kind: string; reasonCode: string };

/** The lookups every change needs, carried together rather than threaded twice. */
type DiffContext = {
  names: ReadonlyMap<string, string>;
  actions?: ReadonlyMap<string, DiffAction> | undefined;
};

/**
 * @param previous The finished cycle as a payload, rotated onto the new start.
 * @param names Exercise ids to names; the payloads carry ids only.
 * @param actions `allowedActionId` to the move and its reason, so a card can say
 *   which move authorised a change and why. Omitted where the actions are not to
 *   hand; the kind and reason then read as null rather than as a guess.
 */
export function diffPlans(
  previous: PlanDraftPayload,
  next: PlanDraftPayload,
  names: ReadonlyMap<string, string>,
  actions?: ReadonlyMap<string, DiffAction>,
): PlanDiff {
  const input: DiffContext = { names, actions };
  const previousDays = byOffset(previous.days);
  const nextDays = byOffset(next.days);
  const moves = findMoves(previousDays, nextDays);

  const days: PlanDiffDay[] = [];
  for (const dayOffset of [
    ...new Set([...previousDays.keys(), ...nextDays.keys()]),
  ].sort((a, b) => a - b)) {
    const previousDay = previousDays.get(dayOffset) ?? null;
    const nextDay = nextDays.get(dayOffset) ?? null;

    if (nextDay === null) {
      days.push({
        dayOffset,
        kind: "removed",
        changes: (previousDay?.exercises ?? []).map((exercise) =>
          removedChange(exercise, input.names),
        ),
      });
      continue;
    }

    const changes = dayChanges(dayOffset, previousDay, nextDay, moves, input);
    days.push({ dayOffset, kind: dayKind(previousDay, nextDay, changes), changes });
  }

  return { schemaVersion: PLAN_DIFF_SCHEMA_VERSION, summary: summarize(days), days };
}

/**
 * Which rows are the same exercise on a different day of the same week.
 *
 * Resolved for the whole fortnight before any day is described, because a move
 * is a statement about two days at once: the day it left has to stay silent
 * about it, and that day may well be described first.
 *
 * Only inside a week. A row that crossed into the other week is reported as a
 * removal and an addition — the weeks of a fortnight are not interchangeable
 * (one carries the deload, the other does not), and calling that a move would
 * hide the more interesting half of what happened.
 */
function findMoves(
  previousDays: ReadonlyMap<number, PlanDraftDay>,
  nextDays: ReadonlyMap<number, PlanDraftDay>,
): Moves {
  const nextPlaces = new Set<string>();
  for (const [dayOffset, day] of nextDays) {
    for (const exercise of day.exercises) nextPlaces.add(place(dayOffset, exercise));
  }

  const previousPlaces = new Set<string>();
  for (const [dayOffset, day] of previousDays) {
    for (const exercise of day.exercises)
      previousPlaces.add(place(dayOffset, exercise));
  }

  const moves = new Map<string, number>();
  const claimed = new Set<string>();

  for (const dayOffset of [...nextDays.keys()].sort((a, b) => a - b)) {
    const day = nextDays.get(dayOffset);
    if (!day) continue;

    for (const exercise of day.exercises) {
      if (previousPlaces.has(place(dayOffset, exercise))) continue;

      const from = [...previousDays.keys()]
        .filter(
          (candidate) =>
            week(candidate) === week(dayOffset) &&
            previousPlaces.has(place(candidate, exercise)) &&
            !nextPlaces.has(place(candidate, exercise)) &&
            !claimed.has(place(candidate, exercise)),
        )
        .sort((a, b) => Math.abs(a - dayOffset) - Math.abs(b - dayOffset) || a - b)[0];

      if (from === undefined) continue;
      claimed.add(place(from, exercise));
      moves.set(place(dayOffset, exercise), from);
    }
  }

  return { arrivedAt: moves, leftFrom: claimed };
}

/**
 * Where moved rows arrived and where they left from.
 *
 * Both halves are keyed by day and exercise: the arrival day states the move,
 * and the departure day has to know to stay silent rather than report a
 * removal for a row that is still in the plan.
 */
type Moves = {
  arrivedAt: ReadonlyMap<string, number>;
  leftFrom: ReadonlySet<string>;
};

function dayChanges(
  dayOffset: number,
  previousDay: PlanDraftDay | null,
  nextDay: PlanDraftDay,
  moves: Moves,
  input: DiffContext,
): PlanDiffChange[] {
  const changes: PlanDiffChange[] = [];

  for (const exercise of nextDay.exercises) {
    const before = (previousDay?.exercises ?? []).find(
      (row) => row.exerciseId === exercise.exerciseId,
    );

    if (before) {
      const after = targetsOf(exercise);
      const fields = changedFields(targetsOf(before), after);

      changes.push(
        fields.length === 0
          ? {
              kind: "kept",
              ...named(exercise, input.names),
              ...actionOf(exercise, input.actions),
              explanation: exercise.explanation,
            }
          : {
              kind: "targets",
              ...named(exercise, input.names),
              before: targetsOf(before),
              after,
              fields,
              ...actionOf(exercise, input.actions),
              explanation: exercise.explanation,
            },
      );
      continue;
    }

    const from = moves.arrivedAt.get(place(dayOffset, exercise));
    changes.push(
      from === undefined
        ? {
            kind: "added",
            ...named(exercise, input.names),
            ...sourceOf(exercise),
            after: targetsOf(exercise),
            explanation: exercise.explanation,
          }
        : {
            kind: "moved",
            ...named(exercise, input.names),
            fromDayOffset: from,
            toDayOffset: dayOffset,
            explanation: exercise.explanation,
          },
    );
  }

  for (const exercise of previousDay?.exercises ?? []) {
    const stayed = nextDay.exercises.some(
      (row) => row.exerciseId === exercise.exerciseId,
    );
    if (stayed) continue;
    // A row that landed on another day of the week is reported there, once.
    if (moves.leftFrom.has(place(dayOffset, exercise))) continue;
    changes.push(removedChange(exercise, input.names));
  }

  return changes;
}

function removedChange(
  exercise: PlanDraftExercise,
  names: ReadonlyMap<string, string>,
): PlanDiffChange {
  return { kind: "removed", ...named(exercise, names), before: targetsOf(exercise) };
}

/**
 * What the day as a whole did.
 *
 * A rest flip wins over its contents: a day that stopped being a workout has no
 * meaningful list of target changes, and a day that became one is a bigger
 * statement than any of the rows it now holds.
 */
function dayKind(
  previousDay: PlanDraftDay | null,
  nextDay: PlanDraftDay,
  changes: readonly PlanDiffChange[],
): PlanDiffDay["kind"] {
  if (previousDay === null) return "added";
  if (previousDay.isRest && !nextDay.isRest) return "rest_to_workout";
  if (!previousDay.isRest && nextDay.isRest) return "workout_to_rest";
  return changes.some((change) => change.kind !== "kept") ? "changed" : "kept";
}

function summarize(days: readonly PlanDiffDay[]): PlanDiff["summary"] {
  const summary = { added: 0, removed: 0, changed: 0, kept: 0, moved: 0 };

  for (const day of days) {
    for (const change of day.changes) {
      if (change.kind === "targets") summary.changed += 1;
      else summary[change.kind] += 1;
    }
  }

  return summary;
}

function changedFields(before: DiffTargets, after: DiffTargets): ShownTargetField[] {
  return DIFF_TARGET_FIELDS.filter(isShownTargetField).filter(
    (field) => before[field] !== after[field],
  );
}

function targetsOf(exercise: PlanDraftExercise): DiffTargets {
  return {
    sets: exercise.sets,
    repMin: exercise.repMin,
    repMax: exercise.repMax,
    targetDurationSeconds: exercise.targetDurationSeconds,
    targetLoadKg: exercise.targetLoadKg ?? null,
    targetRir: exercise.targetRir,
    targetRpe: exercise.targetRpe,
    progressionStrategy: exercise.progressionStrategy,
  };
}

/**
 * The source of a newly added row, where the payload states one the stored
 * diff can hold.
 *
 * Omitted rather than guessed for anything else: the field exists so a card can
 * say an exercise was approved in the inspiration inbox, and a source the
 * contract does not name would only stop the diff parsing.
 */
function sourceOf(exercise: PlanDraftExercise): {
  sourceType?: (typeof PLANNED_EXERCISE_SOURCES)[number];
} {
  const source = PLANNED_EXERCISE_SOURCES.find(
    (candidate) => candidate === exercise.sourceType,
  );
  return source === undefined ? {} : { sourceType: source };
}

function named(
  exercise: PlanDraftExercise,
  names: ReadonlyMap<string, string>,
): { exerciseId: string; name: string } {
  return {
    exerciseId: exercise.exerciseId,
    // The id is a poor label but a traceable one; a blank name would only make
    // a card that renders an empty row.
    name: names.get(exercise.exerciseId) ?? exercise.exerciseId,
  };
}

function actionOf(
  exercise: PlanDraftExercise,
  actions: ReadonlyMap<string, DiffAction> | undefined,
): { allowedActionKind: string | null; allowedActionReason: string | null } {
  const action =
    exercise.allowedActionId === null
      ? undefined
      : actions?.get(exercise.allowedActionId);
  return {
    allowedActionKind: action?.kind ?? null,
    allowedActionReason: action?.reasonCode ?? null,
  };
}

function byOffset(days: readonly PlanDraftDay[]): Map<number, PlanDraftDay> {
  return new Map(days.map((day) => [day.dayOffset, day]));
}

function place(dayOffset: number, exercise: PlanDraftExercise): string {
  return `${String(dayOffset)}:${exercise.exerciseId}`;
}

function week(dayOffset: number): number {
  return Math.floor(dayOffset / WEEK_DAYS);
}
