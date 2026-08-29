/**
 * How long the set being performed has been running, computed rather than
 * counted.
 *
 * The same arithmetic-from-instants design as `rest-timer.ts`, and for the same
 * reason PWA.md §3 gives: `setInterval` throttles or fully suspends when an iOS
 * page is backgrounded, so a counter comes back from a screen lock having
 * quietly lost however many ticks it was denied — and it comes back looking
 * confident. A minute-long plank performed with the phone face-down is exactly
 * the case that breaks a counter and does not touch this. A tick decides when
 * the screen is redrawn; it never decides what the screen says.
 *
 * The start instant is component state rather than anything on the wire. It is
 * derivable from what a timed set already logs — `completedAt` minus
 * `durationSeconds` IS the moment the set began — so persisting it would put a
 * field on the wire that is redundant with two already there. The accepted cost
 * is that iOS discarding a backgrounded page loses a running timer, and the
 * user types the duration into the box that is already on the row.
 *
 * Separate from the component so the accuracy claim can be tested by moving the
 * clock rather than by holding a phone.
 */

export type WorkState = {
  /** Whole seconds since the set began, which is what a count-up reads. */
  elapsedSeconds: number;
  /**
   * Time left against the plan's target, or zero when there is no target.
   *
   * A set with no planned duration is not "already over" — it is being counted
   * up, and there is nothing for it to be over. `isOver` says which of the two
   * a caller is looking at.
   */
  remainingSeconds: number;
  overrunSeconds: number;
  /** Only ever true against a target: without one there is nothing to exceed. */
  isOver: boolean;
};

export function workStateAt(input: {
  startedAtMs: number;
  now: number;
  /** The plan's `targetDurationSeconds`, when it set one. */
  targetSeconds: number | null;
}): WorkState {
  const { startedAtMs, now, targetSeconds } = input;

  /**
   * Never negative. A start instant in the future is not a state the user can
   * produce, but `now` is whatever the last redraw read and redraws are not
   * ordered with respect to a tap — so a reading that predates the start can
   * only mean a stale one, and the honest reading of a set that has not begun
   * elapsing is zero.
   */
  const elapsed = Math.max(0, (now - startedAtMs) / 1000);

  // Floored, so a timer reads 0:00 for its first second rather than skipping it.
  const elapsedSeconds = Math.floor(elapsed);

  if (targetSeconds === null || targetSeconds <= 0) {
    return { elapsedSeconds, remainingSeconds: 0, overrunSeconds: 0, isOver: false };
  }

  // Rounded up so a set that has just started reads as its full target rather
  // than as one second less than the plan asked for.
  const remainingSeconds = Math.max(0, Math.ceil(targetSeconds - elapsed));

  return {
    elapsedSeconds,
    remainingSeconds,
    overrunSeconds: Math.max(0, Math.floor(elapsed - targetSeconds)),
    isOver: remainingSeconds === 0,
  };
}

/**
 * The duration to record for a set that has just been stopped.
 *
 * Rounded rather than floored: stopping at 59.6 seconds on a minute-long hold
 * should record the minute the user performed, not the 59 seconds a truncation
 * would claim. At least one second, because a set that was started and stopped
 * happened, and recording zero would read downstream as a set with no duration
 * at all.
 */
export function durationFrom(input: {
  startedAtMs: number;
  stoppedAtMs: number;
}): number {
  return Math.max(1, Math.round((input.stoppedAtMs - input.startedAtMs) / 1000));
}
