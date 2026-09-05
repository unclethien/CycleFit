/*
 * Edge case and boundary value tests for the progression engine.
 * These tests verify behavior at extremes: empty data, very small/large values,
 * mixed valid/invalid inputs, and mode transitions.
 */

import { describe, expect, it } from "vitest";

import {
  estimate1RM,
  bestEstimateOf,
  type FormulaName,
} from "@/domain/progression/one-rm";
import {
  readSession,
  sessionsFor,
  nextPrescription,
  type ExerciseConfig,
  type LoggedEntry,
  type SessionTarget,
  type LoggedSet,
} from "@/domain/progression/next-prescription";
import {
  avgRir,
  capEffort,
  rirOf,
  stepEffort,
  toScale,
  EFFORT,
} from "@/domain/progression/effort";

describe("estimate1RM edge cases", () => {
  it("handles numeric strings with leading/trailing whitespace", () => {
    // Number() coerces strings, including ones with whitespace
    expect(estimate1RM(" 100 ", "5")).toBe(116.7);
    expect(estimate1RM("100.5 ", " 5 ")).toBe(estimate1RM(100.5, 5));
  });

  it("returns null for strings that Number() converts to NaN", () => {
    expect(estimate1RM("not a number", "5")).toBeNull();
    expect(estimate1RM("12.34.56", "5")).toBeNull();
  });

  it("accepts strings with leading zeros", () => {
    expect(estimate1RM("00100", "05")).toBe(116.7);
  });

  it("handles very small weights just above zero", () => {
    const tiny = estimate1RM(0.1, 5);
    expect(tiny).not.toBeNull();
    expect(tiny).toBeGreaterThan(0);
  });

  it("handles very large weights without overflow", () => {
    const huge = estimate1RM(1000, 5);
    expect(huge).not.toBeNull();
    expect(huge).toBeLessThanOrEqual(1000 * 2); // sanity check
  });

  it("handles reps at exactly the boundary", () => {
    // At the boundary: REP_CAP = 12, so 12 should work, 13 should not
    expect(estimate1RM(100, 12)).not.toBeNull();
    expect(estimate1RM(100, 12.9)).toBeNull(); // rounds to 13
  });

  it("rejects rep counts beyond the cap even if they round down", () => {
    // 12.4 > 12 so it's rejected before rounding
    expect(estimate1RM(100, 12.4)).toBeNull();
    // Exactly 12 works
    expect(estimate1RM(100, 12)).not.toBeNull();
    // 12.01 is still > 12 so rejected
    expect(estimate1RM(100, 12.01)).toBeNull();
  });

  it("rounds consistently across different weights", () => {
    const r1 = estimate1RM(100, 5);
    const r2 = estimate1RM(200, 5);
    // Both should round to one decimal
    expect(Number.isInteger(r1! * 10)).toBe(true);
    expect(Number.isInteger(r2! * 10)).toBe(true);
  });

  it("is formula-independent at 1 rep", () => {
    const formulas = ["epley", "brzycki", "lombardi"] as const;
    const w = 100;
    const estimates = formulas.map((f) => estimate1RM(w, 1, f));
    // All should return the weight unchanged for 1 rep
    expect(estimates).toEqual([100, 100, 100]);
  });

  it("handles negative reps explicitly", () => {
    expect(estimate1RM(100, -5)).toBeNull();
  });

  it("handles negative weights explicitly", () => {
    expect(estimate1RM(-100, 5)).toBeNull();
  });

  it("falls back to default formula for unknown formula name", () => {
    const unknown = "unknown" as FormulaName;
    expect(estimate1RM(100, 5, unknown)).toBe(estimate1RM(100, 5, "epley"));
  });
});

