import { describe, expect, it } from "vitest";

import type {
  ExerciseTargetSnapshot,
  TargetSet,
} from "@/domain/workouts/exercise-target-snapshot";
import { freezePreviousPerformance } from "@/lib/workouts/freeze-previous-performance";
import {
  previousSummaryCopy,
  substituteRepRange,
  targetLine,
} from "@/lib/workouts/target-copy";

/**
 * The target an exercise's header states, read off the sets captured when the
 * workout started. It names only what every working set shares, so a line is
 * never true of one set and false of the next.
 */

type Values = TargetSet["values"];

const EMPTY: Values = {
  loadKg: null,
  addedLoadKg: null,
  assistedLoadKg: null,
  reps: null,
  durationSeconds: null,
  distanceM: null,
  speedKmh: null,
  inclinePct: null,
  rir: null,
  rpe: null,
};

function set(
  setNumber: number,
  values: Partial<Values>,
  extra: { side?: TargetSet["side"]; isWarmup?: boolean } = {},
): TargetSet {
  return {
    setNumber,
    side: extra.side ?? "both",
    isWarmup: extra.isWarmup ?? false,
    values: { ...EMPTY, ...values },
    sources: {
      loadKg: "plan",
      addedLoadKg: "plan",
      assistedLoadKg: "plan",
      reps: "plan",
      durationSeconds: "plan",
      distanceM: "plan",
      speedKmh: "plan",
      inclinePct: "plan",
      rir: "plan",
      rpe: "plan",
    },
  };
}

function snapshot(sets: TargetSet[]): ExerciseTargetSnapshot {
  return {
    version: 1,
    exerciseId: "00000000-0000-4000-8000-000000000001",
    plannedExerciseId: null,
    modality: null,
    manual: false,
    reason: null,
    previousSessionId: null,
    sets,
  };
}

describe("targetLine", () => {
  it("states sets and reps, and never an effort the sets carry", () => {
    const rated = [1, 2, 3].map((n) => set(n, { reps: 6, rir: 2 }));
    expect(targetLine(snapshot(rated), "kg")).toBe("3 × 6");

    const loaded = [1, 2, 3].map((n) => set(n, { reps: 6, loadKg: 60, rpe: 8 }));
    expect(targetLine(snapshot(loaded), "kg")).toBe("3 × 6 · 60 kg");
  });

  it("adds the load in the user's unit", () => {
    const sets = [1, 2, 3, 4].map((n) => set(n, { reps: 8, loadKg: 102.5 }));
    expect(targetLine(snapshot(sets), "kg")).toBe("4 × 8 · 102.5 kg");
  });

  it("counts a left/right pair as one set and skips warm-ups", () => {
    const sets = [
      set(1, { reps: 5, loadKg: 20 }, { isWarmup: true }),
      ...[2, 3].flatMap((n) => [
        set(n, { reps: 12, rpe: 8 }, { side: "left" }),
        set(n, { reps: 12, rpe: 8 }, { side: "right" }),
      ]),
    ];
    expect(targetLine(snapshot(sets), "kg")).toBe("2 × 12");
  });

  it("states a timed hold in seconds", () => {
    const sets = [1, 2, 3].map((n) => set(n, { durationSeconds: 45 }));
    expect(targetLine(snapshot(sets), "kg")).toBe("3 × 45 s");
  });

  it("leaves out a load the sets disagree on", () => {
    const sets = [
      set(1, { reps: 8, loadKg: 60 }),
      set(2, { reps: 8, loadKg: 65 }),
      set(3, { reps: 8, loadKg: 70 }),
    ];
    expect(targetLine(snapshot(sets), "kg")).toBe("3 × 8");
  });

  it("is null when nothing is captured or nothing is shared", () => {
    expect(targetLine(null, "kg")).toBeNull();
    expect(targetLine(snapshot([]), "kg")).toBeNull();
    expect(
      targetLine(snapshot([set(1, { reps: 8 }), set(2, { reps: 10 })]), "kg"),
    ).toBeNull();
  });
});

