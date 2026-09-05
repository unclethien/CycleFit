/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/lib/effort.js and the effort helpers in
 * frontend/src/lib/history.js), licensed AGPL-3.0-or-later; see NOTICE.md.
 *
 * Adapted: types, and only the scale itself is ported. openGym's windowed
 * summaries, per-week averages and histograms read its whole store and belong
 * with the stats screens, not with the engine.
 *
 * Effort as a statistic: one internal scale, both display scales. A set carries
 * either RIR or RPE and is never rewritten — switching the setting changes what
 * new sets ask for, nothing else. For anything that aggregates, a history
 * mixing the two would draw two half-empty series, so everything aggregates in
 * RIR and converts back for display. RIR is the internal unit because it has a
 * real zero — a set taken to failure — where RPE's floor of 6 is only a
 * convention about which sets are worth rating. RPE 8 == RIR 2.
 */

export type EffortScale = "rir" | "rpe";

export type EffortBounds = {
  heading: string;
  step: number;
  min: number;
  max: number;
};

/**
 * RPE bottoms out at 6, since the scale is only meaningful for working sets and
 * anything lighter is a warm-up nobody rates.
 */
export const EFFORT: Record<EffortScale, EffortBounds> = {
  rir: { heading: "RIR", step: 0.5, min: 0, max: 10 },
  rpe: { heading: "RPE", step: 0.5, min: 6, max: 10 },
};

/**
 * At or below this a set is close enough to failure to be the kind that drives
 * adaptation. 3 rather than 2: the line is a convention, and drawn one rep too
 * generously it still separates working sets from the warm-up range.
 */
export const HARD_RIR = 3;

/**
 * Below this many rated sets an average is noise. Showing "RIR 1.0" off a
 * single set reads like a finding when it is one tap.
 */
export const MIN_RATED = 5;

/** What a set says about its own effort, in either scale. */
export type RatedSet = {
  rir?: number | null | undefined;
  rpe?: number | null | undefined;
};

/** A set's effort in RIR, or null when it was never rated. 0 is a rating. */
export function rirOf(set: RatedSet | null | undefined): number | null {
  if (!set) return null;
  if (set.rir != null) return set.rir;
  if (set.rpe != null) return 10 - set.rpe;
  return null;
}

/** RIR → the scale being displayed. The reverse of `rirOf`, for one number. */
export function toScale(
  scale: EffortScale,
  rir: number | null | undefined,
): number | null {
  if (rir == null) return null;
  return Math.round((scale === "rpe" ? 10 - rir : rir) * 10) / 10;
}

/**
 * One tap of an effort stepper. Empty is not 0 — an unlogged effort must not
 * become "went to failure" from one stray tap — so − on an empty cell leaves it
 * empty, and + starts at the bottom of the scale and walks up in even steps.
 * Stepping back off the bottom clears the cell again, so a mistap is undoable.
 */
export function stepEffort(
  scale: EffortScale,
  current: number | null | undefined,
  direction: number,
): number | null {
  const bounds = EFFORT[scale];
  if (!bounds) return current ?? null;
  if (current == null) return direction < 0 ? null : bounds.min;
  const next = Math.round((current + direction * bounds.step) * 100) / 100;
  if (direction < 0 && next < bounds.min) return null;
  // Only the ceiling is enforced on the way up: a value typed below the floor
  // still steps in even increments instead of snapping to the floor.
  return direction > 0 ? Math.min(bounds.max, next) : Math.max(bounds.min, next);
}

/**
 * A typed effort is capped but not floored — clamping up while someone types
 * "10" would turn the first keystroke into the floor and fight the input.
 */
export function capEffort(
  scale: EffortScale,
  value: number | null | undefined,
): number | null | undefined {
  if (value == null || !EFFORT[scale]) return value;
  return Math.min(EFFORT[scale].max, value);
}

/** The mean effort of a group of sets in RIR, or null when none was rated. */
export function avgRir(sets: readonly RatedSet[] | null | undefined): number | null {
  const values = (sets ?? [])
    .map(rirOf)
    .filter((value): value is number => value != null);
  if (!values.length) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

/** A set that counts as hard — the filter behind every "hard sets" reading. */
export function isHardSet(set: RatedSet | null | undefined): boolean {
  const rir = rirOf(set);
  return rir != null && rir <= HARD_RIR;
}
