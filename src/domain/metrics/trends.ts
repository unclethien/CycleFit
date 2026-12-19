import {
  loggedWeightKg,
  sessionModeFor,
  toLoggedEntry,
  type ExerciseModality,
  type HistorySession,
} from "@/domain/progression/from-cyclefit";
import { bestEstimateOf } from "@/domain/progression/one-rm";
import type {
  REVIEW_TREND_METRICS,
  REVIEW_TREND_UNITS,
  ReviewExerciseMetrics,
} from "@/lib/reviews/contract";

/**
 * Did the numbers move across the cycle?
 *
 * First against last performance of the exercise, and only ever like against
 * like: one metric is chosen for the pair, and it is the highest-priority one
 * both ends can actually answer. A cycle whose first session was too heavy for
 * an honest estimate compares loads instead of comparing an estimate to
 * nothing, and two sessions is the floor — one point is not a trend.
 *
 * Loads are kilograms, the unit the column stores and the contract states, so a
 * stored trend never has to be read back in a unit the user has since changed.
 */
export type ReviewTrend = ReviewExerciseMetrics["trend"];

const NO_TREND: ReviewTrend = { metric: null, first: null, last: null, unit: null };

type TrendMetric = (typeof REVIEW_TREND_METRICS)[number];
type TrendUnit = (typeof REVIEW_TREND_UNITS)[number];

type TrendCandidate = {
  metric: TrendMetric;
  unit: TrendUnit;
  read: (session: HistorySession) => number | null;
};

const round2 = (value: number): number => Math.round(value * 100) / 100;

/** The completed working sets, which are the only ones that measure anything. */
function performed(session: HistorySession) {
  return session.sets.filter((set) => !set.isWarmup && set.completed);
}

/** The best estimate the session supports, or null when no set qualifies. */
function bestE1rm(session: HistorySession): number | null {
  return bestEstimateOf(toLoggedEntry(session, "kg").sets)?.estimate ?? null;
}

function bestLoad(session: HistorySession): number | null {
  const loads = performed(session)
    .map(loggedWeightKg)
    .filter((load) => load > 0);
  return loads.length ? round2(Math.max(...loads)) : null;
}

function bestDuration(session: HistorySession): number | null {
  const held = performed(session)
    .map((set) => set.durationSeconds)
    .filter((seconds): seconds is number => seconds != null && seconds > 0);
  return held.length ? Math.max(...held) : null;
}

/**
 * Total reps, not the best set: load-free work grows by adding reps and then by
 * adding a set, and a best-set reading would call the second one no progress.
 */
function totalReps(session: HistorySession): number | null {
  const reps = performed(session)
    .map((set) => set.reps)
    .filter((value): value is number => value != null);
  return reps.length ? reps.reduce((a, b) => a + b, 0) : null;
}

function candidatesFor(modality: ExerciseModality): TrendCandidate[] {
  const mode = sessionModeFor(modality);
  const candidates: TrendCandidate[] = [];
  // An estimate needs a load and a rep count, so only rep work can offer one.
  if (mode === "reps") {
    candidates.push({ metric: "e1rm", unit: "kg", read: bestE1rm });
  }
  // A hold is measured by how long it was held. Its added weight is what the
  // hold was done with, so a plank that went from 30 s to 60 s at the same
  // +10 kg shows the seconds and not "10 kg to 10 kg".
  const holdFirst = modality === "isometric";
  if (holdFirst) {
    candidates.push({ metric: "duration", unit: "s", read: bestDuration });
  }
  candidates.push({ metric: "load", unit: "kg", read: bestLoad });
  // A timed or travelled duration; rep work is measured by its load, not its clock.
  if (mode !== "reps" && !holdFirst) {
    candidates.push({ metric: "duration", unit: "s", read: bestDuration });
  }
  candidates.push({ metric: "reps", unit: "reps", read: totalReps });
  return candidates;
}

/** `sessions` oldest first, as `groupHistory` orders them. */
export function computeTrend(
  modality: ExerciseModality,
  sessions: readonly HistorySession[],
): ReviewTrend {
  if (sessions.length < 2) return NO_TREND;
  const first = sessions[0];
  const last = sessions[sessions.length - 1];
  if (!first || !last) return NO_TREND;

  for (const candidate of candidatesFor(modality)) {
    const from = candidate.read(first);
    const to = candidate.read(last);
    if (from === null || to === null) continue;
    return { metric: candidate.metric, first: from, last: to, unit: candidate.unit };
  }
  return NO_TREND;
}
