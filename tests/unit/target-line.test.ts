import { describe, expect, it } from "vitest";

import type {
  ExerciseTargetSnapshot,
  TargetSet,
} from "@/domain/workouts/exercise-target-snapshot";
import { freezePreviousPerformance } from "@/lib/workouts/freeze-previous-performance";
import { previousSummaryCopy, targetLine } from "@/lib/workouts/target-copy";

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

  it("says a tempo every set shares as part of the target", () => {
    const sets = snapshot([
      set(1, { reps: 8, loadKg: 60 }),
      set(2, { reps: 8, loadKg: 60 }),
    ]);
    expect(targetLine(sets, "kg", null, "compact", "3010")).toBe(
      "2 × 8 · 60 kg · Tempo 3010",
    );
    expect(targetLine(sets, "kg", null, "spoken", "3010")).toBe(
      "2 sets of 8 at 60 kilograms at tempo 3 0 1 0",
    );
    expect(targetLine(snapshot([]), "kg", null, "compact", "3010")).toBe("Tempo 3010");
    expect(targetLine(snapshot([]), "kg", null, "compact", null)).toBeNull();
  });

  it("adds the load in the user's unit", () => {
    const sets = [1, 2, 3, 4].map((n) => set(n, { reps: 8, loadKg: 102.5 }));
    expect(targetLine(snapshot(sets), "kg")).toBe("4 × 8 · 102.5 kg");
  });

  it("counts a left/right pair as one set said each side, and warm-ups apart", () => {
    const sets = [
      set(1, { reps: 5, loadKg: 20 }, { isWarmup: true }),
      ...[2, 3].flatMap((n) => [
        set(n, { reps: 12, rpe: 8 }, { side: "left" }),
        set(n, { reps: 12, rpe: 8 }, { side: "right" }),
      ]),
    ];
    expect(targetLine(snapshot(sets), "kg")).toBe("2 × 12 · 1 warm-up set · each side");
    expect(targetLine(snapshot(sets), "kg", null, "spoken")).toBe(
      "2 sets of 12, after 1 warm-up set, each side",
    );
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

  it("is null when nothing is captured or the sets name nothing", () => {
    expect(targetLine(null, "kg")).toBeNull();
    expect(targetLine(snapshot([]), "kg")).toBeNull();
    expect(targetLine(snapshot([set(1, {}), set(2, {})]), "kg")).toBeNull();
  });

  it("writes reps that differ set by set as a ladder", () => {
    const sets = [15, 12, 10, 10].map((reps, index) => set(index + 1, { reps }));
    expect(targetLine(snapshot(sets), "kg")).toBe("15 / 12 / 10 / 10 reps");
    expect(targetLine(snapshot(sets), "kg", null, "spoken")).toBe(
      "4 sets: 15, 12, 10 and 10 reps",
    );
  });

  it("states the plan's reps when last time's counts are only where the cells start", () => {
    const sets = [6, 6, 5].map((reps, index) => {
      const entry = set(index + 1, { reps, loadKg: 95 });
      entry.sources.reps = "previous";
      return entry;
    });
    expect(targetLine(snapshot(sets), "kg", { min: 5, max: 8 })).toBe(
      "3 × 5–8 · 95 kg",
    );
    expect(targetLine(snapshot(sets), "kg", { min: 5, max: 5 })).toBe("3 × 5 · 95 kg");
    // With no plan reps to state, differing counts from last time are no ladder.
    expect(targetLine(snapshot(sets), "kg")).toBe("95 kg");
  });

  it("states the plan's range when the reps are its start taken from the plan", () => {
    const sets = [1, 2, 3, 4].map((n) => set(n, { reps: 10 }));
    expect(targetLine(snapshot(sets), "kg", { min: 10, max: 15 })).toBe("4 × 10–15");
    expect(targetLine(snapshot(sets), "kg", { min: 10, max: null })).toBe("4 × 10+");
    const stepped = sets.map((entry) => ({
      ...entry,
      sources: { ...entry.sources, reps: "progression" as const },
    }));
    expect(targetLine(snapshot(stepped), "kg", { min: 10, max: 15 })).toBe("4 × 10");
  });

  it("says the line for a screen reader in words", () => {
    const sets = [1, 2, 3].map((n) => set(n, { reps: 8, loadKg: 60 }));
    expect(targetLine(snapshot(sets), "kg", { min: 8, max: 12 }, "spoken")).toBe(
      "3 sets of 8 to 12 at 60 kilograms",
    );
    expect(targetLine(snapshot(sets), "lb", null, "full")).toBe(
      "3 sets of 8 at 132.3 lb",
    );
  });

  it("writes added and assisted load", () => {
    const added = [1, 2].map((n) => set(n, { reps: 8, addedLoadKg: 10 }));
    expect(targetLine(snapshot(added), "kg")).toBe("2 × 8 · +10 kg");
    const assisted = [1, 2].map((n) => set(n, { reps: 8, assistedLoadKg: 20 }));
    expect(targetLine(snapshot(assisted), "kg")).toBe("2 × 8 · 20 kg assistance");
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

  it("names no range when a set has reps of its own, and reads the sets as a ladder", () => {
    const own = set(2, { reps: 10 });
    own.sources.reps = "individual";
    const sets = [set(1, { reps: 8 }), own, set(3, { reps: 8 })];
    expect(targetLine(snapshot(sets), "kg", range)).toBe("8 / 10 / 8 reps");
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
