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

export type Policy = "off" | "linear" | "greyskull" | "double" | "time";

export const POLICIES = [
  "off",
  "linear",
  "greyskull",
  "double",
  "time",
] as const satisfies readonly Policy[];

export const PRESCRIPTION_KINDS = ["first", "up", "hold", "deload", "off"] as const;

/** Which policies can sensibly drive which logging mode. */
export const POLICIES_FOR: Record<SessionMode, readonly Policy[]> = {
  reps: ["off", "linear", "greyskull", "double"],
  time: ["off", "time"],
  cardio: ["off"],
};

export const POLICY_NAME: Record<Policy, string> = {
  off: "No automatic progression",
  linear: "Linear progression",
  greyskull: "Greyskull LP",
  double: "Double progression",
  time: "Add time",
};

export const POLICY_DESC: Record<Policy, string> = {
  off: "Targets stay where you set them.",
  linear:
    "Hit every rep in every set and the weight goes up. Repeated misses trigger a deload.",
  greyskull:
    "Two straight sets plus a final set taken to failure. Beat the target on that set and the weight goes up — double if you double the reps. One failure resets 10 %.",
  double:
    "Work up through a rep range at the same weight. Reach the top of the range in every set and the weight goes up, reps back to the bottom.",
  time: "Hold every set for the full duration and the target goes up.",
};

/**
 * Sessions of repeated misses before a deload. Greyskull resets on the first
 * failure by design; the general linear policy gives you two more cracks at it.
 */
export const DELOAD_AFTER: Record<Exclude<Policy, "off">, number> = {
  linear: 3,
  greyskull: 1,
  double: 3,
  time: 3,
};

export const DELOAD_FACTOR = 0.9;

export const DEFAULT_SEC_INCREMENT = 5;

/**
 * Where adding another set of push-ups stops being progress and starts being a
 * way to spend an evening. Past this the honest advice is load or a harder
 * variation.
 */
export const MAX_BW_SETS = 6;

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
  return allowed.includes(pick) ? pick : "off";
}
