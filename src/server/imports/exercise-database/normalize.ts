import type { ParsedRow } from "./parser.ts";

/**
 * Normalization rules (docs/EXERCISE_IMPORT.md "Normalization rules",
 * "Difficulty mapping").
 *
 * The governing principle: a dirty cell never fails a row. Values outside a
 * target enum null the field and record a warning, because a reference dataset
 * of ~3,240 rows will always have some upstream mess, and losing an otherwise
 * good exercise over one bad cell is the worse outcome.
 */

/** The source's own "not yet categorized" marker. Not an error. */
export const SENTINEL_UNSORTED = "Unsorted*";

/** Secondary-equipment-specific "no secondary equipment" marker. */
export const SENTINEL_NO_SECONDARY_EQUIPMENT = "None";

export type ImportWarning = {
  field: string;
  message: string;
  value: string | null;
};

export type MuscleRole = "target" | "primary" | "secondary" | "tertiary";
export type EquipmentRole = "primary" | "secondary";
export type PlaneValue = "sagittal" | "frontal" | "transverse";

export type NormalizedMuscle = {
  name: string;
  role: MuscleRole;
  /** Broad group this muscle belongs to (column F), for the taxonomy tree. */
  region: string | null;
};

export type NormalizedEquipment = {
  name: string;
  role: EquipmentRole;
  quantity: number;
};

export type NormalizedMovementPattern = { name: string; rank: number };
export type NormalizedPlane = { plane: PlaneValue; rank: number };
export type NormalizedMedia = { url: string; position: number };

export type NormalizedExercise = {
  name: string;
  slug: string;
  normalizedAlias: string;
  modality: "strength" | "bodyweight" | "timed" | "distance" | "cardio" | "isometric";
  laterality:
    | "bilateral"
    | "unilateral"
    | "contralateral"
    | "ipsilateral"
    | "none"
    | null;
  difficulty: "beginner" | "intermediate" | "advanced" | "expert" | null;
  mechanics: "compound" | "isolation" | null;
  category: string | null;
  bodyRegion: string | null;
  posture: string | null;
  loadType: string | null;
  forceType: string | null;
  muscles: NormalizedMuscle[];
  equipment: NormalizedEquipment[];
  movementPatterns: NormalizedMovementPattern[];
  planes: NormalizedPlane[];
  media: NormalizedMedia[];
  warnings: ImportWarning[];
};

/**
 * Source's 8 gamified difficulty tiers collapsed onto the 4-value enum.
 * The original string survives in `raw_data` for anyone auditing the mapping.
 */
const DIFFICULTY_MAP: Record<string, NormalizedExercise["difficulty"]> = {
  novice: "beginner",
  beginner: "beginner",
  intermediate: "intermediate",
  advanced: "advanced",
  expert: "expert",
  master: "expert",
  "grand master": "expert",
  legendary: "expert",
};

const LATERALITY_MAP: Record<string, NormalizedExercise["laterality"]> = {
  bilateral: "bilateral",
  unilateral: "unilateral",
  contralateral: "contralateral",
  ipsilateral: "ipsilateral",
  none: "none",
};

const MECHANICS_MAP: Record<string, NormalizedExercise["mechanics"]> = {
  compound: "compound",
  isolation: "isolation",
};

const PLANE_MAP: Record<string, PlaneValue> = {
  sagittal: "sagittal",
  frontal: "frontal",
  transverse: "transverse",
};

/** `"Unsorted*"` and blanks become null; everything else is trimmed text. */
export function cleanValue(value: string | null): string | null {
  if (value === null) return null;

  const trimmed = value.trim();
  if (trimmed === "" || trimmed === SENTINEL_UNSORTED) return null;

  return trimmed;
}

