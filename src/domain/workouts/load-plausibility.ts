import { toKilograms, type EntryUnit } from "@/lib/workouts/load-units";
import { variantHasField, type SetVariant } from "@/lib/workouts/modality";
import type { SetEntry } from "@/lib/workouts/set-entry";
import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";

/**
 * Whether a typed load is far enough from anything this device knows about the
 * exercise to be asked about before it is saved.
 *
 * A finished workout cannot be changed, so a slipped digit (2250 for 225)
 * becomes a record, moves the estimated max and raises the next targets. The
 * logger asks at entry instead. A question that fires on real lifts gets
 * dismissed by habit and protects nothing, so it is asked only past a margin
 * no week of training covers.
 *
 * - With history for this exercise in this slot, past twice the reference: the
 *   heavier of last session's best and today's best so far. Twice a top set is
 *   far beyond normal progress and well under a slipped digit, which is ten
 *   times.
 * - With none (an unplanned workout, an exercise added mid-workout, or a swap,
 *   whose slot history is a different lift's), past a fixed ceiling.
 *
 * Today's sets raise a reference that history gave, but never stand in for
 * history: a slipped digit confirmed on the first set of a new exercise must not
 * wave the rest of its sets through.
 *
 * Everything is compared in kilograms, whatever unit the load was typed in, and
 * read only from what the session snapshot already holds, so it asks offline.
 *
 * Browser-bundled: no `server-only`, no Drizzle.
 */

/** How many times the reference a load may be before it is asked about. */
export const LOAD_JUMP_FACTOR = 2;

/**
 * The load asked about when there is nothing to compare with. Above almost every
 * real lift and below most slipped digits; a very heavy leg press costs one tap.
 */
export const NO_HISTORY_CEILING_KG = 300;

/**
 * How far past a limit a load must be before it is asked about. Loads are kept
 * to 0.01 kg, so a pound entry and the pound reference it is held to each round
 * on the way to kilograms: 270 lb lands one step over twice 135 lb. Without
 * this, exactly double (or the ceiling itself, typed in pounds) would be asked
 * about under a sentence that is not true.
 */
const ROUNDING_SLACK_KG = 0.015;

type SetLog = SnapshotActiveSessionPayload["exerciseLogs"][number]["setLogs"][number];
type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];
type PreviousSet = NonNullable<PlannedExercise["previousPerformance"]>["sets"][number];

/** The cell a load is typed into, where a larger number means more weight lifted. */
export type CheckedLoadField = "load" | "addedLoad";

/** What an implausible load was held to, so the question can name it. */
export type LoadComparison =
  { kind: "history"; referenceKg: number } | { kind: "ceiling" };

/** A load to confirm, in the unit it was typed in. */
export type LoadQuestion = {
  field: CheckedLoadField;
  value: number;
  comparison: LoadComparison;
};

/**
 * The cell a variant's load is checked in, or null when it has none to check.
 *
 * A strength set's load is the weight moved. A bodyweight set's added load is
 * the plate on the belt, and is compared with plates, never with a barbell's
 * numbers. An assisted set records help, where more is easier, so it has
 * nothing to check; nor do the timed and cardio variants, which show no load.
 */
function checkedFieldFor(variant: SetVariant): CheckedLoadField | null {
  if (variantHasField(variant, "load")) return "load";
  if (variantHasField(variant, "addedLoad")) return "addedLoad";
  return null;
}

const COLUMN = { load: "loadKg", addedLoad: "addedLoadKg" } as const;

/** The heaviest working-set value in one load column, or null when none carried one. */
function heaviestKg(
  sets: readonly (SetLog | PreviousSet)[],
  field: CheckedLoadField,
): number | null {
  let best: number | null = null;

  for (const set of sets) {
    const text = set[COLUMN[field]];
    if (set.isWarmup || text === null) continue;
    if ("completed" in set && !set.completed) continue;

    const value = Number(text);
    if (!Number.isFinite(value)) continue;
    if (best === null || value > best) best = value;
  }

  return best;
}

/**
 * Last session's best for this slot, in kilograms, when it was this exercise.
 *
 * The phone's previous performance is looked up through the planned slot and
 * frozen when the session starts; a swap keeps the slot but changes the
 * exercise, and that history is then another lift's. So the history counts only
 * when it names the exercise being performed, which also lets a swap that was
 * put back use it again. Null with no plan row, no previous session, no load
 * above zero in it, or no load cell to check.
 */
export function slotHistoryKg(input: {
  planned: Pick<
    PlannedExercise,
    "previousPerformance" | "previousPerformanceSummary"
  > | null;
  /** The exercise being performed in the slot now. */
  exerciseId: string;
  variant: SetVariant;
}): number | null {
  const field = checkedFieldFor(input.variant);
  if (field === null || input.planned === null) return null;

  // A session too long to keep whole is kept as a summary of its working sets.
  const summary = input.planned.previousPerformanceSummary;
  const previous = input.planned.previousPerformance;
  let best: number | null = null;
  if (summary) {
    if (summary.exerciseId !== input.exerciseId) return null;
    best =
      field === "load"
        ? summary.bestWorkingLoadKg
        : summary.measurements.addedLoadKg.max;
  } else if (previous !== null) {
    if (previous.exerciseId !== input.exerciseId) return null;
    best = heaviestKg(previous.sets, field);
  }

  return best !== null && best > 0 ? best : null;
}

/**
 * The best load already recorded for this exercise today, in kilograms.
 *
 * The set being entered is left out, so a set never vouches for itself: a load
 * confirmed on it and then edited higher still asks. Both sides of a unilateral
 * exercise count, each being a per-side load like the one typed.
 */
export function todayBestKg(
  sets: readonly SetLog[],
  setId: string,
  variant: SetVariant,
): number | null {
  const field = checkedFieldFor(variant);
  if (field === null) return null;

  return heaviestKg(
    sets.filter((set) => set.id !== setId),
    field,
  );
}

/**
 * The question to ask before saving this entry, or null to save it as typed.
 *
 * Only the cell the variant shows is read: an entry carries every field, and a
 * load prefilled behind a bodyweight row is not something the lifter typed.
 */
export function loadToConfirm(input: {
  entry: Pick<SetEntry, CheckedLoadField>;
  variant: SetVariant;
  unit: EntryUnit;
  /** `slotHistoryKg` for this exercise. */
  historyKg: number | null;
  /** `todayBestKg` for this set. */
  todayBestKg: number | null;
}): LoadQuestion | null {
  const field = checkedFieldFor(input.variant);
  if (field === null) return null;

  const value = input.entry[field];
  if (value === null || value <= 0) return null;

  const enteredKg = toKilograms(value, input.unit);

  if (input.historyKg === null) {
    return enteredKg - NO_HISTORY_CEILING_KG > ROUNDING_SLACK_KG
      ? { field, value, comparison: { kind: "ceiling" } }
      : null;
  }

  const referenceKg = Math.max(input.historyKg, input.todayBestKg ?? 0);
  return enteredKg - referenceKg * LOAD_JUMP_FACTOR > ROUNDING_SLACK_KG
    ? { field, value, comparison: { kind: "history", referenceKg } }
    : null;
}
