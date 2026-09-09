import {
  MATCH_RESULTS_SCHEMA_VERSION,
  MATCH_RUNGS,
  type MatchResults,
  type MatchRung,
  type NormalizedCandidate,
} from "@/lib/inspiration/contract";
import { normalizeAlias } from "@/server/imports/exercise-database/normalize";

/**
 * The candidate matching ladder (docs/INSPIRATION_PIPELINE.md).
 *
 * Pure and injection-only: the catalog snapshot, the taxonomy and the vector
 * scores all arrive as arguments, and the result is scores — never a write.
 * That is the load-bearing property of this module. The ladder exists to rank
 * what the knowledge base already has so a human can pick; nothing here may
 * resolve a candidate on its own (PRODUCT_SPEC §10).
 *
 * Rungs run in order and the ladder stops at the first rung that is confident:
 * once a name matches exactly there is nothing a fuzzy score can add, and
 * spending an embedding call on it would be waste. Rungs after the stop are
 * recorded as `skipped` rather than dropped, so the review screen can show that
 * they never ran instead of implying they found nothing.
 */

/** One knowledge-base exercise, as much of it as matching looks at. */
export type CatalogExercise = {
  id: string;
  name: string;
  slug: string;
  /** Already normalized (`exercise_aliases.normalized_alias`). */
  aliases: readonly string[];
  movementPatternSlugs: readonly string[];
  primaryMuscleSlugs: readonly string[];
  equipmentSlugs: readonly string[];
};

/** The controlled vocabularies raw model strings are mapped onto. */
export type MatchingTaxonomy = {
  muscles: readonly { slug: string; name: string }[];
  equipment: readonly { slug: string; name: string }[];
  movementPatterns: readonly { slug: string; name: string }[];
};

/** A candidate's verbatim strings, as the model (or the user) gave them. */
export type RawCandidate = {
  proposedName: string;
  movementPatternRaw: string | null;
  primaryMusclesRaw: readonly string[];
  secondaryMusclesRaw: readonly string[];
  equipmentRaw: readonly string[];
};

export type VectorMatch = { exerciseId: string; score: number };

export type MatchCandidateOptions = {
  /**
   * Cosine scores from `exercise_embeddings`, or null when embeddings are off
   * or the ladder stopped before needing them. Null is recorded as a skipped
   * rung: the ladder never depends on the vector store being available.
   */
  vector: readonly VectorMatch[] | null;
};

/** Confident here means "stop the ladder"; listed means "show the user". */
const FUZZY_CONFIDENT = 0.85;
const FUZZY_LISTED = 0.6;
const STRUCTURED_CONFIDENT = 0.75;
const STRUCTURED_LISTED = 0.4;
const VECTOR_CONFIDENT = 0.85;

/** Weights of the structured score; they sum to 1. */
const STRUCTURED_PATTERN_WEIGHT = 0.4;
const STRUCTURED_MUSCLE_WEIGHT = 0.4;
const STRUCTURED_EQUIPMENT_WEIGHT = 0.2;

const MATCHES_PER_RUNG = 5;
const RANKED_LIMIT = 10;

/**
 * Common shorthand the model and users write, mapped onto the vocabulary the
 * catalog actually uses. Keys and values are compared normalized, and a value
 * that no taxonomy row carries stays unresolved — this table renames, it never
 * invents a taxonomy row.
 */
const TAXONOMY_SYNONYMS: Record<string, string> = {
  quad: "quadriceps",
  quads: "quadriceps",
  glute: "gluteus maximus",
  glutes: "gluteus maximus",
  lat: "latissimus dorsi",
  lats: "latissimus dorsi",
  pec: "chest",
  pecs: "chest",
  pectoral: "chest",
  pectorals: "chest",
  ham: "hamstrings",
  hams: "hamstrings",
  hamstring: "hamstrings",
  abs: "abdominals",
  core: "abdominals",
  bis: "biceps brachii",
  biceps: "biceps brachii",
  tris: "triceps brachii",
  triceps: "triceps brachii",
  traps: "trapezius",
  delts: "deltoid",
  calves: "gastrocnemius",
  dumbbells: "dumbbell",
  kettlebells: "kettlebell",
  barbells: "barbell",
  bands: "resistance band",
  "resistance bands": "resistance band",
  cables: "cable",
  "cable machine": "cable",
  "body weight": "bodyweight",
  none: "bodyweight",
  "no equipment": "bodyweight",
};

/** Normalized text with spaces, the readable half of `normalizeAlias`. */
function readable(slug: string): string {
  return slug.replaceAll("-", " ");
}

type SlugLookup = Map<string, string>;

/**
 * Both a taxonomy row's slug and its normalized name resolve to the slug, so a
 * raw string that already is a slug needs no special case.
 */
function buildLookup(rows: readonly { slug: string; name: string }[]): SlugLookup {
  const lookup: SlugLookup = new Map();

  for (const row of rows) {
    lookup.set(row.slug, row.slug);
    lookup.set(normalizeAlias(row.name), row.slug);
  }

  return lookup;
}

