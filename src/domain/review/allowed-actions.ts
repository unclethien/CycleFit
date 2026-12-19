import type { TargetBundle } from "@/domain/planning/edit-permissions";
import { FEEL_DROP_WHY, FEEL_HOLD_WHY } from "@/domain/progression/effort";
import { PAIN_HOLD_WHY } from "@/domain/progression/from-cyclefit";
import {
  HEAVIER_HOLD_WHY,
  HOLD_CEILING_WHY,
  NON_EVALUABLE_WHY,
  REP_CLIMB_HOLD_WHY,
  type Prescription,
} from "@/domain/progression/next-prescription";
import {
  DELOAD_AFTER,
  MAX_BW_SETS,
  type Policy,
  type Unit,
} from "@/domain/progression/policies";
import { mapStrategy } from "@/domain/progression/strategy-map";
import type { NOVELTY_PREFERENCES } from "@/lib/onboarding/profile";
import { planWeekOf } from "@/lib/cycles/cycle-length";
import { fromKilograms } from "@/lib/workouts/load-units";
import {
  UNREAD_REFRESH_SIGNALS,
  type AllowedActionBlockingReason,
  type AllowedActionKind,
  type AllowedActionView,
  type InspirationProposal,
  type ReasonCode,
  type RefreshCandidate,
  type RefreshProposal,
  type ReviewExerciseMetrics,
  type ReviewMetrics,
} from "@/lib/reviews/contract";

import { explain, type ExplanationArgs } from "./explanations";
import { classifyRefresh } from "./refresh-eligibility";
import type { RankedRefreshCandidate } from "./refresh-ranking";
import type {
  ReviewCycleDay,
  ReviewCycleStructure,
  ReviewDayCompletion,
  ReviewPlannedExercise,
  ReviewPrescriptions,
} from "./inputs";

/**
 * The moves a reviewed cycle offers, and the reason for each (PRODUCT_SPEC §16).
 *
 * Nothing here decides anything about training. The engine already decided:
 * this function is handed the `Prescription` it returned for each exercise and
 * turns it into the action vocabulary the review, the planner and the database
 * enum share. Running the engine a second time to "check" it would mean two
 * implementations of one rule, and a review that disagreed with the logger.
 *
 * Every exercise gets the whole exercise-scope palette, not just the move the
 * engine chose. A blocked action with a reason is the review's way of saying
 * "this is a thing you could do, here is why it is not on offer yet", and it is
 * what lets the planner choose among a closed set rather than invent one. The
 * same holds for the cycle-scope inspiration action, which is offered whether
 * or not the inbox has anything approved and says which of the two it is.
 *
 * The one action that is not offered for every exercise is `refresh_exercise`:
 * it exists only for accessories, because a compound is never rotated for
 * variety and an offer nothing may accept is noise on the screen and a
 * temptation in the prompt.
 *
 * Pure: ids come from `newId`, so the same inputs produce the same actions and
 * a test can mint predictable ones.
 */

/**
 * One exercise the user approved in the inspiration inbox, as the review is
 * handed it.
 *
 * The suggestions are the analysis's, not the engine's, so they are nullable
 * and they are clamped before anything is offered: an approved exercise has no
 * history behind it, and a rep range read off a video is a starting point
 * rather than a prescription.
 */
export type InspirationApproval = {
  exerciseId: string;
  name: string;
  suggestedRepMin: number | null;
  suggestedRepMax: number | null;
};

