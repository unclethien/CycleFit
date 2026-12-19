import { z } from "zod";

import { normalizeAlias } from "../../../lib/exercises/normalize.ts";

/**
 * Match Knowledge Base exercises to rows in `hasaneyldrm/exercises-dataset`
 * (docs/DATA_SOURCES.md), so their media can be fetched for the exercises we
 * already have.
 *
 * Two vocabularies, and they are further apart than the plan assumed. The
 * dataset is a 1,324-row gym-machine catalog; the Knowledge Base is a 3,240-row
 * functional-fitness catalog thick with clubbell, macebell and sandbag work
 * that the dataset has never heard of. Four fifths of the dataset has no
 * catalog name that even CONTAINS its words. Matching is therefore a narrow,
 * deterministic operation that finds the genuine overlap — the compound barbell
 * lifts, mostly — and reports everything else rather than reaching for it.
 *
 * The rule that shapes every decision below: an exercise showing the animation
 * of a DIFFERENT movement is worse than an exercise showing no animation at
 * all. A miss costs a placeholder glyph. A wrong match teaches someone the
 * wrong lift. So nothing here scores, ranks by distance, or picks a nearest
 * neighbour; a candidate set that does not collapse to one row is reported as
 * ambiguous and skipped.
 */

/** One record of the dataset's `data/exercises.json`. */
export const datasetRecordSchema = z.object({
  id: z.string(),
  name: z.string(),
  equipment: z.string(),
  /** Repo-relative, e.g. `images/0001-2gPfomN.jpg`. */
  image: z.string(),
  /** Repo-relative, e.g. `videos/0001-2gPfomN.gif`. */
  gif_url: z.string(),
  attribution: z.string(),
});

export type DatasetRecord = z.infer<typeof datasetRecordSchema>;

/**
 * The dataset file carries ten languages of instructions per row and runs to
 * 17 MB. Only these six fields are read, and `.loose()` keeps the rest out of
 * memory rather than validating prose nothing here will ever look at.
 */
export const datasetFileSchema = z.array(datasetRecordSchema.loose());

export type CatalogExercise = {
  id: string;
  name: string;
  /** Equipment names as the catalog spells them, e.g. "EZ Bar". */
  equipment: string[];
  /** Alternative names recorded against this exercise. */
  aliases: string[];
};

/** How a match was arrived at, best first. Also the tie-break order. */
export const MATCH_ROUTES = ["name", "alias", "words"] as const;
export type MatchRoute = (typeof MATCH_ROUTES)[number];

export type MediaMatch = {
  exerciseId: string;
  exerciseName: string;
  record: DatasetRecord;
  via: MatchRoute;
  /** True when several dataset rows shared the key and equipment settled it. */
  byEquipment: boolean;
};

export type AmbiguousMatch = {
  /** The dataset row that could not be placed. */
  datasetName: string;
  /** The catalog exercises it could equally have been. */
  candidates: string[];
};

export type MatchReport = {
  matched: MediaMatch[];
  ambiguous: AmbiguousMatch[];
  /** Dataset rows with no catalog candidate at all. */
  unmatchedDataset: string[];
  /** Dataset rows dropped because another row already claimed the exercise. */
  duplicates: { datasetName: string; exerciseName: string }[];
  catalogSize: number;
  datasetSize: number;
};

/**
 * Words that describe the RECORDING rather than the movement.
 *
 * The dataset ships the same lift several times over — `(female)`, `v. 2`, a
 * second camera angle — and those variants must collapse onto one key or every
 * common lift lands in the ambiguous pile instead of matching.
 */
const NOISE_WORDS = new Set(["v", "version", "female", "male", "variation"]);

/**
 * Equipment spellings that differ between the two catalogs.
 *
 * Deliberately short. This table only ever runs as a tie-break, so an
 * unlisted value fails to break the tie and the row is reported as ambiguous —
 * the safe outcome. Adding a guess here would turn a skipped row into a wrong
 * one.
 */
const EQUIPMENT_SYNONYMS: Record<string, string> = {
  "body-weight": "bodyweight",
  "ez-barbell": "ez-bar",
  "olympic-barbell": "barbell",
  "resistance-band": "resistance-band",
  "medicine-ball": "medicine-ball",
  "stability-ball": "stability-ball",
  "trap-bar": "trap-bar",
};

/** Singularize the handful of plurals that actually differ between the two. */
function singular(word: string): string {
  if (word.endsWith("ss")) return word;
  if (word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.endsWith("ches") || word.endsWith("shes") || word.endsWith("ses")) {
    return word.slice(0, -2);
  }
  return word.endsWith("s") ? word.slice(0, -1) : word;
}

/**
 * An order-independent key: the set of meaningful words in a name.
 *
 * "Barbell Close Grip Bench Press" and "barbell incline close grip bench press"
 * are not the same lift, and this key keeps them apart — it drops nothing but
 * noise words, parentheticals and numbers. What it does forgive is word ORDER
 * and plurals, which is the whole of the difference between "Single Arm
 * Dumbbell Row" and "dumbbell single arm row".
 */
