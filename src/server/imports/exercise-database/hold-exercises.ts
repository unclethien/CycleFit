import { cleanValue } from "./normalize.ts";

/**
 * The catalog exercises that are held for time rather than repeated
 * (docs/EXERCISE_IMPORT.md "Modality derivation").
 *
 * The workbook's "Isometric Hold" movement pattern cannot say this on its own.
 * It misses most planks, because bodyweight equipment wins first, and the
 * Copenhagen and apparatus planks fall to strength through their secondary
 * equipment. It also tags moving exercises, such as the planche push-ups and
 * Hollow Body Rock. This reviewed list is therefore checked before any other
 * rule, and a listed name is isometric whatever its equipment or patterns.
 *
 * Moving exercises stay reps even when they are tagged or named like holds.
 * The loaded planks (kettlebell and dumbbell Copenhagen planks, the dumbbell
 * side plank) are holds, and their bell is logged as added weight.
 *
 * Migration 0037 moved the catalog rows already imported under these names.
 * Adding a name later needs a new data migration for the rows already in a
 * database; the import alone only reaches rows it creates or updates.
 */
export const HOLD_EXERCISE_NAMES: readonly string[] = Object.freeze([
  // Catalogued as bodyweight before migration 0037.
  "Bodyweight Forearm Plank",
  "Bodyweight Kneeling Forearm Plank",
  "Bodyweight Side Plank",
  "Bodyweight Kneeling Side Plank",
  "Bodyweight Reverse Plank",
  "Bodyweight Hollow Body Hold",
  "Bodyweight Wall Sit",
  "Bodyweight Alternating Single Leg Wall Sit",
  "Bodyweight Isometric Split Squat Hold",
  "Bodyweight L Sit",
  "Bodyweight Tuck L Sit",
  "Bodyweight Straddle L Sit",
  "Bodyweight Single Arm L Sit",
  "Bodyweight Manna",
  "Bodyweight Wall Facing Handstand",
  "Bodyweight Freestanding Handstand",
  "Bodyweight Tuck Planche",
  "Bodyweight Straddle Planche",
  "Bodyweight Full Planche",
  "Bodyweight Pseudo Planche Lean",
  // Catalogued as strength before migration 0037, through their equipment.
  "Bodyweight Copenhagen Plank",
  "Bodyweight Bent Knee Copenhagen Plank",
  "Stability Ball Copenhagen Plank",
  "Suspension Copenhagen Plank",
  "Single Arm Kettlebell Copenhagen Plank",
  "Single Arm Kettlebell Bent Knee Copenhagen Plank",
  "Single Arm Kettlebell Bottoms Up Copenhagen Plank",
  "Single Arm Kettlebell Bottoms Up Bent Knee Copenhagen Plank",
  "Single Arm Dumbbell Copenhagen Plank",
  "Single Arm Dumbbell Bent Knee Copenhagen Plank",
  "Single Arm Dumbbell Side Plank",
  "Parallette Plank",
  "Single Arm Parallette Plank",
  "Parallette Side Plank",
  "Ring Plank",
  "Single Arm Ring Plank",
  "Ring Side Plank",
  "Stability Ball Forearm Plank",
  "Stability Ball Single Arm Forearm Plank",
  "Stability Ball Feet Elevated Single Arm Forearm Plank",
  "Stability Ball Feet Elevated Plank",
  "Stability Ball Side Plank",
  "Single Arm Suspension Plank",
  "Suspension Feet Elevated Plank",
  "Suspension Feet Elevated Forearm Plank",
  "Suspension Feet Elevated Side Plank",
]);

const HOLD_NAMES = new Set(HOLD_EXERCISE_NAMES);

/**
 * Whether a workbook name is on the hold list: an exact, case-sensitive match
 * after the importer's own trimming (`cleanValue`).
 */
export function isHoldExercise(name: string | null): boolean {
  const cleaned = cleanValue(name);
  return cleaned !== null && HOLD_NAMES.has(cleaned);
}
