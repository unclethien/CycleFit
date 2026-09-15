import { reviewPercent } from "./adherence";
import { readExerciseTargetSnapshot } from "@/domain/workouts/exercise-target-snapshot";
import { readSessionStartContext } from "@/domain/workouts/session-start-context";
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
  /** The sets this session actually asked for, which is what it is scored on. */
  plannedSets: number;
  completedSets: number;
  /**
   * The sets the day's original plan asked for, deferred work included.
   *
   * Kept beside `plannedSets` rather than instead of it so the two questions a
   * shorter workout raises — how much of what you accepted did you do, and how
   * much of the original day did you set aside — have one number each. They are
   * equal for every ordinary session.
   */
  originalPlannedSets: number;
  /** Sets a time budget set aside before the workout began; never a miss. */
  deferredSets: number;
  /** Completed sessions with a log against one of this exercise's slots. */
  sessions: number;
};

export type CompletionMetrics = {
  plannedSets: number;
  completedSets: number;
  originalPlannedSets: number;
  deferredSets: number;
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
      originalPlannedSets: 0,
      deferredSets: 0,
      sessions: 0,
      sessionIds: new Set(),
    };
    byExercise.set(exerciseId, fresh);
    return fresh;
  };

  for (const session of completedSessionsInWindow(input)) {
    const day = session.workoutDayId ? daysById.get(session.workoutDayId) : undefined;
    /*
     * A session that still names a day, but one this cycle's plan does not
     * hold, belongs to somebody else's plan: whatever it froze describes a day
     * this review is not reporting on, so counting its slots would inflate
     * every denominator here. A session whose day is gone entirely (the column
     * is nulled when a day is deleted) keeps its frozen plan and is scored
     * below — that is the whole point of freezing it.
     */
    if (session.workoutDayId !== null && !day) continue;

    const context = readSessionStartContext(session.startContext);
    if (context) {
      for (const slot of context.baseSlots) {
        const accumulator = accumulatorFor(slot.exerciseId);
        // The whole original day is described here whether it was performed or
        // not, so the original ask is counted once per slot, before the
        // accepted half of the session is scored.
        accumulator.originalPlannedSets += slot.workingSets.length;
        if (!context.acceptedSlotIds.includes(slot.id)) {
          /*
           * Work the user set aside when they chose a shorter version. It was
           * never asked of them, so it is neither planned nor missed here — it
           * is reported on its own, and a review that folded it into the
           * denominator would score somebody down for a decision the app
           * offered them.
           */
          accumulator.deferredSets += slot.workingSets.length;
          continue;
        }
        const log = session.exerciseLogs.find((log) => log.id === slot.exerciseLogId);
        accumulator.plannedSets += slot.workingSets.length;
        if (log) accumulator.sessionIds.add(session.id);
        accumulator.completedSets += slot.workingSets.filter((target) =>
          target.sides.every((side) =>
            log?.sets.some(
              (set) =>
                set.setNumber === target.setNumber &&
                (set.side ?? "both") === side &&
                isCompletedWorkingSet(set),
            ),
          ),
        ).length;
      }
      continue;
    }
    // An ad-hoc session, or one whose day an edit removed: real work with no
    // plan left to measure it against. Adherence reports it as unscheduled.
    if (!day) continue;

    const ticked = new Map<string, number>();
    const captured = new Map<string, { wanted: number; done: number }>();
    for (const log of session.exerciseLogs) {
      const slotId = log.plannedExerciseId;
      if (slotId === null) continue;
      const slot = slots.get(slotId);
      if (!slot || slot.dayId !== day.id) continue;
      const snapshot = readExerciseTargetSnapshot(log.targetSnapshot);
      if (snapshot) {
        const logical = new Map<number, typeof snapshot.sets>();
        for (const target of snapshot.sets.filter((set) => !set.isWarmup)) {
          const sides = logical.get(target.setNumber) ?? [];
          sides.push(target);
          logical.set(target.setNumber, sides);
        }
        const previous = captured.get(slotId) ?? { wanted: 0, done: 0 };
        previous.wanted += logical.size;
        previous.done += [...logical.values()].filter((targets) =>
          targets.every((target) =>
            log.sets.some(
              (set) =>
                set.setNumber === target.setNumber &&
                (set.side ?? "both") === target.side &&
                isCompletedWorkingSet(set),
            ),
          ),
        ).length;
        captured.set(slotId, previous);
      }
      // Legacy unilateral pairs are one logical set, with both sides required.
      const done = [...new Set(log.sets.map((set) => set.setNumber))].filter(
        (number) => {
          const rows = log.sets.filter(
            (set) => set.setNumber === number && !set.isWarmup,
          );
          return (
            rows.some((set) => (set.side ?? "both") === "both" && set.completed) ||
            (["left", "right"] as const).every((side) =>
              rows.some((set) => set.side === side && set.completed),
            )
          );
        },
      ).length;
      ticked.set(slotId, (ticked.get(slotId) ?? 0) + done);
      accumulatorFor(slot.planned.exerciseId).sessionIds.add(session.id);
    }

    for (const planned of plannedInOrder(day)) {
      const accumulator = accumulatorFor(planned.exerciseId);
      const wanted = captured.get(planned.id)?.wanted ?? workingSetCount(planned);
      accumulator.plannedSets += wanted;
      // A session with no frozen plan deferred nothing: whatever it asked for
      // is what the day asked for.
      accumulator.originalPlannedSets += wanted;
      // Extra sets are work, not completion: nobody exceeds their own plan here,
      // or a day with one bonus set would read as a day fully done.
      accumulator.completedSets += Math.min(
        wanted,
        captured.get(planned.id)?.done ?? ticked.get(planned.id) ?? 0,
      );
    }
  }

  let plannedSets = 0;
  let completedSets = 0;
  let originalPlannedSets = 0;
  let deferredSets = 0;
  const out = new Map<string, ExerciseCompletion>();
  for (const [exerciseId, accumulator] of byExercise) {
    plannedSets += accumulator.plannedSets;
    completedSets += accumulator.completedSets;
    originalPlannedSets += accumulator.originalPlannedSets;
    deferredSets += accumulator.deferredSets;
    out.set(exerciseId, {
      exerciseId,
      plannedSets: accumulator.plannedSets,
      completedSets: accumulator.completedSets,
      originalPlannedSets: accumulator.originalPlannedSets,
      deferredSets: accumulator.deferredSets,
      sessions: accumulator.sessionIds.size,
    });
  }

  return {
    plannedSets,
    completedSets,
    originalPlannedSets,
    deferredSets,
    // Deliberately over the accepted sets: the percentage answers "how much of
    // this workout did you finish", and a shorter version the user chose is
    // still a workout they finished.
    setCompletionPct: reviewPercent(completedSets, plannedSets),
    byExercise: out,
  };
}
