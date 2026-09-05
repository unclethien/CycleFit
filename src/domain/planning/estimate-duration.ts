/**
 * The fields a duration is computed from.
 *
 * Structural rather than one of the plan types because two shapes have to be
 * measured with the same ruler: a draft exercise, whose sets and rest are
 * always set, and a stored one, where the manual editor allows either to be
 * blank. A blank counts as nothing rather than as a guess — the estimate is
 * already a lower bound, and inventing sets for a row that has none would make
 * the budget gate refuse a day over a number nobody wrote.
 */
export type TimedExercise = {
  sets: number | null;
  repMin: number | null;
  repMax: number | null;
  targetDurationSeconds: number | null;
  restSeconds: number | null;
};

/**
 * How long a planned day will actually take.
 *
 * This is the number behind AI_SAFETY.md gate 9 and behind the template's slot
 * trimming, and both need the same answer or a plan the template accepted would
 * be rejected by its own validator. Hence one function rather than two similar
 * ones.
 *
 * It is a lower bound dressed as an estimate: no setup, no plate changes, no
 * conversation. A user who said "45 minutes" and got a plan estimated at 44
 * will not be in and out in 44 minutes. That is the right direction to be wrong
 * in for a first cycle — the failure of an over-long day is a session abandoned
 * halfway, and the failure of a short one is five minutes spare.
 */

/** A general warm-up, charged once per training day. */
export const WARM_UP_MINUTES = 3;

/**
 * Seconds per rep. Three is the honest middle of a controlled tempo across the
 * catalog's range — a heavy single is slower and a light set of fifteen faster,
 * and the estimate is not trying to model either.
 */
export const SECONDS_PER_REP = 3;

/** Work time for one set, in seconds. */
export function setWorkSeconds(exercise: TimedExercise): number {
  if (exercise.targetDurationSeconds !== null) return exercise.targetDurationSeconds;

  // `repMax` is the ceiling of the prescribed range, so this is the long end of
  // the set. `repMin` is the fallback for a fixed-rep prescription.
  const reps = exercise.repMax ?? exercise.repMin ?? 0;
  return reps * SECONDS_PER_REP;
}

/**
 * Minutes for one exercise: every set costs its work plus its rest.
 *
 * Charging rest after the final set overstates the exercise by one rest
 * interval, which in practice is where the transition to the next exercise
 * goes.
 */
export function estimateExerciseMinutes(exercise: TimedExercise): number {
  const sets = exercise.sets ?? 0;
  const restSeconds = exercise.restSeconds ?? 0;

  return (sets * (setWorkSeconds(exercise) + restSeconds)) / 60;
}

/** Whole minutes for a day. A rest day is zero, warm-up included. */
export function estimateDayMinutes(day: {
  exercises: readonly TimedExercise[];
}): number {
  if (day.exercises.length === 0) return 0;

  const working = day.exercises.reduce(
    (total, exercise) => total + estimateExerciseMinutes(exercise),
    0,
  );

  return Math.round(WARM_UP_MINUTES + working);
}
