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
