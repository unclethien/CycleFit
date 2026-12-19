import { describe, expect, it } from "vitest";

import { computeTrend } from "@/domain/metrics/trends";
import type { HistorySession, HistorySetRow } from "@/domain/progression/from-cyclefit";

/**
 * The review card's trend for a hold: the seconds held, never the weight it
 * was held with.
 */

function hold(
  sessionId: string,
  durationSeconds: number,
  addedLoadKg: string | null,
  extra: Partial<HistorySetRow> = {},
): HistorySetRow {
  return {
    exerciseId: "plank",
    sessionId,
    startedAt: "2026-12-01T10:00:00Z",
    setNumber: 1,
    isWarmup: false,
    completed: true,
    loadKg: null,
    addedLoadKg,
    assistedLoadKg: null,
    reps: null,
    durationSeconds,
    painFlag: false,
    ...extra,
  };
}

function session(sessionId: string, sets: HistorySetRow[]): HistorySession {
  return { sessionId, performedAt: "2026-12-01T10:00:00Z", painFlag: false, sets };
}

describe("the review trend of a hold", () => {
  it("shows the seconds of a weighted plank, not its unchanged weight", () => {
    const trend = computeTrend("isometric", [
      session("s1", [hold("s1", 30, "10.00")]),
      session("s2", [hold("s2", 60, "10.00")]),
    ]);

    expect(trend).toEqual({ metric: "duration", first: 30, last: 60, unit: "s" });
  });

  it("shows the seconds of an unweighted hold", () => {
    const trend = computeTrend("isometric", [
      session("s1", [hold("s1", 20, null)]),
      session("s2", [hold("s2", 45, null), hold("s2", 15, null, { isWarmup: true })]),
    ]);

    expect(trend).toEqual({ metric: "duration", first: 20, last: 45, unit: "s" });
  });

  it("falls back to the weight only when a session held no seconds", () => {
    const trend = computeTrend("isometric", [
      session("s1", [hold("s1", 0, "5.00")]),
      session("s2", [hold("s2", 40, "10.00")]),
    ]);

    expect(trend).toEqual({ metric: "load", first: 5, last: 10, unit: "kg" });
  });

  it("leaves a timed exercise's order as it was: load before seconds", () => {
    // Only holds were reordered; a timed custom exercise keeps its old reading.
    const trend = computeTrend("timed", [
      session("s1", [hold("s1", 30, null, { loadKg: "20.00" })]),
      session("s2", [hold("s2", 60, null, { loadKg: "20.00" })]),
    ]);

    expect(trend).toEqual({ metric: "load", first: 20, last: 20, unit: "kg" });
  });
});