export type AssembleAllowedActionsInput = {
  metrics: ReviewMetrics;
  /** The cycle as it stood at the end of its window. */
  cycle: ReviewCycleStructure;
  /** The engine's decision per exercise id, as `prescribe` returned it. */
  prescriptions: ReviewPrescriptions;
  dayCompletions: readonly ReviewDayCompletion[];
  /** Average check-in soreness over the window, on the five-point scale. */
  sorenessAverage: number | null;
  /**
   * Approved inspiration exercises the next cycle may add. Omitted where the
   * caller has no inbox to read, which reads as none approved — the action is
   * then offered blocked, exactly as it is for a user who never used the inbox.
   */
  inspiration?: readonly InspirationApproval[] | undefined;
  /**
   * How much variety the user asked for (`user_profiles.novelty_preference`).
   *
   * Omitted reads as `consistent`, which offers no swap at all: a caller that
   * has not read the user's answer must not get one chosen for them, and the
   * answer that changes nothing is the safe one to assume.
   */
  noveltyPreference?: (typeof NOVELTY_PREFERENCES)[number] | undefined;
  /**
   * What could replace each stale accessory, already ranked, by exercise id.
   *
   * Supplied rather than computed here because ranking needs the user's
   * planning pool and their inspiration inbox, which are reads. This function
   * still decides WHETHER a swap is due — the classifier is pure and the same
   * envelope answers it the same way for every caller — and uses the candidates
   * it is handed for the exercises it says yes to. An exercise with no entry, or
   * an empty one, gets the action blocked rather than a swap with nothing on the
   * other side.
   */
  refreshCandidates?:
    ReadonlyMap<string, readonly RankedRefreshCandidate[]> | undefined;
  newId: () => string;
};

/** Where a workout day could sit instead. */
export type DayPlacement = { dayIndex: number };

/** What a day cost, for the action that would make it shorter. */
export type DayLength = {
  estimatedMinutes: number | null;
  averageMinutes: number | null;
  exercises: number;
};

/** How many exercises a shortened day would carry. */
export type DayExerciseCount = { exercises: number };

/** The cycle's rest, for the recovery action. */
export type CycleRest = { restDays: number };

/** The cycle's shape, for the action that keeps it. */
export type CycleShape = { days: number; workouts: number; restDays: number };

/**
 * The exercise-scope palette, in `ALLOWED_ACTION_KINDS` order so a review's
 * rows come back in the same order every time it is computed.
 */
const EXERCISE_ACTIONS = [
  "keep",
  "increase_repetitions",
  "increase_weight",
  "decrease_weight",
  "increase_sets",
  "decrease_sets",
  "change_rep_range",
  "substitute_exercise",
  "no_change",
] as const satisfies readonly AllowedActionKind[];

/** The six the engine decides among; exactly one of them is ever unblocked. */
const ENGINE_ACTIONS: readonly AllowedActionKind[] = [
  "keep",
  "increase_repetitions",
  "increase_weight",
  "decrease_weight",
  "increase_sets",
  "decrease_sets",
];

/** Pain blocks progression (PRODUCT_SPEC §17); these three survive it. */
const PAIN_ALLOWS: readonly AllowedActionKind[] = [
  "substitute_exercise",
  "add_recovery",
  "no_change",
];

/** More volume or a new rep range needs something to judge, not one session. */
const NEEDS_HISTORY: readonly AllowedActionKind[] = [
  "increase_sets",
  "change_rep_range",
];

const MIN_SESSIONS_FOR_VOLUME = 2;

/** Out of five. At four the honest advice is a day off, not a heavier day. */
const HIGH_SORENESS = 4;

/** Past this much over the estimate, a day is a scheduling problem. */
const LONG_SESSION_FACTOR = 1.25;

/**
 * What an approved inspiration exercise is offered at.
 *
 * Two sets, because a movement nobody has logged yet earns its volume at the
 * next review rather than at its introduction, and a range the app plans in
 * whatever the analysis suggested — a "3 to 60 reps" reading off a video is the
 * model's guess, and the review is the thing that decides what a target may be.
 */
const INSPIRATION_SETS = 2;
const INSPIRATION_REP_FLOOR = 5;
const INSPIRATION_REP_CEILING = 20;
const INSPIRATION_DEFAULT_REP_MIN = 8;
const INSPIRATION_DEFAULT_REP_MAX = 12;

/** An exercise the engine was never consulted for reads as "off", like an unknown strategy. */
const NOT_CONSULTED: Prescription = { policy: "off", kind: "off" };

