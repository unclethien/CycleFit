"use client";

import { Icon } from "@/components/icon";
import type { CycleReviewView } from "@/lib/reviews/contract";

/**
 * The cycle in four numbers.
 *
 * The same `.tiles` grammar the Stats overview uses (DESIGN_SYSTEM §1.4), but
 * its own component rather than `SummaryTiles`: that one is bound to the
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
    <div className="tiles" data-testid="review-tiles">
      <div className="tile">
        <div className="l">
          <Icon name="checkCircle" />
          Adherence
        </div>
        <div className="v" data-testid="review-tile-adherence">
          {Math.round(review.adherencePct)}%
        </div>
      </div>
      <div className="tile">
        <div className="l">
          <Icon name="list" />
          Sets done
        </div>
        <div className="v" data-testid="review-tile-set-completion">
          {Math.round(review.setCompletionPct)}%
        </div>
        {/*
          Why the percentage above can be high on a cycle that did less work.
          It is measured against the sets this cycle ACCEPTED, and a shorter
          version of a workout lowers that denominator on purpose — so the
          volume set aside is reported beside it rather than folded into it.
        */}
        {deferredSets === 0 ? null : (
          <div className="l" data-testid="review-tile-deferred">
            {deferredSets} sets deferred by time budgets
          </div>
        )}
      </div>
      <div className="tile">
        <div className="l">
          <Icon name="dumbbell" />
          Workouts
        </div>
        <div className="v tile-v-sm" data-testid="review-tile-workouts">
          {metrics.completedWorkouts} of {metrics.scheduledWorkouts}
        </div>
      </div>
      <div className="tile">
        <div className="l">
          <Icon name="trophy" />
          Records
        </div>
        <div className="v" data-testid="review-tile-records">
          {metrics.records}
        </div>
      </div>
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
