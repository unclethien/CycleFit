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
import { parseNumeric } from "@/lib/numeric";

/**
 * What a set row starts out showing (PRODUCT_SPEC §13 prefill).
 *
 * Five sources, in a fixed order of authority: what was actually recorded on
 * this set, then what the progression engine prescribed for this session, then
 * an individual planned target, what was performed last time, then scalar plan
 * fallback. A load also has one more, just below recorded: the weight of the
 * set just checked above it (`carriedLoadFor`), under the carry rule below. The
 * order is the whole point — a set the user has already logged must never be
 * overwritten by a target, and "never overwrite history" is a product rule
 * rather than a nicety.
 *
 * A completed set reads its stored values and nothing else. Its check vouches
 * for what was recorded, so a cell left empty stays empty rather than showing
 * a target or a carried weight that is not in the log.
 *
 * The prescription sits above last time because it was computed FROM last
 * time: showing 60 again when the engine said 65 would be the engine not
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
    [parseNumeric(previous?.loadKg), "previous"],
    [parseNumeric(planned?.targetLoadKg), "plan"],
  ]);
  choose("addedLoadKg", [
    [prescribedLoad(prescribed, "kg"), "progression"],
    [parseNumeric(previous?.addedLoadKg), "previous"],
  ]);
  choose("assistedLoadKg", [
    [parseNumeric(previous?.assistedLoadKg), "previous"],
    [parseNumeric(planned?.targetAssistedLoadKg), "plan"],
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
    [parseNumeric(previous?.distanceM), "previous"],
    [parseNumeric(planned?.targetDistanceM), "plan"],
  ]);
  choose("speedKmh", [[parseNumeric(previous?.speedKmh), "previous"]]);
  choose("inclinePct", [[parseNumeric(previous?.inclinePct), "previous"]]);
  // Last time's effort is never offered as this set's: a rating is tapped after
  // the set, so a carried-over number would pass as one nobody gave.
  choose("rir", [[planned?.targetRir, "plan"]]);
  choose("rpe", [[parseNumeric(planned?.targetRpe), "plan"]]);
  return { setNumber, side, isWarmup, values, sources };
}

/**
 * The weight that could carry onto an empty set from the one just done.
 *
 * The nearest EARLIER set of this exercise that is checked (after the swap,
 * when the exercise was swapped: `carryAfterFor`) and holds the same role (a
 * warm-up weight never becomes a working set's, nor the reverse), taken
 * from the same side when the exercise is logged per side and from any side
 * when that side has nothing checked yet. Only a set with no stored load of its
 * own takes it: a recorded value always wins, so a completed set is never
 * touched.
 *
 * Whether the weight is actually shown is the carry rule's call, which weighs
 * it against the targets of both sets (`setEntryFor`). Null when there is
 * nothing to carry. The result names stored kilograms like the log itself;
 * reading them in the user's unit is `setEntryFor`'s job.
 */
export function carriedLoadFor(
  sets: readonly SetLog[],
  set: SetLog,
  carryAfterMs: number | null = null,
): Pick<SetLog, "loadKg" | "addedLoadKg" | "assistedLoadKg"> | null {
  const source = carrySourceFor(sets, set, carryAfterMs);
  if (source === null) return null;
  const { loadKg, addedLoadKg, assistedLoadKg } = source;
  return { loadKg, addedLoadKg, assistedLoadKg };
}

/**
 * The moment a checked set of this exercise log must come after to carry its
 * weight, in epoch milliseconds, or null when any checked set may.
 *
 * A swap changes the exercise, so a weight ticked before it belongs to another
 * lift and never carries onto the substitute; sets ticked after it carry as
 * usual. The swap's moment and a set's completion time are both stamped on the
 * device at the tap, so they compare on one clock. A substituted log with no
 * moment (swapped before the moment was kept, or queued by a build that sent
 * none) is read as swapped before every tick: no checked set carries, which
 * can only leave a cell empty, never fill it with the other lift's weight.
 */
export function carryAfterFor(log: {
  substituted: boolean;
  substitutedAt?: string | null | undefined;
}): number | null {
  if (!log.substituted) return null;
  const at = log.substitutedAt == null ? Number.NaN : Date.parse(log.substitutedAt);
  return Number.isNaN(at) ? Number.POSITIVE_INFINITY : at;
}

/**
 * Whether a set was ticked on the exercise now performed: after the swap's
 * moment (`carryAfterFor`), or at any time when the exercise was not swapped.
 * Strictly after: a tie cannot say which came first, and the safe reading of
 * a doubt is that it belongs to the lift swapped out.
 */
export function tickedSinceSwap(set: SetLog, carryAfterMs: number | null): boolean {
  return (
    carryAfterMs === null ||
    (set.completedAt !== null && Date.parse(set.completedAt) > carryAfterMs)
  );
}