describe("bestEstimateOf edge cases", () => {
  it("returns null for a set list with only undone sets", () => {
    const sets: LoggedSet[] = [
      { weight: 100, reps: 5, done: false },
      { weight: 110, reps: 3, done: false },
    ];
    expect(bestEstimateOf(sets)).toBeNull();
  });

  it("handles sets with zero reps", () => {
    const sets: LoggedSet[] = [
      { weight: 100, reps: 0, done: true },
      { weight: 100, reps: 5, done: true },
    ];
    // Zero reps should not produce an estimate
    expect(bestEstimateOf(sets)?.reps).toBe(5);
  });

  it("ignores sets with missing weight or reps", () => {
    const sets: LoggedSet[] = [
      { weight: undefined, reps: 5, done: true },
      { weight: 100, reps: undefined, done: true },
      { weight: 100, reps: 5, done: true },
    ];
    // Should pick the complete set
    expect(bestEstimateOf(sets)?.weight).toBe(100);
  });

  it("rounds rep counts in the result", () => {
    const sets: LoggedSet[] = [{ weight: 100, reps: 5.7, done: true }];
    const best = bestEstimateOf(sets);
    expect(best?.reps).toBe(6); // 5.7 rounds to 6
  });
});

describe("readSession edge cases", () => {
  it("handles a session with zero sets", () => {
    const session = readSession({
      date: "2026-01-01",
      target: { sets: 3, reps: 5 },
      sets: [],
    });
    expect(session.ok).toBe(false); // No sets = miss
    if (session.mode === "reps") {
      expect(session.low).toBe(0);
      expect(session.amrap).toBe(0);
    }
  });

  it("handles a session where some sets are done and some are not", () => {
    const session = readSession({
      date: "2026-01-01",
      target: { sets: 3, reps: 5 },
      sets: [
        { weight: 60, reps: 5, done: true },
        { weight: 60, reps: 5, done: false }, // counts as 0 reps
        { weight: 60, reps: 6, done: true },
      ],
    });
    // Only done sets count toward ok/low/amrap, but undone sets are 0
    expect(session.ok).toBe(false); // Not all sets done
    if (session.mode === "reps") {
      expect(session.low).toBe(0); // Undone set is 0, which is the minimum
      expect(session.amrap).toBe(6); // Last value in the reps array
    }
  });

  it("handles sets with null/undefined weight", () => {
    const session = readSession({
      date: "2026-01-01",
      target: { sets: 2, reps: 5 },
      sets: [
        { weight: undefined, reps: 5, done: true },
        { weight: null, reps: 5, done: true },
      ],
    });
    expect(session.weight).toBe(0); // All undefined/null weights become 0
  });

  it("handles negative reps in logged sets", () => {
    const session = readSession({
      date: "2026-01-01",
      target: { sets: 3, reps: 5 },
      sets: [
        { weight: 60, reps: 5, done: true },
        { weight: 60, reps: -3, done: true },
        { weight: 60, reps: 5, done: true },
      ],
    });
    // Negative rep counts treated as actual negative values
    expect(session.ok).toBe(false);
    if (session.mode === "reps") {
      expect(session.low).toBe(-3);
    }
  });

  it("handles timed session with no goal duration", () => {
    const session = readSession({
      date: "2026-01-01",
      target: { sets: 2, mode: "time" },
      sets: [
        { seconds: 45, done: true },
        { seconds: 50, done: true },
      ],
    });
    expect(session.mode).toBe("time");
    if (session.mode === "time") {
      expect(session.goal).toBe(0); // Missing goal
      expect(session.ok).toBe(false); // goal > 0 required
    }
  });

  it("handles timed session with null seconds", () => {
    const session = readSession({
      date: "2026-01-01",
      target: { sets: 2, seconds: 45, mode: "time" },
      sets: [
        { seconds: null, done: true },
        { seconds: undefined, done: true },
      ],
    });
    expect(session.mode).toBe("time");
    if (session.mode === "time") {
      expect(session.best).toBe(0);
      expect(session.ok).toBe(false);
    }
  });
});

