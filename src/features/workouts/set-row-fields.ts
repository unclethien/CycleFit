import { nullableNumber } from "@/lib/forms/numbers";
import {
  formatLoad,
  LB_PER_KG,
  toKilograms,
  type EntryUnit,
} from "@/lib/workouts/load-units";
import type { SetVariant } from "@/lib/workouts/modality";
import { setMeasurementShape } from "@/lib/workouts/operations";
import { WIRE_KEYS } from "@/features/workouts/set-operations";
import {
  emptyEntry,
  isMeasured,
  MEASURED_FIELDS,
  type MeasuredField,
  type SetEntry,
} from "@/lib/workouts/set-entry";

/**
 * What a set line is made of, apart from drawing it: each cell's name and
 * heading, how far a stepper press moves it, the text a cell holds as typed, and
 * the duration a stop on the work timer hands back. `SetRow` draws and writes;
 * this is the vocabulary it does so in.
 */

/**
 * Each cell's accessible name. Loads carry the user's unit; distance, speed
 * and incline carry the column's own, since `load-units.ts` converts kilograms
 * and pounds only.
 */
export const FIELD_LABELS: Record<MeasuredField, (unit: EntryUnit) => string> = {
  load: (unit) => `Load (${unit})`,
  addedLoad: (unit) => `Added (${unit})`,
  assistedLoad: (unit) => `Assist (${unit})`,
  reps: () => "Reps",
  duration: () => "Duration (s)",
  distance: () => "Distance (m)",
  speed: () => "Speed (km/h)",
  incline: () => "Incline (%)",
};

/** The short column heading over each cell, narrow enough for three abreast. */
export const FIELD_HEADINGS: Record<MeasuredField, (unit: EntryUnit) => string> = {
  load: (unit) => unit,
  addedLoad: (unit) => `+${unit}`,
  assistedLoad: (unit) => `−${unit}`,
  reps: () => "Reps",
  duration: () => "Sec",
  distance: () => "m",
  speed: () => "km/h",
  incline: () => "%",
};

/**
 * The measurements that get big −/+ buttons: a set's first two (its weight and
 * reps, or whatever stands in for them). Speed and incline are typed.
 */
export function steppedFields(variant: SetVariant): MeasuredField[] {
  return variant.fields
    .filter(
      (field): field is MeasuredField =>
        isMeasured(field) && field !== "speed" && field !== "incline",
    )
    .slice(0, 2);
}

/**
 * How far one press of the stepper moves each measurement: the smallest change
 * worth a press on a phone, not the finest the column stores.
 */
export const STEP_SIZES: Record<MeasuredField, (loadStep: number) => number> = {
  load: (loadStep) => loadStep,
  addedLoad: (loadStep) => loadStep,
  assistedLoad: (loadStep) => loadStep,
  reps: () => 1,
  duration: () => 5,
  distance: () => 10,
  speed: () => 0.5,
  incline: () => 0.5,
};

/**
 * The width class a field's cell takes: `w` for the loads, `r` for the other
 * measurements. The card's column heading uses the same classes, so the two
 * stay aligned.
 */
export function columnFor(field: MeasuredField): "w" | "r" {
  if (field === "load" || field === "addedLoad" || field === "assistedLoad") return "w";
  return "r";
}

export const SIDE_MARKS = { both: "", left: "L", right: "R" } as const;
export const SIDE_WORDS = { both: "", left: " left", right: " right" } as const;

/**
 * The duration a Stop on the work timer produced, for the set it was timing.
 *
 * `stoppedAtMs` belongs to the identity: a hold restarted after a fumbled first
 * attempt is timed twice, and without the instant the second stop would look
 * like the first and the duration cell would not update.
 */
export type StoppedWork = {
  setId: string;
  stoppedAtMs: number;
  durationSeconds: number;
  /** "Stop and complete set": the row records the set with this duration too. */
  complete: boolean;
};

/** The cells' text exactly as typed; numbers are parsed only when a write is built. */
export type Draft = Record<MeasuredField, string>;

export function toDraft(entry: SetEntry): Draft {
  const draft = {} as Draft;
  for (const field of MEASURED_FIELDS) {
    const value = entry[field];
    draft[field] = value === null ? "" : formatLoad(value);
  }
  return draft;
}

/** A plain decimal: digits with at most one point, which may lead or trail ("60.", ".5"). */
const PLAIN_DECIMAL = /^-?(?:\d+(?:\.\d*)?|\.\d+)$/;

/**
 * "1,000" or "2.500": one mark with three digits after it. A thousand to a
 * lifter who groups thousands, and a decimal to one who writes a decimal
 * comma or point, so it is never guessed.
 */
