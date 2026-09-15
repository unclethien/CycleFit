import { frozenPreviousLookupSchema } from "@/domain/workouts/exercise-target-snapshot";
import { expect, it } from "vitest";
import { freezePreviousPerformance } from "@/lib/workouts/freeze-previous-performance";
import { resolveDisplayedTargets } from "@/lib/workouts/set-entry";
import type { SnapshotTodayPlanPayload } from "@/lib/workouts/snapshot";

type Planned = SnapshotTodayPlanPayload["plannedExercises"][number];
it("preserves every future side/role/number lookup without retaining an unbounded history", () => {
  const previous = {
    exerciseId: "018f9c3a-0000-7000-8000-000000000001",
    sessionId: "018f9c3a-0000-7000-8000-000000000002",
    performedAt: "2026-08-25T18:00:00Z",
    sets: Array.from({ length: 1500 }, (_, index) => ({
      setNumber: (index % 100) + 1,
      side: (["both", "left", "right"] as const)[index % 3]!,
      isWarmup: index % 2 === 0,
      loadKg: index === 0 ? "0.00000001" : String(index % 500),
      addedLoadKg: null,
      assistedLoadKg: null,
      bodyweightKg: null,
      reps: index % 30,
      durationSeconds: null,
      distanceM: null,
      speedKmh: null,
      inclinePct: null,
      rir: 2,
      rpe: "8",
      effortScale: ([null, "rir", "rpe"] as const)[index % 3]!,
      entryUnit: null,
    })),
  };
  const original = { previousPerformance: previous } as Planned;
  const frozen = freezePreviousPerformance(previous);
  const resumed = {
    ...original,
    previousPerformance: frozen.displayPreviousPerformance,
    previousSetLookup: frozen.previousSetLookup,
  };
  expect(frozenPreviousLookupSchema.safeParse(frozen.previousSetLookup).success).toBe(
    true,
  );
  expect(frozen.previousSetLookup!.sets.length).toBeLessThanOrEqual(606);
  expect(frozen.displayPreviousPerformance).toBeNull();
  expect(frozen.displayPreviousSummary!.totalRows).toBe(1500);
  expect(frozen.displayPreviousSummary!.measurements.rir.observedCount).toBe(
    previous.sets.filter((set) => !set.isWarmup && set.effortScale === "rir").length,
  );
  expect(frozen.displayPreviousSummary!.sideMeasurements.left.loadKg.min).toBe(1);
  expect(
    frozen.displayPreviousSummary!.sideMeasurements.left.loadKg.observedCount,
  ).toBe(previous.sets.filter((set) => !set.isWarmup && set.side === "left").length);

  for (const side of ["both", "left", "right"] as const)
    for (const isWarmup of [false, true])
      for (let setNumber = 1; setNumber <= 100; setNumber++) {
        expect(
          resolveDisplayedTargets({ planned: resumed, setNumber, side, isWarmup }),
        ).toEqual(
          resolveDisplayedTargets({ planned: original, setNumber, side, isWarmup }),
        );
      }
});