export function assembleAllowedActions(
  input: AssembleAllowedActionsInput,
): AllowedActionView[] {
  const days = [...input.cycle.days].sort((a, b) => a.dayIndex - b.dayIndex);
  const metricsById = new Map(
    input.metrics.exercises.map((exercise) => [exercise.exerciseId, exercise]),
  );
  const actions: AllowedActionView[] = [];

  /*
   * One set of actions per exercise, at its first appearance in the cycle. The
   * review's metrics are per exercise, so its actions are too: an exercise
   * trained on two days has one progression decision, and emitting it twice
   * would let the planner apply two contradictory halves of it.
   */
  const seen = new Set<string>();
  for (const day of days) {
    for (const planned of day.exercises) {
      if (seen.has(planned.exerciseId)) continue;
      seen.add(planned.exerciseId);
      actions.push(
        ...exerciseActions(input, planned, metricsById.get(planned.exerciseId)),
      );
    }
  }

  for (const day of days) {
    if (day.isRest) continue;
    actions.push(...dayActions(input, day, days));
  }

  actions.push(...cycleActions(input, days));

  return actions;
}

function exerciseActions(
  input: AssembleAllowedActionsInput,
  planned: ReviewPlannedExercise,
  metrics: ReviewExerciseMetrics | undefined,
): AllowedActionView[] {
  const unit = input.cycle.unit;
  const prescription = input.prescriptions.get(planned.exerciseId) ?? NOT_CONSULTED;
  const current = currentBundle(planned);
  const prescribed = prescribedBundle(prescription, current, unit);
  const decision = decide(
    prescription,
    current,
    prescribed,
    planned.progressionStrategy,
  );

  const sessions = metrics?.sessions ?? 0;
  const stallCount = metrics?.stallCount ?? 0;
  const pain = metrics?.status === "pain" || (metrics?.painSessions ?? 0) > 0;
  const stalled = isStalled(
    input.metrics,
    planned.exerciseId,
    prescription,
    stallCount,
  );
  const thinHistory = sessions < MIN_SESSIONS_FOR_VOLUME;

  const palette = EXERCISE_ACTIONS.map((action) => {
    const engineChose = action === decision.action;
    const blockers: ReasonCode[] = [];

    if (NEEDS_HISTORY.includes(action) && thinHistory)
      blockers.push("insufficient_history");
    if (ENGINE_ACTIONS.includes(action) && !engineChose)
      blockers.push(notChosenReason(prescription));
    if (action === "change_rep_range" && !stalled) blockers.push("rep_range_unchanged");
    if (pain && !PAIN_ALLOWS.includes(action)) blockers.push("pain_reported");

    const proposed = proposedFor(action, engineChose, decision, current, prescribed);
    const reasonCode = exerciseReason(action, {
      engineChose,
      decision,
      pain,
      stalled,
      blockers,
    });
    const args: ExplanationArgs = {
      exerciseName: metrics?.name ?? planned.name,
      unit,
      sessions,
      stallCount,
      targets: proposed ?? current,
      holdStep: decision.holdStep,
    };

    return view(input.newId, {
      action,
      scope: "exercise",
      exerciseId: planned.exerciseId,
      workoutDayId: null,
      current,
      proposed,
      reasonCode,
      blockers,
      args,
    });
  });

  const refresh = refreshAction(input, planned, metrics, { pain, sessions });

  return refresh === null ? palette : [...palette, refresh];
}

/**
 * The offer to rotate one accessory, or nothing for an exercise that is not a
 * candidate for rotation at all.
 *
 * A compound gets no row rather than a blocked one: the palette exists so the
 * planner can choose among a closed set, and "you could swap your squat, but
 * not yet" is not a decision this app ever wants to be one blocker away from
 * making. Every accessory does get a row, blocked or not, because "why is my
 * plan the same as last time?" is a question the review has to answer.
 */
