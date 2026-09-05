/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/lib/onerm.test.js), licensed AGPL-3.0-or-later; see NOTICE.md.
 * Adapted: the best-of-a-session cases pass sets directly, and the cases over
 * openGym's whole store (series, all-time record) are not ported — nothing here
 * reads a trend yet.
 */
import { describe, expect, it } from "vitest";

import {
  FORMULAS,
  REP_CAP,
  bestEstimateOf,
  estimate1RM,
  type FormulaName,
} from "@/domain/progression/one-rm";

describe("estimate1RM", () => {
  it("returns the load unchanged for a single rep", () => {
    expect(estimate1RM(100, 1)).toBe(100);
    expect(estimate1RM(62.5, 1)).toBe(62.5);
  });

  it("matches Epley by hand across the usual rep ranges", () => {
    expect(estimate1RM(100, 5)).toBe(116.7); // 100 · (1 + 5/30)
    expect(estimate1RM(100, 10)).toBe(133.3);
    expect(estimate1RM(80, 8)).toBe(101.3);
    expect(estimate1RM(60, 3)).toBe(66);
  });

  it("rounds to one decimal", () => {
    expect(estimate1RM(101.25, 7)).toBe(124.9);
    expect(Number.isInteger(estimate1RM(100, 3)! * 10)).toBe(true);
  });

  it("refuses reps beyond the cap rather than guessing", () => {
    expect(estimate1RM(100, REP_CAP)).not.toBeNull();
    expect(estimate1RM(100, REP_CAP + 1)).toBeNull();
    expect(estimate1RM(60, 30)).toBeNull();
  });

  it("rejects invalid, zero and negative input", () => {
    expect(estimate1RM(0, 5)).toBeNull();
    expect(estimate1RM(-100, 5)).toBeNull();
    expect(estimate1RM(100, 0)).toBeNull();
    expect(estimate1RM(100, -3)).toBeNull();
    expect(estimate1RM(undefined, 5)).toBeNull();
    expect(estimate1RM(100, undefined)).toBeNull();
    expect(estimate1RM(NaN, 5)).toBeNull();
    expect(estimate1RM(Infinity, 5)).toBeNull();
    expect(estimate1RM("", "")).toBeNull();
  });

  it("accepts numeric strings, the shape a numeric column arrives in", () => {
    expect(estimate1RM("100", "5")).toBe(116.7);
  });

  it("offers the other documented formulas and agrees with them at low reps", () => {
    expect(estimate1RM(100, 5, "brzycki")).toBe(112.5);
    expect(estimate1RM(100, 5, "lombardi")).toBe(117.5);
    expect(Object.keys(FORMULAS)).toContain("epley");
  });

  it("keeps the formulas within a few percent up to 8 reps, and diverges most at the cap", () => {
    const names = Object.keys(FORMULAS) as FormulaName[];
    const spread = (reps: number) =>
      Math.max(...names.map((name) => estimate1RM(100, reps, name)!)) -
      Math.min(...names.map((name) => estimate1RM(100, reps, name)!));

    expect(spread(1)).toBe(0); // one rep is measured, not estimated
    for (let reps = 2; reps <= 8; reps++) expect(spread(reps)).toBeLessThan(6);

    const upTo: number[] = [];
    for (let reps = 1; reps < REP_CAP; reps++) upTo.push(spread(reps));
    // why REP_CAP exists
    expect(spread(REP_CAP)).toBeGreaterThan(Math.max(...upTo));
  });

  it("falls back to the default for an unknown formula name", () => {
    const unknown = "nope" as FormulaName;
    expect(estimate1RM(100, 5, unknown)).toBe(estimate1RM(100, 5));
  });
});

describe("bestEstimateOf", () => {
  it("picks the highest estimate, not the heaviest set", () => {
    const sets = [
      { weight: 100, reps: 5, done: true }, // 116.7
      { weight: 110, reps: 3, done: true }, // 121.0
      { weight: 120, reps: 1, done: true }, // 120.0
    ];
    expect(bestEstimateOf(sets)).toEqual({ estimate: 121, weight: 110, reps: 3 });
  });

  it("ignores sets that were never checked off", () => {
    const sets = [
      { weight: 100, reps: 5, done: true },
      { weight: 200, reps: 5, done: false },
    ];
    expect(bestEstimateOf(sets)?.weight).toBe(100);
  });

  it("returns null for timed and distance work, which carries no rep count", () => {
    expect(bestEstimateOf([{ seconds: 60, weight: 0, done: true }])).toBeNull();
    expect(bestEstimateOf([{ seconds: 60, weight: 20, done: true }])).toBeNull();
  });

  it("survives a missing or empty set list", () => {
    expect(bestEstimateOf(null)).toBeNull();
    expect(bestEstimateOf([])).toBeNull();
  });
});
