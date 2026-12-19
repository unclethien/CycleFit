import type { Unit } from "@/domain/progression/policies";
import type { AllowedActionKind } from "@/lib/reviews/contract";

import { isCardioBlockRow } from "./cardio-block";
import type { PlanDraftPayload } from "./contract";
import { movedTargets, type TargetBundle } from "./edit-permissions";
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
 * There are exactly three routes to an exercise the previous fortnight did not
 * carry: a substitution the review offered, an exercise the user approved in the
 * inspiration inbox, and one of the replacements a refresh action listed for a
 * stale accessory. All three are checked against a decision somebody else made —
 * the engine's, or the user's own click — never against the draft's word for it.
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
  /**
   * The targets of the exercise's first day, which `proposed` is written
   * against. A proposed target equal to it is one the action leaves alone, and
   * a row holds that target at its own day's value. Absent or null when it could
   * not be read, which makes every proposed target count as moved.
   */
  current?: TargetBundle | null | undefined;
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

/** The targets an approved inspiration exercise may be added at. */
export type InspirationOfferTargets = {
  sets: number;
  repMin: number;
  repMax: number;
};

/**
 * The review's inspiration offer, as gate 13 reads it.
 *
 * One action id for the whole offer, because the review issues one cycle-scope
 * `introduce_inspiration_exercise`: a draft row citing it is enacting that one
 * decision, and a row citing anything else is not adding an approved exercise
 * whatever its source type claims.
 */
export type NextCycleInspirationOffer = {
  actionId: string;
  exercises: ReadonlyMap<string, InspirationOfferTargets>;
};

/** The targets one refresh candidate may be planned at. */
export type RefreshOfferTargets = {
  sets: number;
  repMin: number;
  repMax: number;
};

/**
 * One unblocked `refresh_exercise` offer, as gate 13 reads it.
 *
 * Per action rather than per review, unlike the inspiration offer: a review
 * issues one refresh action per stale accessory, so the action id says which
 * exercise is being replaced and the candidate map says what may replace it. A
 * row citing one action with another action's candidate is enacting a decision
 * that was never made about either exercise.
 */
export type NextCycleRefreshOffer = {
  actionId: string;
  /** The exercise this offer replaces; it may not also stay in the draft. */
  exerciseId: string;
  candidates: ReadonlyMap<string, RefreshOfferTargets>;
};

export type NextCycleContext = FirstCycleContext & {
  actions: readonly ReviewAction[];
  previous: PreviousCycleForGates;
  /**
   * The approved inspiration exercises, or null when the review approved none.
   *
   * Absent reads as null, and null refuses every inspiration row: an offer
   * nobody assembled cannot be honoured, and a caller that has not read the
   * inbox must not be able to wave a new exercise through by omission.
   */
  inspiration?: NextCycleInspirationOffer | null | undefined;
  /**
   * The review's unblocked refresh offers, or none.
   *
   * Absent reads as none, and none refuses every refresh row, for the same
   * reason the inspiration offer does: a caller that did not read the review's
   * proposals must not be able to wave an unauthorised exercise into a plan by
   * leaving a field out.
   */
  refresh?: readonly NextCycleRefreshOffer[] | null | undefined;
};

/**
 * The targets an action may move, and the only ones gate 11 compares. The
 * symmetry check reads the same list, so a target added here is compared
 * between the two weeks of a finished cycle as well.
 */
export const GATED_TARGETS = [
  "sets",
  "repMin",
  "repMax",
  "targetDurationSeconds",
] as const satisfies readonly (keyof TargetBundle)[];

type GatedTarget = (typeof GATED_TARGETS)[number];

/** The two sources a row carried forward from the previous cycle may claim. */
const ALLOWED_SOURCE_TYPES = ["established", "progression"] as const;

/** The third: an exercise the user approved in the inspiration inbox. */
const INSPIRATION_SOURCE = "inspiration";

