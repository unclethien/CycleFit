"use client";

import type { CycleReviewView } from "@/lib/reviews/contract";

/**
 * The cycle in four numbers, as one ruled strip: a small label over each
 * figure, so the four read across like a ledger's column heads.
 *
 * Its own component rather than Stats' `SummaryTiles`: that one is bound to the
 * heatmap payload and to the four labels the training window has, and bending
 * it to take either payload would leave one screen reading the other's words.
 *
 * Every figure is a field of the review. Adherence and set completion are
 * columns the server rounded once, so the two percentages sitting side by side
 * here cannot have been rounded differently; only the trailing decimals are
 * dropped for width.
 */
export function ReviewSummaryTiles({ review }: { review: CycleReviewView }) {
  const { metrics } = review;
  const deferredSets = deferredSetsOf(metrics);

  return (
    <div className="nx-box" data-testid="review-tiles">
      <dl className="nx-review-nums">
        <div>
          <dt>Adherence</dt>
          <dd data-testid="review-tile-adherence">
            {Math.round(review.adherencePct)}%
          </dd>
        </div>
        <div>
          <dt>Sets done</dt>
          <dd data-testid="review-tile-set-completion">
            {Math.round(review.setCompletionPct)}%
          </dd>
        </div>
        <div>
          <dt>Workouts</dt>
          <dd data-testid="review-tile-workouts">
            {metrics.completedWorkouts}
            <span className="nx-review-of"> of {metrics.scheduledWorkouts}</span>
          </dd>
        </div>
        <div>
          <dt>Records</dt>
          <dd data-testid="review-tile-records">{metrics.records}</dd>
        </div>
      </dl>
      {/*
        Why "Sets done" can be high on a cycle that did less work. It is
        measured against the sets this cycle ACCEPTED, and a shorter version of
        a workout lowers that denominator on purpose — so the volume set aside
        is reported under the strip rather than folded into it.
      */}
      {deferredSets === 0 ? null : (
        <p className="nx-review-deferred" data-testid="review-tile-deferred">
          {deferredSets} {deferredSets === 1 ? "set" : "sets"} skipped to fit your time
        </p>
      )}
    </div>
  );
}

/**
 * Sets a time budget set aside across the cycle, or zero.
 *
 * Asked of the envelope rather than assumed present: a review computed by an
 * earlier metrics version has no such figure, and a stored envelope is recomputed
 * by the version gate rather than migrated — so this screen has to render both
 * shapes for as long as one of each can exist.
 */
function deferredSetsOf(metrics: CycleReviewView["metrics"]): number {
  return "deferredSets" in metrics && typeof metrics.deferredSets === "number"
    ? metrics.deferredSets
    : 0;
}
