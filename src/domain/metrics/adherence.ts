import { countsAsTrained } from "@/domain/workouts/trained-session";
import { setTally } from "@/lib/workouts/workout-summary";
import {
  completedSessionsInWindow,
  sessionsInWindow,
  type ReviewCycleInput,
} from "./inputs";

/**
 * How much of the cycle happened.
 *
 * Missed workouts are not failures (PRODUCT_SPEC §17), so this counts days, not
 * intentions: the denominator is the days the cycle currently schedules, which
 * is what makes a rest-day rotation invisible here — rotating moves a day's
 * offset and changes nothing about how many days are workouts.
 */
export type AdherenceMetrics = {
  /** Days of the cycle that are not rest days. */
  scheduledWorkouts: number;
  /** Distinct cycle days with a completed session; a second one counts once. */
  completedWorkouts: number;
  /**
   * Sessions abandoned inside the window after at least one set was logged. A
   * workout discarded with nothing logged was a start by mistake, not a
   * workout cut short, so it is not counted.
   */
  abandonedWorkouts: number;
  /**
   * Completed sessions with no day left in the cycle: an ad-hoc workout, or a
   * day a plan edit removed. Real work, but nothing to measure it against, so
   * it is reported beside adherence rather than folded into it.
   */
  unscheduledSessions: number;
  adherencePct: number;
};

/**
 * The rounding both of the review's percentages share, so the two numbers that
 * sit side by side on the screen cannot be rounded differently. Two decimals;
 * an empty denominator is 0 rather than NaN, and the result never exceeds 100
 * even when more sessions were completed than days were scheduled.
 */
export function reviewPercent(part: number, whole: number): number {
  if (!(whole > 0)) return 0;
  return Math.round(Math.min(100, (part / whole) * 100) * 100) / 100;
}

export function computeAdherence(input: ReviewCycleInput): AdherenceMetrics {
  const dayIds = new Set(input.days.map((day) => day.id));
  const scheduledWorkouts = input.days.filter((day) => !day.isRest).length;

  const completedDayIds = new Set<string>();
  let unscheduledSessions = 0;
  for (const session of completedSessionsInWindow(input)) {
    if (session.workoutDayId !== null && dayIds.has(session.workoutDayId)) {
      completedDayIds.add(session.workoutDayId);
    } else {
      unscheduledSessions += 1;
    }
  }

  const abandonedWorkouts = sessionsInWindow(input).filter(
    (session) =>
      session.status === "abandoned" &&
      countsAsTrained({
        status: session.status,
        // Sets, not rows: a one-sided set counts once both sides are done.
        completedSets: setTally(
          session.exerciseLogs.map((log) => ({ setLogs: log.sets })),
        ).done,
      }),
  ).length;

  return {
    scheduledWorkouts,
    completedWorkouts: completedDayIds.size,
    abandonedWorkouts,
    unscheduledSessions,
    adherencePct: reviewPercent(completedDayIds.size, scheduledWorkouts),
  };
}
