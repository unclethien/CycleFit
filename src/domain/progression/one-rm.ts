/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/lib/onerm.js), licensed AGPL-3.0-or-later; see NOTICE.md.
 *
 * Adapted: types, and the best-of-a-session scan takes the sets themselves
 * rather than reaching into openGym's store. The series and all-time-record
 * readers over that store belong with the stats screens and are not ported
 * here — nothing in this phase reads a trend.
 *
 * Deliberately knows nothing about the exercise database: an estimate needs a
 * weight AND a rep count, and only rep sets carry both. Timed and distance sets
 * drop out of every scan here on their own — there is no modality check to keep
 * in sync.
 *
 * The formulas are the usual submaximal-load estimators. Epley is the default
 * because it is the one most lifters have seen; all of them agree closely at
 * low reps and diverge as reps rise, which is exactly why REP_CAP exists.
 */

import type { LoggedSet } from "./next-prescription";

/**
 * Above this many reps an estimate says more about work capacity than about
 * maximal strength, and the formulas disagree by double digits. Refusing to
 * guess beats printing a fantasy.
 */
export const REP_CAP = 12;

export type FormulaName = "epley" | "brzycki" | "lombardi";

export const FORMULAS: Record<FormulaName, (weight: number, reps: number) => number> = {
  /** Epley 1985 — w · (1 + r/30) */
  epley: (weight, reps) => weight * (1 + reps / 30),
  /** Brzycki 1993 — w · 36/(37 − r); undefined at r ≥ 37, far above REP_CAP. */
  brzycki: (weight, reps) => (weight * 36) / (37 - reps),
  /** Lombardi 1989 — w · r^0.10 */
  lombardi: (weight, reps) => weight * Math.pow(reps, 0.1),
};

export const DEFAULT_FORMULA: FormulaName = "epley";

/**
 * Estimate a 1RM from one set. Returns null for anything it cannot honestly
 * answer: missing, zero or negative load, no reps, non-finite input, or more
 * reps than `REP_CAP`. A single rep is not an estimate — it is the measurement
 * — and comes back unchanged.
 *
 * Numeric strings are accepted because that is the shape a `numeric` column
 * arrives in, and rejecting them would push the same `Number()` call into every
 * caller.
 */
export function estimate1RM(
  weight: number | string | null | undefined,
  reps: number | string | null | undefined,
  formula: FormulaName = DEFAULT_FORMULA,
): number | null {
  const w = Number(weight);
  const r = Number(reps);
  if (!isFinite(w) || !isFinite(r)) return null;
  if (w <= 0 || r < 1) return null;
  if (r > REP_CAP) return null;
  const fn = FORMULAS[formula] ?? FORMULAS[DEFAULT_FORMULA];
  const estimate = r === 1 ? w : fn(w, Math.round(r));
  if (!isFinite(estimate) || estimate <= 0) return null;
  return Math.round(estimate * 10) / 10;
}

export type BestEstimate = { estimate: number; weight: number; reps: number };

/** The best estimate out of one session's completed sets. */
export function bestEstimateOf(
  sets: readonly LoggedSet[] | null | undefined,
  formula: FormulaName = DEFAULT_FORMULA,
): BestEstimate | null {
  let best: BestEstimate | null = null;
  (sets ?? []).forEach((set) => {
    if (!set.done) return;
    const estimate = estimate1RM(set.weight, set.reps, formula);
    if (estimate !== null && (!best || estimate > best.estimate)) {
      best = {
        estimate,
        weight: Number(set.weight),
        reps: Math.round(Number(set.reps)),
      };
    }
  });
  return best;
}
