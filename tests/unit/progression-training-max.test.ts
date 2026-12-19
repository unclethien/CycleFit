import { describe, expect, it } from "vitest";

import {
  NEEDS_REFERENCE_WHY,
  type ExerciseConfig,
} from "@/domain/progression/next-prescription";
import { trainingMaxOf, TRAINING_MAX_FACTOR } from "@/domain/progression/one-rm";
import { DEFAULT_TM_WORK_PERCENT, DELOAD_AFTER } from "@/domain/progression/policies";
import { PLANNED_TARGET_BOUNDS } from "@/lib/cycles/plan-input";

import { ask, clean, hist, missed } from "./progression/reference-fixtures";

/**
 * Training max percentages: the same share rule as `percentage`, over a
 * number that is deliberately below a true maximum — either the one the person
 * set or nine tenths of the best estimate in the log.
 */

const press = (overrides: Partial<ExerciseConfig> = {}): ExerciseConfig => ({
  policy: "tm",
  mode: "reps",
  sets: 3,
  reps: 5,
  isUpper: true,
  referenceMaxKg: 100,
  ...overrides,
});

describe("trainingMaxOf", () => {
  it("discounts an estimate by a tenth", () => {
    expect(TRAINING_MAX_FACTOR).toBe(0.9);
    expect(trainingMaxOf(100)).toBe(90);
    expect(trainingMaxOf({ estimate: 120, weight: 100, reps: 5 })).toBe(108);
    expect(trainingMaxOf(100, 0.85)).toBe(85);
  });

  it("has no answer without a reference", () => {
    expect(trainingMaxOf(null)).toBeNull();
    expect(trainingMaxOf(undefined)).toBeNull();
    expect(trainingMaxOf(0)).toBeNull();
    expect(trainingMaxOf(-50)).toBeNull();
    expect(trainingMaxOf(Number.NaN)).toBeNull();
    expect(trainingMaxOf(100, 0)).toBeNull();
  });
});

describe("training max: the first session", () => {
  it("derives the training max from the estimate when none is set", () => {
    const p = ask([], press());

    expect(p).toMatchObject({ policy: "tm", kind: "first", reps: 5 });
    // 90 % of 100 kg is a 90 kg training max; 90 % of that is 81, and 80 is
    // the nearest weight the bar can hold.
    expect(p.weight).toBe(80);
    expect(DEFAULT_TM_WORK_PERCENT).toBe(0.9);
  });

  it("uses the training max the person set as it stands", () => {
    expect(ask([], press({ trainingMaxKg: 100 })).weight).toBe(90);
    // And ignores the estimate entirely, however good a day the log had.
    expect(ask([], press({ trainingMaxKg: 100, referenceMaxKg: 200 })).weight).toBe(90);
  });

  it("says a reference is needed when there is neither", () => {
    expect(ask([], press({ referenceMaxKg: null }))).toEqual({
      policy: "tm",
      kind: "first",
      why: NEEDS_REFERENCE_WHY,
    });
  });
});

describe("training max: up, hold and deload", () => {
  const table = [
    {
      name: "moves the training max up a step after a clean session",
      entries: hist([clean(80)]),
      kind: "up",
      weight: 82.5,
    },
    {
      name: "holds after one short session",
      entries: hist([missed(80)]),
      kind: "hold",
      weight: 80,
    },
    {
      name: "cuts the training max by a tenth after two",
      entries: hist([missed(80), missed(80)]),
      kind: "deload",
      // 90 kg training max back to 80, worked at 90 %.
      weight: 72.5,
    },
  ] as const;

  for (const row of table) {
    it(row.name, () => {
      const p = ask([...row.entries], press());

      expect(p.kind).toBe(row.kind);
      expect(p.weight).toBe(row.weight);
      expect(p.why?.[0]).toBeTruthy();
    });
  }

  it("names the training max wherever the reference itself moved", () => {
    // The noun rides along as an argument, so one rule serves both policies:
    // where this says "training max", `percentage` says "estimated max".
    expect(ask(hist([clean(80)]), press()).why).toContain("training max");
    expect(ask(hist([missed(80), missed(80)]), press()).why).toContain("training max");
  });

  it("deloads after two misses, not three", () => {
    expect(DELOAD_AFTER.tm).toBe(2);
  });

  it("works at the share the plan states over the training max", () => {
    expect(ask([], press({ percentOfMax: 0.75 })).weight).toBe(67.5);
  });
});

describe("training max: units and bounds", () => {
  it("snaps to the plate step of the unit being worked in", () => {
    // A 90 kg training max is 198.4 lb; 90 % of it is 178.6, and the nearest
    // 5 lb is 180.
    expect(ask([], press(), "lb").weight).toBe(180);
  });

  it("never leaves the bounds a plan row may store", () => {
    for (const p of [
      ask([], press()),
      ask(hist([clean(80)]), press()),
      ask(hist([missed(80), missed(80)]), press()),
      ask([], press({ referenceMaxKg: 1 })),
    ]) {
      expect(p.weight ?? 1).toBeGreaterThan(0);
      if (p.reps !== undefined) {
        expect(p.reps).toBeLessThanOrEqual(PLANNED_TARGET_BOUNDS.reps.max);
        expect(p.reps).toBeGreaterThanOrEqual(PLANNED_TARGET_BOUNDS.reps.min);
      }
    }
  });

  it("runs a timed exercise as time progression", () => {
    expect(ask([], press({ mode: "time", seconds: 45 }))).toMatchObject({
      policy: "time",
      kind: "first",
    });
  });
});
