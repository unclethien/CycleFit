import { loadFromText, type EntryUnit } from "./load-units";
import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "./snapshot";

/**
 * What a set row starts out showing (PRODUCT_SPEC §13 prefill).
 *
 * Three sources, in a fixed order of authority: what was actually recorded on
 * this set, then what was performed last time, then what the plan asked for.
 * The order is the whole point — a set the user has already logged must never
 * be overwritten by a target, and "never overwrite history" is a product rule
 * rather than a nicety.
 *
 * Pure, and separate from the row that renders it, because the precedence is
 * the part that is easy to get subtly wrong and expensive to notice: a prefill
 * that silently preferred the plan would quietly rewrite what someone lifted.
 *
 * Loads come back in the user's CURRENT unit whatever the earlier set was
 * recorded in. `entryUnit` records how a number was typed, not how it must be
 * read back; someone who switched to kilograms wants kilograms in front of
 * them, and the stored kilograms are the same either way.
 */

type SetLog = SnapshotActiveSessionPayload["exerciseLogs"][number]["setLogs"][number];
type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];
type PreviousPerformance = NonNullable<PlannedExercise["previousPerformance"]>;

export type EffortScale = "rir" | "rpe";

/** A strength row's three editable numbers, in the units the user sees. */
export type SetEntry = {
  load: number | null;
  reps: number | null;
  effort: number | null;
};

export function setEntryFor(input: {
  set: SetLog;
  planned: PlannedExercise | null;
  unit: EntryUnit;
  effortScale: EffortScale;
}): SetEntry {
  const { set, planned, unit, effortScale } = input;
  const previous = previousSetFor(planned?.previousPerformance ?? null, set.setNumber);

  return {
    load:
      loadFromText(set.loadKg, unit) ??
      loadFromText(previous?.loadKg ?? null, unit) ??
      loadFromText(planned?.targetLoadKg ?? null, unit),
    reps: set.reps ?? previous?.reps ?? planned?.repMin ?? planned?.repMax ?? null,
    effort: effortFor({ set, previous, planned, effortScale }),
  };
}

function effortFor(input: {
  set: SetLog;
  previous: PreviousPerformance["sets"][number] | null;
  planned: PlannedExercise | null;
  effortScale: EffortScale;
}): number | null {
  const { set, previous, planned, effortScale } = input;

  /**
   * RIR and RPE are never conflated (PRODUCT_SPEC §13), so a value recorded on
   * the other scale is not offered as a prefill for this one. Reading a 2 that
   * meant "two reps in reserve" as an RPE of 2 would describe an easy set as a
   * near-maximal one.
   */
  if (effortScale === "rpe") {
    return set.rpe !== null
      ? Number(set.rpe)
      : previous?.rpe != null
        ? Number(previous.rpe)
        : planned?.targetRpe != null
          ? Number(planned.targetRpe)
          : null;
  }

  return set.rir ?? previous?.rir ?? planned?.targetRir ?? null;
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
 * Warm-ups are skipped: they are not what the working set should be compared
 * against, and prefilling a working set from a warm-up would put a bar-only
 * load in front of someone about to lift.
 */
function previousSetFor(
  previous: PreviousPerformance | null,
  setNumber: number,
): PreviousPerformance["sets"][number] | null {
  if (previous === null) return null;

  const working = previous.sets.filter((set) => !set.isWarmup);
  if (working.length === 0) return null;

  return (
    working.find((set) => set.setNumber === setNumber) ??
    working[working.length - 1] ??
    null
  );
}