function refreshAction(
  input: AssembleAllowedActionsInput,
  planned: ReviewPlannedExercise,
  metrics: ReviewExerciseMetrics | undefined,
  context: { pain: boolean; sessions: number },
): AllowedActionView | null {
  const signals = metrics ?? UNREAD_REFRESH_SIGNALS;
  if (signals.role !== "accessory") return null;

  const verdict = classifyRefresh({
    role: signals.role,
    noveltyPreference: input.noveltyPreference ?? "consistent",
    pain: context.pain,
    disliked: signals.disliked,
    favorite: signals.favorite,
    tenureCycles: signals.tenureCycles,
    skippedSessions: signals.skippedSessions,
    plannedSessions: context.sessions + signals.skippedSessions,
  });

  /*
   * The ranking's candidates, each stamped with the verdict's own reason. The
   * card and the plan row both quote it, so the sentence a user reads next to
   * a swap is the sentence the classifier produced rather than a second guess
   * at why it happened.
   */
  const candidates: RefreshCandidate[] = (
    input.refreshCandidates?.get(planned.exerciseId) ?? []
  ).map((candidate) => ({ ...candidate, why: verdict.reasonCode }));
  const due = verdict.verdict === "refresh";
  const offer: RefreshProposal | null =
    due && candidates.length > 0 ? { candidates } : null;

  /*
   * Due with nothing to offer is its own answer. The classifier says the
   * exercise has gone stale and the library has nothing that trains the same
   * pattern within this user's equipment and restrictions, and the review says
   * exactly that rather than proposing an empty swap the gates would refuse.
   */
  const reasonCode: ReasonCode =
    due && offer === null ? "no_refresh_candidates" : verdict.reasonCode;

  return view(input.newId, {
    action: "refresh_exercise",
    scope: "exercise",
    exerciseId: planned.exerciseId,
    workoutDayId: null,
    current: null,
    proposed: offer,
    reasonCode,
    blockers: offer === null ? [reasonCode] : [],
    args: {
      exerciseName: metrics?.name ?? planned.name,
      tenureCycles: signals.tenureCycles,
      skippedSessions: signals.skippedSessions,
      replacementName: offer?.candidates[0]?.name ?? null,
    },
  });
}

/** Why an engine action that was not chosen is not on offer. */
function notChosenReason(prescription: Prescription): ReasonCode {
  if (prescription.kind === "off") return "progression_off";
  if (prescription.kind === "first") return "insufficient_history";
  return "no_change_needed";
}

function exerciseReason(
  action: AllowedActionKind,
  context: {
    engineChose: boolean;
    decision: Decision;
    pain: boolean;
    stalled: boolean;
    blockers: readonly ReasonCode[];
  },
): ReasonCode {
  if (action === "change_rep_range")
    return context.stalled ? "stalled" : "rep_range_unchanged";
  if (action === "substitute_exercise") {
    if (context.pain) return "pain_reported";
    return context.stalled ? "stalled" : "no_change_needed";
  }
  if (action === "no_change") return "no_change_needed";
  if (context.engineChose) return context.decision.reasonCode;
  return context.blockers[0] ?? "no_change_needed";
}

function proposedFor(
  action: AllowedActionKind,
  engineChose: boolean,
  decision: Decision,
  current: TargetBundle,
  prescribed: TargetBundle,
): TargetBundle | null {
  // A substitution proposes no numbers: which exercise replaces this one is
  // not a decision the progression engine makes.
  if (action === "substitute_exercise") return null;
  // The rep range the engine would set is the one it already has: it has no
  // rule for choosing a different range, so it offers the change, not a value.
  if (action === "change_rep_range" || action === "no_change") return current;
  if (!engineChose) return null;
  if (decision.action !== "keep") return prescribed;
  // The time actually reached may differ from the plan's starting time,
  // both at the ceiling and when rebuilding with more weight.
  return decision.holdStep === undefined ? current : prescribed;
}

