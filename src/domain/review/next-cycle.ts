import { z } from "zod";

import {
  PLAN_DRAFT_SCHEMA_VERSION,
  type PlanDraftDay,
  type PlanDraftExercise,
  type PlanDraftGroup,
  type PlanDraftPayload,
} from "@/domain/planning/contract";
import {
  movedTargets,
  sameBundle,
  type TargetBundle,
} from "@/domain/planning/edit-permissions";
import { WEEK_TWO_GROUP_SUFFIX } from "@/domain/planning/mirror-week";
import { targetRirOf } from "@/domain/progression/effort";
import { strategyAllowsModality } from "@/domain/progression/strategy-map";
import type { Unit } from "@/domain/progression/policies";
import {
  needsManualSetProgression,
  type PlannedSets,
} from "@/domain/workouts/planned-set-prescription";
import { CYCLE_DAY_COUNT, cycleEndDate, WEEK_DAY_COUNT } from "@/lib/cycles/plan-input";
import { toKilograms } from "@/lib/workouts/load-units";
import { setVariantFor, variantHasField } from "@/lib/workouts/modality";
import type {
  AllowedActionKind,
  AllowedActionView,
  RefreshCandidate,
} from "@/lib/reviews/contract";

import { explain } from "./explanations";
import type {
  ReviewCycleDay,
  ReviewCycleStructure,
  ReviewPlannedExercise,
} from "./inputs";
import { refreshOffersOf, type RefreshOffer } from "./refresh-offer";

/**
 * The next cycle, with no model in the loop.
 *
 * The previous cycle's structure is the plan: the same days in the same order,
 * the same rest pattern, the same exercises in the same groups with the same
 * strategies. The only thing that moves is a target, and only where the review
 * offers an unblocked progression action for that exercise. Everything else is
 * held, which is what makes this a plan a person can approve without reading
 * it twice — nothing in it is a surprise.
 *
 * One exception, and it is one the review authorised by name: where the review
 * offers to refresh a stale accessory, the top candidate of that offer takes the
 * slot on every day the outgoing exercise appears. The exercise changes and the
 * slot does not — same group, same rest, the targets the offer inherited — so
 * the swap is still a plan nobody has to read twice.
 *
 * The action's `id` travels on every row as `allowedActionId`, so what the
 * draft did can be traced back to the decision that authorised it, and the
 * weight the engine prescribed travels with it as `targetLoadKg` — in
 * kilograms, whatever unit the review was framed in, because that is the only
 * unit the plan columns store.
 *
 * Pure, and deterministic in the strong sense: the same review produces the
 * same payload, byte for byte.
 */

export type DeterministicDraftInput = {
  /** The reviewed cycle, whose shape the draft repeats. */
  previous: ReviewCycleStructure;
  actions: readonly AllowedActionView[];
  /**
   * ISO local date the new cycle's day 0 falls on. Any date is fine: when it
   * is not a whole number of weeks after the previous start, the fortnight is
   * rotated so each day keeps its weekday rather than shifted onto new ones.
   */
  startsOn: string;
  /**
   * The review this draft descends from. Accepted so the whole input arrives as
   * one object; it is recorded by the caller on the draft row, not in the
   * payload, which has no field for it.
   */
  reviewId?: string | null | undefined;
};

/** The actions that move a target. Exactly one may be unblocked per exercise. */
const TARGET_MOVING: readonly AllowedActionKind[] = [
  "increase_repetitions",
  "increase_weight",
  "increase_sets",
  "decrease_weight",
  "decrease_sets",
];

const INCREASES: readonly AllowedActionKind[] = [
  "increase_repetitions",
  "increase_weight",
  "increase_sets",
];

/** Kinds a draft's `groups` may carry; an ungrouped row's `normal` is not one. */
const DRAFT_GROUP_KINDS: readonly PlanDraftGroup["kind"][] = ["superset", "circuit"];

const HELD_EXPLANATION = "Targets stay exactly as they were last cycle.";

/**
 * The draft schema's ceiling for `cycleTitle`. Repeated rather than imported
 * because that schema lives under `src/server/` and this module is pure; the
 * unit test holds the two against each other.
 */
const MAX_CYCLE_TITLE_LENGTH = 80;

