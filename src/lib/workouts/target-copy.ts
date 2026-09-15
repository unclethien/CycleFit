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
