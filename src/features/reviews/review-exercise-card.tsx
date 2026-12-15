"use client";

import { Button, FieldError } from "@/components/nx";
import { TargetText } from "@/components/target-text";
import { useExercisePreference } from "@/features/exercises/use-exercise-preference";
import { statusChip, TREND_METRIC_LABELS } from "@/features/reviews/action-copy";
import { feelOfAverage } from "@/domain/progression/effort";
import { renderWhy } from "@/lib/progression/why-copy";
import type {
  ReviewExerciseMetrics,
  ReviewExerciseStatus,
} from "@/lib/reviews/contract";
import { formatLoad, fromKilograms, type EntryUnit } from "@/lib/workouts/load-units";
import { FEEL_WORDS } from "@/lib/workouts/set-summary";
import { formatTarget, type Target } from "@/lib/workouts/target-copy";

/**
 * One exercise's fortnight, as a row of the exercises table: its name and
 * standing, then the sets, effort and stalls in the table's columns, then
 * whether the numbers moved and the engine's own sentence about why.
 *
 * Nothing here is computed. The status, the trend, the average effort and the
 * stall count are fields of the review; the only work this component does is
 * turn the stored kilograms into the unit the reader works in and a template
 * into a sentence.
 */

/** The label's tone. Up is work done; a deload is a caution, pain is a stop. */
const CHIP_TONE: Record<ReviewExerciseStatus, string | undefined> = {
  first: undefined,
  up: "ok",
  hold: undefined,
  deload: "warn",
  off: undefined,
  pain: "failed",
};

/**
 * A trend end, in the reader's own unit.
 *
 * Loads are kilograms in the contract — the unit the column stores — so a
 * review computed while the profile said metric still reads correctly in
 * pounds after the profile changes. Seconds and reps are unit-free counts and
 * are printed as they are.
 */
function formatTrendValue(
  value: number,
  trendUnit: "kg" | "s" | "reps",
  unit: EntryUnit,
): string {
  if (trendUnit === "kg") return `${formatLoad(fromKilograms(value, unit))} ${unit}`;
  return trendUnit === "s" ? `${String(value)} s` : String(value);
}

export function ReviewExerciseCard({
  exercise,
  unit,
}: {
  exercise: ReviewExerciseMetrics;
  unit: EntryUnit;
}) {
  const chip = statusChip(exercise.status, exercise.why);
  const { trend } = exercise;
  const why = renderWhy(exercise.why);
  // The average of the taps as the word it falls in, never as a number of reps.
  const feel = feelOfAverage(exercise.avgRir);
  const preference = useExercisePreference(exercise.exerciseId, {
    favorite: exercise.favorite,
    disliked: exercise.disliked,
  });

  return (
    <section
      className="nx-ledger-row"
      aria-label={exercise.name}
      data-testid={`review-exercise-${exercise.exerciseId}`}
    >
      <div className="nx-ledger-line">
        <div className="nx-ledger-name">
          <span>{exercise.name}</span>
          {chip === null ? null : (
            <span
              className="nx-label"
              data-tone={CHIP_TONE[exercise.status]}
              data-testid={`review-status-${exercise.exerciseId}`}
            >
              {chip}
            </span>
          )}
        </div>
        {/* The table's header row is drawn for the eye only, so each figure
            carries its own name for a screen reader. */}
        <dl className="nx-ledger-figs">
          <div>
            <dt className="sr-only">Cycle sets</dt>
            <dd data-testid={`review-sets-${exercise.exerciseId}`}>
              {exercise.completedSets}
              <span className="nx-review-of"> of {exercise.plannedSets}</span>
            </dd>
          </div>
          <div>
            <dt className="sr-only">Feel</dt>
            <dd data-testid={`review-effort-${exercise.exerciseId}`}>
              {feel === null ? (
                <span className="nx-review-of">Not rated</span>
              ) : (
                FEEL_WORDS[feel]
              )}
            </dd>
          </div>
          <div>
            <dt className="sr-only">Stalls</dt>
            <dd data-testid={`review-stalls-${exercise.exerciseId}`}>
              {exercise.stallCount}
            </dd>
          </div>
        </dl>
      </div>

      <div className="nx-ledger-detail">
        <p data-testid={`review-trend-${exercise.exerciseId}`}>
          {trend.metric === null ||
          trend.unit === null ||
          trend.first === null ||
          trend.last === null ? (
            "Not enough workouts to show a trend."
          ) : (
            <>
              {TREND_METRIC_LABELS[trend.metric]}{" "}
              {formatTrendValue(trend.first, trend.unit, unit)} →{" "}
              {formatTrendValue(trend.last, trend.unit, unit)}
            </>
          )}
        </p>

        <p data-testid={`review-target-${exercise.exerciseId}`}>
          <strong>Target:</strong>{" "}
          {exercise.capturedTarget ? (
            <TargetText
              text={formatTarget(reviewTarget(exercise.capturedTarget), unit) ?? "—"}
              spoken={formatTarget(
                reviewTarget(exercise.capturedTarget),
                unit,
                "spoken",
              )}
            />
          ) : exercise.targetEvaluation === "non-evaluable" ? (
            "These sets had targets of their own or set by hand, so this review does not score the lift."
          ) : (
            "This lift’s targets were not saved with its workouts, so the review reads today’s plan instead."
          )}
        </p>

        {exercise.latestCompletion ? (
          <p data-testid={`review-completed-target-${exercise.exerciseId}`}>
            <strong>Completed:</strong> {exercise.latestCompletion.sets} planned sets
            last workout
            {exercise.latestCompletion.min !== null
              ? ` · ${exercise.latestCompletion.min}${exercise.latestCompletion.max !== exercise.latestCompletion.min ? `–${exercise.latestCompletion.max}` : ""} ${exercise.latestCompletion.unit}`
              : ""}
          </p>
        ) : null}

        {why === null ? null : (
          <p data-testid={`review-why-${exercise.exerciseId}`}>
            <strong>Next:</strong> {why}
          </p>
        )}

        {/*
          Here rather than only in the library because this is the moment the
          question is live: the fortnight just ended, the reader is looking at
          what it cost them, and a dislike recorded now is what the next review
          reads when it decides whether to rotate this exercise out.
        */}
        <Button
          variant={preference.flags.disliked ? "danger" : "ghost"}
          size="xs"
          icon="xmark"
          aria-pressed={preference.flags.disliked}
          disabled={preference.save.isPending}
          data-testid={`review-dislike-${exercise.exerciseId}`}
          onClick={() =>
            preference.save.mutate({ disliked: !preference.flags.disliked })
          }
        >
          {preference.flags.disliked ? "Not for me" : "Not for me?"}
        </Button>

        <FieldError
          message={
            preference.save.isError
              ? `That did not save. ${preference.save.error.message}`
              : undefined
          }
          testId={`review-dislike-error-${exercise.exerciseId}`}
        />
      </div>
    </section>
  );
}

/** The review's record of a lift's last captured sets, for `formatTarget`. */
function reviewTarget(captured: {
  sets: number;
  reps: number | null;
  seconds: number | null;
}): Target {
  return {
    sets: captured.sets,
    reps: captured.seconds === null ? captured.reps : null,
    seconds: captured.seconds,
  };
}