/** `AllowedActionView.proposed` is unknown by contract; a bundle has to prove itself. */
const targetBundleSchema = z.strictObject({
  sets: z.int().nullable(),
  repMin: z.int().nullable(),
  repMax: z.int().nullable(),
  targetLoad: z.number().nullable(),
  targetDurationSeconds: z.int().nullable(),
});

export function buildDeterministicDraft(
  input: DeterministicDraftInput,
): PlanDraftPayload {
  const byExercise = groupActions(input.actions);
  const warnings: string[] = [];
  const warn = (message: string) => {
    if (!warnings.includes(message)) warnings.push(message);
  };

  const counts = { up: 0, held: 0, deloaded: 0, steppedDown: 0, pain: 0, refreshed: 0 };
  const counted = new Set<string>();

  /*
   * The swaps this draft carries out, by the exercise each one replaces.
   *
   * The top candidate, on every day the outgoing exercise appears: the review
   * ranked them for that exercise, and leaving one day behind would keep an
   * accessory the review found stale while adding its replacement beside it —
   * more volume rather than a change of scenery, and a shape gate 13 refuses.
   */
  const refreshByExercise = new Map(
    refreshOffersOf(input.actions).flatMap((offer) => {
      const candidate = offer.candidates[0];
      return candidate === undefined ? [] : [[offer.exerciseId, { offer, candidate }]];
    }),
  );

  const days = [...rotatePreviousCycle(input.previous, input.startsOn).days]
    // Built in the fortnight's own order, so the warnings and the counts read
    // in the order the cycle was trained rather than in the rotated one.
    .sort((a, b) => a.dayIndex - b.dayIndex)
    .map((day) => {
      const planned = day.isRest ? [] : day.exercises;
      const rows = planned.map((exercise): DraftRow => {
        const swap = refreshByExercise.get(exercise.exerciseId);

        if (swap !== undefined) {
          if (!counted.has(exercise.exerciseId)) {
            counted.add(exercise.exerciseId);
            counts.refreshed += 1;
          }

          return {
            exercise,
            // The candidate's own targets, which are the outgoing row's
            // inherited and clamped: the slot keeps its volume, so a superset
            // built on a shared set count still holds after the swap.
            bundle: {
              sets: swap.candidate.sets,
              repMin: swap.candidate.repMin,
              repMax: swap.candidate.repMax,
              targetLoad: null,
              targetDurationSeconds: null,
            },
            changed: true,
            action: null,
            refresh: swap,
          };
        }

        const actions = byExercise.get(exercise.exerciseId) ?? [];
        const move = unblockedMove(actions, exercise.exerciseId);
        const carried = move ?? keepThatMoves(actions);
        const bundle =
          carried === null ? currentOf(exercise) : bundleOf(carried, exercise);
        const changed = !sameBundle(bundle, currentOf(exercise));

        if (!counted.has(exercise.exerciseId)) {
          counted.add(exercise.exerciseId);
          tally(counts, move, actions);
        }
        if (
          isProgressionOff(actions) &&
          needsManualSetProgression(exercise.plannedSets)
        )
          warn(
            `${exercise.name} has warm-up or varying set targets, so its targets stay exactly as they are.`,
          );

        return {
          exercise,
          bundle,
          changed,
          action: enacted(actions, move),
          refresh: null,
        };
      });

      const groups = keptGroups(day, rows, warn);
      const groupIds = new Set(groups.map((group) => group.id));

      return {
        dayOffset: day.dayOffset,
        name: dayName(day),
        isRest: day.isRest,
        groups,
        exercises: rows.map((row) =>
          draftExercise(
            row,
            groupIds,
            row.refresh === null
              ? explanationFor(row.exercise.exerciseId, byExercise)
              : refreshExplanation(row.exercise, row.refresh),
            input.previous.unit,
          ),
        ),
      } satisfies PlanDraftDay;
    })
    .sort((a, b) => a.dayOffset - b.dayOffset);

  return {
    schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
    cycleTitle: cycleTitle(input.previous),
    summary: summarize(days.length, counts),
    warnings,
    days,
  };
}

