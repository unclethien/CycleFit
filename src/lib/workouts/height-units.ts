import type { UnitSystem } from "./load-units";

/**
 * A person's height, in the unit they type and the centimetres stored.
 *
 * The companion of `load-units.ts` for the one measurement that is not a load,
 * and it follows the same rule: the crossing from the display unit to the
 * stored one happens once, on the client, and the working value while someone
 * is typing is the display number. Whole centimetres are the stored quantum —
 * half an inch is 1.3 cm, finer than anything that reads a height needs.
 *
 * Browser-bundled: no `server-only`, no Drizzle. The Drizzle schema imports the
 * two bounds from here relatively, so the check constraint and the zod schema
 * cannot drift.
 */

/**
 * Where a real height sits. 260 cm clears the tallest living person, so nobody
 * is refused; 120 cm is below any plausible lifter. Together they catch the
 * typos that matter — a missing digit (17), an extra one (1750), and inches
 * typed into the centimetres field (70).
 */
export const MIN_HEIGHT_CM = 120;
export const MAX_HEIGHT_CM = 260;

const CM_PER_INCH = 2.54;
export const INCHES_PER_FOOT = 12;

/**
 * Whole feet and whole inches as the integer centimetres stored.
 *
 * Rounded to the nearest centimetre, which every whole inch has to itself
 * (an inch is 2.54 cm), so a height entered in imperial survives the round
 * trip back to imperial exactly.
 */
export function toCentimetres(feet: number, inches: number): number {
  return Math.round((feet * INCHES_PER_FOOT + inches) * CM_PER_INCH);
}

/**
 * Stored centimetres as feet and whole inches, 0 <= inches < 12.
 *
 * Lossy in this direction and deliberately so: 177 and 178 cm both read as
 * 5'10", so a metric height re-saved from the imperial fields can move by a
 * centimetre once. Height has no history to corrupt and nothing computes from
 * it, which is what makes one stored column worth that.
 */
export function fromCentimetres(cm: number): { feet: number; inches: number } {
  const total = Math.round(cm / CM_PER_INCH);
  return {
    feet: Math.floor(total / INCHES_PER_FOOT),
    inches: total % INCHES_PER_FOOT,
  };
}

/** Whether a height is one the column will take. */
export function isHeightInRange(cm: number): boolean {
  return Number.isInteger(cm) && cm >= MIN_HEIGHT_CM && cm <= MAX_HEIGHT_CM;
}

/** `5′10″` or `178 cm`. */
export function formatHeight(cm: number, unitSystem: UnitSystem): string {
  if (unitSystem === "metric") return `${String(cm)} cm`;

  const { feet, inches } = fromCentimetres(cm);
  return `${String(feet)}′${String(inches)}″`;
}