/** The checked set `carriedLoadFor` reads its weight from, or null. */
function carrySourceFor(
  sets: readonly SetLog[],
  set: SetLog,
  carryAfterMs: number | null,
): SetLog | null {
  if (set.completed) return null;
  if (set.loadKg !== null || set.addedLoadKg !== null || set.assistedLoadKg !== null) {
    return null;
  }

  const earlier = sets.filter(
    (other) =>
      other.completed &&
      tickedSinceSwap(other, carryAfterMs) &&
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
  return source;
}

type LoadField = "loadKg" | "addedLoadKg" | "assistedLoadKg";

/** Two target loads agree at the precision a load is stored to (0.01 kg). */
function sameTargetKg(a: number, b: number | null): boolean {
  return b !== null && Math.round(a * 100) === Math.round(b * 100);
}

/**
 * The carry rule: whether a later set shows the weight ticked on `source`
 * rather than its own target for one load field.
 *
 * On the same side (or on an exercise without sides) the weight carries when
 * the set has no target load or was planned at the same load as the set it
 * carries from, so one weight typed on straight sets fills the rest while a
 * ladder or pyramid keeps its own steps. From the other side it carries only
 * into a set with no target load at all: changing the left side must not
 * rewrite a right side that has a plan of its own. A missing target is not a
 * target of zero.
 */
function carries(
  field: LoadField,
  own: TargetValues,
  source: { set: SetLog; target: TargetValues; otherSide: boolean },
): boolean {
  const mine = own[field];
  if (mine === null) return true;
  if (source.otherSide) return false;
  return sameTargetKg(mine, source.target[field]);
}

/** Use the captured values when available, otherwise resolve this row's plan. */
export function displayedTargetValues(
  set: SetLog,
  planned: PlannedExercise | null,
  target?: TargetSet | null,
): TargetValues {
  return (
    target?.values ??
    resolveDisplayedTargets({
      planned,
      setNumber: set.setNumber,
      side: set.side,
      isWarmup: set.isWarmup,
    }).values
  );
}

export function setEntryFor(input: {
  set: SetLog;
  planned: PlannedExercise | null;
  unit: EntryUnit;
  target?: TargetSet | null | undefined;
  /** Every set of this exercise, for the weight carried from an earlier one. */
  siblings?: readonly SetLog[];
  /**
   * The targets captured for this exercise's sets, so the set a weight carries
   * from is weighed against the target it was shown. A set with none here reads
   * its target from the plan, as its own row does.
   */
  siblingTargets?: readonly TargetSet[] | null | undefined;
  /**
   * Only a set checked after this moment carries its weight (`carryAfterFor`):
   * the exercise was swapped then. Absent or null when it never was.
   */
  carryAfterMs?: number | null | undefined;
}): SetEntry {
  const { set, planned, unit } = input;
  if (set.completed) return storedEntry(set, unit);

  const target = displayedTargetValues(set, planned, input.target);
  const sourceSet = carrySourceFor(
    input.siblings ?? [],
    set,
    input.carryAfterMs ?? null,
  );
  const source =
    sourceSet === null
      ? null
      : {
          set: sourceSet,
          target: displayedTargetValues(
            sourceSet,
            planned,
            input.siblingTargets?.find(
              (row) =>
                row.setNumber === sourceSet.setNumber && row.side === sourceSet.side,
            ),
          ),
          otherSide: sourceSet.side !== set.side,
        };
  const carried = (field: LoadField): number | null =>
    source !== null && carries(field, target, source)
      ? loadFromText(source.set[field], unit)
      : null;
  const load = (value: number | null) =>
    value === null ? null : fromKilograms(value, unit);
  return {
    load: firstOf(
      loadFromText(set.loadKg, unit),
      carried("loadKg"),
      load(target.loadKg),
    ),
    addedLoad: firstOf(
      loadFromText(set.addedLoadKg, unit),
      carried("addedLoadKg"),
      load(target.addedLoadKg),
    ),
    assistedLoad: firstOf(
      loadFromText(set.assistedLoadKg, unit),
      carried("assistedLoadKg"),
      load(target.assistedLoadKg),
    ),
    reps: firstOf(set.reps, target.reps),
    duration: firstOf(set.durationSeconds, target.durationSeconds),
    distance: firstOf(parseNumeric(set.distanceM), target.distanceM),
    speed: firstOf(parseNumeric(set.speedKmh), target.speedKmh),
    incline: firstOf(parseNumeric(set.inclinePct), target.inclinePct),
  };
}

/** What a set holds, and only that: a ticked row's cells. */
function storedEntry(set: SetLog, unit: EntryUnit): SetEntry {
  return {
    load: loadFromText(set.loadKg, unit),
    addedLoad: loadFromText(set.addedLoadKg, unit),
    assistedLoad: loadFromText(set.assistedLoadKg, unit),
    reps: set.reps,
    duration: set.durationSeconds,
    distance: parseNumeric(set.distanceM),
    speed: parseNumeric(set.speedKmh),
    incline: parseNumeric(set.inclinePct),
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
