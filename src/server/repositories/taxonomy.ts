import "server-only";
import { and, asc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";

import { db } from "@/server/db/client";
import { equipment, exercises, movementPatterns, muscles } from "@/server/db/schema";
import { visibleExercisesFor } from "@/server/repositories/exercises";

/**
 * Controlled taxonomies and scalar facets behind the library's filter bar.
 *
 * These are the *options*, not the results — the filter bar needs to render
 * every muscle/equipment/pattern the catalog actually uses before the user has
 * filtered anything. Small and stable (57 muscles, 39 equipment, 40 patterns
 * after the v2.9 import), so this is one round-trip per screen, not per
 * keystroke.
 */

export type MuscleOption = {
  id: string;
  name: string;
  slug: string;
  region: string | null;
  /**
   * Null for a broad group (Abdominals), set for a specific muscle
   * (Rectus Abdominis → Abdominals). Both levels are selectable: the importer
   * links every exercise to its group AND its specific muscles, so a filter on
   * either slug matches without the repository expanding the tree.
   */
  parentId: string | null;
};

export type TaxonomyOption = { id: string; name: string; slug: string };

/**
 * Equipment also carries its curated bucket (`commercial-gym`, `home-basic`,
 * `specialty`, `bodyweight`), null for a row imported since the last curation
 * pass. Only the onboarding picker groups by it; the library filter bar reads
 * equipment as a plain `TaxonomyOption`, which this narrows to without a cast.
 */
export type EquipmentOption = TaxonomyOption & { category: string | null };

export type ExerciseTaxonomy = {
  muscles: MuscleOption[];
  equipment: TaxonomyOption[];
  movementPatterns: TaxonomyOption[];
  categories: string[];
  bodyRegions: string[];
};

export async function listMuscles(): Promise<MuscleOption[]> {
  return db
    .select({
      id: muscles.id,
      name: muscles.name,
      slug: muscles.slug,
      region: muscles.region,
      parentId: muscles.parentId,
    })
    .from(muscles)
    .orderBy(asc(muscles.name));
}

export async function listEquipment(): Promise<EquipmentOption[]> {
  return db
    .select({
      id: equipment.id,
      name: equipment.name,
      slug: equipment.slug,
      category: equipment.category,
    })
    .from(equipment)
    .orderBy(asc(equipment.name));
}

export async function listMovementPatterns(): Promise<TaxonomyOption[]> {
  return db
    .select({
      id: movementPatterns.id,
      name: movementPatterns.name,
      slug: movementPatterns.slug,
    })
    .from(movementPatterns)
    .orderBy(asc(movementPatterns.name));
}

/**
 * Distinct values of a free-text exercise column.
 *
 * `category` and `body_region` are workbook strings with no controlled table
 * behind them, so the option list has to be derived. Blank-but-not-null is a
 * real value in the imported data (601 rows carry an empty category), and an
 * empty filter chip is worse than no chip — hence the `<> ''` alongside the
 * null check.
 */
async function listScalarFacet(
  column: typeof exercises.category | typeof exercises.bodyRegion,
  viewerId: string,
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ value: column })
    .from(exercises)
    .where(
      and(
        eq(exercises.active, true),
        visibleExercisesFor(viewerId),
        isNotNull(column),
        ne(column, ""),
      ),
    )
    .orderBy(asc(column));

  return rows
    .map((row) => row.value)
    .filter((value): value is string => value !== null);
}

export function listCategories(viewerId: string): Promise<string[]> {
  return listScalarFacet(exercises.category, viewerId);
}

export function listBodyRegions(viewerId: string): Promise<string[]> {
  return listScalarFacet(exercises.bodyRegion, viewerId);
}

/**
 * Everything the filter bar needs, in one call.
 *
 * Issued concurrently: these five queries are independent, and the library
 * screen cannot render its filters until all of them land.
 */
export async function listExerciseTaxonomy(
  viewerId: string,
): Promise<ExerciseTaxonomy> {
  const [muscleOptions, equipmentOptions, patternOptions, categories, bodyRegions] =
    await Promise.all([
      listMuscles(),
      listEquipment(),
      listMovementPatterns(),
      listCategories(viewerId),
      listBodyRegions(viewerId),
    ]);

  return {
    muscles: muscleOptions,
    equipment: equipmentOptions,
    movementPatterns: patternOptions,
    categories,
    bodyRegions,
  };
}

/**
 * Counts how many of the given slugs exist in each taxonomy.
 *
 * The list endpoint uses this to tell "no exercise matches this muscle" from
 * "that muscle slug does not exist" — the first is an empty result, the second
 * is a 400. Without it a typo'd slug silently returns zero rows and looks like
 * an empty catalog.
 */
export async function countKnownSlugs(
  table: "muscles" | "equipment" | "movementPatterns",
  slugs: string[],
): Promise<number> {
  if (slugs.length === 0) return 0;

  const target =
    table === "muscles"
      ? muscles
      : table === "equipment"
        ? equipment
        : movementPatterns;

  // `inArray`, not a hand-written `= any(${slugs})`. Drizzle expands an array
  // interpolated into a raw `sql` template as a parameter LIST, so a single
  // slug rendered `= any(($1))` with `$1` bound to the bare string — which
  // Postgres then tried to read as an array literal and rejected with
  // "malformed array literal" (22P02). Every taxonomy filter on the list
  // endpoint 500'd because of it, and nothing caught it: this function was
  // mocked in the only test that exercised its caller.
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(target)
    .where(inArray(target.slug, slugs));

  return row?.count ?? 0;
}