/** What the draft's summary counts, and the only tally the caller reads. */
type DraftCounts = {
  up: number;
  held: number;
  deloaded: number;
  /** Weight taken off because two workouts running ended Hard, not for a stall. */
  steppedDown: number;
  pain: number;
  /** Accessories the review's refresh offer replaced. */
  refreshed: number;
};

/** One reviewed day, on the offset it occupies in the cycle that follows. */
export type RotatedPreviousDay = ReviewCycleDay & {
  /**
   * 0-13 within the new fortnight. `dayIndex` is the day's place in the
   * reviewed window (`reviewWindow`), which is the old cycle's own offset
   * whenever that cycle was fourteen days.
   */
  dayOffset: number;
};

export type RotatedPreviousCycle = {
  /** ISO local date of the new cycle's day 0. */
  startsOn: string;
  /** The unit every load in `days` is expressed in, carried from the review. */
  unit: Unit;
  /** All fourteen days, in `dayOffset` order. */
  days: readonly RotatedPreviousDay[];
};

/**
 * The fourteen days of the reviewed cycle the next one is built from.
 *
 * A first cycle runs 11 to 19 days so that it ends on a Sunday; every cycle
 * after it is a fortnight. The window always ends on the reviewed cycle's last
 * day: its last fourteen days when it has at least fourteen, or its last full
 * week twice when it is shorter, the second copy re-keying its groups (`~2`) so
 * a draft's group ids stay unique. Its `startsOn` is the window's own first
 * date and its `dayIndex` values run 0-13, so the weekday rotation below reads
 * it exactly like a fortnight. A fourteen-day cycle is its own window.
 */
export function reviewWindow(previous: ReviewCycleStructure): ReviewCycleStructure {
  const length = previous.days.length;
  if (length === CYCLE_DAY_COUNT) return previous;

  const days = [...previous.days].sort((a, b) => a.dayIndex - b.dayIndex);
  // Days the window starts after the cycle does: negative for a short cycle,
  // whose window reaches back before its first date.
  const lead = length - CYCLE_DAY_COUNT;
  const startsOn = cycleEndDate(previous.startsOn, lead + 1);

  if (lead > 0) {
    return {
      ...previous,
      startsOn,
      days: days.slice(lead).map((day) => ({ ...day, dayIndex: day.dayIndex - lead })),
    };
  }

  const lastWeek = days.slice(length - WEEK_DAY_COUNT);
  return {
    ...previous,
    startsOn,
    days: [
      ...lastWeek.map((day, index) => ({ ...day, dayIndex: index })),
      ...lastWeek.map((day, index) => repeatedReviewDay(day, index + WEEK_DAY_COUNT)),
    ],
  };
}

/** The window's second copy of a day, its groups re-keyed like the mirror's. */
function repeatedReviewDay(day: ReviewCycleDay, dayIndex: number): ReviewCycleDay {
  const own = new Set(day.groups.map((group) => group.id));
  return {
    ...day,
    dayIndex,
    groups: day.groups.map((group) => ({
      ...group,
      id: `${group.id}${WEEK_TWO_GROUP_SUFFIX}`,
    })),
    exercises: day.exercises.map((exercise) =>
      exercise.groupId !== null && own.has(exercise.groupId)
        ? { ...exercise, groupId: `${exercise.groupId}${WEEK_TWO_GROUP_SUFFIX}` }
        : exercise,
    ),
  };
}

/**
 * The reviewed fortnight on the new cycle's day offsets.
 *
 * A day is defined by its weekday as much as by its contents: Monday's push day
 * is Monday's. A start that is not a whole number of weeks after the previous
 * one would drag every day onto a new weekday — and onto days the user never
 * offered — so the fortnight is rotated by the phase difference instead. The
 * first days of the new cycle are then the days that would have fallen this
 * week, and nothing waits for a matching calendar date.
 *
 * The fortnight is the reviewed cycle's `reviewWindow`, so a first cycle of any
 * length rotates the same way.
 *
 * Exported because four things have to agree about where a day landed: the
 * deterministic draft, the prompt the model is given, the gates that judge what
 * it answered, and the diff the user reads. A second copy of this arithmetic is
 * how they would come to disagree.
 */
