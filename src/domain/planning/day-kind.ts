import type { PlannerProfile } from "./contract";
import { estimateExerciseMinutes } from "./estimate-duration";
import { bucketFor } from "./pattern-slugs";

/**
 * What kind of training day a day is, and so how much of the session its
 * lifting may use.
 *
 * Cardio closes every training day, and a dedicated leg day's is low-impact:
 * the legs have just squatted and deadlifted, so they get an incline walk or a
 * bike rather than a run. One rule decides which days those are for every
 * planner — the template, a model's draft, and a next cycle carried over from
 * the last — so a day is never a leg day to one and not to another.
 */

/** Thirty minutes of cardio, as the toggle promises. */
export const CARDIO_BLOCK_MINUTES = 30;

/**
 * What the estimator charges the cardio block: its thirty minutes plus the
 * setup every exercise carries. A day's band is measured on the whole session,
 * so the lifting's share of it is the band less this, not less thirty.
 */
export const CARDIO_SESSION_MINUTES = estimateExerciseMinutes({
  sets: 1,
  repMin: null,
  repMax: null,
  targetDurationSeconds: CARDIO_BLOCK_MINUTES * 60,
  restSeconds: 0,
  patternBucket: null,
});

/**
 * The shortest session cardio is planned into: thirty minutes of cardio still
 * leaves forty-five of lifting. Shared with the training-setup toggle, which is
 * disabled below it.
 */
export const MIN_MINUTES_FOR_CARDIO = 75;

/** Whether this profile's plans carry cardio: asked for, and room for it. */
export function wantsCardio(
  profile: Pick<PlannerProfile, "includeCardio" | "maxWorkoutMinutes">,
): boolean {
  return (
    profile.includeCardio === true &&
    profile.maxWorkoutMinutes >= MIN_MINUTES_FOR_CARDIO
  );
}

/**
 * A dedicated leg day: at least one squat or hinge, and no pressing, pulling
 * or arm work. Core, carries, cardio and unclassified rows say nothing either
 * way, so a lower day with a plank and a farmer's walk is still a leg day, and
 * a full-body day — which always presses — never is.
 */
export function isLegDay(
  exercises: readonly { exerciseId: string }[],
  patternOf: (exerciseId: string) => string | undefined,
): boolean {
  const buckets = exercises.map((exercise) =>
    bucketFor(patternOf(exercise.exerciseId) ?? ""),
  );

  return (
    buckets.some((bucket) => bucket === "knee" || bucket === "hinge") &&
    !buckets.some(
      (bucket) => bucket === "push" || bucket === "pull" || bucket === "arms",
    )
  );
}

/**
 * The minutes of the session the cardio block takes off the lifting's band:
 * its estimated cost with cardio on, nothing with it off.
 */
export function cardioReserveMinutes(
  profile: Pick<PlannerProfile, "includeCardio" | "maxWorkoutMinutes">,
): number {
  return wantsCardio(profile) ? CARDIO_SESSION_MINUTES : 0;
}
