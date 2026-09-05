import { describe, expect, it } from "vitest";

import type { HistorySetRow } from "@/domain/progression/from-cyclefit";
import { buildExerciseSeries } from "@/lib/stats/e1rm-series";

/**
 * The progress curve one exercise draws.
 *
 * The estimate itself belongs to Phase 4 and is tested there; what matters here
 * is everything around it — which metric a curve is even plotting, which
 * sessions earn a point, and which point is a record. Getting the metric from
 * the sets rather than from a modality column is the load-bearing choice: an
 * exercise filed as bodyweight and logged with a dumbbell has an estimate, and
 * one filed as strength and only ever held does not.
 */

const EXERCISE = "ex-1";

const set = (over: Partial<HistorySetRow> = {}): HistorySetRow => ({
  exerciseId: EXERCISE,
  sessionId: "s1",
  startedAt: "2026-01-01T10:00:00.000Z",
  setNumber: 1,
  isWarmup: false,
  completed: true,
  loadKg: null,
  addedLoadKg: null,
  assistedLoadKg: null,
  reps: null,
  durationSeconds: null,
  painFlag: false,
  ...over,
});

describe("buildExerciseSeries", () => {
  it("plots an estimated max per session, oldest first", () => {
    const series = buildExerciseSeries(
      [
        set({
          sessionId: "s1",
          startedAt: "2026-01-01T10:00:00.000Z",
          loadKg: "60",
          reps: 5,
        }),
        set({
          sessionId: "s2",
          startedAt: "2026-01-08T10:00:00.000Z",
          loadKg: "65",
          reps: 5,
        }),
      ],
      EXERCISE,
    );

    expect(series.metric).toBe("e1rm");
    expect(series.points).toHaveLength(2);
    expect(series.points[0]?.value).toBeCloseTo(70, 1);
    expect(series.points[1]?.value).toBeCloseTo(75.8, 1);
    expect(series.points[0]?.performedAt).toBe("2026-01-01T10:00:00.000Z");
  });

  it("takes the best set of a session, not the last one", () => {
    const series = buildExerciseSeries(
      [
        set({ setNumber: 1, loadKg: "80", reps: 3 }),
        set({ setNumber: 2, loadKg: "60", reps: 3 }),
      ],
      EXERCISE,
    );

    expect(series.points).toHaveLength(1);
    expect(series.points[0]?.weightKg).toBe(80);
    expect(series.points[0]?.reps).toBe(3);
  });

  it("resolves added and assisted load the way the engine does", () => {
    const series = buildExerciseSeries(
      [set({ loadKg: null, addedLoadKg: "20", assistedLoadKg: "5", reps: 1 })],
      EXERCISE,
    );

    expect(series.points[0]?.value).toBe(15);
  });

  it("ignores warm-ups and unfinished sets", () => {
    const series = buildExerciseSeries(
      [
        set({ setNumber: 1, isWarmup: true, loadKg: "100", reps: 5 }),
        set({ setNumber: 2, completed: false, loadKg: "90", reps: 5 }),
        set({ setNumber: 3, loadKg: "50", reps: 5 }),
      ],
      EXERCISE,
    );

    expect(series.points).toHaveLength(1);
    expect(series.points[0]?.weightKg).toBe(50);
  });

  it("plots the longest hold when nothing carries a weight", () => {
    const series = buildExerciseSeries(
      [
        set({ sessionId: "s1", durationSeconds: 45 }),
        set({
          sessionId: "s2",
          startedAt: "2026-01-08T10:00:00.000Z",
          durationSeconds: 60,
        }),
      ],
      EXERCISE,
    );

    expect(series.metric).toBe("duration");
    expect(series.points.map((point) => point.value)).toEqual([45, 60]);
  });

  it("falls back to the best rep count for unweighted rep work", () => {
    const series = buildExerciseSeries(
      [
        set({ sessionId: "s1", reps: 12 }),
        set({ sessionId: "s1", setNumber: 2, reps: 15 }),
      ],
      EXERCISE,
    );

    expect(series.metric).toBe("reps");
    expect(series.points).toHaveLength(1);
    expect(series.points[0]?.value).toBe(15);
  });

  it("marks a point that beat everything before it, and only those", () => {
    const series = buildExerciseSeries(
      [
        set({
          sessionId: "s1",
          startedAt: "2026-01-01T10:00:00.000Z",
          loadKg: "60",
          reps: 1,
        }),
        set({
          sessionId: "s2",
          startedAt: "2026-01-08T10:00:00.000Z",
          loadKg: "70",
          reps: 1,
        }),
        set({
          sessionId: "s3",
          startedAt: "2026-01-15T10:00:00.000Z",
          loadKg: "70",
          reps: 1,
        }),
        set({
          sessionId: "s4",
          startedAt: "2026-01-22T10:00:00.000Z",
          loadKg: "50",
          reps: 1,
        }),
      ],
      EXERCISE,
    );

    expect(series.points.map((point) => point.record)).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(series.best?.value).toBe(70);
    expect(series.best?.sessionId).toBe("s2");
  });

  it("leaves out a session that produced nothing rather than plotting a zero", () => {
    const series = buildExerciseSeries(
      [
        set({ sessionId: "s1", loadKg: "60", reps: 5 }),
        set({
          sessionId: "s2",
          startedAt: "2026-01-08T10:00:00.000Z",
          completed: false,
        }),
      ],
      EXERCISE,
    );

    expect(series.points).toHaveLength(1);
    expect(series.points[0]?.sessionId).toBe("s1");
  });

  it("refuses an estimate above the rep cap instead of guessing", () => {
    // Twenty reps says more about work capacity than about a maximum, so the
    // estimator declines and the curve falls back to what it can honestly plot.
    const series = buildExerciseSeries([set({ loadKg: "40", reps: 20 })], EXERCISE);

    expect(series.metric).toBe("reps");
    expect(series.points[0]?.value).toBe(20);
  });

  it("keeps a bodyweight history on its own metric when one session carried a weight", () => {
    // The failure this guards: `.some()` over all history would see the single
    // loaded session, switch the whole curve to estimated maxima, and then plot
    // exactly one point — hiding four sessions the lifter actually did.
    const series = buildExerciseSeries(
      [
        set({ sessionId: "s1", reps: 10 }),
        set({ sessionId: "s2", startedAt: "2026-01-08T10:00:00.000Z", reps: 12 }),
        set({
          sessionId: "s3",
          startedAt: "2026-01-15T10:00:00.000Z",
          loadKg: "10",
          reps: 8,
        }),
        set({ sessionId: "s4", startedAt: "2026-01-22T10:00:00.000Z", reps: 14 }),
        set({ sessionId: "s5", startedAt: "2026-01-29T10:00:00.000Z", reps: 15 }),
      ],
      EXERCISE,
    );

    expect(series.metric).toBe("reps");
    expect(series.points).toHaveLength(5);
  });

  it("plots the estimates when weighted and unweighted sessions are evenly split", () => {
    const series = buildExerciseSeries(
      [
        set({ sessionId: "s1", loadKg: "40", reps: 5 }),
        set({ sessionId: "s2", startedAt: "2026-01-08T10:00:00.000Z", reps: 12 }),
      ],
      EXERCISE,
    );

    expect(series.metric).toBe("e1rm");
  });

  it("has no points for an exercise with no history", () => {
    const series = buildExerciseSeries([], EXERCISE);

    expect(series.points).toEqual([]);
    expect(series.best).toBeNull();
  });
});
