import { reviewPercent } from "./adherence";
import {
  completedSessionsInWindow,
  daysInOrder,
  isCompletedWorkingSet,
  plannedInOrder,
  type ReviewCycleInput,
  type ReviewPlannedExerciseInput,
} from "./inputs";

/**
 * How much of the planned work was done, over completed sessions only.
 *
 * An unfinished session has no honest denominator — the sets it never reached
 * were not skipped, the workout is still open — so only finished ones are
 * measured, and adherence already reports the ones that were abandoned.
 *
 * Everything is attributed to the planned slot rather than to what was
 * performed, because that is what was planned: a substituted exercise did the
 * slot's work with another movement (`plannedExerciseId`), and it counts. What
 * the substitute was is a question for the trend and the engine, which read the
 * performed exercise instead.
 */
export type ExerciseCompletion = {
  exerciseId: string;
  plannedSets: number;
  completedSets: number;
  /** Completed sessions with a log against one of this exercise's slots. */
  sessions: number;
};

export type CompletionMetrics = {
  plannedSets: number;
  completedSets: number;
  setCompletionPct: number;
  byExercise: Map<string, ExerciseCompletion>;
};

/**
 * The working sets one planned exercise asks for. Individual set targets are
 * the authority when the plan states them — warm-ups among them are not work
 * anybody is scored on — and the scalar `sets` is the fallback.
 */
export function workingSetCount(planned: ReviewPlannedExerciseInput): number {
  if (planned.plannedSets) {
    return planned.plannedSets.items.filter((item) => item.role === "working").length;
  }
  return Math.max(0, planned.targets.sets ?? 0);
}

type Accumulator = ExerciseCompletion & { sessionIds: Set<string> };

export function computeCompletion(input: ReviewCycleInput): CompletionMetrics {
  const days = daysInOrder(input);
  const daysById = new Map(days.map((day) => [day.id, day]));
  /** The slot's own day, so a log can never be counted against another day's plan. */
  const slots = new Map<
    string,
    { planned: ReviewPlannedExerciseInput; dayId: string }
  >();
  for (const day of days) {
    for (const planned of plannedInOrder(day)) {
      slots.set(planned.id, { planned, dayId: day.id });
    }
  }

  const byExercise = new Map<string, Accumulator>();
  const accumulatorFor = (exerciseId: string): Accumulator => {
    const existing = byExercise.get(exerciseId);
    if (existing) return existing;
    const fresh: Accumulator = {
      exerciseId,
      plannedSets: 0,
      completedSets: 0,
      sessions: 0,
      sessionIds: new Set(),
    };
    byExercise.set(exerciseId, fresh);
    return fresh;
  };

  for (const session of completedSessionsInWindow(input)) {
    const day = session.workoutDayId ? daysById.get(session.workoutDayId) : undefined;
    // An ad-hoc session, or one whose day an edit removed: real work with no
    // plan left to measure it against. Adherence reports it as unscheduled.
    if (!day) continue;

    const ticked = new Map<string, number>();
    for (const log of session.exerciseLogs) {
      const slotId = log.plannedExerciseId;
      if (slotId === null) continue;
      const slot = slots.get(slotId);
      if (!slot || slot.dayId !== day.id) continue;
      const done = log.sets.filter(isCompletedWorkingSet).length;
      ticked.set(slotId, (ticked.get(slotId) ?? 0) + done);
      accumulatorFor(slot.planned.exerciseId).sessionIds.add(session.id);
    }

    for (const planned of plannedInOrder(day)) {
      const accumulator = accumulatorFor(planned.exerciseId);
      const wanted = workingSetCount(planned);
      accumulator.plannedSets += wanted;
      // Extra sets are work, not completion: nobody exceeds their own plan here,
      // or a day with one bonus set would read as a day fully done.
      accumulator.completedSets += Math.min(wanted, ticked.get(planned.id) ?? 0);
    }
  }

  let plannedSets = 0;
  let completedSets = 0;
  const out = new Map<string, ExerciseCompletion>();
  for (const [exerciseId, accumulator] of byExercise) {
    plannedSets += accumulator.plannedSets;
    completedSets += accumulator.completedSets;
    out.set(exerciseId, {
      exerciseId,
      plannedSets: accumulator.plannedSets,
      completedSets: accumulator.completedSets,
      sessions: accumulator.sessionIds.size,
    });
  }

  return {
    plannedSets,
    completedSets,
    setCompletionPct: reviewPercent(completedSets, plannedSets),
    byExercise: out,
  };
}
