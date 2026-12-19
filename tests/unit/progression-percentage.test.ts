import { describe, expect, it } from "vitest";

import {
  NEEDS_REFERENCE_WHY,
  type ExerciseConfig,
} from "@/domain/progression/next-prescription";
import {
  DEFAULT_PERCENT_OF_MAX,
  DELOAD_AFTER,
  PERCENT_OF_MAX_BOUNDS,
} from "@/domain/progression/policies";
import { PLANNED_TARGET_BOUNDS } from "@/lib/cycles/plan-input";

import { ask, clean, hist, missed } from "./progression/reference-fixtures";

/**
 * Percentage of a maximum: every working set is a share of the best estimate
 * the log holds, and the share moves only when the estimate does.
 */

const squat = (overrides: Partial<ExerciseConfig> = {}): ExerciseConfig => ({
  policy: "percentage",
  mode: "reps",
  sets: 3,
  reps: 5,
  isUpper: true,
  referenceMaxKg: 100,
  ...overrides,
});

describe("percentage: the first session", () => {
  it("prescribes the default share of the estimate with no history at all", () => {
    const p = ask([], squat());

    expect(p).toMatchObject({ policy: "percentage", kind: "first", reps: 5 });
    // 75 % of 100 kg, already a loadable number.
    expect(p.weight).toBe(100 * DEFAULT_PERCENT_OF_MAX);
  });

  it("says a reference is needed rather than guessing one", () => {
    const p = ask([], squat({ referenceMaxKg: null }));

    expect(p).toEqual({
      policy: "percentage",
      kind: "first",
      why: NEEDS_REFERENCE_WHY,
    });
    expect(p.weight).toBeUndefined();
  });

  it("lets the training max the person set override the estimate", () => {
    const p = ask([], squat({ trainingMaxKg: 80 }));

    expect(p.weight).toBe(60);
  });
});

describe("percentage: up, hold and deload", () => {
  const table = [
    {
      name: "raises the reference by one step when every set is clean",
      entries: hist([clean(75)]),
      kind: "up",
      // (100 + 2.5) × 0.75 = 76.875, snapped up to the next loadable 2.5.
      weight: 77.5,
    },
    {
      name: "holds the same share after one short session",
      entries: hist([clean(75), missed(75)]),
      kind: "hold",
      weight: 75,
    },
    {
      name: "cuts the reference itself after two short sessions",
      entries: hist([missed(75), missed(75)]),
      kind: "deload",
      // 90 % of 100 kg is a 90 kg reference; 75 % of that is 67.5.
      weight: 67.5,
    },
  ] as const;

  for (const row of table) {
    it(row.name, () => {
      const p = ask([...row.entries], squat());

      expect(p.kind).toBe(row.kind);
      expect(p.weight).toBe(row.weight);
      expect(p.reps).toBe(5);
      expect(p.why?.[0]).toBeTruthy();
    });
  }

  it("deloads only after its own threshold, which is two", () => {
    expect(DELOAD_AFTER.percentage).toBe(2);
    expect(ask(hist([missed(75)]), squat()).kind).toBe("hold");
    expect(ask(hist([missed(75), missed(75)]), squat()).kind).toBe("deload");
  });
});

describe("percentage: the share itself", () => {
  it("works at the share the plan states", () => {
    expect(ask([], squat({ percentOfMax: 0.9 })).weight).toBe(90);
    expect(ask([], squat({ percentOfMax: 0.6 })).weight).toBe(60);
  });

  it("clamps a share that would prescribe a record or a warm-up", () => {
    expect(ask([], squat({ percentOfMax: 4 })).weight).toBe(
      100 * PERCENT_OF_MAX_BOUNDS.max,
    );
    expect(ask([], squat({ percentOfMax: 0.05 })).weight).toBe(
      100 * PERCENT_OF_MAX_BOUNDS.min,
    );
  });
});

describe("percentage: units and bounds", () => {
  it("snaps a share to the plate step of the unit being worked in", () => {
    // 100 kg reads as 220.45 lb; three quarters of that is 165.34, and the
    // nearest 5 lb a bar can actually hold is 165.
    expect(ask([], squat(), "lb").weight).toBe(165);
  });

  it("follows the exercise's own increment when the plan states one", () => {
    expect(ask(hist([clean(75)]), squat({ increment: 5 })).weight).toBe(80);
  });

  it("never leaves the bounds a plan row may store", () => {
    const cases = [
      ask([], squat()),
      ask(hist([clean(75)]), squat()),
      ask(hist([missed(75), missed(75)]), squat()),
      ask([], squat({ referenceMaxKg: 0.5, increment: 2.5 })),
    ];

    for (const p of cases) {
      expect(p.weight ?? 1).toBeGreaterThan(0);
      if (p.reps !== undefined) {
        expect(p.reps).toBeGreaterThanOrEqual(PLANNED_TARGET_BOUNDS.reps.min);
        expect(p.reps).toBeLessThanOrEqual(PLANNED_TARGET_BOUNDS.reps.max);
      }
      if (p.sets !== undefined) {
        expect(p.sets).toBeGreaterThanOrEqual(PLANNED_TARGET_BOUNDS.sets.min);
        expect(p.sets).toBeLessThanOrEqual(PLANNED_TARGET_BOUNDS.sets.max);
      }
    }
  });

  it("runs a timed exercise as time progression and leaves cardio alone", () => {
    expect(ask([], squat({ mode: "time", seconds: 45 }))).toMatchObject({
      policy: "time",
      kind: "first",
    });
    expect(ask([], squat({ mode: "cardio" })).kind).toBe("off");
  });
});
