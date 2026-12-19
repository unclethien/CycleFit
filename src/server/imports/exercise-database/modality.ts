import { isHoldExercise } from "./hold-exercises.ts";
import { cleanValue, SENTINEL_NO_SECONDARY_EQUIPMENT } from "./normalize.ts";
import type { ParsedRow } from "./parser.ts";

/**
 * Modality derivation (docs/EXERCISE_IMPORT.md "Modality derivation").
 *
 * The workbook has no modality column, and it contains only strength and
 * bodyweight equipment — no cardio machines, no duration column. So `timed`,
 * `distance`, and `cardio` are NOT derivable here and are never assigned;
 * inventing a heuristic for them would be guessing without a supporting column.
 * Those modalities arrive with user-created exercises instead.
 */

export type Modality =
  "strength" | "bodyweight" | "timed" | "distance" | "cardio" | "isometric";

export const BODYWEIGHT_EQUIPMENT = "Bodyweight";
export const ISOMETRIC_MOVEMENT_PATTERN = "Isometric Hold";

/**
 * Rules in order:
 *   0. Name on the hold list (`HOLD_EXERCISE_NAMES`)       → isometric
 *   1. Primary equipment "Bodyweight" AND secondary "None" → bodyweight
 *   2. Any movement pattern "Isometric Hold"               → isometric
 *   3. Otherwise                                           → strength
 *
 * Rule 0 exists because the pattern tag does not say which exercises are held.
 * Rule 1 wins over it, so a bodyweight plank was filed as reps; secondary
 * equipment such as a bench or rings sends an apparatus plank to strength; and
 * the tag also marks moving exercises, such as the planche push-ups. A
 * reviewed list of true holds is the one signal that is right for all of them.
 * The importer writes only catalog rows, and none of the listed names is
 * band- or machine-assisted, so the rule needs no other condition.
 *
 * Equipment and the tag are otherwise reliable and high-count in v2.9, so there
 * is no low-confidence tier here: a row is flagged for review only when some
 * other field was already dirty.
 */
export function deriveModality(row: ParsedRow): Modality {
  if (isHoldExercise(row.values.name)) return "isometric";

  const primaryEquipment = cleanValue(row.values.primaryEquipment);
  const secondaryEquipment = cleanValue(row.values.secondaryEquipment);

  const isBodyweight =
    primaryEquipment?.toLowerCase() === BODYWEIGHT_EQUIPMENT.toLowerCase() &&
    (secondaryEquipment === null ||
      secondaryEquipment.toLowerCase() ===
        SENTINEL_NO_SECONDARY_EQUIPMENT.toLowerCase());

  if (isBodyweight) return "bodyweight";

  const patterns = [
    row.values.movementPattern1,
    row.values.movementPattern2,
    row.values.movementPattern3,
  ];

  const isIsometric = patterns.some(
    (pattern) =>
      cleanValue(pattern)?.toLowerCase() === ISOMETRIC_MOVEMENT_PATTERN.toLowerCase(),
  );

  if (isIsometric) return "isometric";

  return "strength";
}

/**
 * Whether a catalog row is a band- or machine-assisted move, where a set records
 * the help rather than a load (`exercises.assisted`).
 *
 * Read from the name, the one place the workbook says it: "Superband Assisted
 * Bar Chin Up" and the like. "Hand", "Wall" and "Plate Assisted" moves are
 * deliberately not matched: their help cannot be measured, so they stay plain
 * bodyweight. Assistance only applies where the body is the load, so any other
 * modality is never flagged. The same pattern backfilled the column in
 * migration 0034.
 */
const ASSISTED_NAME = /\b(superband|band|machine) assisted\b/i;

export function deriveAssisted(name: string, modality: Modality): boolean {
  return (
    (modality === "strength" || modality === "bodyweight") && ASSISTED_NAME.test(name)
  );
}
