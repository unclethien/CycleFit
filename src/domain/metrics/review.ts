import {
  groupHistory,
  prescribe,
  toExerciseConfig,
  toGradingEntry,
  type HistorySession,
} from "@/domain/progression/from-cyclefit";
import {
  sessionsFor,
  stallCount,
  type Prescription,
} from "@/domain/progression/next-prescription";
import { DELOAD_AFTER, modeOf, type Unit } from "@/domain/progression/policies";
import {
  REVIEW_METRICS_SCHEMA_VERSION,
  UNREAD_REFRESH_SIGNALS,
  type ReviewExerciseMetrics,
  type ReviewExerciseStatus,
  type ReviewMetrics,
} from "@/lib/reviews/contract";

import { computeAdherence } from "./adherence";
import { computeCompletion } from "./completion";
import {
  computeMissingData,
  hasLoggedLoad,
  summariseEffort,
  type ExerciseEffortFacts,
} from "./effort";
import {
  checkinsInWindow,
  completedSessionsInWindow,
  daysInOrder,
  historyRowsOf,
  plannedInOrder,
  sessionsInWindow,
  type ReviewCycleInput,
  type ReviewHistoryRow,
  type ReviewPlannedExerciseInput,
} from "./inputs";
import { computeTrend } from "./trends";

/**
 * The cycle review, computed from the logs and nothing else.
 *
 * Deterministic by construction (PRODUCT_SPEC §16): no clock, no randomness, no
 * database and no model. Days and exercises are walked in the order they are
 * performed, so the same input yields byte-identical output — which is what
 * lets a stale review simply be recomputed rather than reconciled.
 *
 * Two views of the same exercise are deliberately kept apart. The planned slot
 * is what set completion is scored against, substitutions included. The
 * performed exercise is what the engine, the trend and the effort average read,
 * because a prescription drawn from another movement's loads would be a wrong
 * number with a confident sentence attached.
 */
export type ReviewComputation = {
  metrics: ReviewMetrics;
  /** The `cycle_reviews` columns; the envelope carries the counts they derive from. */
  adherencePct: number;
  setCompletionPct: number;
  /** Completed work with no day left in the cycle to score it against. */
  unscheduledSessions: number;
};

/** The envelope as the contract pins it. Satisfies `reviewMetricsSchema`. */
export function computeReviewMetrics(input: ReviewCycleInput): ReviewMetrics {
  return computeReview(input).metrics;
}

export function computeReview(input: ReviewCycleInput): ReviewComputation {
  const unit: Unit = input.unit ?? "kg";
  const adherence = computeAdherence(input);
  const completion = computeCompletion(input);

  const rowsByExercise = performedRows(input);
  const history = groupHistory([...rowsByExercise.values()].flat());
  const painSessions = painSessionsByExercise(input);

  const exercises: ReviewExerciseMetrics[] = [];
  const facts: ExerciseEffortFacts[] = [];
  const stalls: string[] = [];
  const painExercises: string[] = [];

  for (const planned of firstSlotPerExercise(input)) {
    const { exerciseId } = planned;
    const sessions = history.get(exerciseId) ?? [];
    const rows = rowsByExercise.get(exerciseId) ?? [];
    const prescription = prescribe({
      planned: planned.targets,
      facts: {
        modality: planned.modality,
        assisted: planned.assisted,
        targetMuscleSlugs: planned.targetMuscleSlugs,
      },
      sessions,
      unit,
      cyclePolicy: input.cyclePolicy,
    });
    const stalled = stallsOf(planned, sessions, unit);
    const painCount = painSessions.get(exerciseId)?.size ?? 0;
    const effort = summariseEffort(rows);
    const scored = completion.byExercise.get(exerciseId);

    exercises.push({
      /*
       * The staleness signals start unread: two of them are database reads
       * (how many earlier cycles planned this exercise, and what the user has
       * said about it) that pure computation has no access to. The service
       * overwrites them before the actions are assembled, and the default is
       * the one that offers no swap at all.
       */
      ...UNREAD_REFRESH_SIGNALS,
      exerciseId,
      name: planned.name,
      modality: planned.modality,
      sessions: scored?.sessions ?? 0,
      plannedSets: scored?.plannedSets ?? 0,
      completedSets: scored?.completedSets ?? 0,
      originalPlannedSets: scored?.originalPlannedSets ?? 0,
      deferredSets: scored?.deferredSets ?? 0,
      status: statusOf(prescription, painCount),
      targetEvaluation: sessions.length
        ? (toGradingEntry(sessions.at(-1)!, unit).evaluation ?? "legacy-unknown")
        : "legacy-unknown",
      capturedTarget: latestTarget(sessions, unit),
      latestCompletion: latestCompletion(sessions, unit),
      stallCount: stalled,
      trend: computeTrend(planned.modality, sessions),
      avgRir: effort.avgRir,
      painSessions: painCount,
      why: prescription.why ? [...prescription.why] : null,
    });

    facts.push({
      modality: planned.modality,
      sessions: sessions.length,
      loadLogged: hasLoggedLoad(rows),
    });

    if (isDeloadDue(prescription, stalled)) stalls.push(exerciseId);
    if (painCount > 0) painExercises.push(exerciseId);
  }

  const metrics: ReviewMetrics = {
    schemaVersion: REVIEW_METRICS_SCHEMA_VERSION,
    window: {
      startsOn: input.startsOn,
      endsOn: input.endsOn,
      timeZone: input.timeZone,
    },
    scheduledWorkouts: adherence.scheduledWorkouts,
    completedWorkouts: adherence.completedWorkouts,
    abandonedWorkouts: adherence.abandonedWorkouts,
    plannedSets: completion.plannedSets,
    completedSets: completion.completedSets,
    originalPlannedSets: completion.originalPlannedSets,
    deferredSets: completion.deferredSets,
    exercises,
    stalls,
    painExercises,
    records: Math.max(0, Math.trunc(input.records)),
    missingData: computeMissingData({
      exercises: facts,
      effort: summariseEffort([...rowsByExercise.values()].flat()),
      checkins: checkinsInWindow(input).length,
    }),
  };

  return {
    metrics,
    adherencePct: adherence.adherencePct,
    setCompletionPct: completion.setCompletionPct,
    unscheduledSessions: adherence.unscheduledSessions,
  };
}