const AMBIGUOUS_MARK = /^(-?)([1-9]\d{0,2})[.,](\d{3})$/;

/**
 * "1,000,000", "1.000,5" or "1,000.5": groups of three that only a thousands
 * mark makes, every group after the same mark, then at most a decimal part
 * after the other one. Read one way only, but still not taken: the cell asks
 * for the number without the mark. Groups that swap marks ("1.000,200.300")
 * are no number at all.
 */
const GROUPED = /^(-?[1-9]\d{0,2}([.,])\d{3}(?:\2\d{3})*)(?:([.,])(\d+))?$/;

/**
 * How a number typed with a thousands mark could be meant, or null when it
 * has none: both readings when it could be either, one when only grouping
 * makes sense of it.
 */
function groupedReadings(text: string): string[] | null {
  const ambiguous = AMBIGUOUS_MARK.exec(text);
  if (ambiguous !== null) {
    const [, sign, whole, part] = ambiguous;
    return [`${sign}${whole}${part}`, String(Number(`${sign}${whole}.${part}`))];
  }
  const grouped = GROUPED.exec(text);
  if (grouped === null) return null;
  const [, groups, mark, decimalMark, decimals] = grouped;
  if (decimalMark === mark) return null;
  const whole = groups!.split(mark!).join("");
  return [decimals === undefined ? whole : `${whole}.${decimals}`];
}

/**
 * A cell's text as a number, or null when it holds none.
 *
 * Plain decimals only. One comma reads as the decimal point, as it does in
 * every other number box of the app (`cleanNumberText`): many locales' decimal
 * keypads offer only a comma, and "60,5" is a weight, not a typo. A number
 * typed with a thousands mark is refused rather than guessed: "1,000" and
 * "1.000" are a thousand to one lifter and one to another, and "1.000,5"
 * mixes both marks. So are the forms `Number` reads that no lifter types
 * ("0x10", "1e2"). Each is null here, and `cellProblem` says why, so a row
 * can ask for the number again rather than store it as nothing. No value the
 * app writes into a cell is drawn with more than two decimals (`formatLoad`),
 * so the app never fills a cell with text it would then refuse.
 *
 * A minus sign is read, so the row can say a negative is not allowed where
 * it is not, rather than that it is not a number (incline may be negative).
 */
export function cellNumber(text: string): number | null {
  const trimmed = text.trim();
  if (groupedReadings(trimmed) !== null) return null;
  const commas = trimmed.split(",").length - 1;
  if (commas > 1 || (commas === 1 && trimmed.includes("."))) return null;
  const point = trimmed.replace(",", ".");
  return PLAIN_DECIMAL.test(point) ? nullableNumber(point) : null;
}

/** The typed text as an entry; an empty or unreadable cell holds no value. */
export function toEntry(draft: Draft): SetEntry {
  const entry = emptyEntry();
  for (const field of MEASURED_FIELDS) {
    entry[field] = cellNumber(draft[field]);
  }
  return entry;
}

/** The cells among `fields` with nothing typed in them. */
export function blankCells(
  draft: Draft,
  fields: readonly MeasuredField[],
): MeasuredField[] {
  return fields.filter((field) => draft[field].trim() === "");
}

/** The cells whose number is stored in kilograms and typed in the lifter's unit. */
const LOAD_FIELDS: ReadonlySet<MeasuredField> = new Set([
  "load",
  "addedLoad",
  "assistedLoad",
]);

/** A load limit, kept in kilograms by the schema, in the lifter's unit and never over it. */
function limitIn(kg: number, field: MeasuredField, unit: EntryUnit): string {
  if (!LOAD_FIELDS.has(field) || unit === "kg") return formatLoad(kg);
  return formatLoad(Math.floor(kg * LB_PER_KG * 100) / 100);
}

/** What was typed, as a message quotes it: a long paste is cut short. */
function quoted(text: string): string {
  return `“${text.length > 16 ? `${text.slice(0, 15)}…` : text}”`;
}

const TO_SAVE = "Correct it to save this set.";

/**
 * Why a cell's text cannot be stored, as the whole message the row shows for
 * it, or null when it can (an empty cell can: it records nothing). The limits
 * are the operation schema's own, so the row refuses exactly what the queue
 * and the server would, and says which rule the number broke and, for a
 * thousands mark, how to type the number instead.
 */
