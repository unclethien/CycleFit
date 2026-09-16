import { describe, expect, it } from "vitest";

import {
  formatHeight,
  fromCentimetres,
  isHeightInRange,
  MAX_HEIGHT_CM,
  MIN_HEIGHT_CM,
  toCentimetres,
} from "@/lib/workouts/height-units";

/**
 * The one crossing between the height a person types and the centimetres the
 * column holds. What is worth proving is that imperial entry is lossless and
 * that the bound the schema and the check constraint share is the one here.
 */

describe("toCentimetres", () => {
  it("rounds whole feet and inches to the nearest centimetre", () => {
    expect(toCentimetres(5, 10)).toBe(178);
    expect(toCentimetres(6, 0)).toBe(183);
    expect(toCentimetres(0, 70)).toBe(178);
  });
});

describe("fromCentimetres", () => {
  it("splits centimetres into feet and whole inches", () => {
    expect(fromCentimetres(178)).toEqual({ feet: 5, inches: 10 });
    expect(fromCentimetres(183)).toEqual({ feet: 6, inches: 0 });
  });

  it("keeps inches under a foot", () => {
    for (let cm = MIN_HEIGHT_CM; cm <= MAX_HEIGHT_CM; cm += 1) {
      const { inches } = fromCentimetres(cm);
      expect(inches).toBeGreaterThanOrEqual(0);
      expect(inches).toBeLessThan(12);
    }
  });

  it("is lossy the other way, which is the cost of one stored column", () => {
    // Two centimetre readings that share an inch. Someone who enters metric,
    // switches to imperial and saves stores the rounded one.
    expect(fromCentimetres(177)).toEqual({ feet: 5, inches: 10 });
    expect(fromCentimetres(178)).toEqual({ feet: 5, inches: 10 });
  });
});

describe("the imperial round trip", () => {
  it("returns every whole inch from 3 feet 11 to 8 feet 6 unchanged", () => {
    // An inch is 2.54 cm, so each whole-inch height owns its own centimetre and
    // nothing entered in imperial moves when it is read back.
    for (let totalInches = 47; totalInches <= 102; totalInches += 1) {
      const feet = Math.floor(totalInches / 12);
      const inches = totalInches % 12;
      expect(fromCentimetres(toCentimetres(feet, inches))).toEqual({ feet, inches });
    }
  });
});

describe("isHeightInRange", () => {
  it("accepts the bounds and ordinary heights", () => {
    expect(isHeightInRange(MIN_HEIGHT_CM)).toBe(true);
    expect(isHeightInRange(MAX_HEIGHT_CM)).toBe(true);
    expect(isHeightInRange(178)).toBe(true);
  });

  it("refuses what is outside them", () => {
    expect(isHeightInRange(119)).toBe(false);
    expect(isHeightInRange(261)).toBe(false);
    // The typo classes the bounds exist for: a missing digit, an extra one,
    // and inches typed into the centimetres field.
    expect(isHeightInRange(17)).toBe(false);
    expect(isHeightInRange(1750)).toBe(false);
    expect(isHeightInRange(70)).toBe(false);
  });

  it("refuses a fraction, because the column is an integer", () => {
    expect(isHeightInRange(177.5)).toBe(false);
  });
});

describe("formatHeight", () => {
  it("renders both systems", () => {
    expect(formatHeight(178, "metric")).toBe("178 cm");
    expect(formatHeight(178, "imperial")).toBe("5′10″");
    expect(formatHeight(183, "imperial")).toBe("6′0″");
  });
});
