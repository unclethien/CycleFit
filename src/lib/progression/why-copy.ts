import type { PrescriptionKind } from "@/domain/progression/next-prescription";
import { formatLoad } from "@/lib/workouts/load-units";

/**
 * The words for a prescription. The engine hands back a template and its
 * arguments — `["Stalled {0} sessions — deload to {1} {2}.", 3, 55, "kg"]` —
 * rather than a sentence, so the copy can change without the engine, the
 * snapshot or its tests knowing. This is the one place the sentence is made.
 */

/** What the snapshot carries; the engine's own `why` is the same shape. */
export type Why = readonly [string, ...(string | number)[]];

/** A prescription as the logger reads it from the snapshot. */
export type PrescriptionCopyInput = {
  kind: PrescriptionKind;
  unit: "kg" | "lb";
  weight: number | null;
  reps: number | null;
  sets: number | null;
  seconds: number | null;
  why: Why | null;
};

/**
 * Fills a template's `{n}` slots from its arguments. A slot with no argument
 * is left as written rather than blanked, so a mismatch shows up on screen
 * where it gets fixed instead of reading as a fluent sentence with a hole in
 * it.
 */
export function renderWhy(why: Why | null | undefined): string | null {
  if (!why) return null;
  const [template, ...args] = why;
  return template.replace(/\{(\d+)\}/g, (slot, index: string) => {
    const value = args[Number(index)];
    return value === undefined ? slot : String(value);
  });
}

/**
 * The chip beside the exercise name. openGym's glyphs: up, hold and deload get
 * an arrow or an equals sign, a first session is named, and switched-off
 * progression gets no chip at all — the card already reads as plain logging.
 */
export const KIND_CHIP: Record<PrescriptionKind, string | null> = {
  first: "First",
  up: "↑ Up",
  hold: "= Hold",
  deload: "↓ Deload",
  off: null,
};

/**
 * The target in one line — "65 kg × 8", "4 × 12", "50 s holds" — for the sheet
 * that explains the why. Null when the prescription names no number (a first
 * session, or a hold whose numbers come from what was lifted last time), so
 * the sheet does not print an empty target.
 */
export function describeTarget(prescription: PrescriptionCopyInput): string | null {
  const { weight, reps, sets, seconds, unit } = prescription;
  const loaded = weight !== null && weight > 0;
  const target =
    seconds !== null
      ? `${seconds} s`
      : loaded && reps !== null
        ? `${formatLoad(weight)} ${unit} × ${reps}`
        : loaded
          ? `${formatLoad(weight)} ${unit}`
          : reps !== null
            ? `${reps} reps`
            : null;

  if (target === null) return sets === null ? null : `${sets} sets`;
  return sets === null ? target : `${sets} × ${target}`;
}
