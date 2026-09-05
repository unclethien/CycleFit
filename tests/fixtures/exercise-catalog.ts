import { uuidv7 } from "uuidv7";

import type { TemplatePatternSlug } from "@/domain/planning/pattern-slugs";
import { db } from "@/server/db/client";
import { resetWorkouts } from "./workout-plan";
import {
  equipment,
  exerciseAliases,
  exerciseEmbeddings,
  exerciseEquipment,
  exerciseMedia,
  exerciseMovementPatterns,
  exerciseMuscles,
  exercisePlanes,
  exerciseSources,
  exerciseVariants,
  exercises,
  movementPatterns,
  muscles,
  EMBEDDING_DIMENSIONS,
} from "@/server/db/schema";

/**
 * A deterministic exercise catalog for the library read tests.
 *
 * The integration database (`cyclefit_test`) is not the reference dataset —
 * that lives in `cyclefit` and is rebuilt by an import plus a five-minute
 * embedding backfill, so the suite seeds its own instead of depending on it.
 *
 * The point of generating from an explicit spec array is that every expected
 * count can be computed in JavaScript by filtering `CATALOG`, and then
 * compared against what SQL returns. That makes each filter assertion a
 * cross-check between two independent implementations of the same predicate
 * rather than a hard-coded number that a broken query could be "fixed" to match.
 */

export const CATALOG_SIZE = 60;

/** Rows at or past this index are inactive, so `active` has something to hide. */
const FIRST_INACTIVE_INDEX = 55;

const MODALITIES = ["strength", "bodyweight", "isometric"] as const;
const DIFFICULTIES = ["beginner", "intermediate", "advanced", "expert"] as const;
const MECHANICS = ["compound", "isolation"] as const;
const LATERALITIES = [
  "bilateral",
  "unilateral",
  "contralateral",
  "ipsilateral",
  "none",
] as const;
const CATEGORIES = ["Bodybuilding", "Calisthenics", "Balance"] as const;
const BODY_REGIONS = ["Upper Body", "Lower Body", "Core", "Full Body"] as const;

/**
 * Two-level muscle taxonomy, mirroring the real import: every exercise links
 * to its broad group (role `target`) AND a specific muscle (role `primary`),
 * which is why the repository's slug filter needs no parent expansion.
 */
export const MUSCLE_GROUPS = [
  {
    slug: "chest",
    name: "Chest",
    child: { slug: "pectoralis-major", name: "Pectoralis Major" },
  },
  {
    slug: "back",
    name: "Back",
    child: { slug: "latissimus-dorsi", name: "Latissimus Dorsi" },
  },
  {
    slug: "quadriceps",
    name: "Quadriceps",
    child: { slug: "quadriceps-femoris", name: "Quadriceps Femoris" },
  },
] as const;

export const EQUIPMENT_ITEMS = [
  { slug: "barbell", name: "Barbell", category: "commercial-gym" },
  { slug: "dumbbell", name: "Dumbbell", category: "commercial-gym" },
  { slug: "bodyweight", name: "Bodyweight", category: "bodyweight" },
] as const;

/**
 * Two patterns the deterministic first-cycle template plans around and one it
 * does not, so the fixture covers both sides of the bucket map.
 *
 * The first two are typed against the map's own keys: renaming a pattern in
 * `TEMPLATE_PATTERN_SLUGS` breaks this file at compile time rather than
 * leaving a fixture describing a catalog nothing could plan from. `squat` is
 * outside the map on purpose — the catalog has forty patterns and the template
 * names nineteen, and the tests should see one of the other twenty-one.
 */
function planned(slug: TemplatePatternSlug): { slug: string; name: string } {
  // `Horizontal Push` from `horizontal-push` — the inverse of the slugify the
  // importer applies, so the seeded name matches the real catalog's.
  const name = slug
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");

  return { slug, name };
}

export const MOVEMENT_PATTERNS = [
  planned("horizontal-push"),
  planned("vertical-pull"),
  { slug: "squat", name: "Squat" },
] as const;

export type CatalogSpec = {
  index: number;
  name: string;
  slug: string;
  /** Normalized form is the only place this string appears — never the name. */
  alias: string;
  modality: (typeof MODALITIES)[number];
  difficulty: (typeof DIFFICULTIES)[number];
  mechanics: (typeof MECHANICS)[number];
  laterality: (typeof LATERALITIES)[number];
  category: (typeof CATEGORIES)[number];
  bodyRegion: (typeof BODY_REGIONS)[number];
  active: boolean;
  groupSlug: string;
  specificSlug: string;
  equipmentSlug: string;
  patternSlug: string;
};

