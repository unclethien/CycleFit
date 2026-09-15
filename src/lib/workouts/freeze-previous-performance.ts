import type { SnapshotTodayPlanPayload } from "./snapshot";
import type { PreviousPerformanceSummary } from "@/domain/workouts/exercise-target-snapshot";

type Previous = NonNullable<
  SnapshotTodayPlanPayload["plannedExercises"][number]["previousPerformance"]
>;

/** Complete small sessions; all-row statistics plus exact lookup representatives for larger ones. */
export function freezePreviousPerformance(previous: Previous | null): {
  displayPreviousPerformance: Previous | null;
  displayPreviousSummary?: PreviousPerformanceSummary;
  previousSetLookup?: Previous;
} {
  if (
    previous === null ||
    (previous.sets.length <= 200 &&
      new TextEncoder().encode(JSON.stringify(previous)).byteLength <= 32768)
  )
    return { displayPreviousPerformance: structuredClone(previous) };
  const first = new Map<string, number>();
  const last = new Map<string, number>();
  previous.sets.forEach((set, index) => {
    const sideRole = `${set.isWarmup}:${set.side}`;
    const identity = `${sideRole}:${set.setNumber}`;
    if (set.setNumber >= 1 && set.setNumber <= 100 && !first.has(identity))
      first.set(identity, index);
    last.set(sideRole, index);
  });
  // Keeping original order preserves both first matching number and last-row fallback.
  // The last row of either role is necessarily retained as its side's last row too.
  const indices = [...new Set([...first.values(), ...last.values()])].sort(
    (a, b) => a - b,
  );
  const working = previous.sets.filter((set) => !set.isWarmup);
  const measure = (
    field: keyof PreviousPerformanceSummary["measurements"],
    side?: "both" | "left" | "right",
  ) => {
    let observedCount = 0;
    let min: number | null = null;
    let max: number | null = null;
    for (const set of working) {
      if (side !== undefined && set.side !== side) continue;
      if ((field === "rir" || field === "rpe") && set.effortScale !== field) continue;
      const raw = set[field];
      if (raw === null) continue;
      const value = Number(raw);
      observedCount++;
      min = min === null ? value : Math.min(min, value);
      max = max === null ? value : Math.max(max, value);
    }
    return { observedCount, min, max };
  };
  const measures = (side?: "both" | "left" | "right") => ({
    loadKg: measure("loadKg", side),
    addedLoadKg: measure("addedLoadKg", side),
    assistedLoadKg: measure("assistedLoadKg", side),
    bodyweightKg: measure("bodyweightKg", side),
    reps: measure("reps", side),
    durationSeconds: measure("durationSeconds", side),
    distanceM: measure("distanceM", side),
    speedKmh: measure("speedKmh", side),
    inclinePct: measure("inclinePct", side),
    rir: measure("rir", side),
    rpe: measure("rpe", side),
  });
  const measurements = measures();
  return {
    displayPreviousPerformance: null,
    previousSetLookup: {
      ...previous,
      sets: indices.map((index) => {
        const row = structuredClone(previous.sets[index]!);
        for (const field of [
          "loadKg",
          "addedLoadKg",
          "assistedLoadKg",
          "bodyweightKg",
          "distanceM",
          "speedKmh",
          "inclinePct",
          "rpe",
        ] as const)
          if (row[field] !== null) row[field] = String(Number(row[field]));
        return row;
      }),
    },
    displayPreviousSummary: {
      version: 1,
      exerciseId: previous.exerciseId,
      sessionId: previous.sessionId,
      performedAt: previous.performedAt,
      totalRows: previous.sets.length,
      workingRows: working.length,
      sideCounts: {
        both: working.filter((set) => set.side === "both").length,
        left: working.filter((set) => set.side === "left").length,
        right: working.filter((set) => set.side === "right").length,
      },
      sideMeasurements: {
        both: measures("both"),
        left: measures("left"),
        right: measures("right"),
      },
      bestWorkingLoadKg: measurements.loadKg.max,
      measurements,
    },
  };
}
