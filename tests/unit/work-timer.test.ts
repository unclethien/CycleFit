import { describe, expect, it } from "vitest";

import { durationFrom, workStateAt } from "@/lib/workouts/work-timer";

/**
 * The work timer's arithmetic (phase 3 slice D4.2; PWA.md §3).
 *
 * The claim under test is the same one the rest timer makes and the reason both
 * modules are pure: the answer is recomputed from two absolute instants, so a
 * screen lock that delivers no ticks at all cannot make it drift. Moving the
 * clock without ticking is exactly what iOS does to a backgrounded page, and it
 * is testable here in milliseconds.
 */

const START = Date.parse("2026-08-29T18:00:00.000Z");
const at = (seconds: number): number => START + seconds * 1000;

describe("workStateAt", () => {
  it("counts up from the start instant", () => {
    const state = workStateAt({ startedAtMs: START, now: at(37), targetSeconds: null });

    expect(state.elapsedSeconds).toBe(37);
  });

  it("reads 0:00 for its first second rather than skipping it", () => {
    const state = workStateAt({
      startedAtMs: START,
      now: START + 900,
      targetSeconds: null,
    });

    expect(state.elapsedSeconds).toBe(0);
  });

  /**
   * The whole reason this module is arithmetic and not a counter.
   *
   * Three minutes pass with no tick delivered — a phone in a pocket during a
   * plank — and the timer is asked once, on return. A decremented counter would
   * be three minutes wrong here; this is exact.
   */
  it("is exact across a gap in which no tick was delivered", () => {
    const state = workStateAt({
      startedAtMs: START,
      now: at(180),
      targetSeconds: 240,
    });

    expect(state.elapsedSeconds).toBe(180);
    expect(state.remainingSeconds).toBe(60);
    expect(state.isOver).toBe(false);
  });

  it("counts down against the plan's target", () => {
    const state = workStateAt({ startedAtMs: START, now: at(20), targetSeconds: 60 });

    expect(state.remainingSeconds).toBe(40);
    expect(state.overrunSeconds).toBe(0);
  });

  /**
   * Half a second in, the answer is still sixty.
   *
   * Tested off a whole second deliberately: at exactly zero elapsed, rounding
   * up and rounding down agree, so a test taken there proves nothing about
   * which one the module does. A set that has just started must read as its
   * full target rather than as one second less than the plan asked for.
   */
  it("shows the full target for the first fraction of a second", () => {
    const state = workStateAt({
      startedAtMs: START,
      now: START + 500,
      targetSeconds: 60,
    });

    expect(state.remainingSeconds).toBe(60);
  });

  /** Also off a whole second, so the overrun's rounding direction is pinned. */
  it("reports an overrun rather than a negative remainder", () => {
    const state = workStateAt({
      startedAtMs: START,
      now: START + 75_400,
      targetSeconds: 60,
    });

    expect(state.remainingSeconds).toBe(0);
    expect(state.overrunSeconds).toBe(15);
    expect(state.isOver).toBe(true);
  });

  /**
   * A set with no planned duration is being counted up, not already over.
   *
   * Reporting `isOver` for it would put "over" on the bar for a cardio interval
   * the user just started, which is the opposite of true.
   */
  it("is never over when the plan set no target", () => {
    const state = workStateAt({
      startedAtMs: START,
      now: at(600),
      targetSeconds: null,
    });

    expect(state.isOver).toBe(false);
    expect(state.remainingSeconds).toBe(0);
    expect(state.overrunSeconds).toBe(0);
  });

  it("treats a non-positive target as no target", () => {
    const state = workStateAt({ startedAtMs: START, now: at(10), targetSeconds: 0 });

    expect(state.isOver).toBe(false);
    expect(state.elapsedSeconds).toBe(10);
  });

  /**
   * `now` is whatever the last redraw read, and redraws are not ordered with
   * respect to the tap that starts a timer — so a reading older than the start
   * is reachable, and zero is the honest answer.
   */
  it("never reports negative elapsed time from a stale reading", () => {
    const state = workStateAt({
      startedAtMs: at(10),
      now: START,
      targetSeconds: 60,
    });

    expect(state.elapsedSeconds).toBe(0);
    expect(state.remainingSeconds).toBe(60);
  });
});

describe("durationFrom", () => {
  it("records whole seconds", () => {
    expect(durationFrom({ startedAtMs: START, stoppedAtMs: at(45) })).toBe(45);
  });

  /**
   * Rounded, not truncated: stopping a minute-long hold at 59.6 seconds should
   * record the minute that was performed rather than the 59 seconds a
   * truncation would claim.
   */
  it("rounds to the nearest second rather than truncating", () => {
    expect(durationFrom({ startedAtMs: START, stoppedAtMs: START + 59_600 })).toBe(60);
  });

  /**
   * A set that was started and stopped happened. Zero would read downstream as
   * a set with no duration recorded at all, which is a different claim.
   */
  it("records at least one second for a set that was performed", () => {
    expect(durationFrom({ startedAtMs: START, stoppedAtMs: START + 200 })).toBe(1);
  });
});
