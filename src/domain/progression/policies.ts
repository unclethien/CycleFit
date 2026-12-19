/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/lib/progression.js — POLICIES, POLICIES_FOR, DELOAD_AFTER,
 * defaultIncrement, policyFor — and frontend/src/lib/history.js — modeOf,
 * repStep), licensed AGPL-3.0-or-later; see NOTICE.md.
 *
 * Adapted: types; `defaultIncrement` takes the lift's own upper/lower answer
 * instead of looking a body part up in openGym's bundled exercise index, so the
 * engine keeps no exercise database of its own; `modeOf` reads the mode the
 * config states rather than inferring cardio from that index.
 */

/** The unit a prescription is expressed in. Weights arrive already converted. */
export type Unit = "kg" | "lb";

/**
 * How an exercise is logged, and therefore what a policy may say about it.
 * `reps` is weight × reps, `time` is a held duration, `cardio` is distance or
 * speed work no policy has an opinion on.
 */
export type SessionMode = "reps" | "time" | "cardio";

export type Policy =
  | "off"
  | "linear"
  | "greyskull"
  | "double"
  | "time"
  | "percentage"
  | "tm"
  | "volume"
  | "wave";

export const POLICIES = [
  "off",
  "linear",
  "greyskull",
  "double",
  "time",
  "percentage",
  "tm",
  "volume",
  "wave",
] as const satisfies readonly Policy[];

export const PRESCRIPTION_KINDS = ["first", "up", "hold", "deload", "off"] as const;

/**
 * Which policies can sensibly drive which logging mode.
 *
 * The four reference- and volume-driven policies are reps work only, and
 * loaded reps work at that: each of them either reads a maximum expressed in
 * kilograms or adds a plate once the sets stop growing, and a plank or a
 * treadmill interval has neither a maximum nor a plate. `POLICIES_FOR` can
 * only see the mode, so the modality itself is refused a step further out —
 * `strategyAllowsModality` in `strategy-map.ts`, which the planning gates and
 * the editor read.
 */
export const POLICIES_FOR: Record<SessionMode, readonly Policy[]> = {
  reps: ["off", "linear", "greyskull", "double", "percentage", "tm", "volume", "wave"],
  time: ["off", "time"],
  cardio: ["off"],
};

export const POLICY_NAME: Record<Policy, string> = {
  off: "No automatic progression",
  linear: "Linear progression",
  greyskull: "Greyskull LP",
  double: "Double progression",
  time: "Add time",
  percentage: "Percentage of a maximum",
  tm: "Training max percentages",
  volume: "Volume progression",
  wave: "5/3/1 waves",
};

export const POLICY_DESC: Record<Policy, string> = {
  off: "Targets stay where you set them.",
  linear:
    "Hit every rep in every set and the weight goes up. Repeated misses trigger a deload.",
  greyskull:
    "Two straight sets plus a final set taken to failure. Beat the target on that set and the weight goes up, and by double if you double the reps. One failure resets 10 %.",
  double:
    "Work up through a rep range at the same weight. Reach the top of the range in every set and the weight goes up, reps back to the bottom.",
  time: "Hold every set for the full duration and the target goes up.",
  percentage:
    "Every working set is a share of your best estimated maximum. Hit them all and the maximum the share is taken from moves up.",
  tm: "Percentages of a training max rather than of a true maximum. The training max is a deliberately conservative number. Repeated misses cut the training max by 10 %.",
  volume:
    "The same weight for one more set each time. At the set ceiling the weight goes up and the sets go back to where they started.",
  wave: "Four weeks that repeat: fives, threes, a single, then a light week. Each week's top set is a percentage of your training max, taken for as many reps as you can.",
};

/**
 * Sessions of repeated misses before a deload. Greyskull resets on the first
 * failure by design; the general linear policy gives you two more cracks at it.
 *
 * The percentage policies are stricter than the linear ones: they prescribe a
 * share of a maximum, so two missed sessions say the maximum itself is wrong
 * rather than that the day was bad. The wave carries a 0 because it does not
 * count misses at all — its light week arrives on schedule, and a missed week
 * is repeated rather than deloaded.
 */
export const DELOAD_AFTER: Record<Exclude<Policy, "off">, number> = {
  linear: 3,
  greyskull: 1,
  double: 3,
  time: 3,
  percentage: 2,
  tm: 2,
  volume: 3,
  wave: 0,
};

export const DELOAD_FACTOR = 0.9;

export const DEFAULT_SEC_INCREMENT = 5;

/**
 * Where a held position stops getting longer. Past a minute the honest next
 * step for a plank or a hang is added weight or a harder variation, not a
 * longer timer. Applied to isometric exercises only, through the engine
 * config's `maxSeconds`; a goal the lifter set above it is never lowered.
 */
export const HOLD_CEILING_SECONDS = 60;

/**
 * Where adding another set of push-ups stops being progress and starts being a
 * way to spend an evening. Past this the honest advice is load or a harder
 * variation.
 */