/** The fourth: an accessory the review offered to rotate for variety. */
const REFRESH_SOURCE = "refresh";

/** A week is the unit an approved exercise's once-per-week ceiling is counted in. */
const DAYS_PER_WEEK = 7;

/** A hold may reach the ceiling or restart with more weight during a cycle.
 * When its keep restates the duration, a draft must carry that decision. */
export function revisedHoldActions(
  actions: readonly ReviewAction[],
): Map<string, string> {
  const revised = new Map<string, string>();
  for (const action of actions) {
    if (
      action.exerciseId !== null &&
      !action.blocked &&
      action.action === "keep" &&
      action.current != null &&
      action.proposed?.targetDurationSeconds != null &&
      action.proposed.targetDurationSeconds !== action.current.targetDurationSeconds
    )
      revised.set(action.exerciseId, action.id);
  }
  return revised;
}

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
  const revisedHolds = revisedHoldActions(context.actions);
  const previousByOffset = new Map(
    context.previous.days.map((day) => [day.dayOffset, day]),
  );
  const draftExerciseIds = new Set(
    draft.days.flatMap((day) => day.exercises.map((exercise) => exercise.exerciseId)),
  );
  /*
   * Which approved exercises have already been added, per week of the cycle.
   * Counted across days rather than within one, because the ceiling the review
   * offers is one appearance a week and the two days it could land on are two
   * iterations of the loop below.
   */
  const inspirationWeeks = new Map<number, Set<string>>();

  for (const [dayIndex, day] of draft.days.entries()) {
    const usedActionIds = new Set<string>();
    /** A substitution authorises one replacement, not a day of them. */
    const spentSubstitutions = new Set<string>();
    const previousDay = previousByOffset.get(day.dayOffset) ?? null;

    for (const [index, row] of day.exercises.entries()) {
      const path = `days[${String(dayIndex)}].exercises[${String(index)}]`;

      /*
       * An inspiration row is the one row with no baseline that gate 11 does
       * not read as a substitution: it is a new exercise the user approved, so
       * it answers to the offer instead of to the previous cycle, and it is
       * checked here and nowhere else.
       */
      if (row.sourceType === INSPIRATION_SOURCE) {
        checkInspiration({
          row,
          path,
          offer: context.inspiration ?? null,
          week: Math.floor(day.dayOffset / DAYS_PER_WEEK),
          weeks: inspirationWeeks,
          usedActionIds,
          fail,
        });
        continue;
      }

      /*
       * A refresh row is the other row with no baseline: an accessory the
       * review offered to rotate, with the exercises it may be rotated into
       * named in the action itself. Like an inspiration row it answers to that
       * offer rather than to the previous cycle, and it is checked here and
       * nowhere else.
       */
      if (row.sourceType === REFRESH_SOURCE) {
        checkRefresh({
          row,
          path,
          offers: context.refresh ?? [],
          draftExerciseIds,
          usedActionIds,
          fail,
        });
        continue;
      }

      if (!ALLOWED_SOURCE_TYPES.some((source) => source === row.sourceType)) {
        fail(
          13,
          `${path}.sourceType`,
          `Exercise ${row.exerciseId} has source type "${row.sourceType}"; a planned cycle may only carry established, progression, inspiration or refresh exercises.`,
        );
      }

      /*
       * The app's cardio block answers to the user's toggle rather than to the
       * review: it is placed afresh on every cycle, so turning cardio on adds
       * a row no previous day had. Only its exact shape on a cardio exercise
       * passes here, with no action claimed; any other unrequested row is still
       * the substitution it would have been.
       */
      if (
        row.allowedActionId === null &&
        isCardioBlockRow(row, context.candidatesById.get(row.exerciseId))
      ) {
        continue;
      }

      const holdAction = revisedHolds.get(row.exerciseId);
      if (holdAction !== undefined && row.allowedActionId !== holdAction) {
        fail(
          12,
          `${path}.allowedActionId`,
          `Use the review's keep action ${holdAction} for exercise ${row.exerciseId} and carry its revised duration.`,
        );
        continue;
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
 * proposal, or last cycle's value on this day where the action moves nothing.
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

  /*
   * Only what the action moves is its to dictate. The rest is held at this
   * row's own day, because the review's one action per exercise states the
   * first day's numbers and a second day may legitimately carry others.
   * With no baseline at all there is no day to hold, so the whole proposal
   * stands.
   */
  const moved =
    previous === null
      ? (action?.proposed ?? null)
      : movedTargets(action?.proposed ?? null, action?.current ?? null);

  for (const field of GATED_TARGETS) {
    const proposed = moved?.[field] ?? null;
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
 * Gate 13: an exercise from the inspiration inbox, against the offer the review
 * actually made.
 *
 * The whole rule in one place, because every half of it is load-bearing. The
 * exercise has to be one the user approved, or the model has invented a source
 * for something it wanted to add anyway. The row has to cite the review's own
 * inspiration decision, or it is claiming an authority nothing issued. It may
 * not exceed the offered sets or reach outside the offered range, for the same
 * reason gate 11 holds a progression to its action's numbers. It carries no
 * duration, because the inbox has nothing to time a hold against. And it lands
 * once a week: an approved exercise is being tried, not programmed.
 */
function checkInspiration(args: {
  row: DraftRow;
  path: string;
  offer: NextCycleInspirationOffer | null;
  /** 0 for the first week of the cycle, 1 for the second. */
  week: number;
  weeks: Map<number, Set<string>>;
  usedActionIds: Set<string>;
  fail: Fail;
}): void {
  const { row, path, offer, week, weeks, usedActionIds, fail } = args;

  if (offer === null) {
    fail(
      13,
      `${path}.sourceType`,
      `Exercise ${row.exerciseId} is planned from the inspiration inbox, but this review approved no exercise to add from it.`,
    );
    return;
  }

  const targets = offer.exercises.get(row.exerciseId);

  if (targets === undefined) {
    fail(
      13,
      `${path}.exerciseId`,
      `Exercise ${row.exerciseId} is not one of the exercises this review approved from the inspiration inbox.`,
    );
    return;
  }

  if (row.allowedActionId !== offer.actionId) {
    fail(
      13,
      `${path}.allowedActionId`,
      `Exercise ${row.exerciseId} may only be added from the inspiration inbox under action ${offer.actionId}, not ${row.allowedActionId ?? "no action"}.`,
    );
    return;
  }

  if (usedActionIds.has(offer.actionId)) {
    fail(
      12,
      `${path}.allowedActionId`,
      `Action ${offer.actionId} is already enacted earlier on this day; one decision authorises one row per day.`,
    );
  }
  usedActionIds.add(offer.actionId);

  const added = weeks.get(week) ?? new Set<string>();
  if (added.has(row.exerciseId)) {
    fail(
      13,
      `${path}.exerciseId`,
      `Exercise ${row.exerciseId} is already added from the inspiration inbox in week ${String(week + 1)}; an approved exercise may appear once a week.`,
    );
  }
  added.add(row.exerciseId);
  weeks.set(week, added);

  if (row.sets > targets.sets) {
    fail(
      13,
      `${path}.sets`,
      `Exercise ${row.exerciseId} may carry at most ${String(targets.sets)} sets as a new exercise from the inspiration inbox, not ${label(row.sets)}.`,
    );
  }

  if (row.repMin === null || row.repMin < targets.repMin) {
    fail(
      13,
      `${path}.repMin`,
      `Exercise ${row.exerciseId} may not start below ${String(targets.repMin)} repetitions as a new exercise from the inspiration inbox, and asks for ${label(row.repMin)}.`,
    );
  }

  if (row.repMax === null || row.repMax > targets.repMax) {
    fail(
      13,
      `${path}.repMax`,
      `Exercise ${row.exerciseId} may not reach past ${String(targets.repMax)} repetitions as a new exercise from the inspiration inbox, and asks for ${label(row.repMax)}.`,
    );
  }

  if (row.targetDurationSeconds !== null) {
    fail(
      13,
      `${path}.targetDurationSeconds`,
      `Exercise ${row.exerciseId} comes from the inspiration inbox, which times nothing, so it may carry no duration target.`,
    );
  }
}

/**
 * Gate 13: an accessory rotated for variety, against the offer the review made
 * for that exercise.
 *
 * Every clause answers a way the swap could stop being a swap. The row has to
 * cite an unblocked `refresh_exercise` action, or nothing decided anything was
 * stale. Its exercise has to be one of THAT action's candidates, because the
 * candidates were ranked for the exercise being replaced — another action's list
 * trains another pattern. The replaced exercise has to be gone from the draft,
 * or the plan has gained volume instead of exchanging it. The targets are the
 * ones the candidate inherited, held from both sides like an inspiration row.
 * And it carries no duration: the review inherits reps, and a timed hold's
 * seconds are not a rep range to swap into.
 */
function checkRefresh(args: {
  row: DraftRow;
  path: string;
  offers: readonly NextCycleRefreshOffer[];
  draftExerciseIds: ReadonlySet<string>;
  usedActionIds: Set<string>;
  fail: Fail;
}): void {
  const { row, path, offers, draftExerciseIds, usedActionIds, fail } = args;

  const offer =
    row.allowedActionId === null
      ? undefined
      : offers.find((candidate) => candidate.actionId === row.allowedActionId);

  if (offer === undefined) {
    fail(
      13,
      `${path}.allowedActionId`,
      `Exercise ${row.exerciseId} is planned as a refresh under action ${row.allowedActionId ?? "no action"}, which is not a refresh this review offers.`,
    );
    return;
  }

  const targets = offer.candidates.get(row.exerciseId);

  if (targets === undefined) {
    fail(
      13,
      `${path}.exerciseId`,
      `Exercise ${row.exerciseId} is not one of the exercises this review offered in place of ${offer.exerciseId}.`,
    );
    return;
  }

  if (draftExerciseIds.has(offer.exerciseId)) {
    fail(
      13,
      `${path}.exerciseId`,
      `Exercise ${row.exerciseId} refreshes ${offer.exerciseId}, which the draft still carries; a refresh replaces an exercise rather than adding to it.`,
    );
  }

  if (usedActionIds.has(offer.actionId)) {
    fail(
      12,
      `${path}.allowedActionId`,
      `Action ${offer.actionId} is already enacted earlier on this day; one decision authorises one row per day.`,
    );
  }
  usedActionIds.add(offer.actionId);

  if (row.sets > targets.sets) {
    fail(
      13,
      `${path}.sets`,
      `Exercise ${row.exerciseId} may carry at most ${String(targets.sets)} sets as a refresh of ${offer.exerciseId}, not ${label(row.sets)}.`,
    );
  }

  if (row.repMin === null || row.repMin < targets.repMin) {
    fail(
      13,
      `${path}.repMin`,
      `Exercise ${row.exerciseId} may not start below ${String(targets.repMin)} repetitions as a refresh of ${offer.exerciseId}, and asks for ${label(row.repMin)}.`,
    );
  }

  if (row.repMax === null || row.repMax > targets.repMax) {
    fail(
      13,
      `${path}.repMax`,
      `Exercise ${row.exerciseId} may not reach past ${String(targets.repMax)} repetitions as a refresh of ${offer.exerciseId}, and asks for ${label(row.repMax)}.`,
    );
  }

  if (row.targetDurationSeconds !== null) {
    fail(
      13,
      `${path}.targetDurationSeconds`,
      `Exercise ${row.exerciseId} is a refresh of ${offer.exerciseId}, which inherits a repetition range, so it may carry no duration target.`,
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
