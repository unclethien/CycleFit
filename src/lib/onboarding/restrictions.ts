/**
 * Plain-language restriction examples and human-readable movement pattern names.
 *
 * Browser-safe: imported by onboarding and review summaries, so nothing here
 * may touch Drizzle or server-only modules.
 *
 * Every slug in `RESTRICTION_EXAMPLES` and `MOVEMENT_PATTERN_PLAIN_NAMES` is
 * pinned against the movement-pattern slugs the catalog holds so a typo cannot
 * silently select nothing: the workbook's forty, which stay in the catalog
 * after the openGym import, and `knee-flexion`, which the openGym mapping adds
 * for leg curls.
 */

export const CATALOG_MOVEMENT_PATTERN_SLUGS = [
  "ankle-dorsiflexion",
  "ankle-plantar-flexion",
  "anti-extension",
  "anti-flexion",
  "anti-lateral-flexion",
  "anti-rotational",
  "elbow-extension",
  "elbow-flexion",
  "hip-abduction",
  "hip-adduction",
  "hip-dominant",
  "hip-extension",
  "hip-external-rotation",
  "hip-flexion",
  "hip-hinge",
  "hip-internal-rotation",
  "horizontal-adduction",
  "horizontal-pull",
  "horizontal-push",
  "isometric-hold",
  "knee-dominant",
  "knee-flexion",
  "lateral-flexion",
  "lateral-locomotion",
  "loaded-carry",
  "locomotion",
  "other",
  "rotational",
  "scapular-elevation",
  "shoulder-abduction",
  "shoulder-external-rotation",
  "shoulder-flexion",
  "shoulder-internal-rotation",
  "shoulder-scapular-plane-elevation",
  "spinal-extension",
  "spinal-flexion",
  "spinal-rotational",
  "vertical-pull",
  "vertical-push",
  "wrist-extension",
  "wrist-flexion",
] as const;

export type CatalogMovementPatternSlug =
  (typeof CATALOG_MOVEMENT_PATTERN_SLUGS)[number];

export type RestrictionExample = {
  id: string;
  /** Plain words the lifter taps. Stored as the restriction's label too. */
  label: string;
  /** Catalog movement-pattern slugs selected when this example is tapped. */
  patternSlugs: readonly CatalogMovementPatternSlug[];
};

/**
 * Plain examples that map cleanly to real catalog movement patterns.
 *
 * Deliberately excludes restrictions that have no close pattern in the catalog
 * (such as "no jumping" or "no barbell on the back") so tapping an example
 * never over-removes unrelated exercises.
 */
export const RESTRICTION_EXAMPLES: readonly RestrictionExample[] = [
  {
    id: "no-overhead-pressing",
    label: "No overhead pressing",
    patternSlugs: ["vertical-push"],
  },
  {
    id: "no-bench-pressing",
    label: "No bench pressing",
    patternSlugs: ["horizontal-push"],
  },
  {
    id: "no-deep-knee-bending",
    label: "No deep knee bending",
    patternSlugs: ["knee-dominant"],
  },
  {
    id: "no-hanging-from-a-bar",
    label: "No hanging from a bar",
    patternSlugs: ["vertical-pull"],
  },
] as const;

/**
 * Plain-English labels for catalog movement patterns, shown before the
 * biomechanics term whenever the two differ.
 */
export const MOVEMENT_PATTERN_PLAIN_NAMES: Readonly<
  Partial<Record<CatalogMovementPatternSlug, string>>
> = {
  "vertical-push": "Overhead pressing",
  "horizontal-push": "Bench & chest pressing",
  "vertical-pull": "Pull-ups & hanging pulls",
  "horizontal-pull": "Rows & horizontal pulling",
  "knee-dominant": "Deep knee bending (squats & lunges)",
  "knee-flexion": "Leg curls",
  "hip-hinge": "Deadlifts & hip hinges",
  "hip-extension": "Glute bridges & hip thrusts",
  "hip-dominant": "Hip-driven lower body",
  "elbow-flexion": "Bicep curls",
  "elbow-extension": "Tricep extensions",
  "shoulder-abduction": "Lateral raises",
  "shoulder-flexion": "Front raises",
  "shoulder-scapular-plane-elevation": "Scaption raises",
  "scapular-elevation": "Shrugs",
  "horizontal-adduction": "Chest flys",
  "anti-extension": "Planks & ab rollouts",
  "anti-flexion": "Back bracing",
  "anti-lateral-flexion": "Side planks & suitcase holds",
  "anti-rotational": "Anti-rotation core work",
  rotational: "Twisting & woodchops",
  "spinal-flexion": "Crunches & sit-ups",
  "spinal-extension": "Back extensions",
  "spinal-rotational": "Seated & trunk twists",
  "lateral-flexion": "Side bends",
  "isometric-hold": "Static holds",
  "loaded-carry": "Farmer carries & heavy walks",
  locomotion: "Running, sleds & crawling",
  "lateral-locomotion": "Side shuffles & lateral drills",
  "hip-abduction": "Outer hip raises",
  "hip-adduction": "Inner thigh squeezes",
  "hip-flexion": "Leg raises & knee tucks",
  "hip-external-rotation": "Clamshells & hip openers",
  "ankle-plantar-flexion": "Calf raises",
  "ankle-dorsiflexion": "Shin raises",
  "wrist-flexion": "Wrist curls",
  "wrist-extension": "Reverse wrist curls",
};

/**
 * Patterns shown up front in the picker before expanding the full catalog.
 * Covers the primary upper, lower and core movement patterns most lifters avoid.
 */
export const COMMON_RESTRICTION_PATTERN_SLUGS: readonly CatalogMovementPatternSlug[] = [
  "vertical-push",
  "horizontal-push",
  "vertical-pull",
  "horizontal-pull",
  "knee-dominant",
  "hip-hinge",
  "hip-extension",
  "elbow-flexion",
  "elbow-extension",
  "shoulder-abduction",
  "loaded-carry",
  "spinal-flexion",
];

/** Plain label first, biomechanics term second when they differ. */
export function formatPatternOption(pattern: { slug: string; name: string }): {
  primary: string;
  secondary: string | null;
} {
  const plain =
    MOVEMENT_PATTERN_PLAIN_NAMES[pattern.slug as CatalogMovementPatternSlug];
  if (plain === undefined || plain.toLowerCase() === pattern.name.toLowerCase()) {
    return { primary: pattern.name, secondary: null };
  }
  return { primary: plain, secondary: pattern.name };
}

/** Human-readable name for a pattern slug, falling back to catalog name or slug. */
export function plainPatternName(slug: string, catalogName?: string): string {
  const plain = MOVEMENT_PATTERN_PLAIN_NAMES[slug as CatalogMovementPatternSlug];
  if (plain !== undefined) return plain;
  return catalogName ?? slug;
}

/** Default restriction label when a pattern is ticked directly in the picker. */
export function defaultPatternRestrictionLabel(
  slug: string,
  catalogName?: string,
): string {
  const example = RESTRICTION_EXAMPLES.find(
    (entry) => entry.patternSlugs.length === 1 && entry.patternSlugs[0] === slug,
  );
  if (example) return example.label;
  return `No ${plainPatternName(slug, catalogName).toLowerCase()}`;
}
