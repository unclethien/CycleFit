import type {
  ExerciseTargetSnapshot,
  TargetSet,
  PreviousPerformanceSummary,
} from "@/domain/workouts/exercise-target-snapshot";
import { formatLoad, fromKilograms, type EntryUnit } from "./load-units";

/**
 * The measurements a captured target took from the exercise it was set for: its
 * loads, and the speed and incline that only ever come from its last session.
 */
const BORROWED_VALUES = [
  "loadKg",
  "addedLoadKg",
  "assistedLoadKg",
  "speedKmh",
  "inclinePct",
] as const satisfies readonly (keyof TargetSet["values"])[];

/** One display copy per stored target, so a card's props keep their identity. */
const forOtherExercise = new WeakMap<ExerciseTargetSnapshot, ExerciseTargetSnapshot>();

/**
 * The target captured for a log's slot, as it may be shown for the exercise
 * now in that slot.
 *
 * A substitution keeps the slot and changes the exercise; the captured target
 * is left as it was stored, because History reads the difference between its
 * exercise and the log's as the record of the swap. Shown for the new
 * exercise, though, its weights, last performance and verdict would tell the
 * lifter to repeat a load on a movement they may never have done. So when the
 * target was set for another exercise this returns a copy that keeps the
 * slot's set count, rep range, time, distance and planned effort, and drops
 * every load, the last performance, the prescription and the reason. A target
 * set for the exercise in the slot (including one a swap was put back to) is
 * returned as it is.
 *
 * The exercise ids decide; the log's `substituted` flag is not consulted,
 * because a swap that was put back keeps it set.
 */
export function targetSnapshotForDisplay<
  T extends ExerciseTargetSnapshot | null | undefined,
>(log: { exerciseId: string; substituted?: boolean; targetSnapshot?: T }): T {
  const snapshot = log.targetSnapshot as T;
  if (!snapshot || snapshot.exerciseId === log.exerciseId) return snapshot;

  const known = forOtherExercise.get(snapshot);
  if (known) return known as T;

  const {
    displayPreviousSummary: _summary,
    previousSetLookup: _lookup,
    ...rest
  } = snapshot;
  const shown: ExerciseTargetSnapshot = {
    ...rest,
    reason: null,
    previousSessionId: null,
    displayPreviousPerformance: null,
    displayPrescription: null,
    sets: snapshot.sets.map((set) => {
      const values = { ...set.values };
      const sources = { ...set.sources };
      for (const field of BORROWED_VALUES) {
        values[field] = null;
        sources[field] = "unknown";
      }
      return { ...set, values, sources };
    }),
  };
  forOtherExercise.set(snapshot, shown);
  return shown as T;
}

export function capturedTargetFor(
  snapshot: ExerciseTargetSnapshot | null | undefined,
  set: { setNumber: number; side: string },
): TargetSet | undefined {
  if (!snapshot) return undefined;
  return snapshot.sets.find(
    (target) => target.setNumber === set.setNumber && target.side === set.side,
  );
}

/**
 * The exercise's target in one line for its header — "3 × 6",
 * "4 × 8 · 102.5 kg", "3 × 45 s". Read off the working sets captured at start,
 * counting a left/right pair once. A measurement the sets disagree on (a
 * pyramid's loads, say) is left out rather than shown for one set only, and
 * null means there is nothing all the sets share. How a set should feel is not
 * part of the line: it is rated after the set, never read off as a target.
 */
export function targetLine(
  snapshot: Pick<ExerciseTargetSnapshot, "sets"> | null | undefined,
  unit: EntryUnit,
): string | null {
  const working = (snapshot?.sets ?? []).filter(
    (set) => !set.isWarmup && set.side !== "right",
  );
  if (working.length === 0) return null;

  const shared = <K extends keyof TargetSet["values"]>(
    field: K,
  ): TargetSet["values"][K] | null => {
    const first = working[0]!.values[field];
    return working.every((set) => set.values[field] === first) ? first : null;
  };
  const load = (kg: number) => `${formatLoad(fromKilograms(kg, unit))} ${unit}`;

  const reps = shared("reps");
  const seconds = shared("durationSeconds");
  const metres = shared("distanceM");
  const loadKg = shared("loadKg");
  const addedKg = shared("addedLoadKg");
  const assistedKg = shared("assistedLoadKg");

  const each =
    reps !== null
      ? String(reps)
      : seconds !== null
        ? `${seconds} s`
        : metres !== null
          ? `${metres} m`
          : null;

  const parts = [
    each === null ? null : `${working.length} × ${each}`,
    loadKg === null || loadKg === 0 ? null : load(loadKg),
    addedKg === null || addedKg === 0 || addedKg === loadKg
      ? null
      : `+${load(addedKg)}`,
    assistedKg === null ? null : `${load(assistedKg)} assistance`,
  ].filter((part): part is string => part !== null);

  return parts.length === 0 ? null : parts.join(" · ");
}

/** Aggregate display explicitly names counts/ranges; lookup rows are never presented as complete history. */
export function previousSummaryCopy(
  summary: PreviousPerformanceSummary,
  unit: EntryUnit,
): string {
  const describe = (measurements: PreviousPerformanceSummary["measurements"]) => {
    const items: string[] = [];
    const names = {
      loadKg: "load",
      addedLoadKg: "added",
      assistedLoadKg: "assistance",
      bodyweightKg: "bodyweight",
      reps: "reps",
      durationSeconds: "seconds",
      distanceM: "metres",
      speedKmh: "km/h",
      inclinePct: "incline %",
    };
    // How past sets felt is stored in the summary but never printed as a range:
    // a rating is tapped after a set, not read off as a number to start from.
    for (const field of Object.keys(names) as (keyof typeof names)[]) {
      const observed = measurements[field];
      if (
        observed.observedCount === 0 ||
        observed.min === null ||
        observed.max === null
      )
        continue;
      const format = (value: number) =>
        field.endsWith("Kg")
          ? `${formatLoad(fromKilograms(value, unit))} ${unit}`
          : String(value);
      const range =
        observed.min === observed.max
          ? format(observed.min)
          : `${format(observed.min)}–${format(observed.max)}`;
      items.push(`${names[field]} ${range} (${observed.observedCount} rows)`);
    }
    return items.join("; ");
  };
  const sides = Object.entries(summary.sideCounts)
    .filter(([, count]) => count > 0)
    .map(([side, count]) => `${count} ${side}`)
    .join(", ");
  return `${summary.workingRows} working rows of ${summary.totalRows} total; aggregated${sides ? ` (${sides})` : ""}. ${(
    ["both", "left", "right"] as const
  )
    .filter((side) => summary.sideCounts[side] > 0)
    .map((side) => `${side}: ${describe(summary.sideMeasurements[side])}`)
    .join(". ")}`;
}