export const MAX_BW_SETS = 6;

/**
 * The set ceiling volume progression climbs to, for the same reason
 * `MAX_BW_SETS` exists: past six working sets of one exercise the honest next
 * step is a heavier bar, not a longer evening. Well inside
 * `PLANNED_TARGET_BOUNDS.sets`, which a unit test pins it against so a plan a
 * policy prescribed can never fail the schema that stores it.
 */
export const MAX_SETS = 6;

/**
 * The share of the reference a percentage policy works at when the plan states
 * none. 0.75 is the middle of the range a five-rep working set actually sits
 * in, and low enough that an estimate drawn from a set of twelve does not turn
 * into a maximal attempt.
 */
export const DEFAULT_PERCENT_OF_MAX = 0.75;

/**
 * What a training-max policy works at when the plan states no share. Higher
 * than `DEFAULT_PERCENT_OF_MAX` because the number it is a share OF is already
 * discounted: `trainingMaxOf` takes 90 % of the estimate before this applies.
 */
export const DEFAULT_TM_WORK_PERCENT = 0.9;

/**
 * What a stated share may be. Floored because a plan asking for 5 % of a
 * maximum is a mistyped decimal, and capped at the maximum itself: a policy
 * that prescribes more than the reference is prescribing a personal record
 * every session, which no progression rule should be able to do on its own.
 */
export const PERCENT_OF_MAX_BOUNDS = { min: 0.3, max: 1 } as const;

/**
 * The wave, week by week: the ramp its sets climb as shares of the training
 * max, and the reps its top set is taken for.
 *
 * Wendler's 5/3/1 as the numbers are usually written. The fourth week is the
 * light one, which is why it is scheduled rather than earned — a wave deloads
 * because four weeks have passed, not because anything was missed.
 */
export const WAVE_SCHEDULE = [
  { reps: 5, ramp: [0.65, 0.75, 0.85] },
  { reps: 3, ramp: [0.7, 0.8, 0.9] },
  { reps: 1, ramp: [0.75, 0.85, 0.95] },
  { reps: 5, ramp: [0.4, 0.5, 0.6] },
] as const;

/** The light week's index in `WAVE_SCHEDULE`, and the length of one wave. */
export const WAVE_DELOAD_WEEK = WAVE_SCHEDULE.length - 1;

/**
 * Default load step. Lower-body lifts take the bigger jump — that is the
 * "lift-specific increment" a linear program lives on; an exercise overrides it
 * with its own increment.
 *
 * openGym decided upper/lower by looking the exercise up in the index it ships
 * with. CycleFit's exercise data lives in Postgres and the engine must stay
 * importable without it, so the caller answers the one question that mattered.
 * An unknown lift is treated as upper body, which is openGym's fallback too:
 * the smaller jump is the safe guess.
 */
export function defaultIncrement(unit: Unit, isUpper = true): number {
  if (unit === "lb") return isUpper ? 5 : 10;
  return isUpper ? 2.5 : 5;
}

/** What a config needs to state before a policy can be chosen for it. */
export type PolicyConfig = {
  mode?: SessionMode | undefined;
  policy?: Policy | null | undefined;
  /** Unilateral work moves in pairs, so its rep target steps by two. */
  perSide?: boolean | undefined;
};

/**
 * How this exercise is logged. Absent reads as `reps`, which is how every
 * strength lift behaves and what CycleFit stored before timed targets existed.
 */
export function modeOf(config: PolicyConfig | null | undefined): SessionMode {
  const mode = config?.mode;
  return mode === "reps" || mode === "time" || mode === "cardio" ? mode : "reps";
}

/**
 * Unilateral work moves in pairs, so its rep target steps by two — 16, 18, 20 —
 * and a total that stayed odd would put a rep on one side and not the other.
 */
export function repStep(config: PolicyConfig | null | undefined): number {
  return config?.perSide ? 2 : 1;
}

/**
 * The policy in force for one exercise: its own choice, else the cycle's
 * default, else the mode's default. Reps work progresses linearly unless told
 * otherwise; nothing else progresses unless asked.
 */
export function policyFor(
  config: PolicyConfig | null | undefined,
  cyclePolicy?: Policy | null | undefined,
  mode?: SessionMode,
): Policy {
  const resolved = mode ?? modeOf(config);
  const allowed = POLICIES_FOR[resolved] ?? ["off"];
  const pick =
    config?.policy ?? cyclePolicy ?? (resolved === "reps" ? "linear" : "off");
  if (allowed.includes(pick)) return pick;
  /*
   * A hold the planner, the editor or a carried row gave a reps rule asked for
   * automatic progression, and time is the only automatic rule a hold has. The
   * exercise's own rule only: a cycle-wide default was never chosen for it,
   * and "off" (manual) or a value this build does not know stays off.
   */
  const ownRule = config?.policy;
  if (
    resolved === "time" &&
    ownRule != null &&
    ownRule !== "off" &&
    POLICIES.includes(ownRule)
  )
    return "time";
  return "off";
}
