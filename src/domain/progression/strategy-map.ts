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
 * The four percentage- and wave-based strategies are selectable but have no
 * policy of their own yet, so they map to `off`: the plan keeps the targets a
 * person set rather than moving numbers under a rule the engine cannot apply.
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
  percentage_based: plain("off"),
  training_max: plain("off"),
  volume_progression: plain("off"),
  wave_531: plain("off"),
};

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
