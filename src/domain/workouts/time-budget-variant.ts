import {
  estimateDayMinutes,
  estimateDayMinutesV1,
  estimateDayMinutesV2,
  type TimedExercise,
} from "@/domain/planning/estimate-duration";
import type { TemplateBucket } from "@/domain/planning/pattern-slugs";
import type { PlannedSets } from "@/domain/workouts/planned-set-prescription";
import type { WorkoutPreparationFacts } from "@/lib/workouts/workout-preparation";
import type {
  SessionStartContextV2,
  TimeBudgetIntent,
} from "@/domain/workouts/session-start-context";

/**
 * "I only have 25 minutes" — resolved deterministically, on the device and
 * again on the server.
 *
 * Pure, browser-safe and version-pinned, because the two sides run it at
 * different times against the same facts: the phone decides in a gym with no
 * network, the server re-decides when the workout finally syncs, possibly after
 * a deploy. If the two can disagree, a session the user actually performed
 * becomes permanently unsyncable — so every input is fixed (the frozen start
 * context plus the signed proof), every ordering is explicit, and the
 * implementation identifies itself so an old queued choice is never re-judged
 * by newer rules.
 *
 * What it does NOT do is as important. It never cuts a set, a unilateral side,
 * a group round, a warm-up or a rest interval, never reorders or re-times what
 * it keeps, and never touches the underlying plan. It removes WHOLE units of
 * work from the END and leaves everything else exactly as prescribed.
 */

export const TIME_BUDGET_MIN_MINUTES = 5;
export const TIME_BUDGET_MAX_MINUTES = 240;

/** Which partitioning rules produced a selection. */
export const TIME_BUDGET_SELECTOR_VERSION = 1 as const;
/**
 * Which units are refused as deferrable. Version 2 also protects a cardio
 * block, the way Plan again does, so the shorter version takes lifting and the
 * core circuit instead; version 1 let the cardio go like any other tail unit.
 */
export const PROTECTION_POLICY_VERSION = 2 as const;
/** The first protection policy, still honored for choices queued under it. */
const PROTECTION_POLICY_VERSION_WITHOUT_CARDIO = 1 as const;
/**
 * Which duration estimator scored them. Version 3 prices a day's setup, rest and
 * the warm-up sets the plan writes. Version 2 also charged two implicit warm-up
 * sets per main pattern, which a workout never shows; version 1 counted work and
 * stated rest alone.
 */
export const DURATION_ESTIMATOR_VERSION = 3 as const;

export type TimeBudgetVersions = {
  selector: number;
  protection: number;
  estimator: number;
};

/**
 * Every implementation triple this build can still judge a choice with.
 *
 * A queued start signed against an older triple must be drained by a build that
 * still lists it, rather than re-run under today's constants — re-scoring last
 * week's accepted workout with a changed estimator is how a synced session
 * turns into a conflict nobody can resolve.
 */
export const SUPPORTED_TIME_BUDGET_VERSIONS: readonly Readonly<TimeBudgetVersions>[] = [
  {
    selector: TIME_BUDGET_SELECTOR_VERSION,
    protection: PROTECTION_POLICY_VERSION_WITHOUT_CARDIO,
    estimator: 1,
  },
  {
    selector: TIME_BUDGET_SELECTOR_VERSION,
    protection: PROTECTION_POLICY_VERSION_WITHOUT_CARDIO,
    estimator: 2,
  },
  {
    selector: TIME_BUDGET_SELECTOR_VERSION,
    protection: PROTECTION_POLICY_VERSION_WITHOUT_CARDIO,
    estimator: 3,
  },
  {
    selector: TIME_BUDGET_SELECTOR_VERSION,
    protection: PROTECTION_POLICY_VERSION,
    estimator: DURATION_ESTIMATOR_VERSION,
  },
];

/** The movement patterns whose presence makes a unit undeferrable. */
const PROTECTED_BUCKETS: readonly TemplateBucket[] = ["push", "pull", "hinge", "knee"];

export class UnsupportedTimeBudgetVersionError extends Error {
  override readonly name = "UnsupportedTimeBudgetVersionError";
  constructor(readonly versions: TimeBudgetVersions) {
    super(
      `This shorter-workout implementation version is not supported here (selector ${String(versions.selector)}, protection ${String(versions.protection)}, estimator ${String(versions.estimator)}).`,
    );
  }
}

