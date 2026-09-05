import type { EXERCISE_DIFFICULTIES } from "@/lib/exercises/list-params";

import type { PlanCandidate, PlannerProfile, PlannerRestriction } from "./contract";
import { bucketFor } from "./pattern-slugs";

/**
 * The pool of exercises a generated first cycle is allowed to draw from.
 *
 * Selection happens here, before the prompt is built, which is what makes
 * AI_SAFETY.md's gates 3, 4 and 5 structural rather than behavioural: the model
 * is handed a list and may only cite ids from it, so an equipment-incompatible
 * or restricted exercise is not something it has to be trusted to avoid. The
 * gate validator re-checks the same three properties afterwards, because the
 * list the model was given and the list the draft is validated against must be
 * proven to be the same list.
 *
 * The cap is what keeps this honest at 3,240 exercises. A prompt naming every
 * knee-dominant movement in the catalog is not a prompt, and a pool the model
 * cannot read is a pool it will ignore.
 */

/** Per movement pattern, not per template bucket — buckets pool several patterns. */
export const MAX_CANDIDATES_PER_PATTERN = 12;

type Difficulty = (typeof EXERCISE_DIFFICULTIES)[number];

const DIFFICULTY_RANK: Record<Difficulty, number> = {
  beginner: 0,
  intermediate: 1,
  advanced: 2,
  expert: 3,
};

/**
 * The hardest difficulty an experience level may be given for its first cycle.
 *
 * `expert` is never reachable: it is the tail of a catalog that has no idea who
 * is reading it, and the first fourteen days of training with an app is not
 * where a plan should be handing anybody a movement it calls expert. An
 * advanced lifter who wants one can add it in the editor.
 */
export function difficultyCeiling(
  experience: PlannerProfile["experience"],
): Difficulty {
  return experience === "beginner"
    ? "beginner"
    : experience === "intermediate"
      ? "intermediate"
      : "advanced";
}

export type CandidatePoolFilters = {
  experience: PlannerProfile["experience"];
  /** `equipment.slug` values from `user_equipment`. */
  equipmentSlugs: ReadonlySet<string>;
  restrictedPatternSlugs: ReadonlySet<string>;
  restrictedExerciseIds: ReadonlySet<string>;
};

/** The pattern slugs an active restriction names. Free text maps to nothing. */
export function restrictedPatternSlugsOf(profile: {
  restrictions: readonly PlannerRestriction[];
}): ReadonlySet<string> {
  return new Set(
    profile.restrictions
      .map((restriction) => restriction.movementPatternSlug)
      .filter((slug): slug is string => slug !== null),
  );
}

function withinCeiling(candidate: PlanCandidate, ceiling: Difficulty): boolean {
  // An unrated exercise is admitted at every ceiling. The custom-exercise form
  // does not ask for a difficulty, so the alternative is a user's own movements
  // never appearing in their own plan.
  if (candidate.difficulty === null) return true;
  if (!(candidate.difficulty in DIFFICULTY_RANK)) return true;

  const rank = DIFFICULTY_RANK[candidate.difficulty as Difficulty];
  return rank <= DIFFICULTY_RANK[ceiling];
}

/**
 * Deterministic order: easiest first, then alphabetical, then by id.
 *
 * The id is the tiebreaker of last resort so the same catalog always yields the
 * same pool — two exercises can share a name across sources, and a pool that
 * reordered between two calls would make the template non-reproducible.
 */
function compareCandidates(a: PlanCandidate, b: PlanCandidate): number {
  const rankA =
    a.difficulty === null ? -1 : (DIFFICULTY_RANK[a.difficulty as Difficulty] ?? -1);
  const rankB =
    b.difficulty === null ? -1 : (DIFFICULTY_RANK[b.difficulty as Difficulty] ?? -1);

  if (rankA !== rankB) return rankA - rankB;
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  return a.exerciseId < b.exerciseId ? -1 : a.exerciseId > b.exerciseId ? 1 : 0;
}

/**
 * Filters and caps the rows a repository read, without touching the database.
 *
 * Rows are assumed active and to carry a rank-1 pattern and a primary equipment
 * slug — that is the query's job, and the 62 catalog rows with no rank-1
 * pattern simply never arrive here.
 */
export function selectCandidates(
  rows: readonly PlanCandidate[],
  filters: CandidatePoolFilters,
): PlanCandidate[] {
  const ceiling = difficultyCeiling(filters.experience);

  const eligible = rows
    .filter((row) => filters.equipmentSlugs.has(row.equipmentSlug))
    .filter((row) => !filters.restrictedPatternSlugs.has(row.patternSlug))
    .filter((row) => !filters.restrictedExerciseIds.has(row.exerciseId))
    .filter((row) => withinCeiling(row, ceiling))
    .sort(compareCandidates);

  const takenPerPattern = new Map<string, number>();
  const seen = new Set<string>();
  const pool: PlanCandidate[] = [];

  for (const row of eligible) {
    // An exercise may carry more than one primary equipment row, so the same
    // id can arrive twice. Naming it twice in one pool would let it fill two
    // slots of the same day.
    if (seen.has(row.exerciseId)) continue;

    const taken = takenPerPattern.get(row.patternSlug) ?? 0;
    if (taken >= MAX_CANDIDATES_PER_PATTERN) continue;

    takenPerPattern.set(row.patternSlug, taken + 1);
    seen.add(row.exerciseId);
    pool.push(row);
  }

  return pool;
}

/** The pool grouped by the template role each candidate's pattern plays. */
export function groupByBucket(
  pool: readonly PlanCandidate[],
): Map<string, PlanCandidate[]> {
  const buckets = new Map<string, PlanCandidate[]>();

  for (const candidate of pool) {
    const bucket = bucketFor(candidate.patternSlug);
    const existing = buckets.get(bucket);
    if (existing) existing.push(candidate);
    else buckets.set(bucket, [candidate]);
  }

  return buckets;
}