export function rotatePreviousCycle(
  previous: ReviewCycleStructure,
  startsOn: string,
): RotatedPreviousCycle {
  const window = reviewWindow(previous);
  const shift = phaseShift(window.startsOn, startsOn);

  return {
    startsOn,
    unit: window.unit,
    days: window.days
      .map((day) => ({
        ...day,
        dayOffset: (day.dayIndex - shift + CYCLE_DAY_COUNT) % CYCLE_DAY_COUNT,
      }))
      .sort((a, b) => a.dayOffset - b.dayOffset),
  };
}

/** Days the new start sits ahead of the previous start's weekday, 0 to 6. */
function phaseShift(previousStartsOn: string, startsOn: string): number {
  const days = Math.round(
    (Date.parse(`${startsOn}T00:00:00.000Z`) -
      Date.parse(`${previousStartsOn}T00:00:00.000Z`)) /
      86_400_000,
  );
  return ((days % 7) + 7) % 7;
}

/** Whether a plan row for this exercise may state a weight. */
function carriesLoad(exercise: ReviewPlannedExercise): boolean {
  return variantHasField(
    setVariantFor({
      modality: exercise.modality ?? "strength",
      assisted: exercise.assisted,
    }),
    "load",
  );
}

/**
 * The rule a carried-over row keeps.
 *
 * A row stored before the editor and the gates refused the pairing may hold a
 * maximum-based rule on an exercise whose set row has no load box to read it
 * from (an assisted one). Carrying it forward would send the new plan into the
 * same gate that refuses it, and the reviewed cycle is not a draft the lifter
 * could repair. It becomes `manual` here, the rule the engine already reads
 * such a row by, so the plan states no weight the row cannot show.
 */
export function carriedStrategy(
  exercise: Pick<
    ReviewPlannedExercise,
    "progressionStrategy" | "modality" | "assisted"
  >,
): string {
  return strategyAllowsModality(
    exercise.progressionStrategy,
    exercise.modality ?? "strength",
    exercise.assisted,
  )
    ? exercise.progressionStrategy
    : "manual";
}

/** One swap this draft carries out: the offer, and the candidate it applies. */
type AppliedRefresh = { offer: RefreshOffer; candidate: RefreshCandidate };

type DraftRow = {
  /** The row of the reviewed cycle. On a refreshed row, the one being replaced. */
  exercise: ReviewPlannedExercise;
  bundle: TargetBundle;
  changed: boolean;
  action: AllowedActionView | null;
  /** Non-null where the review's refresh offer replaces this exercise. */
  refresh: AppliedRefresh | null;
};

/**
 * What a refreshed row progresses by.
 *
 * Not the outgoing row's strategy: that was chosen for the movement leaving the
 * plan, and a percentage of a maximum or a training max belongs to the exercise
 * it was measured on, not to whatever takes its place. Reps first and load once
 * the range is full is the rule that fits every movement a candidate can be —
 * they all count repetitions — and it invents no weight for one that has never
 * been loaded.
 */
const REFRESH_STRATEGY = "double_progression";

function draftExercise(
  row: DraftRow,
  groupIds: ReadonlySet<string>,
  explanation: string,
  unit: Unit,
): PlanDraftExercise {
  const { exercise, bundle } = row;

  if (row.refresh !== null) {
    return refreshedExercise(row, row.refresh, groupIds, explanation);
  }
  const sets = Math.max(1, bundle.sets ?? exercise.plannedSets?.items.length ?? 1);

  return {
    groupId:
      exercise.groupId !== null && groupIds.has(exercise.groupId)
        ? exercise.groupId
        : null,
    plannedSets: nextPlannedSets(exercise, bundle, sets, row.changed),
    exerciseId: exercise.exerciseId,
    allowedActionId: row.action?.id ?? null,
    sets,
    repMin: bundle.repMin,
    repMax: bundle.repMax,
    /*
     * The bundle is in the review's unit; the column is kilograms. Converted
     * once, here, rather than left for whoever writes the row to remember.
     *
     * Only where the movement is externally loaded. A pull-up's prescribed
     * weight is what would hang from a belt, and a plan row has nowhere to put
     * that — writing it into `target_load_kg` would say the pull-up itself
     * weighs 2.5 kg, which the target validator rightly refuses.
     */
    targetLoadKg: carriesLoad(exercise)
      ? bundle.targetLoad === null
        ? null
        : toKilograms(bundle.targetLoad, unit)
      : null,
    targetDurationSeconds: bundle.targetDurationSeconds,
    // A row from before the taps may still carry an RPE: it carries forward as
    // the RIR it is, and the plan never states an RPE again.
    targetRir: targetRirOf(exercise),
    targetRpe: null,
    restSeconds: exercise.restSeconds ?? 0,
    progressionStrategy: carriedStrategy(exercise),
    // `progression` is the claim that the engine moved this row; a held target
    // is the same established exercise it was last cycle.
    sourceType: row.changed ? "progression" : "established",
    explanation,
  };
}

