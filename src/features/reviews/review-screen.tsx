"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { Button } from "@/components/controls";
import { Icon } from "@/components/icon";
import { MISSING_DATA_LABELS } from "@/features/reviews/action-copy";
import { ReviewActions } from "@/features/reviews/review-actions";
import { ReviewExerciseCard } from "@/features/reviews/review-exercise-card";
import { ReviewSummaryTiles } from "@/features/reviews/review-summary-tiles";
import { dayDate, formatDateRange } from "@/lib/cycles/describe";
import { cycleKeys, reviewKeys } from "@/lib/query/keys";
import {
  computeCycleReview,
  createDeterministicPlan,
  fetchCycleReview,
} from "@/lib/reviews/review-client";
import type { CycleReviewView } from "@/lib/reviews/contract";
import { entryUnitFor, type UnitSystem } from "@/lib/workouts/load-units";

/**
 * `/review/[cycleId]` — what the last fortnight came to, and what to do next.
 *
 * The review is computed on demand from this screen (no cron runs anywhere), so
 * the button that asks for it is the same user action that completes an ended
 * cycle. That is why a review is never fetched lazily on render: measuring the
 * cycle changes its status, and a screen load is not a decision.
 *
 * A stale review — a workout recovered from a disconnected device after the
 * numbers were taken — is shown with a Refresh, not hidden. The next cycle it
 * would seed is the thing that must not be built from it, so that button is
 * the one that goes dead.
 */

/** The reason the deterministic plan is refused while the numbers are behind. */
const STALE_REASON =
  "A workout arrived after this review was measured. Refresh it before planning the next cycle.";

function ReviewBody({
  review,
  unitSystem,
}: {
  review: CycleReviewView;
  unitSystem: UnitSystem;
}) {
  const unit = entryUnitFor(unitSystem);
  const exerciseNames = new Map(
    review.metrics.exercises.map((exercise) => [exercise.exerciseId, exercise.name]),
  );

  return (
    <>
      <ReviewSummaryTiles review={review} />

      {review.metrics.missingData.length === 0 ? null : (
        <p className="small dim" data-testid="review-missing-data">
          Not recorded this cycle:{" "}
          {review.metrics.missingData
            .map((datum) => MISSING_DATA_LABELS[datum])
            .join(", ")}
          .
        </p>
      )}

      <h4 className="sec">Exercises</h4>
      {review.metrics.exercises.length === 0 ? (
        <p className="muted small" data-testid="review-no-exercises">
          No completed sessions to measure. Nothing was logged against this cycle.
        </p>
      ) : (
        review.metrics.exercises.map((exercise) => (
          <ReviewExerciseCard
            key={exercise.exerciseId}
            exercise={exercise}
            unit={unit}
          />
        ))
      )}

      <ReviewActions actions={review.actions} exerciseNames={exerciseNames} />
    </>
  );
}

