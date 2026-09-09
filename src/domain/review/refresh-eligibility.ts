import type { NOVELTY_PREFERENCES } from "@/lib/onboarding/profile";
import type { ExerciseRole, ReasonCode } from "@/lib/reviews/contract";

/**
 * Whether an exercise has earned a change of scenery (PRODUCT_SPEC §8, §16).
 *
 * The whole rule, in one pure function, so the review, the planner prompt and
 * the gates all read one verdict rather than three approximations of it. It
 * decides nothing about training: what replaces an exercise is
 * `refresh-ranking.ts`, and what may actually be planned is the gates'.
 *
 * Three answers rather than a boolean, because the review has to say why in
 * every case. `keep` is "this is fine as it is", `blocked` is "not while
 * something else is true", and only `refresh` puts candidates on the table —
 * and the reason code is what turns each into a sentence a person can argue
 * with.
 *
 * The order of the tests is the order the answers matter in. Pain first,
 * because a painful exercise is being investigated rather than rotated and no
 * novelty setting may talk over that. Then the two structural answers — a
 * compound is the plan's spine, and a user who asked for the same lifts every
 * cycle gets them. Only then the three things that make an accessory stale.
 */

/**
 * How long an accessory may sit in the plan before variety is due, per level.
 *
 * `consistent` is absent rather than set to infinity: that level answers before
 * tenure is ever consulted, and a number here would suggest there is a run
 * long enough to override the user's own answer.
 */
export const TENURE_THRESHOLDS = {
  balanced: 3,
  fresh: 2,
  experimental: 1,
} as const satisfies Record<
  Exclude<(typeof NOVELTY_PREFERENCES)[number], "consistent">,
  number
>;

/** Fewer skips than this is a missed session, not a pattern. */
export const MIN_SKIPS_FOR_REFRESH = 2;

export type RefreshEligibilityInput = {
  role: ExerciseRole;
  noveltyPreference: (typeof NOVELTY_PREFERENCES)[number];
  /** `status === "pain"` or any pain-flagged session of this cycle. */
  pain: boolean;
  disliked: boolean;
  favorite: boolean;
  tenureCycles: number;
  skippedSessions: number;
  /**
   * Completed sessions whose day planned this exercise — the skipped ones
   * included, because those are exactly the opportunities being counted
   * against. A count of only the sessions that worked it would make every skip
   * look like half the cycle.
   */
  plannedSessions: number;
};

export type RefreshVerdict = {
  verdict: "keep" | "refresh" | "blocked";
  reasonCode: ReasonCode;
};

export function classifyRefresh(input: RefreshEligibilityInput): RefreshVerdict {
  /*
   * Pain outranks everything, including the user's own novelty setting. A
   * flagged exercise is held while it settles (PRODUCT_SPEC §17) and swapping
   * it here would quietly substitute an exercise the user never chose while
   * they were trying to work out what hurt.
   */
  if (input.pain) return { verdict: "blocked", reasonCode: "pain_reported" };

  if (input.role === "compound")
    return { verdict: "keep", reasonCode: "compound_preserved" };

  if (input.noveltyPreference === "consistent")
    return { verdict: "keep", reasonCode: "novelty_consistent" };

  if (input.disliked) return { verdict: "refresh", reasonCode: "refresh_due_disliked" };

  if (skippedOftenEnough(input))
    return { verdict: "refresh", reasonCode: "refresh_due_skipped" };

  // A favorite has been kept on purpose, so time alone is not a reason to take
  // it away. Being disliked or skipped still is — those are the user's own
  // behaviour contradicting the star they once gave it.
  const dueAt = TENURE_THRESHOLDS[input.noveltyPreference];
  if (!input.favorite && input.tenureCycles >= dueAt)
    return { verdict: "refresh", reasonCode: "refresh_due_tenure" };

  return { verdict: "keep", reasonCode: "refresh_not_due" };
}

/**
 * Skipped enough to read as avoidance.
 *
 * Two conditions, because either alone misreads a fortnight: two skips out of
 * twelve sessions is a couple of rushed workouts, and one skip out of one
 * session is a single day. Half of the sessions that planned it, and at least
 * two of them, is the smallest pattern worth acting on.
 */
function skippedOftenEnough(input: RefreshEligibilityInput): boolean {
  if (input.skippedSessions < MIN_SKIPS_FOR_REFRESH) return false;
  return input.skippedSessions * 2 >= input.plannedSessions;
}
