/**
 * The movement-pattern slugs the deterministic template plans around.
 *
 * `movement_patterns.slug` is minted by the importer as `slugify(name)` over
 * the source dataset, so no file in this repo defines the vocabulary — the
 * catalog does. This constant is the one place that names the subset the
 * template depends on, and the bucket map, the integration fixture and the e2e
 * seed all read it. A fixture can therefore never describe a catalog the
 * template could not plan from.
 *
 * The counts behind this list are being re-derived. The workbook catalog it
 * was checked against on 2026-09-05 had all of the first nineteen slugs, with
 * rank-1 exercise counts from 2 (`hip-dominant`, a near-empty synonym of
 * `hip-hinge`) to 1301 (`knee-dominant`, leg curls among them), out of forty
 * patterns. The openGym catalog that replaces it gives leg curls their own
 * `knee-flexion` pattern, and the per-slug counts are measured again once that
 * catalog is imported. Patterns not named here reach the model through the
 * candidate pool but are never picked by a template slot.
 */

/** Template roles. A day is a list of these, filled from the pool. */
export const TEMPLATE_BUCKETS = [
  "push",
  "pull",
  "hinge",
  "knee",
  "core",
  "carry",
  "arms",
  /**
   * Everything the template does not plan around. Named `other` after the role
   * it plays, which collides with a real pattern slug of the same name — the
   * two are different vocabularies and a pattern slugged `other` lands in this
   * bucket for the obvious reason rather than by coincidence.
   */
  "other",
] as const;

export type TemplateBucket = (typeof TEMPLATE_BUCKETS)[number];

/**
 * Pattern slug → template role, for every slug the template plans around.
 *
 * A slug missing from here is not an error; it falls to `other` and stays
 * available to the model. A slug present here that the catalog does not have
 * IS an error — the template would plan a slot nothing can fill.
 */
export const TEMPLATE_PATTERN_SLUGS = {
  "horizontal-push": "push",
  "vertical-push": "push",
  "horizontal-pull": "pull",
  "vertical-pull": "pull",
  "hip-hinge": "hinge",
  "hip-extension": "hinge",
  "hip-dominant": "hinge",
  /**
   * Leg curls. Hamstring work, so it is hinge work to the template: the leg
   * day's hip-extension accessory may be one. Never `knee`, which would let a
   * curl fill a squat slot.
   */
  "knee-flexion": "hinge",
  "knee-dominant": "knee",
  "anti-extension": "core",
  "anti-rotational": "core",
  "anti-lateral-flexion": "core",
  rotational: "core",
  "spinal-flexion": "core",
  "isometric-hold": "core",
  "loaded-carry": "carry",
  locomotion: "carry",
  "elbow-flexion": "arms",
  "elbow-extension": "arms",
  "shoulder-abduction": "arms",
} as const satisfies Record<string, Exclude<TemplateBucket, "other">>;

/**
 * A slug the template plans around.
 *
 * Fixtures and seeds annotate their pattern lists with this so a rename in the
 * map above becomes a compile error there rather than a fixture describing a
 * catalog the template could not plan from.
 */
export type TemplatePatternSlug = keyof typeof TEMPLATE_PATTERN_SLUGS;

/** The template role a pattern belongs to. */
export function bucketFor(patternSlug: string): TemplateBucket {
  const roles: Readonly<Record<string, TemplateBucket>> = TEMPLATE_PATTERN_SLUGS;
  return roles[patternSlug] ?? "other";
}

/** The role of an exercise's rank-1 pattern slug, or null when it has none. */
export function bucketForSlug(
  patternSlug: string | null | undefined,
): TemplateBucket | null {
  return typeof patternSlug === "string" ? bucketFor(patternSlug) : null;
}

/** One representative slug per role — what a fixture or seed needs to cover. */
export function slugsForBucket(bucket: Exclude<TemplateBucket, "other">): string[] {
  return Object.entries(TEMPLATE_PATTERN_SLUGS)
    .filter(([, role]) => role === bucket)
    .map(([slug]) => slug);
}