/**
 * Facets use deliberately different strides so they do not all correlate with
 * the row index. If every filter partitioned the catalog the same way, an
 * AND across two facets would be indistinguishable from either one alone.
 */
function buildSpec(index: number): CatalogSpec {
  const group = MUSCLE_GROUPS[
    Math.floor(index / 5) % 3
  ] as (typeof MUSCLE_GROUPS)[number];
  const kit = EQUIPMENT_ITEMS[
    Math.floor(index / 11) % 3
  ] as (typeof EQUIPMENT_ITEMS)[number];
  const pattern = MOVEMENT_PATTERNS[
    Math.floor(index / 13) % 3
  ] as (typeof MOVEMENT_PATTERNS)[number];

  const padded = String(index).padStart(3, "0");

  return {
    index,
    // Starts with the equipment name so a free-text query for "Barbell" has a
    // computable expected result.
    name: `${kit.name} ${pattern.name} ${padded}`,
    slug: `${kit.slug}-${pattern.slug}-${padded}`,
    // Shares no substring with the name, so a query that matches it can only
    // have gone through the alias join.
    alias: `Zenith Variant ${padded}`,
    modality: MODALITIES[index % 3] as (typeof MODALITIES)[number],
    difficulty: DIFFICULTIES[index % 4] as (typeof DIFFICULTIES)[number],
    mechanics: MECHANICS[index % 2] as (typeof MECHANICS)[number],
    laterality: LATERALITIES[index % 5] as (typeof LATERALITIES)[number],
    category: CATEGORIES[Math.floor(index / 7) % 3] as (typeof CATEGORIES)[number],
    bodyRegion: BODY_REGIONS[
      Math.floor(index / 3) % 4
    ] as (typeof BODY_REGIONS)[number],
    active: index < FIRST_INACTIVE_INDEX,
    groupSlug: group.slug,
    specificSlug: group.child.slug,
    equipmentSlug: kit.slug,
    patternSlug: pattern.slug,
  };
}

export const CATALOG: CatalogSpec[] = Array.from(
  { length: CATALOG_SIZE },
  (_unused, index) => buildSpec(index),
);

/** Expected row count for a predicate, computed independently of SQL. */
export function expectedCount(predicate: (spec: CatalogSpec) => boolean): number {
  return CATALOG.filter(predicate).length;
}

/** Active-only, which is what the endpoint filters to by default. */
export function expectedActiveCount(
  predicate: (spec: CatalogSpec) => boolean = () => true,
): number {
  return CATALOG.filter((spec) => spec.active && predicate(spec)).length;
}

export const SOURCE_NAME = "Fixture Catalog";

export type SeededCatalog = {
  sourceId: string;
  /** Exercise id by spec index. */
  idByIndex: string[];
  idBySlug: Map<string, string>;
  /** Canonical metadata parallel to idByIndex for cross-domain fixtures. */
  specByIndex: readonly CatalogSpec[];
};

/**
 * Deletes every knowledge-base table this fixture touches.
 *
 * Explicit order rather than relying on cascade, so a future FK change shows
 * up as a failing delete instead of silent leftovers — same reasoning as the
 * import suite.
 *
 * The workout tables go first, and not as a convenience: `planned_exercises`
 * and `exercise_logs` both reference `exercises`, so a catalog left standing
 * inside somebody's plan cannot be deleted at all. Without this, a suite that
 * only ever touches the catalog — `exercise-list`, `exercise-create`,
 * `taxonomy-slug-check` and three others — fails its own setup whenever the
 * database still holds a plan, which makes it dependent on which file the
 * runner happened to put before it. That is an order dependence rather than a
 * flake: it reproduces exactly when the catalog suite goes first.
 */
export async function resetCatalog(): Promise<void> {
  await resetWorkouts();
  await db.delete(exerciseEmbeddings);
  await db.delete(exerciseVariants);
  await db.delete(exerciseMedia);
  await db.delete(exerciseAliases);
  await db.delete(exercisePlanes);
  await db.delete(exerciseMovementPatterns);
  await db.delete(exerciseEquipment);
  await db.delete(exerciseMuscles);
  await db.delete(exercises);
  await db.delete(muscles);
  await db.delete(equipment);
  await db.delete(movementPatterns);
  await db.delete(exerciseSources);
}