function resolveSlug(raw: string, lookup: SlugLookup): string | null {
  const normalized = normalizeAlias(raw);
  if (normalized === "") return null;

  const direct = lookup.get(normalized);
  if (direct !== undefined) return direct;

  const synonym = TAXONOMY_SYNONYMS[readable(normalized)];
  if (synonym === undefined) return null;

  return lookup.get(normalizeAlias(synonym)) ?? null;
}

/**
 * Rung 1: raw strings onto controlled slugs.
 *
 * Anything that does not resolve lands in `unresolved` with the string as
 * written, which is what the review screen shows next to the candidate: the
 * user is the one who decides whether "brace" was meant to be a muscle.
 */
export function normalizeCandidate(
  raw: RawCandidate,
  taxonomy: MatchingTaxonomy,
): NormalizedCandidate {
  const muscleLookup = buildLookup(taxonomy.muscles);
  const equipmentLookup = buildLookup(taxonomy.equipment);
  const patternLookup = buildLookup(taxonomy.movementPatterns);

  const unresolved: NormalizedCandidate["unresolved"] = [];

  const mapMany = (
    values: readonly string[],
    lookup: SlugLookup,
    field: NormalizedCandidate["unresolved"][number]["field"],
  ): string[] => {
    const slugs: string[] = [];

    for (const value of values) {
      const trimmed = value.trim();
      if (trimmed === "") continue;

      const slug = resolveSlug(trimmed, lookup);

      if (slug === null) {
        unresolved.push({ field, value: trimmed });
        continue;
      }

      if (!slugs.includes(slug)) slugs.push(slug);
    }

    return slugs;
  };

  const primaryMuscleSlugs = mapMany(
    raw.primaryMusclesRaw,
    muscleLookup,
    "primaryMuscle",
  );
  const secondaryMuscleSlugs = mapMany(
    raw.secondaryMusclesRaw,
    muscleLookup,
    "secondaryMuscle",
  );
  const equipmentSlugs = mapMany(raw.equipmentRaw, equipmentLookup, "equipment");

  let movementPatternSlug: string | null = null;
  const patternRaw = raw.movementPatternRaw?.trim() ?? "";

  if (patternRaw !== "") {
    movementPatternSlug = resolveSlug(patternRaw, patternLookup);
    if (movementPatternSlug === null) {
      unresolved.push({ field: "movementPattern", value: patternRaw });
    }
  }

  const slug = normalizeAlias(raw.proposedName);

  return {
    name: readable(slug),
    slug,
    movementPatternSlug,
    primaryMuscleSlugs,
    secondaryMuscleSlugs,
    equipmentSlugs,
    unresolved,
  };
}

/** Character bigrams as a multiset; a string shorter than two chars is one gram. */
function bigrams(text: string): Map<string, number> {
  const grams = new Map<string, number>();
  if (text === "") return grams;

  if (text.length < 2) {
    grams.set(text, 1);
    return grams;
  }

  for (let index = 0; index < text.length - 1; index += 1) {
    const gram = text.slice(index, index + 2);
    grams.set(gram, (grams.get(gram) ?? 0) + 1);
  }

  return grams;
}

function sizeOf(grams: Map<string, number>): number {
  let total = 0;
  for (const count of grams.values()) total += count;
  return total;
}

/** Sørensen–Dice over character bigrams, hand-written: no new dependency. */
function diceCoefficient(left: string, right: string): number {
  if (left === "" || right === "") return 0;
  if (left === right) return 1;

  const leftGrams = bigrams(left);
  const rightGrams = bigrams(right);

  let shared = 0;
  for (const [gram, count] of leftGrams) {
    shared += Math.min(count, rightGrams.get(gram) ?? 0);
  }

  const total = sizeOf(leftGrams) + sizeOf(rightGrams);
  return total === 0 ? 0 : (2 * shared) / total;
}

/** Jaccard index; two empty sets score 0 rather than "identical". */
function jaccard(left: readonly string[], right: readonly string[]): number {
  if (left.length === 0 || right.length === 0) return 0;

  const rightSet = new Set(right);
  const leftSet = new Set(left);

  let shared = 0;
  for (const value of leftSet) if (rightSet.has(value)) shared += 1;

  const union = leftSet.size + rightSet.size - shared;
  return union === 0 ? 0 : shared / union;
}

/** Scores are stored and compared, so they are pinned to four decimals. */
function roundScore(score: number): number {
  const clamped = Math.min(1, Math.max(0, score));
  return Math.round(clamped * 10_000) / 10_000;
}

type RungResult = MatchResults["rungs"][number];
type ScoredMatch = RungResult["matches"][number];

function topMatches(matches: ScoredMatch[]): ScoredMatch[] {
  return [...matches].sort((a, b) => b.score - a.score).slice(0, MATCHES_PER_RUNG);
}

function skipped(rung: MatchRung): RungResult {
  return { rung, outcome: "skipped", matches: [] };
}

function nameKeys(exercise: CatalogExercise): string[] {
  return [exercise.slug, normalizeAlias(exercise.name)];
}