function dayActions(
  input: AssembleAllowedActionsInput,
  day: ReviewCycleDay,
  days: readonly ReviewCycleDay[],
): AllowedActionView[] {
  const completion = input.dayCompletions.find(
    (row) => row.workoutDayId === day.workoutDayId,
  );
  const trained = (completion?.completedSessions ?? 0) > 0;
  const restIndex = nearestRestDayIndex(days, day.dayIndex);
  const average = completion?.averageActualMinutes ?? null;
  const estimated = day.estimatedMinutes;
  const ranLong =
    estimated !== null &&
    estimated > 0 &&
    average !== null &&
    average > estimated * LONG_SESSION_FACTOR;

  const args: ExplanationArgs = {
    dayName: day.name,
    dayIndex: day.dayIndex,
    restDayIndex: restIndex,
    estimatedMinutes: estimated,
    averageMinutes: average,
    exercises: day.exercises.length,
  };

  /*
   * A day that was never trained is the one worth moving, and the only place
   * the deterministic engine can move it to is a rest day in its own week —
   * the week is the unit the user's available weekdays are stated in.
   * `rotate-rest-day.ts` is not reused: it swaps a day with a FUTURE rest day
   * relative to today, and every day of a reviewed cycle is in the past.
   */
  const move = view(input.newId, {
    action: "move_workout",
    scope: "workout_day",
    exerciseId: null,
    workoutDayId: day.workoutDayId,
    current: { dayIndex: day.dayIndex } satisfies DayPlacement,
    proposed:
      restIndex === null ? null : ({ dayIndex: restIndex } satisfies DayPlacement),
    reasonCode: trained ? "no_change_needed" : "workout_never_done",
    // Nowhere to move it to is as good a reason to leave it as having trained
    // it: both mean this action changes nothing.
    blockers: trained || restIndex === null ? ["no_change_needed"] : [],
    args,
  });

  const shorten = view(input.newId, {
    action: "shorten_workout",
    scope: "workout_day",
    exerciseId: null,
    workoutDayId: day.workoutDayId,
    current: {
      estimatedMinutes: estimated,
      averageMinutes: average,
      exercises: day.exercises.length,
    } satisfies DayLength,
    /*
     * One exercise fewer, from the end. That is where the day's own priority
     * order puts what it can afford to lose, and it is how the deterministic
     * template already trims a day to a time budget.
     */
    proposed: ranLong
      ? ({
          exercises: Math.max(1, day.exercises.length - 1),
        } satisfies DayExerciseCount)
      : null,
    reasonCode: ranLong ? "workouts_ran_long" : "no_change_needed",
    blockers: ranLong ? [] : ["no_change_needed"],
    args,
  });

  return [move, shorten];
}

function cycleActions(
  input: AssembleAllowedActionsInput,
  days: readonly ReviewCycleDay[],
): AllowedActionView[] {
  const restDays = days.filter((day) => day.isRest).length;
  const workouts = days.length - restDays;
  const pain = input.metrics.painExercises.length > 0;
  const soreness = input.sorenessAverage;
  const sore = soreness !== null && soreness >= HIGH_SORENESS;
  const args: ExplanationArgs = { soreness };

  const recovery = view(input.newId, {
    action: "add_recovery",
    scope: "cycle",
    exerciseId: null,
    workoutDayId: null,
    current: { restDays } satisfies CycleRest,
    proposed: { restDays: restDays + 1 } satisfies CycleRest,
    reasonCode: pain ? "pain_reported" : sore ? "soreness_high" : "no_change_needed",
    blockers: pain || sore ? [] : ["no_change_needed"],
    args,
  });

  /*
   * The inbox's approvals, at the targets the review is willing to authorise.
   * Nothing approved is not an error and not a silent omission: the action is
   * offered blocked, because "why can I not add an exercise I saw?" is a
   * question the review has to answer too.
   */
  const approved = input.inspiration ?? [];
  const offer: InspirationProposal = {
    exercises: approved.map((exercise) => ({
      exerciseId: exercise.exerciseId,
      name: exercise.name,
      sets: INSPIRATION_SETS,
      ...inspirationReps(exercise),
    })),
  };
  const nothingApproved = offer.exercises.length === 0;

  const inspiration = view(input.newId, {
    action: "introduce_inspiration_exercise",
    scope: "cycle",
    exerciseId: null,
    workoutDayId: null,
    current: null,
    proposed: nothingApproved ? null : offer,
    reasonCode: nothingApproved ? "no_inspiration_approved" : "inspiration_available",
    blockers: nothingApproved ? ["no_inspiration_approved"] : [],
    args: { inspirationCount: offer.exercises.length },
  });

  const shape: CycleShape = { days: days.length, workouts, restDays };
  const keep = view(input.newId, {
    action: "keep",
    scope: "cycle",
    exerciseId: null,
    workoutDayId: null,
    current: shape,
    proposed: shape,
    reasonCode: "keep_structure",
    blockers: [],
    args: {},
  });

  return [recovery, inspiration, keep];
}

