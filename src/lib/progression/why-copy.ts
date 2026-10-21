import { FEEL_DROP_WHY, FEEL_HOLD_WHY } from "@/domain/progression/effort";
import { PAIN_HOLD_WHY } from "@/domain/progression/from-cyclefit";
import { currentWhyTemplate } from "@/domain/progression/legacy-why";
import {
  NON_EVALUABLE_WHY,
  type PrescriptionKind,
} from "@/domain/progression/next-prescription";
import {
  SOURCE_NAMED_SESSIONS,
  type RowHistorySource,
} from "@/domain/progression/starting-load";
import { formatLoad } from "@/lib/workouts/load-units";

/**
 * The words for a prescription. The engine hands back a template and its
 * arguments — `["Stalled {0} sessions. Deload to {1} {2}.", 3, 55, "kg"]` —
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

function fillTemplate(template: string, args: readonly (string | number)[]): string {
  return template.replace(/\{(\d+)\}/g, (slot, index: string) => {
    const value = args[Number(index)];
    return value === undefined ? slot : String(value);
  });
}

/**
 * Fills a template's `{n}` slots from its arguments. A slot with no argument
 * is left as written rather than blanked, so a mismatch shows up on screen
 * where it gets fixed instead of reading as a fluent sentence with a hole in
 * it.
 *
 * A template written before its wording changed is read as the current one
 * (`legacy-why.ts`), so an old workout and a stored review say what a new one
 * does.
 */
export function renderWhy(why: Why | null | undefined): string | null {
  if (!why) return null;
  const [template, ...args] = why;
  return fillTemplate(currentWhyTemplate(template), args);
}

/**
 * Whether `captured` is the sentence a workout froze for this reason when it
 * started: the current wording, or the wording the template had then, which is
 * what an older workout carries.
 */
export function isCapturedReason(
  captured: string | null | undefined,
  why: Why | null | undefined,
): boolean {
  if (captured === null || captured === undefined || !why) return false;
  const [template, ...args] = why;
  return captured === renderWhy(why) || captured === fillTemplate(template, args);
}

/**
 * Where a seeded starting weight came from, in the words the plan review and the
 * logger share: "From your last 3 Pull days" when same-named days supplied it,
 * "From your recent Row sessions" when only another day's sessions of the
 * exercise did. The count is capped at what the line promises to name.
 */
export function startingLoadCopy(
  source: { kind: RowHistorySource; sessions: number },
  names: { dayName: string; exerciseName: string },
): string {
  if (source.kind === "any_day")
    return `From your recent ${names.exerciseName} sessions`;
  const count = Math.max(1, Math.min(source.sessions, SOURCE_NAMED_SESSIONS));
  return count === 1
    ? `From your last ${names.dayName} day`
    : `From your last ${String(count)} ${names.dayName} days`;
}

/** Reasons other code recognises by their exact text, so they are never reworded. */
const FIXED_WHY: ReadonlySet<string> = new Set([
  FEEL_DROP_WHY,
  FEEL_HOLD_WHY,
  PAIN_HOLD_WHY,
  NON_EVALUABLE_WHY,
]);

/**
 * A prescription's reason with the starting-weight source added as a closing
 * sentence, carried as one more argument of the template.
 *
 * A reason other code recognises by its exact text (a pain hold, a felt-hard
 * hold, a step down the lifter asked for) is returned unchanged: rewording it
 * would change what it means to them, and the source says nothing about why
 * those hold.
 */
export function withStartingLoadSource(
  why: Why | null,
  copy: string,
): [string, ...(string | number)[]] | null {
  if (!why) return [`${copy}.`];
  const [template, ...args] = why;
  if (FIXED_WHY.has(template)) return [template, ...args];
  return [`${template} {${String(args.length)}}.`, ...args, copy];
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

/** The chip for a drop the lifter asked for by rating Hard, not a stall's deload. */
const FEEL_DROP_CHIP = "↓ Down a step";

/**
 * Whether a prescription is the step down two Hard workouts earned. It is still
 * `kind: "deload"` to the engine, so the words are told apart by the reason.
 */
export function isFeelDrop(
  prescription: Pick<PrescriptionCopyInput, "kind" | "why">,
): boolean {
  const template = prescription.why?.[0];
  return (
    prescription.kind === "deload" &&
    template !== undefined &&
    currentWhyTemplate(template) === FEEL_DROP_WHY
  );
}

/**
 * The chip for one prescription: `KIND_CHIP`, except that a step down the lifter
 * asked for is not called a deload.
 */
export function chipOf(
  prescription: Pick<PrescriptionCopyInput, "kind" | "why">,
): string | null {
  return isFeelDrop(prescription) ? FEEL_DROP_CHIP : KIND_CHIP[prescription.kind];
}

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