/**
 * Pain is not a prescription: a flag stops the engine being consulted at all
 * (PRODUCT_SPEC §17), so the review reports it in the same slot rather than
 * dressing it up as a hold.
 */
function statusOf(
  prescription: Prescription,
  painSessions: number,
): ReviewExerciseStatus {
  return painSessions > 0 ? "pain" : prescription.kind;
}

/**
 * Sessions in a row that ended in a miss, read exactly as the engine reads
 * them: the exercise's current plan is the target every past session is judged
 * against, since the log never recorded one of its own.
 */
function stallsOf(
  planned: ReviewPlannedExerciseInput,
  sessions: readonly HistorySession[],
  unit: Unit,
): number {
  const config = toExerciseConfig(
    planned.targets,
    {
      modality: planned.modality,
      assisted: planned.assisted,
      targetMuscleSlugs: planned.targetMuscleSlugs,
    },
    unit,
  );
  const mode = modeOf(config);
  const graded = sessionsFor(
    sessions.map((session) => toGradingEntry(session, unit)),
    { mode, sets: config.sets, reps: config.reps, seconds: config.seconds },
  ).filter((session) => session.mode === mode);
  return stallCount(graded);
}

/** Progression that is off has no threshold to reach and never stalls. */
function isDeloadDue(prescription: Prescription, stalled: number): boolean {
  if (prescription.policy === "off") return false;
  return stalled >= DELOAD_AFTER[prescription.policy];
}

/**
 * The window's performed history rows, keyed by the exercise that was actually
 * performed. Completed sessions only: an open or abandoned session's sets are
 * not a performance the engine should prescribe from.
 */
function performedRows(input: ReviewCycleInput): Map<string, ReviewHistoryRow[]> {
  const out = new Map<string, ReviewHistoryRow[]>();
  for (const session of completedSessionsInWindow(input)) {
    for (const log of session.exerciseLogs) {
      const rows = out.get(log.exerciseId) ?? [];
      rows.push(...historyRowsOf(session, log));
      out.set(log.exerciseId, rows);
    }
  }
  return out;
}

/**
 * Which sessions flagged pain for which exercise.
 *
 * Every session in the window, not only the completed ones: a workout
 * abandoned because something hurt is the clearest pain signal there is, and
 * safety rules are enforced independently (PRODUCT_SPEC §17). A flag counts for
 * the exercise performed and for the slot it was performed in, so a
 * substitution that hurt still blocks the slot it replaced.
 */
function painSessionsByExercise(input: ReviewCycleInput): Map<string, Set<string>> {
  const slots = new Map<string, string>();
  for (const day of input.days) {
    for (const planned of day.plannedExercises)
      slots.set(planned.id, planned.exerciseId);
  }

  const out = new Map<string, Set<string>>();
  const flag = (exerciseId: string, sessionId: string) => {
    const sessions = out.get(exerciseId) ?? new Set<string>();
    sessions.add(sessionId);
    out.set(exerciseId, sessions);
  };

  for (const session of sessionsInWindow(input)) {
    for (const log of session.exerciseLogs) {
      if (!log.painFlag) continue;
      flag(log.exerciseId, session.id);
      const slot = log.plannedExerciseId ? slots.get(log.plannedExerciseId) : undefined;
      if (slot) flag(slot, session.id);
    }
  }
  return out;
}

/**
 * One row per exercise, in the order the cycle performs them: an exercise on
 * two days is one exercise in the review, and its plan is read from the first
 * slot that asks for it.
 */
function firstSlotPerExercise(input: ReviewCycleInput): ReviewPlannedExerciseInput[] {
  const seen = new Set<string>();
  const out: ReviewPlannedExerciseInput[] = [];
  for (const day of daysInOrder(input)) {
    for (const planned of plannedInOrder(day)) {
      if (seen.has(planned.exerciseId)) continue;
      seen.add(planned.exerciseId);
      out.push(planned);
    }
  }
  return out;
}

function latestTarget(sessions: readonly HistorySession[], unit: Unit) {
  const last = sessions.at(-1);
  if (!last) return null;
  const entry = toGradingEntry(last, unit);
  if (entry.evaluation !== "graded" || !entry.target) return null;
  return {
    sets: entry.target.sets ?? 0,
    reps: entry.target.reps ?? null,
    seconds: entry.target.seconds ?? null,
  };
}

function latestCompletion(sessions: readonly HistorySession[], unit: Unit) {
  const last = sessions.at(-1);
  if (!last) return null;
  const entry = toGradingEntry(last, unit);
  if (entry.evaluation !== "graded") return null;
  const done = entry.sets.filter((set) => set.done);
  const timed = entry.target?.mode === "time";
  const values = done
    .map((set) => (timed ? set.seconds : set.reps))
    .filter((value): value is number => value != null);
  return {
    sets: done.length,
    min: values.length ? Math.min(...values) : null,
    max: values.length ? Math.max(...values) : null,
    unit: timed ? ("s" as const) : ("reps" as const),
  };
}