/**
 * A row for the exercise that takes a stale accessory's place.
 *
 * The slot survives, the movement changes: the group, the rest and the position
 * in the day are the outgoing row's, and everything the plan would have to
 * invent for a movement nobody has logged is left empty. No load, because there
 * is no history to carry one over from and the review authorised none; no
 * duration, because the offer is stated in repetitions; no effort target,
 * because the outgoing row's RIR was calibrated against another exercise.
 *
 * `plannedSets` is deliberately null rather than the outgoing sequence: that
 * sequence may carry warm-ups at the old exercise's weights, and a fresh
 * movement is planned as one uniform target the logger derives its sets from.
 */
function refreshedExercise(
  row: DraftRow,
  refresh: AppliedRefresh,
  groupIds: ReadonlySet<string>,
  explanation: string,
): PlanDraftExercise {
  const { exercise } = row;
  const { candidate } = refresh;

  return {
    groupId:
      exercise.groupId !== null && groupIds.has(exercise.groupId)
        ? exercise.groupId
        : null,
    plannedSets: null,
    exerciseId: candidate.exerciseId,
    allowedActionId: refresh.offer.actionId,
    sets: candidate.sets,
    repMin: candidate.repMin,
    repMax: candidate.repMax,
    targetLoadKg: null,
    targetDurationSeconds: null,
    targetRir: null,
    targetRpe: null,
    restSeconds: exercise.restSeconds ?? 0,
    progressionStrategy: REFRESH_STRATEGY,
    sourceType: "refresh",
    explanation,
  };
}

/**
 * Why this row replaced another, in the review's own words where it had them.
 *
 * The action's sentence first: it was written when the offer was assembled and
 * already names both exercises, so the plan and the review card cannot end up
 * saying different things about one swap. The reason code is re-rendered only
 * when a stored action carried no sentence at all.
 */
function refreshExplanation(
  exercise: ReviewPlannedExercise,
  refresh: AppliedRefresh,
): string {
  if (refresh.offer.why !== "") return refresh.offer.why;

  return explain(refresh.candidate.why, {
    exerciseName: exercise.name,
    replacementName: refresh.candidate.name,
  });
}

/**
 * The individual set targets, rebuilt when a target moved.
 *
 * A sequence with warm-ups or varying targets is left exactly as it is: it
 * progresses by hand (PROGRESSION_ENGINE.md), so the engine offered nothing to
 * apply to it in the first place. A uniform sequence is the same target written
 * out per set, and leaving it behind while the scalar target moved would make
 * the row contradict itself — the logger reads the sequence first.
 */
function nextPlannedSets(
  exercise: ReviewPlannedExercise,
  bundle: TargetBundle,
  sets: number,
  changed: boolean,
): PlannedSets | null {
  const sequence = exercise.plannedSets;
  if (sequence === null) return null;
  if (!changed || needsManualSetProgression(sequence)) return sequence;

  const first = sequence.items[0];
  const usesReps = first?.reps != null;
  const reps = bundle.repMin ?? first?.reps ?? null;
  const seconds = bundle.targetDurationSeconds ?? first?.durationSeconds ?? null;

  return {
    version: 1,
    items: Array.from({ length: sets }, (_unused, index) => ({
      setNumber: index + 1,
      role: "working" as const,
      reps: usesReps ? reps : null,
      durationSeconds: usesReps ? null : seconds,
      // Tempo is only meaningful on a rep target, which is also the only shape
      // the set schema accepts it in.
      tempo: usesReps ? (first?.tempo ?? null) : null,
    })),
  };
}