/**
 * The rep range an approved exercise is offered at.
 *
 * The suggestion is honoured where it is sane and clamped where it is not, so a
 * missing reading and an absurd one land in the same place the app plans in
 * rather than reaching a plan row. The ceiling is applied to the floor too:
 * a suggestion that arrives inverted still yields a range a plan can hold.
 */
function inspirationReps(approval: InspirationApproval): {
  repMin: number;
  repMax: number;
} {
  const repMin = clampReps(approval.suggestedRepMin, INSPIRATION_DEFAULT_REP_MIN);
  const repMax = clampReps(approval.suggestedRepMax, INSPIRATION_DEFAULT_REP_MAX);

  return { repMin, repMax: Math.max(repMin, repMax) };
}

function clampReps(suggested: number | null, fallback: number): number {
  if (suggested === null || !Number.isFinite(suggested)) return fallback;
  return Math.min(
    INSPIRATION_REP_CEILING,
    Math.max(INSPIRATION_REP_FLOOR, Math.round(suggested)),
  );
}

function view(
  newId: () => string,
  row: {
    action: AllowedActionKind;
    scope: AllowedActionView["scope"];
    exerciseId: string | null;
    workoutDayId: string | null;
    current: unknown;
    proposed: unknown;
    reasonCode: ReasonCode;
    blockers: readonly ReasonCode[];
    args: ExplanationArgs;
  },
): AllowedActionView {
  const blockingReasons: AllowedActionBlockingReason[] = [];
  for (const reasonCode of row.blockers) {
    if (blockingReasons.some((reason) => reason.reasonCode === reasonCode)) continue;
    blockingReasons.push({ reasonCode, explanation: explain(reasonCode, row.args) });
  }

  return {
    id: newId(),
    action: row.action,
    scope: row.scope,
    exerciseId: row.exerciseId,
    workoutDayId: row.workoutDayId,
    current: row.current,
    proposed: row.proposed,
    reasonCode: row.reasonCode,
    explanation: explain(row.reasonCode, {
      ...row.args,
      action: row.action,
      offered: blockingReasons.length === 0,
    }),
    blocked: blockingReasons.length > 0,
    blockingReasons,
  };
}

/** The targets a planned exercise carries, as one bundle. */
export function currentBundle(planned: ReviewPlannedExercise): TargetBundle {
  return {
    sets: planned.sets,
    repMin: planned.repMin,
    repMax: planned.repMax,
    targetLoad: planned.targetLoad,
    targetDurationSeconds: planned.targetDurationSeconds,
  };
}

/**
 * The engine's prescription as a whole target bundle, in the cycle's unit.
 *
 * A field the policy had no opinion on keeps what the plan said, exactly as
 * `edit-permissions.ts` does. The rep range is the one difference: a bundle
 * bound for a stored plan keeps its width, because the next cycle's engine
 * reads the top of the range to decide when load may move, and a range
 * collapsed to a single number is a double progression that can never climb.
 */
export function prescribedBundle(
  prescription: Prescription,
  current: TargetBundle,
  unit: Unit,
): TargetBundle {
  const reps = wholeAtLeast(prescription.reps, 0);
  const sets = wholeAtLeast(prescription.sets, 1);
  const seconds = wholeAtLeast(prescription.seconds, 0);

  return {
    sets: sets ?? current.sets,
    repMin: reps ?? current.repMin,
    repMax: reps === null ? current.repMax : Math.max(reps, current.repMax ?? reps),
    targetLoad:
      prescription.weight === undefined
        ? current.targetLoad
        : Math.max(0, fromKilograms(prescription.weight, unit)),
    targetDurationSeconds: seconds ?? current.targetDurationSeconds,
  };
}

