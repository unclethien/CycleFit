import { estimate1RM } from "../progression/one-rm.ts";

/**
 * One logged set → its estimated one-rep max.
 *
 * The formula and the rep cap come from `../progression/one-rm.ts`; nothing
 * about the arithmetic is restated here. What this module adds is the reading
 * of a `set_logs` row: which of the three load columns count, and that a
 * warm-up or an unticked set is not a performance at all.
 *
 * Imports are relative and carry their extension, and nothing here reaches for
 * `@/…`: `scripts/backfill-records.ts` runs this file under plain Node (see
 * docs/DECISIONS/0004), where the bundler alias does not exist. The same
 * constraint is why `src/server/workouts/ledger-sweep.ts` is written that way.
 */

/** A Postgres `numeric` however it arrives: text off the wire, or a number. */
type NumericValue = string | number | null | undefined;

/**
 * One `set_logs` row as the record writers read it.
 *
 * `achievedAt` is required rather than nullable: a record has to name when it
 * was set, and deciding what to fall back to when a ticked set carries no
 * `completed_at` is the caller's business, not arithmetic.
 */
export type RecordSet = {
  setLogId: string;
  isWarmup: boolean;
  completed: boolean;
  achievedAt: Date | string;
  loadKg: NumericValue;
  addedLoadKg: NumericValue;
  assistedLoadKg: NumericValue;
  reps: number | null;
  durationSeconds: number | null;
  distanceM: NumericValue;
};

/**
 * The formulas `estimated_1rm_formula` can hold. The engine knows a third
 * (Lombardi) that the column does not, so this is narrower than its
 * `FormulaName` on purpose — a stored row must name a formula the enum accepts.
 */
export const STORED_FORMULAS = ["epley", "brzycki"] as const;

export type StoredFormula = (typeof STORED_FORMULAS)[number];

/**
 * The formula records are estimated with: the engine's own default, spelled as
 * a literal so the type is the narrow one. A unit test pins it to
 * `DEFAULT_FORMULA` and the tuple above to the Postgres enum, so changing the
 * engine's default to one the column cannot store fails the suite rather than
 * the insert.
 */
export const RECORD_FORMULA: StoredFormula = "epley";

export type SetE1rm = {
  formula: StoredFormula;
  valueKg: number;
};

const num = (value: NumericValue): number => {
  if (value == null) return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

/**
 * The external load on one set, in kilograms.
 *
 * Same reading as the progression engine's `loggedWeightKg`: a bodyweight
 * movement logs no `load_kg`, what a belt adds counts for it, and what a
 * machine takes off counts against it — so assisted work comes out at or below
 * zero and is not estimated from. Bodyweight itself is deliberately NOT added:
 * the snapshot is what the movement is scored against, and folding it in would
 * make an unweighted pull-up look like a 75 kg lift and every load record
 * incomparable with the barbell ones beside it.
 *
 * Duplicated from the engine's adapter rather than imported because that module
 * reaches for `@/lib/workouts/load-units`, which plain Node cannot resolve; a
 * unit test pins the two against each other so they cannot drift.
 */
export function externalLoadKg(set: RecordSet): number {
  return num(set.loadKg) + num(set.addedLoadKg) - num(set.assistedLoadKg);
}

/**
 * The assistance on a set that was done with help and no external load, in
 * kilograms, or null for any other set.
 *
 * Read from the columns the set filled, never from the exercise's flag: a
 * machine or band taking weight off, with nothing on the bar or the belt, is an
 * assisted performance whatever the catalogue says. Such a set has no load
 * record and no estimate (`externalLoadKg` is at or below zero), so the only
 * thing it can set is "least assistance".
 */
export function assistanceOnlyKg(set: RecordSet): number | null {
  const assistance = num(set.assistedLoadKg);
  if (assistance <= 0) return null;
  return num(set.loadKg) + num(set.addedLoadKg) > 0 ? null : assistance;
}

/** Whether a set is a performance a record can be read from. */
export function isWorkingSet(set: RecordSet): boolean {
  return set.completed && !set.isWarmup;
}

/**
 * A completed working set's estimated one-rep max, or null when the formula has
 * nothing to work with.
 *
 * No modality check, for the reason `one-rm.ts` gives: an estimate needs a load
 * AND a rep count, and only sets logged in the reps modalities carry both. A
 * plank, a treadmill interval, an unweighted pull-up and anything past
 * `REP_CAP` all drop out here on their own.
 */
export function estimateSetE1rm(set: RecordSet): SetE1rm | null {
  if (!isWorkingSet(set)) return null;

  const load = externalLoadKg(set);
  if (load <= 0) return null;

  const valueKg = estimate1RM(load, set.reps, RECORD_FORMULA);
  if (valueKg === null) return null;

  return { formula: RECORD_FORMULA, valueKg };
}
