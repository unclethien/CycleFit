import { describe, expect, it } from "vitest";

import {
  assistanceOnlyKg,
  estimateSetE1rm,
  externalLoadKg,
  isWorkingSet,
  RECORD_FORMULA,
  STORED_FORMULAS,
  type RecordSet,
} from "@/domain/records/e1rm";
import { loggedWeightKg, type HistorySetRow } from "@/domain/progression/from-cyclefit";
import { DEFAULT_FORMULA, REP_CAP } from "@/domain/progression/one-rm";
import { estimated1rmFormula } from "@/server/db/schema/reviews";

/**
 * Reading a `set_logs` row as an estimate.
 *
 * The arithmetic itself belongs to `one-rm.ts` and is tested there; every
 * expected number below is written out from the Epley formula so a change to
 * either side has to be deliberate. What these cases actually guard is the
 * reading: which load columns count, and that a warm-up, an unticked row, an
 * unweighted bodyweight set and a set past the rep cap are all "no estimate"
 * rather than a number nobody performed.
 */

function set(overrides: Partial<RecordSet> = {}): RecordSet {
  return {
    setLogId: "set-1",
    isWarmup: false,
    completed: true,
    achievedAt: "2026-08-25T18:10:00Z",
    loadKg: null,
    addedLoadKg: null,
    assistedLoadKg: null,
    reps: null,
    durationSeconds: null,
    distanceM: null,
    ...overrides,
  };
}

/** The same row as the progression engine's history query returns it. */
function asHistoryRow(row: RecordSet): HistorySetRow {
  return {
    exerciseId: "exercise-1",
    sessionId: "session-1",
    startedAt: "2026-08-25T17:00:00Z",
    setNumber: 1,
    isWarmup: row.isWarmup,
    completed: row.completed,
    loadKg: row.loadKg,
    addedLoadKg: row.addedLoadKg,
    assistedLoadKg: row.assistedLoadKg,
    reps: row.reps,
    durationSeconds: row.durationSeconds,
    painFlag: false,
  };
}

describe("the formula records are stored under", () => {
  it("is the engine's default, and one the column can hold", () => {
    expect(RECORD_FORMULA).toBe(DEFAULT_FORMULA);
    expect([...STORED_FORMULAS]).toEqual([...estimated1rmFormula.enumValues]);
    expect(STORED_FORMULAS).toContain(RECORD_FORMULA);
  });
});

describe("external load on a set", () => {
  it("adds what was added and subtracts what was assisted", () => {
    // A numeric column arrives as text, which is why the strings are here.
    expect(externalLoadKg(set({ loadKg: "60.00" }))).toBe(60);
    expect(externalLoadKg(set({ loadKg: "60.00", addedLoadKg: "2.50" }))).toBe(62.5);
    expect(externalLoadKg(set({ addedLoadKg: "10.00" }))).toBe(10);
    expect(externalLoadKg(set({ assistedLoadKg: "20.00" }))).toBe(-20);
    expect(externalLoadKg(set())).toBe(0);
  });

  it("reads a row exactly as the progression engine reads it", () => {
    const rows = [
      set({ loadKg: "60.00" }),
      set({ loadKg: "60.00", addedLoadKg: "2.50" }),
      set({ addedLoadKg: "10.00" }),
      set({ assistedLoadKg: "20.00" }),
      set({ loadKg: "not a number" }),
      set(),
    ];

    for (const row of rows) {
      expect(externalLoadKg(row)).toBe(loggedWeightKg(asHistoryRow(row)));
    }
  });
});

describe("assistance with no external load", () => {
  it("is the assistance of a set done with help and nothing on the bar or belt", () => {
    expect(assistanceOnlyKg(set({ assistedLoadKg: "45.36" }))).toBe(45.36);
    expect(assistanceOnlyKg(set({ loadKg: "0.00", assistedLoadKg: "20.00" }))).toBe(20);
  });

  it("is null without assistance or with a load beside it", () => {
    expect(assistanceOnlyKg(set())).toBeNull();
    expect(assistanceOnlyKg(set({ assistedLoadKg: "0.00" }))).toBeNull();
    expect(assistanceOnlyKg(set({ addedLoadKg: "10.00" }))).toBeNull();
    expect(
      assistanceOnlyKg(set({ loadKg: "60.00", assistedLoadKg: "20.00" })),
    ).toBeNull();
    expect(
      assistanceOnlyKg(set({ addedLoadKg: "5.00", assistedLoadKg: "20.00" })),
    ).toBeNull();
  });
});

describe("a set an estimate can be read from", () => {
  it("is completed and not a warm-up", () => {
    expect(isWorkingSet(set())).toBe(true);
    expect(isWorkingSet(set({ completed: false }))).toBe(false);
    expect(isWorkingSet(set({ isWarmup: true }))).toBe(false);
  });
});

describe("estimating one set", () => {
  it("uses Epley on the logged load", () => {
    // 100 × (1 + 5/30) = 116.666… → 116.7
    expect(estimateSetE1rm(set({ loadKg: "100.00", reps: 5 }))).toEqual({
      formula: "epley",
      valueKg: 116.7,
    });
  });

  it("returns a single at its own weight", () => {
    // A one-rep set is the measurement, not an estimate of it.
    expect(estimateSetE1rm(set({ loadKg: "100.00", reps: 1 }))?.valueKg).toBe(100);
  });

  it("estimates at the rep cap and refuses past it", () => {
    // 100 × (1 + 12/30) = 140
    expect(estimateSetE1rm(set({ loadKg: "100.00", reps: REP_CAP }))?.valueKg).toBe(
      140,
    );
    expect(estimateSetE1rm(set({ loadKg: "100.00", reps: REP_CAP + 1 }))).toBeNull();
  });

  it("estimates a weighted bodyweight set from the added load alone", () => {
    // A belt is the only load such a set logs: 10 × (1 + 8/30) = 12.666… → 12.7
    expect(estimateSetE1rm(set({ addedLoadKg: "10.00", reps: 8 }))?.valueKg).toBe(12.7);
  });

  it("refuses an unweighted bodyweight set", () => {
    // Nothing external was moved, so there is no submaximal load to project.
    expect(estimateSetE1rm(set({ reps: 10 }))).toBeNull();
  });

  it("refuses an assisted set", () => {
    // Assistance takes load off; the formula has nothing to work from.
    expect(estimateSetE1rm(set({ assistedLoadKg: "20.00", reps: 6 }))).toBeNull();
  });

  it("refuses a set with no reps, a warm-up and an unticked row", () => {
    expect(estimateSetE1rm(set({ loadKg: "100.00", reps: null }))).toBeNull();
    expect(estimateSetE1rm(set({ loadKg: "100.00", reps: 0 }))).toBeNull();
    expect(
      estimateSetE1rm(set({ loadKg: "100.00", reps: 5, isWarmup: true })),
    ).toBeNull();
    expect(
      estimateSetE1rm(set({ loadKg: "100.00", reps: 5, completed: false })),
    ).toBeNull();
  });

  it("refuses a timed or distance set, which carries no reps at all", () => {
    expect(estimateSetE1rm(set({ durationSeconds: 90 }))).toBeNull();
    expect(
      estimateSetE1rm(set({ distanceM: "5000.00", durationSeconds: 1500 })),
    ).toBeNull();
  });
});