type Decision = {
  action: AllowedActionKind;
  reasonCode: ReasonCode;
  /** A hold at its ceiling, or one rebuilding at a heavier weight. */
  holdStep?: HoldStep | undefined;
};

type HoldStep = NonNullable<ExplanationArgs["holdStep"]>;

/**
 * The engine's prescription, named in the action vocabulary.
 *
 * Classified by which field actually moved rather than by policy, because that
 * is what the user is being told: a duration that grew is an increase whether a
 * timed policy or a rep-climb produced it. The policy only decides how the
 * reason reads.
 */
function decide(
  prescription: Prescription,
  current: TargetBundle,
  prescribed: TargetBundle,
  strategy: string,
): Decision {
  const { policy, repsOnly } = mapStrategy(strategy);

  /*
   * A rule whose next step arrives on the calendar makes no decision the review
   * can offer. A wave's second week is heavier than its first, and its fourth
   * lighter than all of them, because of which week it is — not because
   * anything was hit or missed — so "you hit every set, so the weight goes up"
   * and "you have stalled long enough that backing off beats pushing on" would
   * both credit or blame a user for the calendar. The review keeps the plan's
   * targets, and the week itself is derived from the sessions logged when the
   * workout is prescribed, which is where the wave writes its own sentence.
   * `no_change_needed` is the honest code for that: the reason vocabulary is a
   * closed enum, and the review genuinely has no change to make.
   */
  const scheduledStep = prescription.kind === "up" || prescription.kind === "deload";
  if (scheduledStep && scheduledSteps(prescription.policy))
    return { action: "keep", reasonCode: "no_change_needed" };

  switch (prescription.kind) {
    case "off":
      return { action: "keep", reasonCode: "progression_off" };
    case "first":
      return { action: "keep", reasonCode: "insufficient_history" };
    case "hold": {
      const holdStep = holdStepOf(prescription);
      return {
        action: "keep",
        reasonCode:
          holdStep === undefined
            ? holdReason(prescription, current, repsOnly)
            : "no_change_needed",
        holdStep,
      };
    }
    case "up": {
      if (grew(prescribed.sets, current.sets))
        return { action: "increase_sets", reasonCode: "top_of_range" };
      if (grew(prescribed.targetDurationSeconds, current.targetDurationSeconds))
        return { action: "increase_repetitions", reasonCode: "held_full_time" };
      // A plan that refuses to move the load never reads a load change as one,
      // whatever the bar happened to hold.
      if (!repsOnly && grew(prescribed.targetLoad, current.targetLoad))
        return { action: "increase_weight", reasonCode: upReason(policy) };
      if (grew(prescribed.repMin, current.repMin))
        return { action: "increase_repetitions", reasonCode: "rep_climb" };
      return { action: "keep", reasonCode: "no_change_needed" };
    }
    case "deload": {
      // A step down for a Hard last set is the lifter's own say, not a stall.
      if (prescription.why?.[0] === FEEL_DROP_WHY && prescription.weight !== undefined)
        return { action: "decrease_weight", reasonCode: "felt_hard" };
      if (prescription.sets !== undefined && shrank(prescribed.sets, current.sets))
        return { action: "decrease_sets", reasonCode: "deload_due" };
      if (prescription.weight !== undefined || prescription.seconds !== undefined)
        return { action: "decrease_weight", reasonCode: "deload_due" };
      return { action: "keep", reasonCode: "no_change_needed" };
    }
  }
}

/** Why a hold is a hold: pain, a Hard last set, a clean session still climbing the rep range, a set ceiling, or a missed target. */
function holdReason(
  prescription: Prescription,
  current: TargetBundle,
  repsOnly: boolean,
): ReasonCode {
  if (prescription.why?.[0] === PAIN_HOLD_WHY) return "pain_reported";
  if (prescription.why?.[0] === NON_EVALUABLE_WHY) return "insufficient_history";
  if (prescription.why?.[0] === FEEL_HOLD_WHY) return "felt_hard";
  if (prescription.why?.[0] === REP_CLIMB_HOLD_WHY) return "rep_climb";

  const noLoadToAdd = repsOnly || (prescription.weight ?? 1) <= 0;
  const atCeiling = (current.sets ?? 0) >= MAX_BW_SETS;
  const atTopOfRange =
    current.repMax !== null &&
    prescription.reps !== undefined &&
    prescription.reps >= current.repMax;

  return noLoadToAdd && atCeiling && atTopOfRange
    ? "bodyweight_max_sets"
    : "missed_target";
}

