import { avgRir, rirOf, toScale } from "@/domain/progression/effort";
import {
  loggedWeightKg,
  sessionModeFor,
  type ExerciseModality,
} from "@/domain/progression/from-cyclefit";
import { REVIEW_MISSING_DATA } from "@/lib/reviews/contract";

import { isCompletedWorkingSet, type ReviewHistoryRow } from "./inputs";

/**
 * Effort, and the honesty about what was never recorded.
 *
 * Everything averages in RIR because a history mixing RIR and RPE would draw
 * two half-empty series; an RPE row is converted, never mixed
 * (`src/domain/progression/effort.ts`).
 *
 * `missingData` exists so the review can say "you did not rate these" instead
 * of presenting an average of the three sets that happen to carry a number as
 * the cycle's effort.
 */
export type ReviewMissingDatum = (typeof REVIEW_MISSING_DATA)[number];

export type EffortSummary = {
  /** Mean effort in RIR to one decimal, or null when nothing was rated. */
  avgRir: number | null;
  /** Workouts that performed a working set: the ones that could have been rated. */
  ratableWorkouts: number;
  /** Workouts where at least one performed working set carries a rating. */
  ratedWorkouts: number;
};

/** Half. Below this an average says more about which workouts got a tap. */
const RATED_SHARE = 0.5;

/**
 * A rating is an optional tap after a set, so a workout counts as rated when any
 * of its performed working sets has one. Counting sets would flag effort as
 * missing for a lifter who taps once a workout, which is exactly how the taps
 * are meant to be used.
 */
export function summariseEffort(rows: readonly ReviewHistoryRow[]): EffortSummary {
  const ratable = rows.filter(isCompletedWorkingSet);
  const rated = ratable.filter((set) => rirOf(set) !== null);
  return {
    avgRir: toScale("rir", avgRir(rated)),
    ratableWorkouts: new Set(ratable.map((set) => set.sessionId)).size,
    ratedWorkouts: new Set(rated.map((set) => set.sessionId)).size,
  };
}

/**
 * Whether this exercise has a load to report at all. Timed and cardio work has
 * none by definition, and bodyweight work carries none until a belt does — so
 * only loadable work with no load logged is missing data rather than simply
 * being itself.
 */
export function isLoadable(modality: ExerciseModality): boolean {
  return sessionModeFor(modality) === "reps" && modality !== "bodyweight";
}

/** Whether any performed working set carried an external load. */
export function hasLoggedLoad(rows: readonly ReviewHistoryRow[]): boolean {
  return rows.filter(isCompletedWorkingSet).some((set) => loggedWeightKg(set) > 0);
}

/** One exercise as `computeMissingData` reads it. */
export type ExerciseEffortFacts = {
  modality: ExerciseModality;
  /** Completed sessions the exercise was performed in. */
  sessions: number;
  loadLogged: boolean;
};

/**
 * What the window never recorded, in the contract's own order so the same
 * review always lists it the same way.
 *
 * Each is reported only where it could have been recorded: effort when
 * something was performed and fewer than half of its workouts were rated, load when a
 * loadable exercise was performed with no load on it, check-ins when the window
 * holds none.
 *
 * `effort` is the whole window's `summariseEffort`, taken over every performed
 * row at once: a workout is one workout however many exercises it held, so
 * adding up per-exercise counts would make a lifter who taps once a workout look
 * unrated on any lift list longer than two.
 */
export function computeMissingData(input: {
  exercises: readonly ExerciseEffortFacts[];
  effort: Pick<EffortSummary, "ratableWorkouts" | "ratedWorkouts">;
  checkins: number;
}): ReviewMissingDatum[] {
  const { ratableWorkouts: ratable, ratedWorkouts: rated } = input.effort;

  const missing = new Set<ReviewMissingDatum>();
  if (ratable > 0 && rated < ratable * RATED_SHARE) missing.add("effort");
  if (
    input.exercises.some(
      (exercise) =>
        exercise.sessions > 0 && isLoadable(exercise.modality) && !exercise.loadLogged,
    )
  ) {
    missing.add("load");
  }
  if (input.checkins === 0) missing.add("checkins");

  return REVIEW_MISSING_DATA.filter((datum) => missing.has(datum));
}
