import { PLANNED_TARGET_BOUNDS } from "@/lib/cycles/plan-input";
import { setVariantFor, variantHasField } from "@/lib/workouts/modality";
import { MAX_REFRESH_CANDIDATES, type RefreshCandidate } from "@/lib/reviews/contract";

/**
 * What could take a stale accessory's place, best first (PRODUCT_SPEC §16).
 *
 * Three tiers, in this order. First, exercises the user approved in their
 * inspiration inbox that train the same pattern — something they went looking
 * for beats something the app found. Then the planning pool, which has already
 * had the user's equipment, restrictions and experience applied to it
 * (docs/AI_SAFETY.md gates 3, 4 and 5), narrowed to the exercises that also
 * share a target muscle group with the outgoing one. Then the rest of the pool
 * on that same pattern, whatever it targets.
 *
 * The third tier is what keeps the offer useful on a real library rather than
 * on a tidy one. The movement pattern is the structural constraint — the day
 * was built around a slot, and a replacement has to fill it — while the shared
 * group is a refinement the catalog may simply not state: a row whose broad
 * group was never imported reports no groups at all, and a swap inside one
 * pattern across two groups is still a better answer than telling a user there
 * is nothing in their library. It is last, and never reorders the tiers above
 * it, so a like-for-like replacement always wins when the catalog knows enough
 * to offer one.
 *
 * That the pool arrives pre-filtered is the whole safety argument. Nothing here
 * can widen it: this function ranks and truncates a list it is given, so an
 * exercise the user cannot perform is not something it has to be trusted to
 * leave out. The exclusions below are the ones the pool cannot know about — a
 * dislike, a pain flag, an exercise already in the cycle, one suggested last
 * time and passed over.
 *
 * Pure and total: an empty result is a normal answer, and the caller turns it
 * into a blocked action rather than a swap with nothing on the other side.
 */

/** One approved inspiration exercise, as the ranking is handed it. */
export type RefreshInspirationCandidate = {
  exerciseId: string;
  name: string;
  /** The rank-1 `movement_patterns.slug`. */
  patternSlug: string | null;
  /** `exercises.modality`; only a movement that counts repetitions is offered. */
  modality: string;
  /** `user_exercise_preferences.interest_score`; null when unscored. */
  interestScore: number | null;
};

/** One pool exercise, with the facts a like-for-like swap is judged on. */
export type RefreshCatalogCandidate = {
  exerciseId: string;
  name: string;
  patternSlug: string;
  modality: string;
  /** Slugs of the muscle groups it targets; one shared group is enough. */
  targetMuscleSlugs: readonly string[];
};

export type RefreshRankingInput = {
  /** The exercise being replaced, and the targets its replacement inherits. */
  outgoing: {
    exerciseId: string;
    patternSlug: string | null;
    targetMuscleSlugs: readonly string[];
    sets: number | null;
    repMin: number | null;
    repMax: number | null;
  };
  inspirations: readonly RefreshInspirationCandidate[];
  catalog: readonly RefreshCatalogCandidate[];
  /** Every exercise the reviewed cycle plans; a swap must change something. */
  plannedExerciseIds: ReadonlySet<string>;
  /**
   * Exercises this user must not be offered: disliked, pain-flagged, or listed
   * by the previous review and passed over. Applied here as well as at the read
   * so a caller cannot lose the exclusion by widening its query.
   */
  excludedExerciseIds: ReadonlySet<string>;
};

/** A replacement with no history starts at two sets, like an approved one. */
const REFRESH_SETS_FALLBACK = 2;
const REFRESH_REP_MIN_FALLBACK = 8;
const REFRESH_REP_MAX_FALLBACK = 12;

/**
 * One candidate as the ranking returns it: everything a proposal states except
 * why the swap is due.
 *
 * The reason is missing on purpose. Whether an exercise is stale — and which of
 * the three things made it stale — is the classifier's answer, and it is
 * stamped onto these candidates by the one caller that has it
 * (`allowed-actions.ts`). A ranking that also decided the reason would be a
 * second opinion about eligibility, reached from a subset of the evidence.
 */
export type RankedRefreshCandidate = Omit<RefreshCandidate, "why">;