/**
 * The groups the day keeps.
 *
 * A superset's rounds are its members' set count, and the gates enforce that.
 * When a progression gave one member an extra set the pairing no longer holds,
 * so the group is dropped and the day says so — silently holding the set the
 * engine awarded would be a worse trade than losing a pairing.
 */
function keptGroups(
  day: ReviewCycleDay,
  rows: readonly DraftRow[],
  warn: (message: string) => void,
): PlanDraftGroup[] {
  const kept: PlanDraftGroup[] = [];

  for (const group of day.groups) {
    if (!isDraftGroupKind(group.kind)) continue;

    const members = rows.filter((row) => row.exercise.groupId === group.id);
    const rounds = members[0] ? setsOf(members[0]) : null;
    const uniform =
      members.length >= 2 && members.every((row) => setsOf(row) === rounds);

    if (!uniform || rounds === null) {
      warn(
        `Day ${String(day.dayIndex + 1)} drops its ${group.kind} because its exercises no longer share a set count.`,
      );
      continue;
    }

    kept.push({
      id: group.id,
      kind: group.kind,
      label: group.label,
      rounds,
      restSecondsAfter: group.restSecondsAfter ?? 0,
    });
  }

  return kept;
}

function setsOf(row: DraftRow): number {
  return Math.max(1, row.bundle.sets ?? row.exercise.plannedSets?.items.length ?? 1);
}

function isDraftGroupKind(kind: string): kind is PlanDraftGroup["kind"] {
  return DRAFT_GROUP_KINDS.some((allowed) => allowed === kind);
}

function groupActions(
  actions: readonly AllowedActionView[],
): Map<string, AllowedActionView[]> {
  const byExercise = new Map<string, AllowedActionView[]>();

  for (const action of actions) {
    if (action.scope !== "exercise" || action.exerciseId === null) continue;
    const rows = byExercise.get(action.exerciseId) ?? [];
    rows.push(action);
    byExercise.set(action.exerciseId, rows);
  }

  return byExercise;
}

/**
 * The one unblocked action that moves this exercise's targets, if there is one.
 *
 * Two would mean the review offered contradictory moves for one exercise, which
 * no rule in `allowed-actions.ts` can produce. Refused loudly rather than
 * resolved by picking one: a draft built from a review that disagrees with
 * itself is not a plan anybody should be asked to approve.
 */
function unblockedMove(
  actions: readonly AllowedActionView[],
  exerciseId: string,
): AllowedActionView | null {
  const moves = actions.filter(
    (action) => !action.blocked && TARGET_MOVING.includes(action.action),
  );

  if (moves.length > 1) {
    throw new Error(
      `Exercise ${exerciseId} has ${String(moves.length)} unblocked progression actions (${moves
        .map((action) => action.action)
        .join(", ")}); exactly one is allowed.`,
    );
  }

  return moves[0] ?? null;
}

/**
 * An unblocked `keep` that still moves a target, or null.
 *
 * A hold can reach its ceiling or restart at a heavier weight during a
 * cycle. In both cases the time to keep can differ from the original plan.
 */
function keepThatMoves(
  actions: readonly AllowedActionView[],
): AllowedActionView | null {
  const keep = actions.find((action) => !action.blocked && action.action === "keep");
  if (keep === undefined) return null;
  const proposed = targetBundleSchema.safeParse(keep.proposed);
  const current = targetBundleSchema.safeParse(keep.current);
  if (!proposed.success || !current.success) return null;
  return movedTargets(proposed.data, current.data) === null ? null : keep;
}

/** The action the draft enacts for one exercise: the move, else holding still. */
function enacted(
  actions: readonly AllowedActionView[],
  move: AllowedActionView | null,
): AllowedActionView | null {
  if (move !== null) return move;
  return (
    actions.find((action) => !action.blocked && action.action === "keep") ??
    actions.find((action) => !action.blocked && action.action === "no_change") ??
    null
  );
}

/**
 * Why this row reads the way it does.
 *
 * The move's own sentence when something moved; otherwise the `keep` action's,
 * blocked or not, because that is the row that names the cause — pain, manual
 * progression, a missed target — while `no_change` only says that nothing
 * changed.
 */
