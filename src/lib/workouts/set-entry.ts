import type {
  TargetSet,
  TargetValues,
  TargetSource,
} from "@/domain/workouts/exercise-target-snapshot";
import { fromKilograms, loadFromText, toKilograms, type EntryUnit } from "./load-units";
import {
  plannedSetFor,
  needsManualSetProgression,
} from "@/domain/workouts/planned-set-prescription";
import { SET_FIELDS, type SetField, type SetVariant } from "./modality";
import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "./snapshot";

/**
 * What a set row starts out showing (PRODUCT_SPEC §13 prefill).
 *
 * Five sources, in a fixed order of authority: what was actually recorded on
 * this set, then what the progression engine prescribed for this session, then
 * an individual planned target, what was performed last time, then scalar plan
 * fallback. A load also has one more, just below recorded: the weight of the
 * set just checked above it (`carriedLoadFor`). The order is the
 * whole point — a set the user has already logged must never be overwritten by
 * a target, and "never overwrite history" is a product rule rather than a
 * nicety. The prescription sits above last time because it was computed FROM
 * last time: showing 60 again when the engine said 65 would be the engine not
 * existing. It names only what it has an opinion on — a first session or a
 * switched-off strategy names nothing and the row reads as before.
 *
 * Pure, and separate from the row that renders it, because the precedence is
 * the part that is easy to get subtly wrong and expensive to notice: a prefill
 * that silently preferred the plan would quietly rewrite what someone lifted.
 *
 * Loads come back in the user's CURRENT unit whatever the earlier set was
 * recorded in. `entryUnit` records how a number was typed, not how it must be
 * read back; someone who switched to kilograms wants kilograms in front of
 * them, and the stored kilograms are the same either way.
 *
 * Every field is filled, not only the ones the variant shows. Which controls
 * appear is `modality.ts`'s decision, and keeping the two apart means a
 * substitution that changes an exercise's modality mid-session re-renders
 * against values that were already there rather than against blanks.
 */

type SetLog = SnapshotActiveSessionPayload["exerciseLogs"][number]["setLogs"][number];
type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];
type PreviousPerformance = NonNullable<PlannedExercise["previousPerformance"]>;
type PreviousSet = PreviousPerformance["sets"][number];
type Prescription = NonNullable<PlannedExercise["prescription"]>;

/**
 * The fields a set row types a number into. Effort is not one of them: how a
 * set felt is a tap after the set is ticked, never part of the draft.
 */
export type MeasuredField = Exclude<SetField, "effort">;

export const MEASURED_FIELDS: readonly MeasuredField[] = SET_FIELDS.filter(
  (field): field is MeasuredField => field !== "effort",
);

export function isMeasured(field: SetField): field is MeasuredField {
  return field !== "effort";
}

/** Every editable number on a set row, in the units the user sees. */
export type SetEntry = Record<MeasuredField, number | null>;

