/**
 * Equipment buckets and the presets built from them.
 *
 * Browser-safe: onboarding and settings render the picker on the client, so
 * nothing here may import Drizzle. The bucket values are the literals
 * `drizzle/0010_categorise-equipment.sql` writes into `equipment.category`;
 * `tests/unit/equipment-presets.test.ts` pins the two together the same way the
 * onboarding enums are pinned against their Postgres types.
 *
 * Bodyweight is its own one-row bucket rather than a special-cased slug: the
 * user's rule is "bodyweight belongs to both presets", one column holds one
 * value, and a preset is simply a union of buckets — so both the commercial and
 * the home preset list it and no code path has to know the slug.
 */

export const EQUIPMENT_CATEGORIES = [
  "commercial-gym",
  "home-basic",
  "specialty",
  "bodyweight",
] as const;

export type EquipmentCategory = (typeof EQUIPMENT_CATEGORIES)[number];

/**
 * What the picker groups by: a curated category, or `null` for rows that have
 * none. Rows imported after the last curation pass arrive with a NULL category
 * (docs/EXERCISE_IMPORT.md, column J) and must stay reachable, not hidden.
 */
export type EquipmentBucket = EquipmentCategory | null;

export const EQUIPMENT_CATEGORY_LABELS: Record<EquipmentCategory, string> = {
  "commercial-gym": "Commercial gym",
  "home-basic": "Home basics",
  specialty: "Specialty",
  bodyweight: "Bodyweight",
};

/** Heading for the bucket of rows nobody has categorised yet. */
export const UNCATEGORISED_LABEL = "Other";

export function bucketLabel(bucket: EquipmentBucket): string {
  return bucket === null ? UNCATEGORISED_LABEL : EQUIPMENT_CATEGORY_LABELS[bucket];
}

export type EquipmentPreset = {
  id: "commercial" | "home" | "everything";
  /**
   * Button copy. Pressing a preset REPLACES the current selection, so the
   * wording carries that warning instead of a confirm dialog.
   */
  action: string;
  buckets: readonly EquipmentBucket[];
};

export const EQUIPMENT_PRESETS = [
  {
    id: "commercial",
    action: "Start from commercial gym",
    buckets: ["commercial-gym", "bodyweight"],
  },
  {
    id: "home",
    action: "Start from home / minimal",
    buckets: ["home-basic", "bodyweight"],
  },
  {
    id: "everything",
    action: "Start from everything",
    buckets: [...EQUIPMENT_CATEGORIES, null],
  },
] as const satisfies readonly EquipmentPreset[];

/** The shape both the taxonomy read and the onboarding GET hand the picker. */
export type EquipmentCatalogItem = {
  slug: string;
  name: string;
  category: string | null;
};

/**
 * Maps a stored category onto a bucket.
 *
 * The column is free text, so a value outside the curated list (a typo in a
 * future migration, a hand edit) would otherwise vanish from every preset and
 * every heading. Treating it as uncategorised keeps the row visible under
 * "Other", which is also the signal that the curation drifted.
 */
export function toBucket(category: string | null): EquipmentBucket {
  return (EQUIPMENT_CATEGORIES as readonly string[]).includes(category ?? "")
    ? (category as EquipmentCategory)
    : null;
}

/**
 * Groups the catalog by bucket, in curated order with "Other" last, and leaves
 * out any bucket with no rows — a heading with nothing under it would read as a
 * broken screen, and after the curation migration "Other" is normally empty.
 */
export function groupByBucket(
  catalog: readonly EquipmentCatalogItem[],
): Map<EquipmentBucket, EquipmentCatalogItem[]> {
  const groups = new Map<EquipmentBucket, EquipmentCatalogItem[]>();

  for (const bucket of [...EQUIPMENT_CATEGORIES, null]) {
    const items = catalog.filter((item) => toBucket(item.category) === bucket);
    if (items.length > 0) groups.set(bucket, items);
  }

  return groups;
}

/** Every slug in the preset's buckets, sorted so the payload is stable. */
export function selectPreset(
  preset: EquipmentPreset,
  catalog: readonly EquipmentCatalogItem[],
): string[] {
  const wanted = new Set<EquipmentBucket>(preset.buckets);

  return catalog
    .filter((item) => wanted.has(toBucket(item.category)))
    .map((item) => item.slug)
    .sort();
}

/**
 * The buckets that hold at least one of the given slugs — what the picker
 * reveals on first render when it opens on saved answers, so every chip the
 * user previously ticked is visible for unticking.
 */
export function bucketsOf(
  catalog: readonly EquipmentCatalogItem[],
  slugs: readonly string[],
): Set<EquipmentBucket> {
  const chosen = new Set(slugs);

  return new Set(
    catalog
      .filter((item) => chosen.has(item.slug))
      .map((item) => toBucket(item.category)),
  );
}