export function rankRefreshCandidates(
  input: RefreshRankingInput,
): RankedRefreshCandidate[] {
  const targets = inheritedTargets(input.outgoing);
  const admitted = (candidate: { exerciseId: string; modality: string }): boolean =>
    candidate.exerciseId !== input.outgoing.exerciseId &&
    !input.plannedExerciseIds.has(candidate.exerciseId) &&
    !input.excludedExerciseIds.has(candidate.exerciseId) &&
    countsRepetitions(candidate.modality);

  const seen = new Set<string>();
  const ranked: RankedRefreshCandidate[] = [];
  const take = (
    candidate: { exerciseId: string; name: string },
    source: RefreshCandidate["source"],
  ) => {
    if (seen.has(candidate.exerciseId)) return;
    seen.add(candidate.exerciseId);
    ranked.push({
      exerciseId: candidate.exerciseId,
      name: candidate.name,
      ...targets,
      source,
    });
  };

  for (const approved of samePattern(input.inspirations, input.outgoing.patternSlug)
    .filter(admitted)
    .sort(byInterest)) {
    take(approved, "inspiration");
  }

  const pool = samePattern(input.catalog, input.outgoing.patternSlug)
    .filter(admitted)
    .sort(byName);

  for (const candidate of pool.filter((candidate) =>
    sharesMuscle(candidate.targetMuscleSlugs, input.outgoing.targetMuscleSlugs),
  )) {
    take(candidate, "catalog");
  }

  // The rest of the same pattern. `take` skips what the tier above already
  // took, so this appends rather than reordering.
  for (const candidate of pool) {
    take(candidate, "catalog");
  }

  return ranked.slice(0, MAX_REFRESH_CANDIDATES);
}

/**
 * Whether a plan row for this movement could state the repetition range a
 * proposal carries.
 *
 * The one modality question the ranking asks, and it is a safety one rather
 * than a taste one: a proposal states sets and repetitions, and a plan row for
 * a movement that records seconds or metres may not carry reps at all
 * (`planned-targets.ts`). Filtering here means the offer cannot contain a
 * candidate the plan gates would refuse — the alternative is a review that
 * proposes a swap the planner then silently drops.
 */
function countsRepetitions(modality: string): boolean {
  return variantHasField(setVariantFor({ modality }), "reps");
}

/**
 * The same movement pattern, which is what makes this a swap rather than a
 * different plan: the day was built around a pattern, and the replacement has
 * to fill the same slot. An outgoing row with no pattern on file has no slot to
 * match, so nothing is offered for it.
 */
function samePattern<T extends { patternSlug: string | null }>(
  candidates: readonly T[],
  patternSlug: string | null,
): T[] {
  if (patternSlug === null) return [];
  return candidates.filter((candidate) => candidate.patternSlug === patternSlug);
}

/** One shared target muscle group; an exercise with none on file shares none. */
function sharesMuscle(
  candidate: readonly string[],
  outgoing: readonly string[],
): boolean {
  return candidate.some((slug) => outgoing.includes(slug));
}

/**
 * Most interesting first, then by name and id.
 *
 * The tiebreakers are not decoration: the same review has to produce the same
 * ranking every time it is computed, or the top candidate the deterministic
 * plan applies would depend on the order Postgres happened to return rows in.
 */
function byInterest(
  a: RefreshInspirationCandidate,
  b: RefreshInspirationCandidate,
): number {
  return (b.interestScore ?? 0) - (a.interestScore ?? 0) || byName(a, b);
}

function byName(
  a: { name: string; exerciseId: string },
  b: { name: string; exerciseId: string },
): number {
  return a.name.localeCompare(b.name) || a.exerciseId.localeCompare(b.exerciseId);
}

/**
 * The targets the replacement inherits: the outgoing row's, clamped.
 *
 * Inherited rather than chosen, because the slot's volume was already decided —
 * by the template, by the user, or by a previous review — and a swap is not the
 * moment to re-decide it. A row that states no range (a timed accessory, or one
 * a user left blank) falls back to the range the app plans a new exercise in,
 * which is the same one the inspiration offer uses.
 */
function inheritedTargets(outgoing: RefreshRankingInput["outgoing"]): {
  sets: number;
  repMin: number;
  repMax: number;
} {
  const sets = clamp(
    outgoing.sets ?? REFRESH_SETS_FALLBACK,
    PLANNED_TARGET_BOUNDS.sets,
  );
  const repMin = clamp(outgoing.repMin ?? REFRESH_REP_MIN_FALLBACK, REP_RANGE);
  const repMax = clamp(outgoing.repMax ?? REFRESH_REP_MAX_FALLBACK, REP_RANGE);

  return { sets, repMin, repMax: Math.max(repMin, repMax) };
}

/**
 * The rep bounds a proposal may state.
 *
 * `PLANNED_TARGET_BOUNDS.reps` allows zero, which a plan row may carry — a
 * timed hold states no reps — but a proposal that offered zero repetitions
 * would be an offer to plan nothing, and the schema refuses it.
 */
const REP_RANGE = { min: 1, max: PLANNED_TARGET_BOUNDS.reps.max } as const;

function clamp(value: number, range: { min: number; max: number }): number {
  return Math.min(range.max, Math.max(range.min, Math.round(value)));
}