describe("sessionsFor edge cases", () => {
  it("handles empty entry list", () => {
    expect(sessionsFor([])).toEqual([]);
  });

  it("skips entries where all sets are undone", () => {
    const entries: LoggedEntry[] = [
      {
        date: "2026-01-01",
        target: { sets: 3, reps: 5 },
        sets: [
          { weight: 60, reps: 0, done: false },
          { weight: 60, reps: 0, done: false },
        ],
      },
    ];
    expect(sessionsFor(entries)).toHaveLength(0);
  });

  it("includes entries with at least one done set", () => {
    const entries: LoggedEntry[] = [
      {
        date: "2026-01-01",
        target: { sets: 3, reps: 5 },
        sets: [
          { weight: 60, reps: 5, done: true },
          { weight: 60, reps: 0, done: false },
          { weight: 60, reps: 0, done: false },
        ],
      },
    ];
    expect(sessionsFor(entries)).toHaveLength(1);
  });

  it("uses fallback target when entry has no target", () => {
    const entries: LoggedEntry[] = [
      {
        date: "2026-01-01",
        sets: [
          { weight: 60, reps: 5, done: true },
          { weight: 60, reps: 5, done: true },
        ],
      },
    ];
    const fallback: SessionTarget = { sets: 2, reps: 5 };
    const sessions = sessionsFor(entries, fallback);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.ok).toBe(true);
  });

  it("filters by mode when provided", () => {
    const entries: LoggedEntry[] = [
      {
        date: "2026-01-01",
        target: { sets: 2, reps: 5, mode: "reps" },
        sets: [
          { weight: 60, reps: 5, done: true },
          { weight: 60, reps: 5, done: true },
        ],
      },
      {
        date: "2026-01-02",
        target: { sets: 2, seconds: 45, mode: "time" },
        sets: [
          { seconds: 45, done: true },
          { seconds: 45, done: true },
        ],
      },
    ];
    const reps = sessionsFor(entries).filter((s) => s.mode === "reps");
    const timed = sessionsFor(entries).filter((s) => s.mode === "time");
    expect(reps).toHaveLength(1);
    expect(timed).toHaveLength(1);
  });
});

describe("nextPrescription edge cases", () => {
  it("handles empty history", () => {
    const config: ExerciseConfig = { sets: 3, reps: 5, policy: "linear" };
    const p = nextPrescription({ config, entries: [] });
    expect(p.kind).toBe("first");
  });

  it("handles history with no completed reps sessions when set to time mode", () => {
    const config: ExerciseConfig = { mode: "time", seconds: 45, policy: "time" };
    const entries: LoggedEntry[] = [
      {
        date: "2026-01-01",
        target: { sets: 3, reps: 5 },
        sets: [{ weight: 60, reps: 5, done: true }],
      },
    ];
    // No time-mode sessions, so should be "first"
    const p = nextPrescription({ config, entries });
    expect(p.kind).toBe("first");
  });

  it("handles time prescription with zero goal but non-zero held time", () => {
    const config: ExerciseConfig = {
      mode: "time",
      seconds: undefined,
      policy: "time",
    };
    const entries: LoggedEntry[] = [
      {
        date: "2026-01-01",
        target: { sets: 1, seconds: 0, mode: "time" },
        sets: [{ seconds: 45, done: true }],
      },
    ];
    const p = nextPrescription({ config, entries });
    // goal is 0, so ok = false
    expect(p.kind).toBe("hold");
  });

  it("handles very light weights that barely deload", () => {
    const config: ExerciseConfig = {
      sets: 3,
      reps: 5,
      policy: "linear",
      increment: 0.5,
    };
    const entries: LoggedEntry[] = [
      {
        date: "2026-01-01",
        target: { sets: 3, reps: 5 },
        sets: [
          { weight: 0.5, reps: 5, done: true },
          { weight: 0.5, reps: 5, done: true },
          { weight: 0.5, reps: 4, done: true },
        ],
      },
      {
        date: "2026-01-02",
        target: { sets: 3, reps: 5 },
        sets: [
          { weight: 0.5, reps: 5, done: true },
          { weight: 0.5, reps: 4, done: true },
          { weight: 0.5, reps: 4, done: true },
        ],
      },
      {
        date: "2026-01-03",
        target: { sets: 3, reps: 5 },
        sets: [
          { weight: 0.5, reps: 5, done: true },
          { weight: 0.5, reps: 4, done: true },
          { weight: 0.5, reps: 4, done: true },
        ],
      },
    ];
    const p = nextPrescription({ config, entries });
    expect(p.kind).toBe("deload");
    // 0.5 × 0.9 = 0.45, snapped to 0.5 step = 0.5, but that's not a deload
    // so it steps down: 0.5 - 0.5 = 0, then Math.max(0.5, 0) = 0.5
    // Result: stays at 0.5 (cannot go below increment)
    expect(p.weight).toBe(0.5);
  });
});