export type TimeBudgetSlot = {
  id: string;
  position: number;
  groupId: string | null;
  groupPosition: number | null;
  laterality: string | null;
  sets: number | null;
  repMin: number | null;
  repMax: number | null;
  targetDurationSeconds: number | null;
  restSeconds: number | null;
  plannedSets: PlannedSets | null;
  /** From the signed proof; null = unknown, which protects the unit. */
  patternBucket: TemplateBucket | null;
  /**
   * From the signed proof: the exercise's modality is cardio. Read only by
   * protection policy 2 onward; a proof issued earlier never states it.
   */
  cardio?: boolean | undefined;
};

export type TimeBudgetGroup = {
  id: string;
  kind: "normal" | "superset" | "circuit";
  restSecondsAfter: number | null;
  position: number;
};

/**
 * The smallest thing that can be kept or deferred.
 *
 * A superset or circuit is ONE unit containing every member, contiguous or not.
 * The logger may render a group's members as two separate runs; that is a
 * rendering fact, never a statement that half a superset is a sensible thing to
 * perform alone.
 */
export type TimeBudgetUnit = {
  /** The group id for a superset/circuit, else the slot id. */
  id: string;
  slotIds: string[];
  protected: boolean;
  protection: "first-unit" | "cardio" | "pattern" | "unknown-pattern" | null;
};

export type TimeBudgetSelection =
  | { status: "invalid-budget" }
  | { status: "unmeasurable"; slotIds: string[] }
  | { status: "full-fits"; estimatedMinutes: number; units: TimeBudgetUnit[] }
  | {
      status: "infeasible";
      minimumMinutes: number;
      protectedUnitIds: string[];
      units: TimeBudgetUnit[];
    }
  | {
      status: "variant";
      baseEstimatedMinutes: number;
      acceptedEstimatedMinutes: number;
      retainedUnitIds: string[];
      deferredUnitIds: string[];
      acceptedSlotIds: string[];
      deferredSlotIds: string[];
      units: TimeBudgetUnit[];
    };

export type TimeBudgetVariant = Extract<TimeBudgetSelection, { status: "variant" }>;

export type TimeBudgetInput = {
  slots: readonly TimeBudgetSlot[];
  groups: readonly TimeBudgetGroup[];
  budgetMinutes: unknown;
  versions?: TimeBudgetVersions | undefined;
};

