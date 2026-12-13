import { nullableNumber } from "@/lib/forms/numbers";
import { formatLoad, type EntryUnit } from "@/lib/workouts/load-units";
import type { SetVariant } from "@/lib/workouts/modality";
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

/**
 * The typed text as an entry. `nullableNumber` answers null for an empty cell
 * and for a half-typed number such as `135.`, so neither can be recorded as a
 * value the user did not mean.
 */
export function toEntry(draft: Draft): SetEntry {
  const entry = emptyEntry();
  for (const field of MEASURED_FIELDS) {
    entry[field] = nullableNumber(draft[field]);
  }
  return entry;
}

/** A measurement one step up or down, never below zero. Only offered once the cell has a value. */
export function stepped(text: string, size: number, direction: 1 | -1): string {
  const from = nullableNumber(text) ?? 0;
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
 * `sessionStorage`, keyed by the workout's id, for the reason the walk order
 * is kept there (`walk-order-storage.ts`): it is a preference for this
 * workout, not a record of it. A reload keeps it; the next workout asks again.
 */
const repsOnlyKey = (sessionId: string): string => `cyclefit:reps-only:${sessionId}`;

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

export function choseRepsOnly(sessionId: string, exerciseLogId: string): boolean {
  return readRepsOnly(sessionId).includes(exerciseLogId);
}

export function rememberRepsOnly(sessionId: string, exerciseLogId: string): void {
  const chosen = readRepsOnly(sessionId);
  if (chosen.includes(exerciseLogId)) return;
  try {
    repsOnlyStore()?.setItem(
      repsOnlyKey(sessionId),
      JSON.stringify([...chosen, exerciseLogId]),
    );
  } catch {
    // Full or blocked storage only means the question is asked again.
  }
}
