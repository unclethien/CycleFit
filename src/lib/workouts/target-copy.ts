import type {
  ExerciseTargetSnapshot,
  TargetSet,
  PreviousPerformanceSummary,
} from "@/domain/workouts/exercise-target-snapshot";
import { formatLoad, fromKilograms, type EntryUnit } from "./load-units";

export function capturedTargetFor(
  snapshot: ExerciseTargetSnapshot | null | undefined,
  set: { setNumber: number; side: string },
): TargetSet | undefined {
  if (!snapshot) return undefined;
  return snapshot.sets.find(
    (target) => target.setNumber === set.setNumber && target.side === set.side,
  );
}

export function capturedTargetSummary(
  snapshot: ExerciseTargetSnapshot,
  unit: EntryUnit,
): string {
  const descriptions = snapshot.sets
    .filter((set) => !set.isWarmup)
    .map((set) => {
      const value = set.values;
      const load = (kg: number) => `${formatLoad(fromKilograms(kg, unit))} ${unit}`;
      return (
        [
          value.loadKg === null ? null : load(value.loadKg),
          value.addedLoadKg === null || value.addedLoadKg === value.loadKg
            ? null
            : `+${load(value.addedLoadKg)}`,
          value.assistedLoadKg === null
            ? null
            : `${load(value.assistedLoadKg)} assistance`,
          value.reps === null ? null : `${value.reps} reps`,
          value.durationSeconds === null ? null : `${value.durationSeconds}s`,
          value.distanceM === null ? null : `${value.distanceM} m`,
        ]
          .filter(Boolean)
          .join(" × ") || "Unknown"
      );
    });
  const unique = [...new Set(descriptions)];
  return unique.length === 1 ? unique[0]! : unique.join("; ");
}

/**
 * The exercise's target in one line for its header — "3 × 6 · RIR 2",
 * "4 × 8 · 102.5 kg", "3 × 45 s". Read off the working sets captured at start,
 * counting a left/right pair once. A measurement the sets disagree on (a
 * pyramid's loads, say) is left out rather than shown for one set only, and
 * null means there is nothing all the sets share.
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
  const rir = shared("rir");
  const rpe = shared("rpe");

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
    rir !== null ? `RIR ${rir}` : rpe !== null ? `RPE ${rpe}` : null,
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
      rir: "RIR",
      rpe: "RPE",
    };
    for (const field of Object.keys(
      summary.measurements,
    ) as (keyof typeof summary.measurements)[]) {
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