describe("effort scale edge cases", () => {
  it("toScale handles unknown scale by treating it as rir (no special check)", () => {
    // toScale doesn't validate the scale, so unknown scale just applies rir logic
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const unknown: any = "unknown";
    expect(toScale(unknown, 5)).toBe(5); // Treats unknown as rir: 5 -> 5
  });

  it("stepEffort with zero direction does not change value", () => {
    expect(stepEffort("rir", 5, 0)).toBe(5);
  });

  it("stepEffort with large direction values clamps at boundaries", () => {
    // A huge positive direction should land at max
    expect(stepEffort("rir", 0, 1000)).toBe(EFFORT.rir.max);
    // A huge negative direction from max would go below min, so returns null
    expect(stepEffort("rir", EFFORT.rir.max, -1000)).toBeNull();
  });

  it("capEffort on value far below floor does not floor it", () => {
    // capEffort only caps, never floors
    expect(capEffort("rpe", 2)).toBe(2); // Below floor of 6, but not capped
  });

  it("capEffort on value far above ceiling caps it", () => {
    expect(capEffort("rpe", 100)).toBe(EFFORT.rpe.max);
  });

  it("avgRir with single set", () => {
    expect(avgRir([{ rir: 3 }])).toBe(3);
  });

  it("avgRir with empty array", () => {
    expect(avgRir([])).toBeNull();
  });

  it("avgRir with all unrated sets", () => {
    expect(avgRir([{}, { rir: null }, { rpe: undefined }])).toBeNull();
  });

  it("rirOf prefers rir over rpe when both present", () => {
    expect(rirOf({ rir: 3, rpe: 8 })).toBe(3);
  });

  it("rirOf treats 0 RIR as valid (taken to failure), not empty", () => {
    expect(rirOf({ rir: 0 })).toBe(0);
    expect(rirOf({ rpe: 10 })).toBe(0); // RPE 10 = RIR 0
  });

  it("rirOf with null set returns null", () => {
    expect(rirOf(null)).toBeNull();
  });
});

describe("cyclePolicy fallback", () => {
  it("uses cycle policy when exercise policy is not set", () => {
    const config: ExerciseConfig = { sets: 3, reps: 5 };
    const entries: LoggedEntry[] = [
      {
        date: "2026-01-01",
        target: { sets: 3, reps: 5 },
        sets: [
          { weight: 60, reps: 5, done: true },
          { weight: 60, reps: 5, done: true },
          { weight: 60, reps: 5, done: true },
        ],
      },
    ];
    const pDefault = nextPrescription({ config, entries });
    const pCycle = nextPrescription({ config, entries, cyclePolicy: "greyskull" });
    // Without cycle policy: linear (default for reps)
    // With cycle policy: greyskull
    expect(pDefault.policy).toBe("linear");
    expect(pCycle.policy).toBe("greyskull");
  });
});
