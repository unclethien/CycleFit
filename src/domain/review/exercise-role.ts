import { bucketFor, type TemplateBucket } from "@/domain/planning/pattern-slugs";
import type { ExerciseRole } from "@/lib/reviews/contract";
import { setVariantFor, variantHasField } from "@/lib/workouts/modality";

/**
 * Whether a planned exercise is the plan's spine or its variety
 * (PRODUCT_SPEC §16).
 *
 * The question this answers is narrow: may the review offer to swap this
 * exercise out for the sake of novelty. A squat, a hinge, a press and a pull
 * are what a fortnight is built around — rotating them is a different plan, not
 * a fresher one — so they are never candidates for a refresh and everything
 * else is.
 *
 * Decided from the rank-1 movement pattern's template role rather than from a
 * list of slugs kept here: `TEMPLATE_PATTERN_SLUGS` is already the one place
 * that maps the catalog's vocabulary onto the roles the app plans around, and a
 * second list would drift from it the first time the catalog renamed a pattern.
 * A pattern the template does not plan around (`other`) is an accessory, which
 * is the honest reading — the template never built a day around it.
 *
 * The load half matters as much as the pattern. A bodyweight push-up patterned
 * as a horizontal push is not somebody's bench press: there is no bar to build
 * a cycle on, and refusing to rotate it would leave a `fresh` lifter with the
 * same list of bodyweight accessories forever.
 *
 * Pure, and unit tested against both the integration fixture's catalog and the
 * browser seed's, so a role is never inferred from a name.
 */

/** The template roles a cycle is built around; the rest are accessory work. */
const COMPOUND_BUCKETS: readonly TemplateBucket[] = ["push", "pull", "hinge", "knee"];

export type ExerciseRoleInput = {
  /** The rank-1 `movement_patterns.slug`, or null when the row has none. */
  patternSlug: string | null;
  /** `exercises.modality`, which decides whether a load is even meaningful. */
  modality: string;
};

export function exerciseRoleOf(input: ExerciseRoleInput): ExerciseRole {
  if (input.patternSlug === null) return "accessory";
  if (!COMPOUND_BUCKETS.includes(bucketFor(input.patternSlug))) return "accessory";

  return carriesLoad(input.modality) ? "compound" : "accessory";
}

/** Whether a set of this exercise can state an external load at all. */
function carriesLoad(modality: string): boolean {
  return variantHasField(setVariantFor({ modality }), "load");
}