export async function seedCatalog(): Promise<SeededCatalog> {
  const sourceId = uuidv7();

  await db.insert(exerciseSources).values({
    id: sourceId,
    name: SOURCE_NAME,
    kind: "dataset",
    version: "1.0",
    license: "Fixture licence",
    attribution: "Fixture attribution",
    url: "https://example.test/fixture",
  });

  const muscleIdBySlug = new Map<string, string>();

  for (const group of MUSCLE_GROUPS) {
    const groupId = uuidv7();
    muscleIdBySlug.set(group.slug, groupId);
    await db.insert(muscles).values({
      id: groupId,
      name: group.name,
      slug: group.slug,
      region: group.name,
      parentId: null,
    });

    const childId = uuidv7();
    muscleIdBySlug.set(group.child.slug, childId);
    await db.insert(muscles).values({
      id: childId,
      name: group.child.name,
      slug: group.child.slug,
      region: group.name,
      parentId: groupId,
    });
  }

  const equipmentIdBySlug = new Map<string, string>();

  for (const item of EQUIPMENT_ITEMS) {
    const id = uuidv7();
    equipmentIdBySlug.set(item.slug, id);
    await db
      .insert(equipment)
      .values({ id, name: item.name, slug: item.slug, category: item.category });
  }

  const patternIdBySlug = new Map<string, string>();

  for (const pattern of MOVEMENT_PATTERNS) {
    const id = uuidv7();
    patternIdBySlug.set(pattern.slug, id);
    await db
      .insert(movementPatterns)
      .values({ id, name: pattern.name, slug: pattern.slug });
  }

  const idByIndex: string[] = [];
  const idBySlug = new Map<string, string>();

  for (const spec of CATALOG) {
    const id = uuidv7();
    idByIndex.push(id);
    idBySlug.set(spec.slug, id);

    await db.insert(exercises).values({
      id,
      name: spec.name,
      slug: spec.slug,
      modality: spec.modality,
      difficulty: spec.difficulty,
      mechanics: spec.mechanics,
      laterality: spec.laterality,
      category: spec.category,
      bodyRegion: spec.bodyRegion,
      active: spec.active,
      sourceId,
      externalSourceId: spec.slug,
      sourceVersion: "1.0",
      license: "Fixture licence",
      attribution: "Fixture attribution",
    });

    await db.insert(exerciseMuscles).values([
      {
        exerciseId: id,
        muscleId: muscleIdBySlug.get(spec.groupSlug) as string,
        role: "target",
      },
      {
        exerciseId: id,
        muscleId: muscleIdBySlug.get(spec.specificSlug) as string,
        role: "primary",
      },
    ]);

    await db.insert(exerciseEquipment).values({
      exerciseId: id,
      equipmentId: equipmentIdBySlug.get(spec.equipmentSlug) as string,
      role: "primary",
      quantity: 1,
    });

    await db.insert(exerciseMovementPatterns).values({
      exerciseId: id,
      movementPatternId: patternIdBySlug.get(spec.patternSlug) as string,
      rank: 1,
    });

    await db.insert(exerciseAliases).values({
      id: uuidv7(),
      exerciseId: id,
      alias: spec.alias,
      // Same normalization the importer applies (slug form).
      normalizedAlias: spec.alias.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      source: SOURCE_NAME,
    });
  }

  return { sourceId, idByIndex, idBySlug, specByIndex: CATALOG };
}

/**
 * A deterministic, mutually orthogonal unit vector per exercise index.
 *
 * Orthogonality is what makes the ranking assertions exact: an exercise's own
 * vector scores 1 against itself and 0 against every other, so "the nearest
 * neighbour of row N is row N" is a real claim rather than a coincidence of
 * whatever random numbers were generated.
 */
export function fixtureVector(index: number): number[] {
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  vector[index % EMBEDDING_DIMENSIONS] = 1;
  return vector;
}

export function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(",")}]`;
}

/** Inserts one embedding row per given index, under the given model name. */
export async function seedEmbeddings(
  seeded: SeededCatalog,
  indexes: number[],
  model: string,
): Promise<void> {
  for (const index of indexes) {
    await db.insert(exerciseEmbeddings).values({
      id: uuidv7(),
      exerciseId: seeded.idByIndex[index] as string,
      embeddingModel: model,
      embeddingDimensions: EMBEDDING_DIMENSIONS,
      embedding: fixtureVector(index),
      contentHash: `hash-${model}-${String(index)}`,
    });
  }
}
