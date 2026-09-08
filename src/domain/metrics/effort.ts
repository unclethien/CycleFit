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
  /** Performed working sets: the ones that could have carried a rating. */
  ratableSets: number;
  ratedSets: number;
};

/** Half. Below this an average says more about which sets got tapped. */
const RATED_SHARE = 0.5;

export function summariseEffort(rows: readonly ReviewHistoryRow[]): EffortSummary {
  const ratable = rows.filter(isCompletedWorkingSet);
  const rated = ratable.filter((set) => rirOf(set) !== null);
  return {
    avgRir: toScale("rir", avgRir(rated)),
    ratableSets: ratable.length,
    ratedSets: rated.length,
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
  effort: EffortSummary;
  loadLogged: boolean;
};

/**
 * What the window never recorded, in the contract's own order so the same
 * review always lists it the same way.
 *
 * Each is reported only where it could have been recorded: effort when
 * something was performed and fewer than half of it was rated, load when a
 * loadable exercise was performed with no load on it, check-ins when the window
 * holds none.
 */
export function computeMissingData(input: {
  exercises: readonly ExerciseEffortFacts[];
  checkins: number;
}): ReviewMissingDatum[] {
  const ratable = input.exercises.reduce(
    (total, exercise) => total + exercise.effort.ratableSets,
    0,
  );
  const rated = input.exercises.reduce(
    (total, exercise) => total + exercise.effort.ratedSets,
    0,
  );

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