export function ReviewScreen({
  cycleId,
  unitSystem,
}: {
  cycleId: string;
  unitSystem: UnitSystem;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();

  const review = useQuery({
    queryKey: reviewKeys.detail(cycleId),
    queryFn: ({ signal }) => fetchCycleReview(cycleId, signal),
    retry: false,
  });

  const compute = useMutation({
    mutationFn: () => computeCycleReview(cycleId),
    onSuccess: () => {
      // Measuring an ended cycle completes it, so the plan list and Today are
      // both out of date the moment this returns.
      void queryClient.invalidateQueries({ queryKey: reviewKeys.detail(cycleId) });
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
    },
  });

  const plan = useMutation({
    mutationFn: () => createDeterministicPlan(cycleId),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
      // The draft is approved on the plan screen, which already edits drafts
      // and already owns the Activate button. `existing` needs no branch here:
      // either way this is the cycle to open.
      router.push(`/plan/${result.cycleId}`);
    },
  });

  const eligibility = review.data?.eligibility ?? null;
  const view = review.data?.review ?? null;
  const stale = view?.stale ?? false;
  const measured = view?.metrics.window ?? null;

  return (
    <main className="page" data-testid="review-screen">
      <div className="hdr back">
        <Link href="/plan" className="iconbtn" aria-label="Back to plan">
          <Icon name="chevronLeft" />
        </Link>
        <div className="grow">
          <h1>Cycle review</h1>
          <div className="sub">
            {measured === null
              ? "The last fourteen days"
              : formatDateRange(measured.startsOn, measured.endsOn)}
          </div>
        </div>
      </div>

      {review.isPending ? (
        <p className="muted small" data-testid="review-loading">
          Loading…
        </p>
      ) : null}

      {review.isError ? (
        <p className="muted small" data-testid="review-load-error">
          Could not load this review. It needs a connection.
        </p>
      ) : null}

      {eligibility?.status === "open" ? (
        <section className="card" data-testid="review-window-open">
          <h2>Still running</h2>
          <p className="small">
            This cycle is measured once its window closes on{" "}
            {dayDate(eligibility.endsOn, 0)}. Keep training — there is nothing to review
            yet.
          </p>
        </section>
      ) : null}

      {eligibility?.status === "archived" ? (
        <section className="card" data-testid="review-archived">
          <h2>No review</h2>
          <p className="small">
            You reset this cycle, so it was never finished. A cycle that was replaced
            part-way through gets no review; the plan that replaced it will have one.
          </p>
        </section>
      ) : null}

      {eligibility?.status === "ended" ? (
        <section className="card" data-testid="review-not-computed">
          <h2>Ready to review</h2>
          <p className="small" style={{ marginBottom: 12 }}>
            This cycle&rsquo;s fourteen days are done. Measuring it finishes the cycle
            and shows you what moved.
          </p>
          <Button
            variant="primary"
            icon="chartLine"
            disabled={compute.isPending}
            onClick={() => void compute.mutateAsync().catch(() => undefined)}
            data-testid="compute-review"
          >
            {compute.isPending ? "Measuring…" : "Compute review"}
          </Button>
        </section>
      ) : null}

      {compute.isError ? (
        <p className="small err" role="alert" data-testid="compute-review-error">
          {compute.error.message}
        </p>
      ) : null}

      {view === null ? null : (
        <>
          {stale ? (
            <section className="card" data-testid="review-stale">
              <h2>Out of date</h2>
              <p className="small" style={{ marginBottom: 12 }}>
                {STALE_REASON}
              </p>
              <Button
                variant="primary"
                icon="reset"
                disabled={compute.isPending}
                onClick={() => void compute.mutateAsync().catch(() => undefined)}
                data-testid="refresh-review"
              >
                {compute.isPending ? "Measuring…" : "Refresh review"}
              </Button>
            </section>
          ) : null}

          <ReviewBody review={view} unitSystem={unitSystem} />

          <section className="card" data-testid="review-next-cycle">
            <h2>Next cycle</h2>
            <p className="small" style={{ marginBottom: 12 }}>
              Keeps this cycle&rsquo;s structure and applies only the moves above that
              are ready. Nothing is live until you start it on the plan screen.
            </p>
            {stale ? (
              <p className="small dim" data-testid="use-deterministic-plan-blocked">
                {STALE_REASON}
              </p>
            ) : null}
            {plan.isError ? (
              <p
                className="small err"
                role="alert"
                data-testid="deterministic-plan-error"
              >
                {plan.error.message}
              </p>
            ) : null}
            <Button
              variant="primary"
              icon="clipboard"
              disabled={stale || plan.isPending}
              onClick={() => void plan.mutateAsync().catch(() => undefined)}
              data-testid="use-deterministic-plan"
            >
              {plan.isPending ? "Planning…" : "Use deterministic plan"}
            </Button>
          </section>
        </>
      )}
    </main>
  );
}
