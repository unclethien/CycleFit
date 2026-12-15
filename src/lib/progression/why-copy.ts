import { FEEL_DROP_WHY, FEEL_HOLD_WHY } from "@/domain/progression/effort";
import { PAIN_HOLD_WHY } from "@/domain/progression/from-cyclefit";
import {
  LEGACY_WHY_TEMPLATES,
  currentWhyTemplate,
} from "@/domain/progression/legacy-why";
import {
  NON_EVALUABLE_WHY,
  type PrescriptionKind,
} from "@/domain/progression/next-prescription";
import {
  SOURCE_NAMED_SESSIONS,
  type RowHistorySource,
} from "@/domain/progression/starting-load";
import { formatTarget, type TargetForm } from "@/lib/workouts/target-copy";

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
  return currentSource(fillTemplate(currentWhyTemplate(template), args));
}

/**
 * The starting weight's source as it read before it said workouts. It is an
 * argument, not a template, so it is reworded where it closes the sentence.
 */
const LEGACY_ANY_DAY_SOURCE = /(^|\s)From your recent (.+) sessions\.$/u;

function currentSource(text: string): string {
  return text.replace(LEGACY_ANY_DAY_SOURCE, "$1From your recent $2 workouts.");
}

const escapeRegExp = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * An old template as a pattern for the sentence it filled: each slot is a
 * group named for it (a slot named twice must repeat its value), and anything
 * after the closing full stop is the starting weight's source.
 */
function legacyPattern(template: string): RegExp {
  const named = new Set<string>();
  const body = template
    .split(/(\{\d+\})/)
    .map((part) => {
      const slot = /^\{(\d+)\}$/.exec(part);
      if (slot === null) return escapeRegExp(part);
      const name = `s${slot[1] ?? ""}`;
      if (named.has(name)) return `\\k<${name}>`;
      named.add(name);
      return `(?<${name}>.+?)`;
    })
    .join("");
  return new RegExp(`^${body}(?<rest> .+)?$`, "u");
}

const LEGACY_REASONS = [...LEGACY_WHY_TEMPLATES].map(([legacy, current]) => ({
  pattern: legacyPattern(legacy),
  current,
}));

/**
 * A reason frozen into a workout as a finished sentence, in today's words. A
 * workout started before a reason was reworded carries the old sentence, not
 * its template, so the sentence is matched against each old wording and the
 * values it held are put into the new one. Anything else comes back as it is.
 */
export function currentReason(text: string | null | undefined): string | null {
  if (text === null || text === undefined) return null;
  for (const { pattern, current } of LEGACY_REASONS) {
    const groups = pattern.exec(text)?.groups;
    if (groups === undefined) continue;
    const filled = current.replace(
      /\{(\d+)\}/g,
      (slot, index: string) => groups[`s${index}`] ?? slot,
    );
    return currentSource(`${filled}${groups.rest ?? ""}`);
  }
  return currentSource(text);
}

/**
 * Whether `captured` is the sentence a workout froze for this reason when it
 * started: the current wording, or any wording the reason had then, which is
 * what an older workout carries.
 */
export function isCapturedReason(
  captured: string | null | undefined,
  why: Why | null | undefined,
): boolean {
  if (captured === null || captured === undefined || !why) return false;
  const [template, ...args] = why;
  const shown = renderWhy(why);
  return (
    captured === shown ||
    captured === fillTemplate(template, args) ||
    currentReason(captured) === shown
  );
}

/**
 * Where a seeded starting weight came from, in the words the plan review and the
 * logger share: "From your last 3 Pull days" when same-named days supplied it,
 * "From your recent Row workouts" when only another day's workouts of the
 * exercise did. The count is capped at what the line promises to name.
 */
export function startingLoadCopy(
  source: { kind: RowHistorySource; sessions: number },
  names: { dayName: string; exerciseName: string },
): string {
  if (source.kind === "any_day")
    return `From your recent ${names.exerciseName} workouts`;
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
 * The target in one line — "4 × 8 · 65 kg", "4 × 12", "3 × 50 s" — for the sheet
 * that explains the why. Null when the prescription names no number (a first
 * session, or a hold whose numbers come from what was lifted last time), so
 * the sheet does not print an empty target.
 */
export function describeTarget(
  prescription: PrescriptionCopyInput,
  form: TargetForm = "compact",
): string | null {
  const { weight, reps, sets, seconds, unit } = prescription;
  return formatTarget(
    {
      sets,
      reps: seconds === null ? reps : null,
      seconds,
      load: weight,
    },
    unit,
    form,
  );
}