export function cellProblem(
  field: MeasuredField,
  text: string,
  unit: EntryUnit,
): string | null {
  const label = FIELD_LABELS[field](unit);
  const trimmed = text.trim();
  if (trimmed === "") return null;

  const readings = groupedReadings(trimmed);
  if (readings !== null) {
    const [first, second] = readings;
    return second === undefined
      ? `${label} holds ${quoted(trimmed)}. Type it as ${first}, with no thousands mark, to save this set.`
      : `${label} holds ${quoted(trimmed)}, which could mean ${first} or ${second}. Type the one you mean, with no thousands mark, to save this set.`;
  }

  const value = cellNumber(trimmed);
  if (value === null) {
    return `${label} holds ${quoted(trimmed)}, which is not a number. ${TO_SAVE}`;
  }

  // A negative load is checked as typed: in kilograms "-0.001" rounds to 0.
  const stored =
    LOAD_FIELDS.has(field) && value >= 0 ? toKilograms(value, unit) : value;
  const result = setMeasurementShape[WIRE_KEYS[field]].safeParse(stored);
  if (result.success) return null;

  const issues = result.error.issues;
  if (issues.some((issue) => issue.code === "invalid_type")) {
    return `${label} takes a whole number. ${TO_SAVE}`;
  }
  const below = issues.find((issue) => issue.code === "too_small");
  if (below !== undefined) {
    const minimum = Number(below.minimum);
    return minimum === 0
      ? `${label} can't be negative. ${TO_SAVE}`
      : `${label} must be at least ${limitIn(minimum, field, unit)}. ${TO_SAVE}`;
  }
  // An integer cell reports the safe-integer limit too; the cell's own is lower.
  const maximum = Math.min(
    ...issues.flatMap((issue) =>
      issue.code === "too_big" ? [Number(issue.maximum)] : [],
    ),
  );
  return `${label} must be ${limitIn(maximum, field, unit)} or less. ${TO_SAVE}`;
}

/** The cells among `fields` that cannot be stored as they are, each with why. */
export function cellProblems(
  draft: Draft,
  fields: readonly MeasuredField[],
  unit: EntryUnit,
): { field: MeasuredField; problem: string }[] {
  return fields.flatMap((field) => {
    const problem = cellProblem(field, draft[field], unit);
    return problem === null ? [] : [{ field, problem }];
  });
}

/** A measurement one step up or down, never below zero. Only offered once the cell has a value. */
export function stepped(text: string, size: number, direction: 1 | -1): string {
  const from = cellNumber(text) ?? 0;
  return formatLoad(Math.max(0, Math.round((from + direction * size) * 100) / 100));
}

/** `addedLoad` reads as `added-load` in a test id, as it does across the app. */
export function fieldTestId(field: MeasuredField): string {
  return field.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

/**
 * The exercises of one workout whose lifter chose "Log reps only", so the
 * weightless-set question is asked once per exercise and not on every set.
 *
 * Kept per exercise log AND the exercise performed in it: a swap puts another
 * exercise in the slot, and the choice made for the old one says nothing about
 * the new one, so the question asks again.
 *
 * `sessionStorage`, keyed by the workout's id, for the reason the walk order
 * is kept there (`walk-order-storage.ts`): it is a preference for this
 * workout, not a record of it. A reload keeps it; ending the workout removes
 * it (`clearRepsOnly`), and the next workout asks again.
 */
const repsOnlyKey = (sessionId: string): string => `cyclefit:reps-only:${sessionId}`;
const repsOnlyEntry = (exerciseLogId: string, exerciseId: string): string =>
  `${exerciseLogId}:${exerciseId}`;

function repsOnlyStore(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function readRepsOnly(sessionId: string): string[] {
  try {
    const parsed: unknown = JSON.parse(
      repsOnlyStore()?.getItem(repsOnlyKey(sessionId)) ?? "[]",
    );
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

export function choseRepsOnly(
  sessionId: string,
  exerciseLogId: string,
  exerciseId: string,
): boolean {
  return readRepsOnly(sessionId).includes(repsOnlyEntry(exerciseLogId, exerciseId));
}

export function rememberRepsOnly(
  sessionId: string,
  exerciseLogId: string,
  exerciseId: string,
): void {
  const chosen = readRepsOnly(sessionId);
  const entry = repsOnlyEntry(exerciseLogId, exerciseId);
  if (chosen.includes(entry)) return;
  try {
    repsOnlyStore()?.setItem(
      repsOnlyKey(sessionId),
      JSON.stringify([...chosen, entry]),
    );
  } catch {
    // Full or blocked storage only means the question is asked again.
  }
}

/** Forgets the workout's choices once it has ended. */
export function clearRepsOnly(sessionId: string): void {
  try {
    repsOnlyStore()?.removeItem(repsOnlyKey(sessionId));
  } catch {
    // Nothing stored can outlive the tab anyway.
  }
}