export function selectTimeBudgetVariant(input: TimeBudgetInput): TimeBudgetSelection {
  if (input.versions && !isSupportedTimeBudgetVersions(input.versions))
    throw new UnsupportedTimeBudgetVersionError(input.versions);

  const budget = input.budgetMinutes;
  if (
    typeof budget !== "number" ||
    !Number.isInteger(budget) ||
    budget < TIME_BUDGET_MIN_MINUTES ||
    budget > TIME_BUDGET_MAX_MINUTES
  )
    return { status: "invalid-budget" };

  // Sorted here rather than trusted from the caller: the device builds this
  // from a cached array and the server from a SQL result, and a shorter version
  // that depends on which one you asked is not deterministic.
  const slots = [...input.slots].sort((a, b) =>
    a.position === b.position ? compareIds(a.id, b.id) : a.position - b.position,
  );

  const unmeasurable = slots.filter(isUnmeasurable).map((slot) => slot.id);
  if (unmeasurable.length > 0) return { status: "unmeasurable", slotIds: unmeasurable };

  // Chosen by the versions the input carries: a start proved with the first
  // estimator is judged by it however long after a newer one shipped.
  const estimatorVersion = input.versions?.estimator ?? DURATION_ESTIMATOR_VERSION;
  const estimator =
    estimatorVersion === 1
      ? estimateDayMinutesV1
      : estimatorVersion === 2
        ? estimateDayMinutesV2
        : estimateDayMinutes;
  const estimate = (members: readonly TimeBudgetSlot[]) =>
    estimator({ exercises: members.map(timedExercise), groups: input.groups });

  const protectsCardio = (input.versions?.protection ?? PROTECTION_POLICY_VERSION) >= 2;
  const units = buildUnits(slots, input.groups, protectsCardio);
  const baseEstimatedMinutes = estimate(slots);
  if (baseEstimatedMinutes <= budget)
    return { status: "full-fits", estimatedMinutes: baseEstimatedMinutes, units };

  const membersOf = (kept: readonly TimeBudgetUnit[]): TimeBudgetSlot[] =>
    slots.filter((slot) => kept.some((unit) => unit.slotIds.includes(slot.id)));

  // Removed from the END, one whole unit at a time: the work a person is most
  // likely to have planned as the priority of the day is at the front, and
  // dropping from the back preserves the order and the timers of everything
  // that remains.
  const retained = [...units];
  let acceptedEstimatedMinutes = baseEstimatedMinutes;
  while (acceptedEstimatedMinutes > budget) {
    const index = findLastIndex(retained, (unit) => !unit.protected);
    if (index === -1) break;
    retained.splice(index, 1);
    acceptedEstimatedMinutes = estimate(membersOf(retained));
  }

  if (acceptedEstimatedMinutes > budget)
    return {
      status: "infeasible",
      minimumMinutes: acceptedEstimatedMinutes,
      protectedUnitIds: retained.map((unit) => unit.id),
      units,
    };

  const retainedIds = new Set(retained.map((unit) => unit.id));
  const deferred = units.filter((unit) => !retainedIds.has(unit.id));
  const acceptedSlots = membersOf(retained);
  const acceptedIds = new Set(acceptedSlots.map((slot) => slot.id));

  return {
    status: "variant",
    baseEstimatedMinutes,
    acceptedEstimatedMinutes,
    retainedUnitIds: units
      .filter((unit) => retainedIds.has(unit.id))
      .map((unit) => unit.id),
    deferredUnitIds: deferred.map((unit) => unit.id),
    acceptedSlotIds: acceptedSlots.map((slot) => slot.id),
    deferredSlotIds: slots
      .filter((slot) => !acceptedIds.has(slot.id))
      .map((slot) => slot.id),
    units,
  };
}

export function isSupportedTimeBudgetVersions(versions: TimeBudgetVersions): boolean {
  return SUPPORTED_TIME_BUDGET_VERSIONS.some(
    (supported) =>
      supported.selector === versions.selector &&
      supported.protection === versions.protection &&
      supported.estimator === versions.estimator,
  );
}

/**
 * The ONE way either side builds the selector's input.
 *
 * The contract of record is the materialized start context, not the cached plan
 * the preview was drawn from: the context is what the server stores, what
 * recovery replays and what the proof is matched against. Having the client
 * re-run the selector over this same builder before it queues anything is what
 * keeps a device-only disagreement from becoming a workout that can never sync.
 */
export function timeBudgetInputFromContext(
  context: SessionStartContextV2,
  facts: WorkoutPreparationFacts,
): TimeBudgetInput {
  const bucketBySlotId = new Map(
    facts.slots.map((slot) => [slot.id, slot.patternBucket]),
  );
  const cardioBySlotId = new Map(facts.slots.map((slot) => [slot.id, slot.cardio]));
  return {
    slots: context.baseSlots.map((slot) => ({
      id: slot.id,
      position: slot.position,
      groupId: slot.groupId,
      groupPosition: slot.groupPosition,
      laterality: slot.laterality ?? null,
      sets: slot.sets,
      repMin: slot.repMin,
      repMax: slot.repMax,
      targetDurationSeconds: slot.targetDurationSeconds,
      restSeconds: slot.restSeconds,
      plannedSets: slot.plannedSets,
      // A slot the proof does not describe reads as an unknown pattern, which
      // protects it — the safe direction when the two disagree.
      patternBucket: bucketBySlotId.get(slot.id) ?? null,
      cardio: cardioBySlotId.get(slot.id) === true,
    })),
    groups: context.groups.map((group) => ({
      id: group.id,
      kind: group.kind,
      restSecondsAfter: group.restSecondsAfter,
      position: group.position,
    })),
    budgetMinutes: context.timeBudget.budgetMinutes,
    versions: {
      selector: context.timeBudget.selectorVersion,
      protection: context.timeBudget.protectionPolicyVersion,
      estimator: context.timeBudget.durationEstimatorVersion,
    },
  };
}

/**
 * Whether a recorded intent says exactly what a fresh run of the selector says.
 *
 * Five fields, compared in order as well as membership: both sides produce them
 * from the same sorted input, so a difference in order is a difference in
 * outcome rather than a formatting accident.
 */
