import { describe, expect, it } from "vitest";

import {
  entryUnitFor,
  formatLoad,
  fromKilograms,
  loadFromText,
  loadIncrement,
  snapToLoadQuantum,
  toKilograms,
} from "@/lib/workouts/load-units";

/**
 * The one crossing between what a person types and what the column stores.
 *
 * `load_kg` is `numeric(6,2)`, so every load a user enters in pounds makes a
 * lossy trip. What has to hold is that the trip is invisible: the number they
 * typed is the number they see, and pressing + fifty times lands exactly where
 * counting by fives says it should. Both are asserted exhaustively rather than
 * by example, because a rounding rule that is right for 135 and wrong for 137.5
 * is the kind of thing a spot check misses.
 */

describe("toKilograms", () => {
  it("rounds to the two decimals the column stores", () => {
    expect(toKilograms(135, "lb")).toBe(61.23);
    expect(toKilograms(100.006, "kg")).toBe(100.01);
  });

  it("leaves kilograms alone", () => {
    expect(toKilograms(61.23, "kg")).toBe(61.23);
  });
});

describe("the round trip", () => {
  /**
   * Every real loading, not a sample of them.
   *
   * 0.05 lb is a pair of quarter-pound microplates — finer than any barbell is
   * actually loaded — and 500 lb is past anything this app will see. The
   * storage quantum of 0.01 kg is about 0.011 lb, so a value lands within half
   * of that of where it started and the snap recovers it exactly.
   */
  it("returns every multiple of 0.05 lb up to 500 unchanged", () => {
    const mismatches: number[] = [];

    for (let step = 1; step <= 10_000; step += 1) {
      const pounds = Math.round(step * 0.05 * 100) / 100;
      if (fromKilograms(toKilograms(pounds, "lb"), "lb") !== pounds) {
        mismatches.push(pounds);
      }
    }

    expect(mismatches).toEqual([]);
  });

  it("returns every quarter kilogram up to 500 unchanged", () => {
    const mismatches: number[] = [];

    for (let step = 1; step <= 2_000; step += 1) {
      const kg = Math.round(step * 0.25 * 100) / 100;
      if (fromKilograms(toKilograms(kg, "kg"), "kg") !== kg) mismatches.push(kg);
    }

    expect(mismatches).toEqual([]);
  });

  /**
   * Fifty presses of the + button.
   *
   * The guarantee is structural rather than lucky: the working value is the
   * display number, so each press produces an independent conversion instead of
   * converting a converted value. Were the stepper to increment the stored
   * kilograms, this is the test that would catch it.
   */
  it("does not drift across a long stepper sequence", () => {
    const increment = loadIncrement({ unitSystem: "imperial" });
    let pounds = 45;

    for (let press = 0; press < 50; press += 1) {
      pounds = Math.round((pounds + increment) * 100) / 100;
      expect(fromKilograms(toKilograms(pounds, "lb"), "lb")).toBe(pounds);
    }

    expect(pounds).toBe(295);
  });

  it("costs at most a twentieth of a pound on a value between the steps", () => {
    // Honest about the lossy case rather than pretending it does not exist: a
    // hand-typed value off the 0.05 grid comes back to the nearest point on it.
    expect(fromKilograms(toKilograms(135.13, "lb"), "lb")).toBe(135.1);
  });
});

describe("loadIncrement", () => {
  it("is a pair of the smallest plate a gym actually owns", () => {
    expect(loadIncrement({ unitSystem: "imperial" })).toBe(5);
    expect(loadIncrement({ unitSystem: "metric" })).toBe(2.5);
  });
});

describe("entryUnitFor", () => {
  it("maps the onboarding choice to the unit recorded on a set", () => {
    expect(entryUnitFor("imperial")).toBe("lb");
    expect(entryUnitFor("metric")).toBe("kg");
  });
});

describe("loadFromText", () => {
  it("reads the numeric text the snapshot carries", () => {
    expect(loadFromText("61.23", "lb")).toBe(135);
    expect(loadFromText("52.50", "kg")).toBe(52.5);
  });

  it("is null for a set with no load recorded", () => {
    expect(loadFromText(null, "lb")).toBeNull();
  });

  it("is null rather than NaN for text that is not a number", () => {
    // A snapshot can outlive the build that wrote it, so a value this build
    // does not understand has to degrade to "nothing recorded" rather than to
    // a NaN that renders as an empty box the stepper then cannot move.
    expect(loadFromText("heavy", "lb")).toBeNull();
  });
});

describe("formatLoad", () => {
  it("drops trailing zeros, because 135.00 lb reads as noise", () => {
    expect(formatLoad(135)).toBe("135");
    expect(formatLoad(52.5)).toBe("52.5");
    expect(formatLoad(61.23)).toBe("61.23");
  });
});

describe("snapToLoadQuantum", () => {
  it("lands on a multiple of the quantum without float residue", () => {
    expect(snapToLoadQuantum(135.04)).toBe(135.05);
    expect(snapToLoadQuantum(135.02)).toBe(135);
    expect(snapToLoadQuantum(0.1 + 0.2)).toBe(0.3);
  });

  it("agrees with the pound reading of a stored kilogram value", () => {
    // The prescription and the set read back from the column go through the
    // same snap, so they cannot disagree by a rounding step.
    for (let pounds = 5; pounds <= 500; pounds += 2.5) {
      const stored = toKilograms(pounds, "lb");
      expect(fromKilograms(stored, "lb")).toBe(snapToLoadQuantum(pounds));
    }
  });
});