export function wordKey(name: string): string {
  const words = name
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((word) => word.length > 0)
    .filter((word) => !NOISE_WORDS.has(word) && !/^\d+$/.test(word))
    .map(singular);

  return [...new Set(words)].sort().join("-");
}

function equipmentKey(name: string): string {
  const slug = normalizeAlias(name);
  return EQUIPMENT_SYNONYMS[slug] ?? slug;
}

/** Index catalog exercises under every key they answer to. */
function indexBy(
  catalog: readonly CatalogExercise[],
  key: (name: string) => string,
  includeAliases: boolean,
): Map<string, CatalogExercise[]> {
  const index = new Map<string, CatalogExercise[]>();

  const add = (value: string, exercise: CatalogExercise) => {
    const bucket = index.get(value);
    if (bucket) {
      // An exercise reachable twice under one key is still one candidate.
      if (!bucket.includes(exercise)) bucket.push(exercise);
    } else index.set(value, [exercise]);
  };

  for (const exercise of catalog) {
    add(key(exercise.name), exercise);
    if (includeAliases) for (const alias of exercise.aliases) add(key(alias), exercise);
  }

  return index;
}

/**
 * Narrow several candidates to one by what the movement is performed with.
 *
 * Returns null when equipment cannot settle it, which is most of the time and
 * is meant to be.
 */
function settleByEquipment(
  candidates: readonly CatalogExercise[],
  record: DatasetRecord,
): CatalogExercise | null {
  const wanted = equipmentKey(record.equipment);
  const fits = candidates.filter((candidate) =>
    candidate.equipment.some((item) => equipmentKey(item) === wanted),
  );

  return fits.length === 1 ? (fits[0] ?? null) : null;
}

type Claim = { match: MediaMatch; rank: number };

/**
 * Match a dataset against the catalog.
 *
 * Each dataset row is placed at most once and each exercise is claimed at most
 * once. Where several dataset rows resolve to the same exercise — the same lift
 * filmed twice — the better-routed one wins and the rest are reported as
 * duplicates, because an exercise gets one animation and one still.
 */
export function matchExerciseMedia(
  catalog: readonly CatalogExercise[],
  dataset: readonly DatasetRecord[],
): MatchReport {
  const byName = indexBy(catalog, normalizeAlias, false);
  const byAlias = indexBy(catalog, normalizeAlias, true);
  const byWords = indexBy(catalog, wordKey, true);

  const ambiguous: AmbiguousMatch[] = [];
  const unmatchedDataset: string[] = [];
  const duplicates: { datasetName: string; exerciseName: string }[] = [];

  // Keyed by exercise id: the best claim seen so far for that exercise.
  const claims = new Map<string, Claim>();

  for (const record of dataset) {
    let candidates: CatalogExercise[] | undefined;
    let via: MatchRoute = "name";

    for (const [route, index, key] of [
      ["name", byName, normalizeAlias],
      ["alias", byAlias, normalizeAlias],
      ["words", byWords, wordKey],
    ] as const) {
      const found = index.get(key(record.name));
      if (found && found.length > 0) {
        candidates = found;
        via = route;
        break;
      }
    }

    if (!candidates) {
      unmatchedDataset.push(record.name);
      continue;
    }

    let chosen = candidates.length === 1 ? candidates[0] : null;
    let byEquipment = false;

    if (!chosen && candidates.length > 1) {
      chosen = settleByEquipment(candidates, record);
      byEquipment = chosen !== null;
    }

    if (!chosen) {
      ambiguous.push({
        datasetName: record.name,
        candidates: candidates.map((candidate) => candidate.name),
      });
      continue;
    }

    const rank = MATCH_ROUTES.indexOf(via);
    const match: MediaMatch = {
      exerciseId: chosen.id,
      exerciseName: chosen.name,
      record,
      via,
      byEquipment,
    };
    const standing = claims.get(chosen.id);

    if (!standing) {
      claims.set(chosen.id, { match, rank });
      continue;
    }

    // Deterministic on purpose: a better route wins, and equal routes fall back
    // to the lower dataset id so two runs over the same data agree.
    const better =
      rank < standing.rank ||
      (rank === standing.rank && record.id < standing.match.record.id);

    if (better) {
      duplicates.push({
        datasetName: standing.match.record.name,
        exerciseName: chosen.name,
      });
      claims.set(chosen.id, { match, rank });
    } else {
      duplicates.push({ datasetName: record.name, exerciseName: chosen.name });
    }
  }

  return {
    matched: [...claims.values()].map((claim) => claim.match),
    ambiguous,
    unmatchedDataset,
    duplicates,
    catalogSize: catalog.length,
    datasetSize: dataset.length,
  };
}

/** One-line summary for the script's output and the saved report. */
export function summarizeMatches(report: MatchReport): string {
  return [
    `catalog ${String(report.catalogSize)}`,
    `dataset ${String(report.datasetSize)}`,
    `matched ${String(report.matched.length)}`,
    `ambiguous ${String(report.ambiguous.length)}`,
    `duplicates ${String(report.duplicates.length)}`,
    `no candidate ${String(report.unmatchedDataset.length)}`,
  ].join(" · ");
}
