import {
  completedSessionsInWindow,
  daysInOrder,
  isCompletedWorkingSet,
  plannedInOrder,
  type ReviewCycleInput,
} from "@/domain/metrics/inputs";
import {
  deferredSlotIdsOf,
  readSessionStartContext,
} from "@/domain/workouts/session-start-context";
import {
  MAX_TENURE_CYCLES,
  type ExerciseRole,
  type ReviewMetrics,
  type ReviewRefreshSignals,
} from "@/lib/reviews/contract";

/**
 * The staleness signals the review carries per exercise, and where they come
 * from.
 *
 * They are not part of `computeReview`: two of the five are reads that pure
 * computation has no access to — how many earlier cycles planned this exercise,
 * and what the user has said about it — so the service fills them in on the
 * envelope before the actions are assembled. `UNREAD_REFRESH_SIGNALS` is what a
 * row carries until then, and it is deliberately the answer that offers
 * nothing.
 *
 * The one signal that IS computable from the log lives here rather than in the
 * metrics module: a skip is only meaningful next to the refresh rule that reads
 * it, and counting it beside that rule keeps the definition — a completed
 * session whose day planned the exercise and which ticked none of its sets — in
 * one place.
 */

export type RefreshSignalSources = {
  role: ExerciseRole;
  /** Consecutive earlier cycles that planned it; clamped for the envelope. */
  tenureCycles: number;
  skippedSessions: number;
  /** The user's own row, or null when they have never expressed anything. */
  preference: {
    disliked: boolean;
    favorite: boolean;
    interestScore: number | null;
  } | null;
};

export function refreshSignalsOf(sources: RefreshSignalSources): ReviewRefreshSignals {
  return {
    role: sources.role,
    tenureCycles: Math.min(
      MAX_TENURE_CYCLES,
      Math.max(0, Math.trunc(sources.tenureCycles)),
    ),
    skippedSessions: Math.max(0, Math.trunc(sources.skippedSessions)),
    disliked: sources.preference?.disliked ?? false,
    favorite: sources.preference?.favorite ?? false,
    interestScore: sources.preference?.interestScore ?? null,
  };
}

/**
 * The envelope with the signals of every row it has them for.
 *
 * A row with no entry keeps what it had, which is the answer that refreshes
 * nothing: an exercise the service could not read the signals for must not
 * become a swap by omission.
 */
export function withRefreshSignals(
  metrics: ReviewMetrics,
  signals: ReadonlyMap<string, ReviewRefreshSignals>,
): ReviewMetrics {
  return {
    ...metrics,
    exercises: metrics.exercises.map((exercise) => {
      const signal = signals.get(exercise.exerciseId);
      return signal === undefined ? exercise : { ...exercise, ...signal };
    }),
  };
}

/**
 * Skipped sessions per exercise id.
 *
 * A skip is a completed session whose day planned the exercise and which
 * finished with no completed working set for it. Not an abandoned session — the
 * work was interrupted rather than avoided — and not a session of another day.
 *
 * Counted by workout day rather than by date, which is what makes a rest-day
 * rotation invisible here: rotating moves a day onto another date, and the
 * session still names the day it trained.
 *
 * Attributed to the planned slot, exactly as set completion is: a substituted
 * exercise did the slot's work with another movement, so the slot was not
 * skipped — and a swap the user made themselves is not evidence that the app
 * should make one for them.
 *
 * Work a time budget deferred is not a skip either, and for a stronger reason:
 * the session never asked for it. Counting it would make an exercise that
 * happened to sit at the end of two rushed days look like one the user avoids,
 * and the app would offer to replace it on the strength of its own suggestion.
 */
export function skippedSessionsByExercise(
  input: ReviewCycleInput,
): Map<string, number> {
  const days = daysInOrder(input);
  const slotsByDay = new Map(days.map((day) => [day.id, plannedInOrder(day)]));
  const skipped = new Map<string, number>();

  for (const session of completedSessionsInWindow(input)) {
    const slots = session.workoutDayId
      ? slotsByDay.get(session.workoutDayId)
      : undefined;
    // An ad-hoc session, or one whose day an edit removed: there is no plan
    // left to have skipped anything against.
    if (!slots) continue;

    const deferred = new Set(
      deferredSlotIdsOf(readSessionStartContext(session.startContext)),
    );

    const worked = new Set(
      session.exerciseLogs
        .filter((log) => log.sets.some(isCompletedWorkingSet))
        .flatMap((log) =>
          log.plannedExerciseId === null ? [] : [log.plannedExerciseId],
        ),
    );

    for (const slot of slots) {
      if (worked.has(slot.id) || deferred.has(slot.id)) continue;
      skipped.set(slot.exerciseId, (skipped.get(slot.exerciseId) ?? 0) + 1);
    }
  }

  return skipped;
}
