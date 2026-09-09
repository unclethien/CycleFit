import type { WorkoutImporter } from "./contract";
import { strongImporter } from "./strong";

/**
 * Which importer, if any, recognises a file.
 *
 * One entry today. The registry exists anyway because the alternative — the
 * service naming Strong directly — is the thing that makes the second format a
 * rewrite instead of an entry: adding Hevy or FitNotes should be a module and
 * a line here (PRODUCT_SPEC §26).
 *
 * Order matters when two importers could claim the same header, so it is
 * explicit rather than a map's iteration order.
 */
export const WORKOUT_IMPORTERS: readonly WorkoutImporter[] = [strongImporter];

/**
 * The first importer whose header matches, or null.
 *
 * Null is the honest answer for a file this app has never seen, and the service
 * refuses the upload with it rather than half-parsing something whose columns
 * it is guessing at.
 */
export function detectImporter(text: string): WorkoutImporter | null {
  return WORKOUT_IMPORTERS.find((importer) => importer.detect(text)) ?? null;
}