/** URL-safe identity for an exercise name. */
export function slugify(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Match key for aliases and `external_source_id`. Same shape as the slug — the
 * workbook has no native row id, so the normalized name is the stable id
 * (docs/EXERCISE_IMPORT.md "Dedupe strategy").
 */
export function normalizeAlias(name: string): string {
  return slugify(name);
}

/** Quantity columns: blank or unparseable falls back to 1. */
export function parseQuantity(value: string | null): number {
  const cleaned = cleanValue(value);
  if (cleaned === null) return 1;

  const parsed = Number.parseInt(cleaned, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function mapEnum<T>(
  raw: string | null,
  map: Record<string, T>,
  field: string,
  warnings: ImportWarning[],
): T | null {
  const cleaned = cleanValue(raw);
  if (cleaned === null) return null;

  const mapped = map[cleaned.toLowerCase()];

  if (mapped === undefined) {
    // Observed in v2.9: Mechanics contains "Pull" on two rows, a force-type
    // value that leaked one column over upstream.
    warnings.push({
      field,
      message: `Value is not a valid ${field}; column left null`,
      value: cleaned,
    });
    return null;
  }

  return mapped;
}

/** `"Sagittal Plane"` → `sagittal`, to match the exercise_planes enum. */
function mapPlane(
  raw: string | null,
  field: string,
  warnings: ImportWarning[],
): PlaneValue | null {
  const cleaned = cleanValue(raw);
  if (cleaned === null) return null;

  const key = cleaned.replace(/\s*plane\s*$/i, "").trim().toLowerCase();
  const mapped = PLANE_MAP[key];

  if (mapped === undefined) {
    warnings.push({
      field,
      message: "Value is not a recognized plane of motion; no plane recorded",
      value: cleaned,
    });
    return null;
  }

  return mapped;
}

function collectMuscles(
  row: ParsedRow,
  warnings: ImportWarning[],
): NormalizedMuscle[] {
  const region = cleanValue(row.values.targetMuscleGroup);
  const muscles: NormalizedMuscle[] = [];
  const seen = new Set<string>();

  const add = (name: string | null, role: MuscleRole, muscleRegion: string | null) => {
    const cleaned = cleanValue(name);
    if (cleaned === null) return;

    // The PK is (exercise, muscle, role); the same muscle under two roles is
    // legal, the same muscle twice in one role is not.
    const key = `${cleaned.toLowerCase()}::${role}`;
    if (seen.has(key)) return;

    seen.add(key);
    muscles.push({ name: cleaned, role, region: muscleRegion });
  };

  // The broad group is a muscle row in its own right, not just a label on the
  // specific muscles beneath it (docs/EXERCISE_IMPORT.md, column F).
  add(region, "target", null);
  add(row.values.primeMoverMuscle, "primary", region);
  add(row.values.secondaryMuscle, "secondary", region);
  add(row.values.tertiaryMuscle, "tertiary", region);

  if (muscles.length === 0) {
    warnings.push({
      field: "muscles",
      message: "Row names no muscles at all",
      value: null,
    });
  }

  return muscles;
}

function collectEquipment(row: ParsedRow): NormalizedEquipment[] {
  const equipment: NormalizedEquipment[] = [];
  const primary = cleanValue(row.values.primaryEquipment);

  if (primary !== null) {
    equipment.push({
      name: primary,
      role: "primary",
      quantity: parseQuantity(row.values.primaryItems),
    });
  }

  const secondaryRaw = cleanValue(row.values.secondaryEquipment);

  // `"None"` here is the source's "no secondary equipment" marker; creating an
  // equipment row named "None" would put it in every filter dropdown.
  const secondary =
    secondaryRaw === SENTINEL_NO_SECONDARY_EQUIPMENT ? null : secondaryRaw;

  if (secondary !== null) {
    equipment.push({
      name: secondary,
      role: "secondary",
      quantity: parseQuantity(row.values.secondaryItems),
    });
  }

  return equipment;
}

function collectMovementPatterns(row: ParsedRow): NormalizedMovementPattern[] {
  const sources = [
    row.values.movementPattern1,
    row.values.movementPattern2,
    row.values.movementPattern3,
  ];

  const patterns: NormalizedMovementPattern[] = [];
  const seen = new Set<string>();

  sources.forEach((value, index) => {
    const cleaned = cleanValue(value);
    if (cleaned === null) return;

    // PK is (exercise, pattern) with no rank, so a repeated pattern would
    // collide; the first (highest-ranked) occurrence is the meaningful one.
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;

    seen.add(key);
    patterns.push({ name: cleaned, rank: index + 1 });
  });

  return patterns;
}

function collectPlanes(
  row: ParsedRow,
  warnings: ImportWarning[],
): NormalizedPlane[] {
  const sources = [
    row.values.planeOfMotion1,
    row.values.planeOfMotion2,
    row.values.planeOfMotion3,
  ];

  const planes: NormalizedPlane[] = [];
  const seen = new Set<PlaneValue>();

  sources.forEach((value, index) => {
    const plane = mapPlane(value, `planeOfMotion${String(index + 1)}`, warnings);
    if (plane === null || seen.has(plane)) return;

    seen.add(plane);
    planes.push({ plane, rank: index + 1 });
  });

  return planes;
}

/**
 * Both YouTube columns become `external_demo_url` media rows — DATA_MODEL has
 * one external-video kind, so `position` is what distinguishes the short
 * demonstration (1) from the in-depth explanation (2).
 */
function collectMedia(row: ParsedRow): NormalizedMedia[] {
  const media: NormalizedMedia[] = [];

  if (row.shortDemoUrl !== null) {
    media.push({ url: row.shortDemoUrl, position: 1 });
  }

  if (row.inDepthExplanationUrl !== null) {
    media.push({ url: row.inDepthExplanationUrl, position: 2 });
  }

  return media;
}

export class MissingExerciseNameError extends Error {
  constructor(sourceRowNumber: number) {
    super(`Row ${String(sourceRowNumber)} has no exercise name.`);
    this.name = "MissingExerciseNameError";
  }
}

/**
 * One parsed row → the normalized shape the importer writes.
 *
 * `deriveModality` is injected rather than imported so the derivation rules
 * stay in their own module and can be tested in isolation.
 */
export function normalizeRow(
  row: ParsedRow,
  deriveModality: (row: ParsedRow) => NormalizedExercise["modality"],
): NormalizedExercise {
  const warnings: ImportWarning[] = [];
  const name = cleanValue(row.values.name);

  // Not observed in v2.9 (0 blank names), but a blank name has no identity —
  // there is nothing to slug, match, or display.
  if (name === null) throw new MissingExerciseNameError(row.sourceRowNumber);

  return {
    name,
    slug: slugify(name),
    normalizedAlias: normalizeAlias(name),
    modality: deriveModality(row),
    laterality: mapEnum(row.values.laterality, LATERALITY_MAP, "laterality", warnings),
    difficulty: mapEnum(row.values.difficulty, DIFFICULTY_MAP, "difficulty", warnings),
    mechanics: mapEnum(row.values.mechanics, MECHANICS_MAP, "mechanics", warnings),
    // Free text: source casing is preserved, only the sentinel is stripped.
    category: cleanValue(row.values.primaryClassification),
    bodyRegion: cleanValue(row.values.bodyRegion),
    posture: cleanValue(row.values.posture),
    loadType: cleanValue(row.values.loadPositionEnding),
    forceType: cleanValue(row.values.forceType),
    muscles: collectMuscles(row, warnings),
    equipment: collectEquipment(row),
    movementPatterns: collectMovementPatterns(row),
    planes: collectPlanes(row, warnings),
    media: collectMedia(row),
    warnings,
  };
}
