import { setVariantFor, variantHasField } from "@/lib/workouts/modality";
import type { PROGRESSION_STRATEGIES } from "@/lib/cycles/plan-input";

import type { Policy } from "./policies";

/**
 * CycleFit's planned-exercise strategies → the engine's policies.
 *
 * The two vocabularies grew apart: the strategy names describe what a lifter
 * wants ("progress my push-ups"), the policies describe how a number moves.
 * Several strategies are the same movement rule read from a different angle,
 * so they share a policy and differ only in what the engine is told about the
 * exercise.
 */

export type ProgressionStrategy = (typeof PROGRESSION_STRATEGIES)[number];

export type StrategyMapping = {
  policy: Policy;
  /** Progress reps and sets only, whatever the bar holds. */
  repsOnly: boolean;
};

const REPS_ONLY: StrategyMapping = { policy: "double", repsOnly: true };
const plain = (policy: Policy): StrategyMapping => ({ policy, repsOnly: false });

/**
 * `bodyweight_progression` needs no flag: the engine reads a session with no
 * external load as bodyweight on its own, which is also what lets a dip with a
 * belt on progress by load the moment one is logged. `repetition_progression`
 * is the one that has to say so — the load is real, the plan just refuses to
 * move it.
 *
 * The four percentage- and wave-based strategies each have a policy of their
 * own, because each answers "what is the next number?" from something other
 * than the last session's load: a share of a maximum, a share of a training
 * max, one more set, or the week of a wave.
 */
export const STRATEGY_POLICIES: Record<ProgressionStrategy, StrategyMapping> = {
  manual: plain("off"),
  linear: plain("linear"),
  double_progression: plain("double"),
  /** Both are "last set to failure, beat the target and the weight goes up". */
  amrap_based: plain("greyskull"),
  time_progression: plain("time"),
  bodyweight_progression: plain("double"),
  repetition_progression: REPS_ONLY,
  percentage_based: plain("percentage"),
  training_max: plain("tm"),
  volume_progression: plain("volume"),
  wave_531: plain("wave"),
};

/**
 * The strategies only a loaded reps exercise may carry.
 *
 * Each of them needs something a bodyweight, timed, distance or cardio
 * movement cannot supply: a maximum in kilograms to take a share of, or a
 * plate to add once the sets stop growing. Offering "70 % of your plank" is
 * not a target, so the planning gates, the plan schemas and the editor all
 * read this list rather than each deciding for themselves.
 */
export const LOADED_REPS_STRATEGIES = [
  "percentage_based",
  "training_max",
  "volume_progression",
  "wave_531",
] as const satisfies readonly ProgressionStrategy[];

/** The strategies that read a maximum — a stored e1RM or a training max. */
export const REFERENCE_MAX_STRATEGIES = [
  "percentage_based",
  "training_max",
  "wave_531",
] as const satisfies readonly ProgressionStrategy[];

/** The strategies whose reference is a training max the plan may state. */
export const TRAINING_MAX_STRATEGIES = [
  "training_max",
  "wave_531",
] as const satisfies readonly ProgressionStrategy[];

/** Whether a strategy is one only a loaded reps exercise may carry. */
export function needsLoadedReps(strategy: string): boolean {
  return LOADED_REPS_STRATEGIES.some((value) => value === strategy);
}

/**
 * Whether this exercise may carry this strategy.
 *
 * Reads the same variant table the set row and gate 7 read, so "loaded reps"
 * means exactly what the logger means by it: a modality that shows both a LOAD
 * box and a REPS box. Bodyweight work shows reps and an ADDED load, which is
 * not a load the plan can take a percentage of; a plank and a treadmill
 * interval show neither. An assisted exercise shows reps and the assistance, no
 * LOAD box either, so it cannot carry them whatever its modality.
 *
 * An unknown strategy is allowed: the enum is extensible by migration, and a
 * value this build does not know is already read as no progression at all.
 */
export function strategyAllowsModality(
  strategy: string,
  modality: string,
  assisted?: boolean | null | undefined,
): boolean {
  return !needsLoadedReps(strategy) || modalityCarriesLoadedReps(modality, assisted);
}

/**
 * Whether this modality logs both a weight and reps, and so can carry any of
 * the four loaded-reps rules. Asked directly by the builder, which offers or
 * withholds the whole group rather than one rule at a time. `assisted` is the
 * exercise's own flag: an assisted set logs the assistance in place of a load.
 */
export function modalityCarriesLoadedReps(
  modality: string,
  assisted?: boolean | null | undefined,
): boolean {
  const variant = setVariantFor({ modality, assisted });
  return variantHasField(variant, "load") && variantHasField(variant, "reps");
}

/**
 * The mapping for a stored strategy. Takes the raw column value because the
 * repositories type it as `string`; a value this build does not know — an
 * enum member added by a newer deploy — must not throw in the snapshot writer,
 * so it reads as "no automatic progression".
 */
export function mapStrategy(strategy: string | null | undefined): StrategyMapping {
  // Own keys only: "constructor" is a string too, and must not read as a policy.
  return strategy != null && Object.hasOwn(STRATEGY_POLICIES, strategy)
    ? STRATEGY_POLICIES[strategy as ProgressionStrategy]
    : STRATEGY_POLICIES.manual;
}