/** A `numeric` column's text as a plain number — no unit crossing involved. */
function numberFromText(text: string | null | undefined): number | null {
  if (text == null) return null;

  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

/** The first source that has something to say, in the fixed order of authority. */
function firstOf(...values: (number | null)[]): number | null {
  return values.find((value) => value !== null) ?? null;
}

/** Resolve intended values once in canonical units; actual measurements never enter this function. */
export function resolveDisplayedTargets(input: {
  planned: PlannedExercise | null;
  setNumber: number;
  side: SetLog["side"];
  isWarmup: boolean;
}): TargetSet {
  const { planned, setNumber, side, isWarmup } = input;
  const previous = previousSetFor(
    planned?.previousSetLookup ?? planned?.previousPerformance ?? null,
    setNumber,
    side,
    isWarmup,
  );
  const prescribed = needsManualSetProgression(planned?.plannedSets)
    ? null
    : (planned?.prescription ?? null);
  const individual = plannedSetFor(planned?.plannedSets, setNumber);
  const values = {} as TargetValues;
  const sources = {} as TargetSet["sources"];
  const choose = (
    field: keyof TargetValues,
    candidates: [number | null | undefined, TargetSource][],
  ) => {
    const match = candidates.find(([value]) => value != null);
    values[field] = match?.[0] ?? null;
    sources[field] = match?.[1] ?? "unknown";
  };
  choose("loadKg", [
    [prescribedLoad(prescribed, "kg"), "progression"],
    [numberFromText(previous?.loadKg), "previous"],
    [numberFromText(planned?.targetLoadKg), "plan"],
  ]);
  choose("addedLoadKg", [
    [prescribedLoad(prescribed, "kg"), "progression"],
    [numberFromText(previous?.addedLoadKg), "previous"],
  ]);
  choose("assistedLoadKg", [
    [numberFromText(previous?.assistedLoadKg), "previous"],
    [numberFromText(planned?.targetAssistedLoadKg), "plan"],
  ]);
  choose("reps", [
    [prescribed?.reps, "progression"],
    [individual?.reps, "individual"],
    [previous?.reps, "previous"],
    [planned?.repMin ?? planned?.repMax, "plan"],
  ]);
  choose("durationSeconds", [
    [prescribed?.seconds, "progression"],
    [individual?.durationSeconds, "individual"],
    [previous?.durationSeconds, "previous"],
    [planned?.targetDurationSeconds, "plan"],
  ]);
  choose("distanceM", [
    [numberFromText(previous?.distanceM), "previous"],
    [numberFromText(planned?.targetDistanceM), "plan"],
  ]);
  choose("speedKmh", [[numberFromText(previous?.speedKmh), "previous"]]);
  choose("inclinePct", [[numberFromText(previous?.inclinePct), "previous"]]);
  // Last time's effort is never offered as this set's: a rating is tapped after
  // the set, so a carried-over number would pass as one nobody gave.
  choose("rir", [[planned?.targetRir, "plan"]]);
  choose("rpe", [[numberFromText(planned?.targetRpe), "plan"]]);
  return { setNumber, side, isWarmup, values, sources };
}

/**
 * The weight to carry onto an empty set from the one just done.
 *
 * The nearest EARLIER set of this exercise that is checked and holds the same
 * role (a warm-up weight never becomes a working set's, nor the reverse), taken
 * from the same side when the exercise is logged per side and from any side
 * when that side has nothing checked yet. Only a set with no stored load of its
 * own takes it: a recorded value always wins, so a completed set is never
 * touched.
 *
 * Null when there is nothing to carry. The result names stored kilograms like
 * the log itself; reading them in the user's unit is `setEntryFor`'s job.
 */
export function carriedLoadFor(
  sets: readonly SetLog[],
  set: SetLog,
): Pick<SetLog, "loadKg" | "addedLoadKg" | "assistedLoadKg"> | null {
  if (set.completed) return null;
  if (set.loadKg !== null || set.addedLoadKg !== null || set.assistedLoadKg !== null) {
    return null;
  }

  const earlier = sets.filter(
    (other) =>
      other.completed &&
      other.isWarmup === set.isWarmup &&
      other.setNumber < set.setNumber,
  );
  const sameSide = earlier.filter((other) => other.side === set.side);
  const candidates = sameSide.length > 0 ? sameSide : earlier;
  const source = candidates.reduce<SetLog | null>(
    (nearest, other) =>
      nearest === null || other.setNumber >= nearest.setNumber ? other : nearest,
    null,
  );
  if (source === null) return null;

  const { loadKg, addedLoadKg, assistedLoadKg } = source;
  if (loadKg === null && addedLoadKg === null && assistedLoadKg === null) return null;
  return { loadKg, addedLoadKg, assistedLoadKg };
}

export function setEntryFor(input: {
  set: SetLog;
  planned: PlannedExercise | null;
  unit: EntryUnit;
  target?: TargetSet | null | undefined;
  /** Every set of this exercise, for the weight carried from an earlier one. */
  siblings?: readonly SetLog[];
}): SetEntry {
  const { set, planned, unit } = input;
  const carried = carriedLoadFor(input.siblings ?? [], set);
  const target = (
    input.target ??
    resolveDisplayedTargets({
      planned,
      setNumber: set.setNumber,
      side: set.side,
      isWarmup: set.isWarmup,
    })
  ).values;
  const load = (value: number | null) =>
    value === null ? null : fromKilograms(value, unit);
  return {
    load: firstOf(
      loadFromText(set.loadKg, unit),
      loadFromText(carried?.loadKg ?? null, unit),
      load(target.loadKg),
    ),
    addedLoad: firstOf(
      loadFromText(set.addedLoadKg, unit),
      loadFromText(carried?.addedLoadKg ?? null, unit),
      load(target.addedLoadKg),
    ),
    assistedLoad: firstOf(
      loadFromText(set.assistedLoadKg, unit),
      loadFromText(carried?.assistedLoadKg ?? null, unit),
      load(target.assistedLoadKg),
    ),
    reps: firstOf(set.reps, target.reps),
    duration: firstOf(set.durationSeconds, target.durationSeconds),
    distance: firstOf(numberFromText(set.distanceM), target.distanceM),
    speed: firstOf(numberFromText(set.speedKmh), target.speedKmh),
    incline: firstOf(numberFromText(set.inclinePct), target.inclinePct),
  };
}

/**
 * The prescribed load in the unit on screen.
 *
 * The prescription was computed in whatever unit the profile had when the
 * snapshot was built and says which; a preference change since then must not
 * put a pound figure in a kilogram box. Zero is bodyweight work, where the
 * engine has nothing to say about load and the row keeps its own answer.
 */
function prescribedLoad(
  prescription: Prescription | null,
  unit: EntryUnit,
): number | null {
  if (
    prescription === null ||
    prescription.weight === null ||
    prescription.weight <= 0
  ) {
    return null;
  }
  if (prescription.unit === unit) return prescription.weight;
  return fromKilograms(toKilograms(prescription.weight, prescription.unit), unit);
}

/** Whether two entries differ on any field the variant actually shows. */
export function entryDiffers(a: SetEntry, b: SetEntry, variant: SetVariant): boolean {
  return variant.fields.filter(isMeasured).some((field) => a[field] !== b[field]);
}

/**
 * Whether every cell the variant shows is empty: a tick on such a row would
 * record a set with nothing measured, which the lifter may not have meant.
 */
export function entryIsBlank(entry: SetEntry, variant: SetVariant): boolean {
  return variant.fields.filter(isMeasured).every((field) => entry[field] === null);
}

/** An entry with nothing in it, for a field list to be laid over. */
export function emptyEntry(): SetEntry {
  return Object.fromEntries(MEASURED_FIELDS.map((field) => [field, null])) as SetEntry;
}

/**
 * Last time's matching set.
 *
 * Matched by set number, falling back to the final set performed when the
 * exercise is being taken further than it was before — the fifth set of a
 * session that previously ran to three prefills from the third rather than from
 * nothing, because the alternative is an empty box precisely when the user is
 * deepest into the work.
 *
 * Matched on SIDE first where the row has one. A unilateral exercise is logged
 * as a left row and a right row (DATA_MODEL.md), and prefilling the weak side
 * from the strong side's history is exactly the asymmetry the two rows exist to
 * keep visible. Falls back to ignoring side, so a set performed before the
 * exercise was logged per-side still prefills something.
 *
 * Match warm-up/working role before side or number: neither role should inherit
 * the other's historical load.
 */
export function previousSetFor(
  previous: PreviousPerformance | null,
  setNumber: number,
  side: PreviousSet["side"],
  isWarmup: boolean,
): PreviousSet | null {
  if (previous === null) return null;

  const working = previous.sets.filter((set) => set.isWarmup === isWarmup);
  if (working.length === 0) return null;

  const sameSide = working.filter((set) => set.side === side);
  const candidates = sameSide.length > 0 ? sameSide : working;

  return (
    candidates.find((set) => set.setNumber === setNumber) ??
    candidates[candidates.length - 1] ??
    null
  );
}