describe("previousSummaryCopy", () => {
  const previous = {
    exerciseId: "018f9c3a-0000-7000-8000-000000000001",
    sessionId: "018f9c3a-0000-7000-8000-000000000002",
    performedAt: "2026-08-25T18:00:00Z",
    sets: Array.from({ length: 240 }, (_, index) => ({
      setNumber: (index % 100) + 1,
      side: "both" as const,
      isWarmup: false,
      loadKg: "60",
      addedLoadKg: null,
      assistedLoadKg: null,
      bodyweightKg: null,
      reps: 8,
      durationSeconds: null,
      distanceM: null,
      speedKmh: null,
      inclinePct: null,
      rir: 2,
      rpe: "8",
      effortScale: (index % 2 === 0 ? "rir" : "rpe") as "rir" | "rpe",
      entryUnit: null,
    })),
  };

  it("names the load and reps range but never an RIR or RPE one", () => {
    const frozen = freezePreviousPerformance(previous);
    const summary = frozen.displayPreviousSummary!;

    // The stored evidence keeps its effort counts; only the text drops them.
    expect(summary.measurements.rir.observedCount).toBeGreaterThan(0);
    const text = previousSummaryCopy(summary, "kg");
    expect(text).toContain("240 working rows of 240 total; aggregated");
    expect(text).toContain("load 60 kg");
    expect(text).toContain("reps 8");
    expect(text).not.toMatch(/RIR|RPE/);
  });
});

describe("targetLine on a swapped exercise", () => {
  const range = { min: 8, max: 12 };

  it("states the plan's range when every working set's reps come from it", () => {
    const sets = [set(1, { reps: 8 }), set(2, { reps: 8 }), set(3, { reps: 8 })];
    expect(targetLine(snapshot(sets), "kg", range)).toBe("3 × 8–12");
  });

  it("names no range when a set has reps of its own", () => {
    const own = set(2, { reps: 10 });
    own.sources.reps = "individual";
    const sets = [set(1, { reps: 8 }), own, set(3, { reps: 8 })];
    // Sets that differ share no reps to state, as without a swap.
    expect(targetLine(snapshot(sets), "kg", range)).toBeNull();
  });

  it("states the single number when every set plans its own reps", () => {
    const sets = [set(1, { reps: 8 }), set(2, { reps: 8 })].map((entry) => ({
      ...entry,
      sources: { ...entry.sources, reps: "individual" as const },
    }));
    expect(targetLine(snapshot(sets), "kg", range)).toBe("2 × 8");
  });

  it("says what it always has with no range", () => {
    const sets = [set(1, { reps: 8 }), set(2, { reps: 8 })];
    expect(targetLine(snapshot(sets), "kg")).toBe("2 × 8");
    expect(targetLine(snapshot(sets), "kg", null)).toBe("2 × 8");
  });
});

describe("substituteRepRange", () => {
  const swapped = {
    exerciseId: "00000000-0000-4000-8000-000000000002",
    targetSnapshot: snapshot([set(1, { reps: 8 })]),
  };

  it("is the slot's range on a swapped exercise", () => {
    expect(substituteRepRange(swapped, { repMin: 8, repMax: 12 })).toEqual({
      min: 8,
      max: 12,
    });
  });

  it("is null for an exercise that was not swapped", () => {
    const own = { ...swapped, exerciseId: swapped.targetSnapshot.exerciseId };
    expect(substituteRepRange(own, { repMin: 8, repMax: 12 })).toBeNull();
  });

  it("is null for a range with equal ends, an open end or no plan row", () => {
    expect(substituteRepRange(swapped, { repMin: 10, repMax: 10 })).toBeNull();
    expect(substituteRepRange(swapped, { repMin: 8, repMax: null })).toBeNull();
    expect(substituteRepRange(swapped, { repMin: null, repMax: 12 })).toBeNull();
    expect(substituteRepRange(swapped, null)).toBeNull();
  });

  it("is null with no stored target", () => {
    expect(
      substituteRepRange(
        { ...swapped, targetSnapshot: null },
        { repMin: 8, repMax: 12 },
      ),
    ).toBeNull();
  });
});
