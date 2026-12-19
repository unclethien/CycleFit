import type { EXERCISE_DIFFICULTIES } from "@/lib/exercises/list-params";

import type { PlanCandidate, PlannerProfile, PlannerRestriction } from "./contract";
import {
  benchAngleOf,
  hingeStyleOf,
  kneeStyleOf,
  variationPenalty,
} from "./exercise-name-traits";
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
 * The cap is what keeps this honest at thousands of exercises. A prompt naming
 * every knee-dominant movement in the catalog is not a prompt, and a pool the
 * model cannot read is a pool it will ignore.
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

export function isCandidateWithinCeiling(
  candidate: PlanCandidate,
  ceiling: Difficulty,
): boolean {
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
export function compareCandidates(a: PlanCandidate, b: PlanCandidate): number {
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
    .filter((row) => isCandidateWithinCeiling(row, ceiling))
    .sort(compareCandidates);

  const seen = new Set<string>();
  const byPattern = new Map<string, PlanCandidate[]>();
  const unique: PlanCandidate[] = [];
  const chosen = new Set<PlanCandidate>();

  for (const row of eligible) {
    // An exercise may carry more than one primary equipment row, so the same
    // id can arrive twice. Naming it twice in one pool would let it fill two
    // slots of the same day.
    if (seen.has(row.exerciseId)) continue;
    seen.add(row.exerciseId);
    unique.push(row);

    // Cardio is never drawn into a lift's slot; the cardio block picks one by
    // equipment. The few cardio rows stay out of the cap, so the locomotion
    // lifts that share their pattern cannot crowd them out.
    if (row.modality === "cardio") {
      chosen.add(row);
      continue;
    }

    const pattern = byPattern.get(row.patternSlug);
    if (pattern) pattern.push(row);
    else byPattern.set(row.patternSlug, [row]);
  }

  for (const rowsOfPattern of byPattern.values()) {
    for (const row of pickVaried(rowsOfPattern)) chosen.add(row);
  }

  // Emitted in the deterministic order above, whatever order they were picked in.
  return unique.filter((row) => chosen.has(row));
}

/** The style of a lift that is not one the pool names: it only fills leftover room. */
const UNNAMED_STYLE = "other";

/**
 * What kind of lift a row is within its pattern, read from its name.
 *
 * A press is told apart by bench angle, a hinge by which hinge it is, and a
 * knee-dominant lift by squat, split squat or lunge. Every other pattern falls
 * back to the bench angle, which is harmless: it tells apart the few incline
 * and decline variants and leaves the rest as one style.
 */
function styleOf(row: PlanCandidate): string {
  if (row.patternSlug === "hip-hinge") return hingeStyleOf(row.name);
  if (row.patternSlug === "knee-dominant") return kneeStyleOf(row.name);
  return benchAngleOf(row.name);
}

/** Groups by key, in the order each key first appears. */
function groupInOrder<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

/** One from each queue in turn, so no queue gets a second before all have a first. */
function interleave<T>(queues: readonly (readonly T[])[]): T[] {
  const out: T[] = [];
  for (let round = 0; queues.some((queue) => round < queue.length); round += 1) {
    for (const queue of queues) {
      const item = queue[round];
      if (item !== undefined) out.push(item);
    }
  }
  return out;
}

/**
 * Up to the cap from one pattern, chosen for spread rather than alphabet.
 *
 * Taking the first twelve of an alphabetical list filled the horizontal-push
 * pattern with "Alternating Double Dumbbell …" and "Alternating Double
 * Kettlebell …" variants and left out the plain barbell bench press, so no
 * planner could build a flat-then-incline-then-decline chest day from it. The
 * same cap would leave the hip-hinge pattern with its cleans and swings and no
 * sumo deadlift, and the knee-dominant one, which held 1,300 exercises in the
 * workbook catalog, with only lunges.
 *
 * Plain lifts come first: every exercise without a variation marker is offered
 * before any with one. Within that tier the picks rotate across style first —
 * bench angle for a press, which hinge for a hinge, squat or split squat or
 * lunge for a knee lift — and across equipment within a style, so twelve slots
 * hold one of each kind before a second of any. Lifts of no style the pool
 * names (a clean, say) take only the room the named styles leave. Leg curls
 * have their own pattern, `knee-flexion`, and so their own cap: they never
 * crowd the squats out, and a pattern with no named style is simply spread
 * across bench angle and equipment.
 * `rows` arrives in the deterministic easiest-first order, which settles every
 * tie the same way on every call.
 */
function pickVaried(rows: readonly PlanCandidate[]): PlanCandidate[] {
  if (rows.length <= MAX_CANDIDATES_PER_PATTERN) return [...rows];

  const tiers = new Map<number, PlanCandidate[]>();
  for (const row of rows) {
    const penalty = variationPenalty(row.name);
    const tier = tiers.get(penalty);
    if (tier) tier.push(row);
    else tiers.set(penalty, [row]);
  }

  const picked: PlanCandidate[] = [];
  for (const penalty of [...tiers.keys()].sort((a, b) => a - b)) {
    const styles = groupInOrder(tiers.get(penalty) ?? [], styleOf);
    const spreadByEquipment = (styleRows: readonly PlanCandidate[]) =>
      interleave([...groupInOrder(styleRows, (row) => row.equipmentSlug).values()]);

    const named = [...styles].filter(([style]) => style !== UNNAMED_STYLE);
    const unnamed = styles.get(UNNAMED_STYLE) ?? [];

    const ordered = [
      ...interleave(named.map(([, styleRows]) => spreadByEquipment(styleRows))),
      ...spreadByEquipment(unnamed),
    ];
    for (const row of ordered) {
      picked.push(row);
      if (picked.length === MAX_CANDIDATES_PER_PATTERN) return picked;
    }
  }

  return picked;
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
