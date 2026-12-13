/**
 * Whether a draft can be started now, said before anyone taps Start.
 *
 * One plan runs at a time, and a finished plan stays the running one until
 * its successor starts. So a draft can start only when no other plan is
 * running, or when it is the planned successor of a plan whose last day has
 * passed: the same two cases activation accepts.
 */

/** The plan that is running, as the plan screen names it. */
export type RunningPlan = {
  id: string;
  startsOn: string;
  endsOn: string;
  goal: string | null;
};

/** The running plan that keeps this one from starting, or null when it can start. */
export function startBlockedBy(
  running: RunningPlan | null | undefined,
  cycle: { id: string | null; previousCycleId: string | null },
  today: string,
): RunningPlan | null {
  if (running == null || running.id === cycle.id) return null;
  if (cycle.previousCycleId === running.id && today > running.endsOn) return null;
  return running;
}

/**
 * Whether the plan holds anything to train: a training day with at least one
 * exercise. A plan of empty days would start, and then give Today nothing.
 */
export function hasPlannedExercise(
  days: readonly {
    isRest?: boolean | undefined;
    exercises?: readonly unknown[] | undefined;
  }[],
): boolean {
  return days.some((day) => day.isRest !== true && (day.exercises?.length ?? 0) > 0);
}