function runExact(
  normalized: NormalizedCandidate,
  catalog: readonly CatalogExercise[],
): ScoredMatch[] {
  return catalog
    .filter((exercise) => nameKeys(exercise).includes(normalized.slug))
    .map((exercise) => ({ exerciseId: exercise.id, score: 1 }));
}

function runAlias(
  normalized: NormalizedCandidate,
  catalog: readonly CatalogExercise[],
): ScoredMatch[] {
  return catalog
    .filter((exercise) => exercise.aliases.includes(normalized.slug))
    .map((exercise) => ({ exerciseId: exercise.id, score: 1 }));
}

function runFuzzy(
  normalized: NormalizedCandidate,
  catalog: readonly CatalogExercise[],
): ScoredMatch[] {
  const matches: ScoredMatch[] = [];

  for (const exercise of catalog) {
    // The best of the exercise's own names and every alias it answers to: an
    // alias is a name for matching purposes, it just is not the display name.
    const candidates = [...nameKeys(exercise), ...exercise.aliases];
    const score = candidates.reduce(
      (best, text) => Math.max(best, diceCoefficient(normalized.slug, text)),
      0,
    );

    if (score >= FUZZY_LISTED)
      matches.push({ exerciseId: exercise.id, score: roundScore(score) });
  }

  return matches;
}

function runStructured(
  normalized: NormalizedCandidate,
  catalog: readonly CatalogExercise[],
): ScoredMatch[] {
  const matches: ScoredMatch[] = [];

  for (const exercise of catalog) {
    const patternScore =
      normalized.movementPatternSlug !== null &&
      exercise.movementPatternSlugs.includes(normalized.movementPatternSlug)
        ? 1
        : 0;

    const score =
      STRUCTURED_PATTERN_WEIGHT * patternScore +
      STRUCTURED_MUSCLE_WEIGHT *
        jaccard(normalized.primaryMuscleSlugs, exercise.primaryMuscleSlugs) +
      STRUCTURED_EQUIPMENT_WEIGHT *
        jaccard(normalized.equipmentSlugs, exercise.equipmentSlugs);

    if (score >= STRUCTURED_LISTED) {
      matches.push({ exerciseId: exercise.id, score: roundScore(score) });
    }
  }

  return matches;
}

function runVector(
  vector: readonly VectorMatch[],
  catalog: readonly CatalogExercise[],
): ScoredMatch[] {
  const known = new Set(catalog.map((exercise) => exercise.id));

  return vector
    .filter((match) => known.has(match.exerciseId))
    .map((match) => ({ exerciseId: match.exerciseId, score: roundScore(match.score) }));
}

/** The floor at which a rung's own match counts as confident. */
const CONFIDENT_AT: Record<MatchRung, number> = {
  exact: 1,
  alias: 1,
  fuzzy: FUZZY_CONFIDENT,
  structured: STRUCTURED_CONFIDENT,
  vector: VECTOR_CONFIDENT,
};

/**
 * Rungs 2-6: name, alias, fuzzy, structured and vector, in that order.
 *
 * Returns scores only. `ranked` merges every listed match across the rungs that
 * ran, keeping each exercise's best score and the rung that produced it, so the
 * review screen has one ordered list to render and the per-rung record to
 * explain it with.
 */
export function matchCandidate(
  normalized: NormalizedCandidate,
  catalog: readonly CatalogExercise[],
  options: MatchCandidateOptions,
): MatchResults {
  const rungs: RungResult[] = [];
  let stopped = false;

  for (const rung of MATCH_RUNGS) {
    if (stopped) {
      rungs.push(skipped(rung));
      continue;
    }

    if (rung === "vector" && options.vector === null) {
      rungs.push(skipped(rung));
      continue;
    }

    const matches = topMatches(
      rung === "exact"
        ? runExact(normalized, catalog)
        : rung === "alias"
          ? runAlias(normalized, catalog)
          : rung === "fuzzy"
            ? runFuzzy(normalized, catalog)
            : rung === "structured"
              ? runStructured(normalized, catalog)
              : runVector(options.vector ?? [], catalog),
    );

    const confident = matches.some((match) => match.score >= CONFIDENT_AT[rung]);
    rungs.push({ rung, outcome: confident ? "hit" : "miss", matches });

    if (confident) stopped = true;
  }

  const best = new Map<string, MatchResults["ranked"][number]>();

  for (const { rung, matches } of rungs) {
    for (const match of matches) {
      const existing = best.get(match.exerciseId);
      if (existing !== undefined && existing.score >= match.score) continue;

      best.set(match.exerciseId, {
        exerciseId: match.exerciseId,
        score: match.score,
        rung,
        confident: match.score >= CONFIDENT_AT[rung],
      });
    }
  }

  const ranked = [...best.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, RANKED_LIMIT);

  return {
    schemaVersion: MATCH_RESULTS_SCHEMA_VERSION,
    rungs,
    ranked,
    confident: rungs.some((rung) => rung.outcome === "hit"),
  };
}