export function timeBudgetMatchesSelection(
  intent: Pick<
    TimeBudgetIntent,
    | "retainedUnitIds"
    | "deferredUnitIds"
    | "baseEstimatedMinutes"
    | "acceptedEstimatedMinutes"
  >,
  acceptedSlotIds: readonly string[],
  selection: TimeBudgetVariant,
): boolean {
  return (
    intent.baseEstimatedMinutes === selection.baseEstimatedMinutes &&
    intent.acceptedEstimatedMinutes === selection.acceptedEstimatedMinutes &&
    sameOrderedIds(intent.retainedUnitIds, selection.retainedUnitIds) &&
    sameOrderedIds(intent.deferredUnitIds, selection.deferredUnitIds) &&
    sameOrderedIds(acceptedSlotIds, selection.acceptedSlotIds)
  );
}

/**
 * Missing inputs refuse a fitting claim rather than guessing at one.
 *
 * A slot with no set count, or with neither a prescribed set list nor any rep
 * or duration target, cannot be measured — and an unmeasured slot scored as
 * zero would let the selector promise a fit it has no evidence for.
 */
function isUnmeasurable(slot: TimeBudgetSlot): boolean {
  if (slot.sets === null) return true;
  return (
    slot.plannedSets === null &&
    slot.repMin === null &&
    slot.repMax === null &&
    slot.targetDurationSeconds === null
  );
}

function buildUnits(
  slots: readonly TimeBudgetSlot[],
  groups: readonly TimeBudgetGroup[],
  protectsCardio: boolean,
): TimeBudgetUnit[] {
  const members = new Map<string, TimeBudgetSlot[]>();
  const order: string[] = [];
  for (const slot of slots) {
    const group = groups.find(
      (row) => row.id === slot.groupId && row.kind !== "normal",
    );
    const unitId = group ? group.id : slot.id;
    const bucket = members.get(unitId);
    if (bucket) bucket.push(slot);
    else {
      members.set(unitId, [slot]);
      order.push(unitId);
    }
  }

  return order.map((unitId, index) => {
    const unitSlots = members.get(unitId)!;
    const protection = protectionFor(unitSlots, index, protectsCardio);
    return {
      id: unitId,
      slotIds: unitSlots.map((slot) => slot.id),
      protected: protection !== null,
      protection,
    };
  });
}

/**
 * Why a unit cannot be deferred, or null when it can.
 *
 * The day's first unit is the work the plan opened with. A cardio block (policy
 * 2 onward) is the finisher the user turned on, so a cut takes lifting or the
 * core circuit from the end instead — a group holding any cardio member is kept
 * whole. Compound push, pull,
 * hinge and knee patterns are the training the cycle is built around, whatever
 * modality they are logged as. An unknown pattern is protected because the
 * alternative is dropping a squat the catalog simply never classified — and a
 * mixed group inherits the strictest reason any member gives.
 */
function protectionFor(
  members: readonly TimeBudgetSlot[],
  index: number,
  protectsCardio: boolean,
): TimeBudgetUnit["protection"] {
  if (index === 0) return "first-unit";
  if (protectsCardio && members.some((slot) => slot.cardio === true)) return "cardio";
  if (
    members.some(
      (slot) =>
        slot.patternBucket !== null && PROTECTED_BUCKETS.includes(slot.patternBucket),
    )
  )
    return "pattern";
  if (members.some((slot) => slot.patternBucket === null)) return "unknown-pattern";
  return null;
}

function timedExercise(slot: TimeBudgetSlot): TimedExercise {
  return {
    plannedSets: slot.plannedSets,
    groupId: slot.groupId,
    laterality: slot.laterality,
    sets: slot.sets,
    repMin: slot.repMin,
    repMax: slot.repMax,
    targetDurationSeconds: slot.targetDurationSeconds,
    restSeconds: slot.restSeconds,
    patternBucket: slot.patternBucket,
  };
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function findLastIndex<T>(rows: readonly T[], predicate: (row: T) => boolean): number {
  for (let index = rows.length - 1; index >= 0; index -= 1)
    if (predicate(rows[index]!)) return index;
  return -1;
}

function sameOrderedIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}
