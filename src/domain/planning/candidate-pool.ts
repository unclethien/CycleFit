import type { EXERCISE_DIFFICULTIES } from "@/lib/exercises/list-params";

import type { PlanCandidate, PlannerProfile, PlannerRestriction } from "./contract";
import {
  benchAngleOf,
  hingeStyleOf,
  isChestPress,
  isLateralRaise,
  isRow,
  isShoulderPress,
  isShrug,
  isVerticalPull,
  kneeStyleOf,
  variationPenalty,
  wordCount,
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
function difficultyRank(candidate: PlanCandidate): number {
  return candidate.difficulty === null
    ? -1
    : (DIFFICULTY_RANK[candidate.difficulty as Difficulty] ?? -1);
}

export function compareCandidates(a: PlanCandidate, b: PlanCandidate): number {
  const rankA = difficultyRank(a);
  const rankB = difficultyRank(b);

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

/**
 * The kit a trainer reaches for first when the same lift comes several ways:
 * the bar, then dumbbells, then a machine or a cable, then the rest, with
 * bands and bare bodyweight last. Kit not named sits between the two lists.
 *
 * It orders the pool's equipment spread and the template's main lifts, never
 * what a user may be given: equipment the user does not have is already gone.
 */
const EQUIPMENT_FIRST = [
  "barbell",
  "trap-bar",
  "dumbbell",
  "machine",
  "cable",
  "smith-machine",
  "ez-bar",
  "kettlebell",
  "landmine",
] as const;
/** Bands: the lightest way to load a lift, and the last a trainer would write. */
export const BAND_EQUIPMENT: ReadonlySet<string> = new Set([
  "miniband",
  "superband",
  "resistance-band",
]);
const EQUIPMENT_LAST = [...BAND_EQUIPMENT, "bodyweight"];

/** Lower comes first. */
export function equipmentRank(equipmentSlug: string): number {
  const first = (EQUIPMENT_FIRST as readonly string[]).indexOf(equipmentSlug);
  if (first >= 0) return first;
  const last = EQUIPMENT_LAST.indexOf(equipmentSlug);
  return last >= 0 ? EQUIPMENT_FIRST.length + 1 + last : EQUIPMENT_FIRST.length;
}

/** The style of a lift that is not one the pool names: it only fills leftover room. */
const UNNAMED_STYLE = "other";

/**
 * The lift a trainer writes for a pattern, read from its name, where the
 * pattern also holds other work: a chest press beside dips and push-ups, a row
 * beside rear-delt raises, a pulldown or pull-up beside pullovers. Each is what
 * a template slot asks for by name.
 */
const NAMED_LIFT: Readonly<Record<string, (name: string) => boolean>> = {
  "horizontal-pull": isRow,
  "vertical-pull": isVerticalPull,
  "vertical-push": isShoulderPress,
  "shoulder-abduction": isLateralRaise,
  "scapular-elevation": isShrug,
};

/**
 * What kind of lift a row is within its pattern, read from its name.
 *
 * A chest press is told apart by bench angle, a hinge by which hinge it is,
 * and a knee-dominant lift by squat, split squat or lunge. A pattern with a
 * named lift has one style, that lift. Every other pattern falls back to the
 * bench angle, which is harmless: it tells apart the few incline and decline
 * variants and leaves the rest as one style. What none of these name only
 * fills the room the named styles leave, so a push-up never takes a gym
 * user's bench press out of the pool, and still fills it for a bodyweight one.
 */
function styleOf(row: PlanCandidate): string {
  if (row.patternSlug === "hip-hinge") return hingeStyleOf(row.name);
  if (row.patternSlug === "knee-dominant") return kneeStyleOf(row.name);
  if (row.patternSlug === "horizontal-push") {
    return isChestPress(row.name) ? benchAngleOf(row.name) : UNNAMED_STYLE;
  }
  const named = NAMED_LIFT[row.patternSlug];
  if (named) return named(row.name) ? row.patternSlug : UNNAMED_STYLE;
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
 * across bench angle and equipment. A row, a pulldown or pull-up, an overhead
 * press, a lateral raise and a shrug count as named styles of their own
 * patterns, so a twelve-seat pattern holds the lift by name before the odd
 * stand-ins that share its pattern.
 * Within a tier the easiest lifts go first and, among those, the shortest
 * names — the plain lift ahead of its decorated variants. Equipment is offered
 * gym kit first (bar, dumbbells, machine, cable) and bands and body weight
 * last, so a pattern with presses on eight kinds of kit seats the ones a
 * lifter reaches for.
 * `rows` arrives in the deterministic easiest-first order, which settles every
 * remaining tie the same way on every call.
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
    // Easiest first still, and then the shortest name before the alphabet. A
    // stable sort over rows that arrive easiest first and alphabetical.
    const tier = [...(tiers.get(penalty) ?? [])].sort(
      (a, b) =>
        difficultyRank(a) - difficultyRank(b) || wordCount(a.name) - wordCount(b.name),
    );
    const styles = groupInOrder(tier, styleOf);
    const spreadByEquipment = (styleRows: readonly PlanCandidate[]) =>
      interleave(
        [...groupInOrder(styleRows, (row) => row.equipmentSlug).entries()]
          .sort(([a], [b]) => equipmentRank(a) - equipmentRank(b))
          .map(([, equipmentRows]) => equipmentRows),
      );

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