/**
 * A hold at its time ceiling, or a hold rebuilding at a heavier weight. Both
 * are a decision rather than a shortfall, so the review reads them as nothing
 * to change, never as a missed target. Matched on the engine's exact template,
 * as the other holds are.
 */
function holdStepOf(prescription: Prescription): HoldStep | undefined {
  const template = prescription.why?.[0];
  if (template === HOLD_CEILING_WHY) return "ceiling";
  if (template === HEAVIER_HOLD_WHY) return "heavier";
  return undefined;
}

function upReason(policy: Policy): ReasonCode {
  if (policy === "greyskull") return "amrap_beat_target";
  if (policy === "double") return "top_of_range";
  if (policy === "time") return "held_full_time";
  return "every_set_hit";
}

/**
 * Stalled enough for the deload the policy would order.
 *
 * The metrics envelope already answers this for the exercises it covers; the
 * threshold is applied here too so an exercise the envelope has no row for is
 * not silently treated as fresh.
 *
 * A rule that backs off on schedule is asked first and answered no, whatever
 * the envelope says. Its threshold is zero — "misses are not counted" rather
 * than "deload immediately" — which every stall count in existence clears, and
 * a wave's top set is taken for as many reps as possible, so a week that fell
 * short is repeated by the rule itself rather than being a verdict the review
 * can act on. Without this, every wave exercise would be offered a rep-range
 * change it has not earned, on a rule whose reps the schedule dictates anyway.
 */
function isStalled(
  metrics: ReviewMetrics,
  exerciseId: string,
  prescription: Prescription,
  stallCount: number,
): boolean {
  if (scheduledSteps(prescription.policy)) return false;
  if (metrics.stalls.includes(exerciseId)) return true;
  if (prescription.policy === "off") return false;
  return stallCount >= DELOAD_AFTER[prescription.policy];
}

/**
 * Whether this rule's steps arrive on the calendar rather than being earned.
 *
 * Read off `DELOAD_AFTER` rather than kept as a second list of policy names
 * here: a zero there is the engine's own way of saying the rule does not count
 * misses, and a list would drift from it the first time a scheduled rule was
 * added.
 */
function scheduledSteps(policy: Policy): boolean {
  return policy !== "off" && DELOAD_AFTER[policy] <= 0;
}

/**
 * The nearest rest day in the same plan week of the cycle, or null when there
 * is none. Plan weeks are counted back from the cycle's last day
 * (`planWeeks`), so a first cycle's short lead-in week is a week of its own
 * and a fourteen-day cycle keeps its two halves.
 */
export function nearestRestDayIndex(
  days: readonly ReviewCycleDay[],
  dayIndex: number,
  dayCount: number = days.length,
): number | null {
  const week = planWeekOf(dayIndex, dayCount);
  if (week === null) return null;
  const candidates = days
    .filter(
      (day) => day.isRest && day.dayIndex >= week.first && day.dayIndex <= week.last,
    )
    .map((day) => day.dayIndex)
    .sort((a, b) => Math.abs(a - dayIndex) - Math.abs(b - dayIndex) || a - b);

  return candidates[0] ?? null;
}

function grew(next: number | null, current: number | null): boolean {
  return next !== null && next > (current ?? 0);
}

function shrank(next: number | null, current: number | null): boolean {
  return next !== null && current !== null && next < current;
}

/** An engine number as an integer the plan columns accept, or null. */
function wholeAtLeast(value: number | undefined, floor: number): number | null {
  if (value === undefined || !Number.isFinite(value)) return null;
  return Math.max(floor, Math.round(value));
}
