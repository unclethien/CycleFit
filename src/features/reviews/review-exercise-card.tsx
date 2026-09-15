"use client";

import { Button } from "@/components/controls";
import { useExercisePreference } from "@/features/exercises/use-exercise-preference";
import { statusChip, TREND_METRIC_LABELS } from "@/features/reviews/action-copy";
import { renderWhy } from "@/lib/progression/why-copy";
import type {
  ReviewExerciseMetrics,
  ReviewExerciseStatus,
} from "@/lib/reviews/contract";
import { formatLoad, fromKilograms, type EntryUnit } from "@/lib/workouts/load-units";

/**
 * One exercise's fortnight: where it stands, whether the numbers moved, how
 * hard it felt, and the engine's own sentence about why.
 *
 * Nothing here is computed. The status, the trend, the average effort and the
 * stall count are fields of the review; the only work this component does is
 * turn the stored kilograms into the unit the reader works in and a template
 * into a sentence.
 */

/** The chip's tone. Up is the accent; a deload is a caution, pain is a stop. */
const CHIP_TONE: Record<ReviewExerciseStatus, string> = {
  first: "tag",
  up: "tag acc",
  hold: "tag",
  deload: "tag warn",
  off: "tag",
  pain: "tag danger",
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
  const chip = statusChip(exercise.status);
  const { trend } = exercise;
  const why = renderWhy(exercise.why);
  const preference = useExercisePreference(exercise.exerciseId, {
    favorite: exercise.favorite,
    disliked: exercise.disliked,
  });

  return (
    <section
      className="card"
      aria-label={exercise.name}
      data-testid={`review-exercise-${exercise.exerciseId}`}
    >
      <div className="row between" style={{ marginBottom: 8 }}>
        <span className="t-head">{exercise.name}</span>
        {chip === null ? null : (
          <span
            className={CHIP_TONE[exercise.status]}
            data-testid={`review-status-${exercise.exerciseId}`}
          >
            {chip}
          </span>
        )}
      </div>

      <p className="small" data-testid={`review-trend-${exercise.exerciseId}`}>
        {trend.metric === null ||
        trend.unit === null ||
        trend.first === null ||
        trend.last === null ? (
          <span className="dim">Not enough sessions to show a trend.</span>
        ) : (
          <>
            {TREND_METRIC_LABELS[trend.metric]}{" "}
            {formatTrendValue(trend.first, trend.unit, unit)} →{" "}
            {formatTrendValue(trend.last, trend.unit, unit)}
          </>
        )}
      </p>

      <p className="small" data-testid={`review-target-${exercise.exerciseId}`}>
        <strong>Target:</strong>{" "}
        {exercise.capturedTarget
          ? `${exercise.capturedTarget.sets} sets × ${exercise.capturedTarget.seconds !== null ? `${exercise.capturedTarget.seconds}s` : `${exercise.capturedTarget.reps} reps`} (captured at start)`
          : exercise.targetEvaluation === "non-evaluable"
            ? "Captured targets are mixed, manual or inherited; progression is not graded."
            : "Unknown historical target; progression uses the current plan as a legacy fallback."}
      </p>

      {exercise.latestCompletion ? (
        <p
          className="small"
          data-testid={`review-completed-target-${exercise.exerciseId}`}
        >
          <strong>Completed:</strong> {exercise.latestCompletion.sets} intended sets
          last session
          {exercise.latestCompletion.min !== null
            ? ` · ${exercise.latestCompletion.min}${exercise.latestCompletion.max !== exercise.latestCompletion.min ? `–${exercise.latestCompletion.max}` : ""} ${exercise.latestCompletion.unit}`
            : ""}
        </p>
      ) : null}

      <div className="stats">
        <div className="stat">
          <div className="l">Cycle sets</div>
          <div className="v" data-testid={`review-sets-${exercise.exerciseId}`}>
            {exercise.completedSets}
            <span className="unit"> of {exercise.plannedSets}</span>
          </div>
        </div>
        <div className="stat">
          <div className="l">Effort</div>
          <div className="v" data-testid={`review-effort-${exercise.exerciseId}`}>
            {exercise.avgRir === null ? (
              <span className="unit">Not rated</span>
            ) : (
              <>
                {exercise.avgRir}
                <span className="unit"> RIR</span>
              </>
            )}
          </div>
        </div>
        <div className="stat">
          <div className="l">Stalls</div>
          <div className="v" data-testid={`review-stalls-${exercise.exerciseId}`}>
            {exercise.stallCount}
          </div>
        </div>
      </div>

      {why === null ? null : (
        <p
          className="small dim"
          style={{ marginTop: 10 }}
          data-testid={`review-why-${exercise.exerciseId}`}
        >
          <strong>Next:</strong> {why}
        </p>
      )}

      {/*
        Here rather than only in the library because this is the moment the
        question is live: the fortnight just ended, the reader is looking at
        what it cost them, and a dislike recorded now is what the next review
        reads when it decides whether to rotate this exercise out.
      */}
      <div className="row" style={{ marginTop: 10 }}>
        <Button
          variant={preference.flags.disliked ? "danger" : "plain"}
          size="sm"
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
      </div>

      {preference.save.isError ? (
        <p
          className="small err"
          role="alert"
          data-testid={`review-dislike-error-${exercise.exerciseId}`}
        >
          That did not save. {preference.save.error.message}
        </p>
      ) : null}
    </section>
  );
}
