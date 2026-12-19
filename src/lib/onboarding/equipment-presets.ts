/**
 * Equipment buckets and the presets built from them.
 *
 * Browser-safe: onboarding and settings render the picker on the client, so
 * nothing here may import Drizzle. The bucket values are the literals
 * `drizzle/0010_categorise-equipment.sql` writes into `equipment.category`
 * (and `drizzle/0025_cardio-catalog-and-profile-toggle.sql` and
 * `drizzle/0026_low-impact-cardio-catalog.sql` for the cardio machines, and
 * `drizzle/0038_opengym-equipment-and-instructions.sql` for the machines,
 * the Smith machine, the stepmill and the SkiErg);
 * `tests/unit/equipment-presets.test.ts` pins the two together the same way the
 * onboarding enums are pinned against their Postgres types.
 *
 * Two axes live here and they are not the same axis. Buckets group the chips:
 * what a piece of kit IS. Gym types select them: what a ROOM has. A hotel gym
 * is dumbbells, a flat bench and a band, which no single bucket describes, so
 * the two are kept apart rather than one being derived from the other.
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

export type GymTypeId = "commercial" | "home" | "hotel" | "minimal" | "bodyweight";

export type GymType = {
  id: GymTypeId;
  /** Button label: the name of a room, not an instruction. */
  label: string;
  /** One line under the label, so the press is predictable before it lands. */
  hint: string;
  slugs: readonly string[];
};

/**
 * The four rooms people train in, each as the kit it usually holds.
 *
 * Deliberately NOT the category column. Buckets say what a thing IS, which is
 * how the chips are grouped; a gym type says what a ROOM has, and the two do
 * not line up — a hotel gym is dumbbells, a flat bench and a band, three rows
 * from two different buckets. Membership is a taste call rather than a fact
 * about the data, so it lives in code where it can be argued with, and
 * `tests/unit/equipment-presets.test.ts` pins every slug against the migration
 * that writes the catalog so a typo cannot ship a chip that ticks nothing.
 *
 * Bodyweight is in all four: it is one row and it belongs everywhere.
 */
export const GYM_TYPES = [
  {
    id: "commercial",
    label: "Commercial gym",
    hint: "Bars, cables, benches",
    slugs: [
      // The whole commercial bucket, plus the accessories a chain keeps in the
      // stretching corner and the functional kit most of them now have. Not
      // the strongman shelf (tire, sledge, sandbags, clubs) and not the
      // gymnastics kit (rings, parallettes, rope), which stay one tick away
      // under their own headings.
      "ab-wheel",
      "arm-ergometer",
      "barbell",
      "battle-ropes",
      "bench-decline",
      "bench-flat",
      "bench-incline",
      "bodyweight",
      "cable",
      "dumbbell",
      "elliptical",
      "ez-bar",
      "kettlebell",
      "landmine",
      "machine",
      "medicine-ball",
      "miniband",
      "plyo-box",
      "pull-up-bar",
      "resistance-band",
      "rowing-machine",
      "ski-erg",
      "slam-ball",
      "sled",
      "sliders",
      "smith-machine",
      "stability-ball",
      "stationary-bike",
      "stepmill",
      "superband",
      "suspension-trainer",
      "trap-bar",
      "treadmill",
      "wall-ball",
      "weight-plate",
    ],
  },
  {
    id: "home",
    label: "Home gym",
    hint: "Bar, bench, dumbbells",
    slugs: [
      // A dedicated room: a bar and plates, a bench, dumbbells, a bar to hang
      // from, and every home basic. No cable stack, no landmine, no trap bar.
      "ab-wheel",
      "barbell",
      "bench-flat",
      "bench-incline",
      "bodyweight",
      "dumbbell",
      "ez-bar",
      "gymnastic-rings",
      "kettlebell",
      "medicine-ball",
      "miniband",
      "parallette-bars",
      "plyo-box",
      "pull-up-bar",
      "resistance-band",
      "sliders",
      "stability-ball",
      "superband",
      "suspension-trainer",
      "weight-plate",
    ],
  },
  {
    id: "hotel",
    label: "Hotel gym",
    hint: "Dumbbells and a bench",
    slugs: [
      // Deliberately thin: light dumbbells, one flat bench, a mat and a band.
      // The odd pin-loaded machine a hotel has is one tick away, because the
      // catalog's single Machine row would plan every station a chain gym
      // has, and a hotel has one or two.
      "bench-flat",
      "bodyweight",
      "dumbbell",
      "medicine-ball",
      "miniband",
      "resistance-band",
      "stability-ball",
      // Hotels nearly always have one, and it is all a cardio block needs.
      "treadmill",
    ],
  },
  {
    id: "minimal",
    label: "Minimal",
    hint: "Bands and bodyweight",
    slugs: [
      // What fits in a bag.
      "bodyweight",
      "miniband",
      "resistance-band",
      "sliders",
      "superband",
      "suspension-trainer",
    ],
  },
  {
    id: "bodyweight",
    label: "Bodyweight only",
    hint: "No equipment needed",
    slugs: ["bodyweight"],
  },
] as const satisfies readonly GymType[];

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

/**
 * The gym type's kit, as slugs this catalog actually carries, sorted.
 *
 * Filtered through the catalog rather than returned as written: the catalog is
 * what the server sent, and a slug this deployment does not have must not
 * reach the payload the picker hands back.
 */
export function gymTypeSelection(
  type: GymType,
  catalog: readonly EquipmentCatalogItem[],
): string[] {
  const wanted = new Set(type.slugs);

  return catalog
    .filter((item) => wanted.has(item.slug))
    .map((item) => item.slug)
    .sort();
}

/**
 * Whether the selection is still exactly this gym type's kit.
 *
 * The picker draws a gym button as active from this rather than remembering
 * which one was pressed. Untick one chip and the button goes quiet, which is
 * the truth: what is selected is no longer that gym.
 *
 * An empty kit never matches. Set equality alone would call the empty
 * selection equal to a gym type whose every slug is missing from the served
 * catalog, and that button would sit lit on a blank form claiming a gym the
 * user cannot even select.
 */
export function matchesGymType(
  type: GymType,
  catalog: readonly EquipmentCatalogItem[],
  selected: readonly string[],
): boolean {
  const kit = gymTypeSelection(type, catalog);
  const chosen = new Set(selected);

  return (
    kit.length > 0 &&
    kit.length === chosen.size &&
    kit.every((slug) => chosen.has(slug))
  );
}

/** Every slug in the catalog, sorted — what "Select all" selects. */
export function allSlugs(catalog: readonly EquipmentCatalogItem[]): string[] {
  return catalog.map((item) => item.slug).sort();
}

/**
 * Selected against total per bucket, for the counted group headings.
 *
 * Only buckets that hold rows appear, matching `groupByBucket` so the headings
 * and the counts cannot disagree about which groups exist.
 */
export function countByBucket(
  catalog: readonly EquipmentCatalogItem[],
  selected: readonly string[],
): Map<EquipmentBucket, { selected: number; total: number }> {
  const chosen = new Set(selected);
  const counts = new Map<EquipmentBucket, { selected: number; total: number }>();

  for (const [bucket, items] of groupByBucket(catalog)) {
    counts.set(bucket, {
      selected: items.filter((item) => chosen.has(item.slug)).length,
      total: items.length,
    });
  }

  return counts;
}