function explanationFor(
  exerciseId: string,
  byExercise: ReadonlyMap<string, AllowedActionView[]>,
): string {
  const actions = byExercise.get(exerciseId) ?? [];
  const move = actions.find(
    (action) => !action.blocked && TARGET_MOVING.includes(action.action),
  );
  if (move) return move.explanation;

  const keep = actions.find((action) => action.action === "keep");
  return keep?.explanation ?? HELD_EXPLANATION;
}

function isProgressionOff(actions: readonly AllowedActionView[]): boolean {
  return actions.some(
    (action) => action.action === "keep" && action.reasonCode === "progression_off",
  );
}

function bundleOf(
  action: AllowedActionView,
  exercise: ReviewPlannedExercise,
): TargetBundle {
  const parsed = targetBundleSchema.safeParse(action.proposed);

  if (!parsed.success) {
    throw new Error(
      `The ${action.action} action for ${exercise.name} proposes no target bundle, so there is nothing to apply.`,
    );
  }

  /*
   * The action states one exercise's targets from its first day, and this row
   * may be another day's. A target the action leaves alone stays what this row
   * already carries, so an exercise filled to different set counts on different
   * days comes out of a hold with each day's own count.
   */
  const current = targetBundleSchema.safeParse(action.current);
  if (!current.success) return parsed.data;

  const moved = movedTargets(parsed.data, current.data);
  const own = currentOf(exercise);

  return {
    sets: moved?.sets ?? own.sets,
    repMin: moved?.repMin ?? own.repMin,
    repMax: moved?.repMax ?? own.repMax,
    targetLoad: moved?.targetLoad ?? own.targetLoad,
    targetDurationSeconds: moved?.targetDurationSeconds ?? own.targetDurationSeconds,
  };
}

function currentOf(exercise: ReviewPlannedExercise): TargetBundle {
  return {
    sets: exercise.sets,
    repMin: exercise.repMin,
    repMax: exercise.repMax,
    targetLoad: exercise.targetLoad,
    targetDurationSeconds: exercise.targetDurationSeconds,
  };
}

function tally(
  counts: DraftCounts,
  move: AllowedActionView | null,
  actions: readonly AllowedActionView[],
): void {
  if (move !== null) {
    if (INCREASES.includes(move.action)) counts.up += 1;
    else if (move.reasonCode === "felt_hard") counts.steppedDown += 1;
    else counts.deloaded += 1;
    return;
  }

  const painHeld = actions.some(
    (action) =>
      action.action === "keep" &&
      (action.reasonCode === "pain_reported" ||
        action.blockingReasons.some((reason) => reason.reasonCode === "pain_reported")),
  );

  if (painHeld) counts.pain += 1;
  else counts.held += 1;
}

function dayName(day: ReviewCycleDay): string {
  const name = day.name?.trim();
  if (name) return name;
  return day.isRest ? "Rest" : `Day ${String(day.dayIndex + 1)}`;
}

function cycleTitle(previous: ReviewCycleStructure): string {
  const title = previous.title?.trim();
  return (title ? title : "Next cycle").slice(0, MAX_CYCLE_TITLE_LENGTH);
}

/**
 * Counts rather than sentences. "2 up, 3 held" reads at a glance and cannot
 * fall into the singular/plural traps a generated sentence would.
 */
function summarize(dayCount: number, counts: DraftCounts): string {
  const total =
    counts.up + counts.held + counts.deloaded + counts.steppedDown + counts.pain;
  const shape =
    counts.refreshed === 0
      ? `The same ${String(dayCount)} days, order and exercises as last cycle.`
      : `The same ${String(dayCount)} days and order as last cycle, with ${plural(counts.refreshed, "exercise")} swapped for variety.`;

  if (total === 0) return `${shape} There was nothing to progress.`;

  // Said only when it happened: most cycles have none, and "0 stepped down" would
  // read as a finding about a lifter who never asked for one.
  const steppedDown =
    counts.steppedDown === 0 ? "" : ` ${String(counts.steppedDown)} stepped down,`;

  return `${shape} Targets: ${String(counts.up)} up, ${String(counts.held)} held, ${String(counts.deloaded)} deloaded,${steppedDown} ${String(counts.pain)} held while pain settles.`;
}

function plural(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? "" : "s"}`;
}
