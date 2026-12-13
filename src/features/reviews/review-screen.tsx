"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { Button, FieldError } from "@/components/nx";
import { Icon } from "@/components/icon";
import { MISSING_DATA_LABELS } from "@/features/reviews/action-copy";
import { DraftingProgress, draftingStateOf } from "@/features/cycles/drafting-progress";
import { ReviewActions } from "@/features/reviews/review-actions";
import { ReviewExerciseCard } from "@/features/reviews/review-exercise-card";
import { ReviewSummaryTiles } from "@/features/reviews/review-summary-tiles";
import { dayDate, formatDateRange } from "@/lib/cycles/describe";
import { isStaleAccountError } from "@/lib/query/account-fetch";
import { cycleKeys, reviewKeys } from "@/lib/query/keys";
import {
  computeCycleReview,
  fetchCycleReview,
  postAiPlan,
  postDeterministicPlan,
} from "@/lib/reviews/review-client";
import type { CycleReviewView } from "@/lib/reviews/contract";
import { entryUnitFor, type UnitSystem } from "@/lib/workouts/load-units";

/**
 * `/review/[cycleId]` — what the last fortnight came to, and what to do next.
 *
 * The review is computed on demand from this screen (no cron runs anywhere), so
 * the button that asks for it is the same user action that completes an ended
 * cycle. That is why a review is never fetched lazily on render: measuring the
 * cycle changes its status, and a screen load is not a decision. Back, a reload,
 * a bookmark and a tab left open must stay inert.
 *
 * The entry tap is the decision. "Review this cycle" (Today, the plan list) links
 * here with `?measure=1`, so the screen measures once on arrival and then
 * replaces the address with the plain one; a visit without it shows the
 * "Review the cycle" button and waits for the lifter to press it.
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
        <p className="nx-review-note" data-testid="review-missing-data">
          Not recorded this cycle:{" "}
          {review.metrics.missingData
            .map((datum) => MISSING_DATA_LABELS[datum])
            .join(", ")}
          .
        </p>
      )}

      <section className="nx-box" aria-labelledby="review-exercises-head">
        <div className="nx-box-head nx-ledger-cols">
          <h2 id="review-exercises-head">Exercises</h2>
          {review.metrics.exercises.length === 0 ? null : (
            <span className="nx-ledger-figs" aria-hidden="true">
              <span>Sets</span>
              <span>Feel</span>
              <span>Stalls</span>
            </span>
          )}
        </div>
        {review.metrics.exercises.length === 0 ? (
          <p className="nx-review-body" data-testid="review-no-exercises">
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
      </section>

      <ReviewActions actions={review.actions} exerciseNames={exerciseNames} />
    </>
  );
}

/**
 * Which plan this is a review of: its dates, and "in progress" while it has
 * not ended. A review can be opened before the window closes, so the header
 * never claims the cycle has just ended.
 */
function reviewSubtitle(
  shown: { startsOn: string; endsOn: string } | null,
  cycleWindow: { endsOn: string } | null,
  today: string | null,
): string {
  if (shown === null) return "Your training cycle";
  const range = formatDateRange(shown.startsOn, shown.endsOn);
  const endsOn = cycleWindow?.endsOn ?? shown.endsOn;
  return today !== null && today <= endsOn ? `${range} · in progress` : range;
}

export function ReviewScreen({
  cycleId,
  unitSystem,
  aiEnabled = false,
  measureOnArrival = false,
  cycleWindow = null,
  today = null,
}: {
  cycleId: string;
  unitSystem: UnitSystem;
  /** The reviewed plan's own dates, which the header names. */
  cycleWindow?: { startsOn: string; endsOn: string } | null;
  /** Today in the lifter's zone, to say whether the plan is still running. */
  today?: string | null;
  /** Whether there is a model to ask for the next fortnight; a server fact. */
  aiEnabled?: boolean;
  /**
   * The lifter tapped "Review this cycle" to get here (`?measure=1`), which is
   * the request to measure. Read once: the address is replaced as the screen
   * opens, and the screen must not change its mind when the prop follows it.
   */
  measureOnArrival?: boolean;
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
    mutationFn: () => postDeterministicPlan(cycleId, {}),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
      // The draft is approved on the plan screen, which already edits drafts
      // and already owns the Activate button. `existing` needs no branch here:
      // either way this is the cycle to open.
      router.push(`/plan/${result.cycleId}`);
    },
  });

  /**
   * The same next fortnight, planned by the model from the same review.
   *
   * A separate mutation rather than a flag on the one above, because the two
   * fail differently — the model's route refuses with its own reasons, one of
   * which is that the deployment has no model — and a shared error line would
   * put the wrong sentence under the wrong button.
   */
  const aiPlan = useMutation({
    mutationFn: () => postAiPlan(cycleId, {}),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
      router.push(`/plan/${result.cycleId}`);
      // The plan screen is server-rendered, so the draft it must show is the
      // one this request just wrote rather than whatever the router cached.
      router.refresh();
    },
  });

  /**
   * The draft either request landed in, once one has.
   *
   * The screen learns a draft exists by having asked for one; the review
   * payload does not carry it. That is enough for what it changes here —
   * offering the way into a draft instead of two ways to plan another.
   */
  const draftedCycleId = aiPlan.data?.cycleId ?? plan.data?.cycleId ?? null;

  const eligibility = review.data?.eligibility ?? null;
  const view = review.data?.review ?? null;
  const stale = view?.stale ?? false;
  const measured = view?.metrics.window ?? null;

  const ended = eligibility?.status === "ended";
  const [arrivedToMeasure] = useState(measureOnArrival);
  const { mutate: measure } = compute;

  /**
   * Measures an ended cycle that was asked for on the way in, then drops the
   * request from the address so a reload or Back does not ask again.
   *
   * The ref only keeps a development double effect, or a re-run while the
   * request is in flight, from asking twice; it does not survive a real
   * remount, which is what the plain address is for. A failure is not retried
   * on its own: the button below is the way to ask again. Idempotent on the
   * server either way.
   */
  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (!arrivedToMeasure || !ended || asked.current === cycleId) return;
    asked.current = cycleId;
    router.replace(`/review/${cycleId}`, { scroll: false });
    measure();
  }, [arrivedToMeasure, ended, cycleId, measure, router]);

  const planError =
    (plan.isError && !isStaleAccountError(plan.error)) ||
    (aiPlan.isError && !isStaleAccountError(aiPlan.error));

  return (
    <main className="nx-page nx-review" data-testid="review-screen">
      <header className="nx-pagehdr">
        <Link href="/plan" className="nx-iconbtn" aria-label="Back to plan">
          <Icon name="chevronLeft" />
        </Link>
        <div>
          <h1>Cycle review</h1>
          <p className="nx-pagehdr-sub">
            {reviewSubtitle(measured ?? cycleWindow, cycleWindow, today)}
          </p>
        </div>
      </header>

      {review.isPending ? (
        <p className="nx-review-note" data-testid="review-loading">
          Loading…
        </p>
      ) : null}

      {review.isError ? (
        <div
          className="nx-review-note grid justify-items-start gap-2"
          data-testid="review-load-error"
        >
          <p role="alert">Could not load this review. It needs a connection.</p>
          <Button
            size="sm"
            icon="reset"
            disabled={review.isFetching}
            onClick={() => void review.refetch()}
            data-testid="review-load-retry"
          >
            Retry
          </Button>
        </div>
      ) : null}

      {eligibility?.status === "open" ? (
        <section className="nx-box" data-testid="review-window-open">
          <h2 className="nx-box-head">Still running</h2>
          <div className="nx-review-body">
            <p>
              This cycle is measured once its window closes on{" "}
              {dayDate(eligibility.endsOn, 0)}. Keep training. There is nothing to
              review yet.
            </p>
          </div>
        </section>
      ) : null}

      {eligibility?.status === "archived" ? (
        <section className="nx-box" data-testid="review-archived">
          <h2 className="nx-box-head">No review</h2>
          <div className="nx-review-body">
            <p>
              You reset this cycle, so it was never finished. A cycle that was replaced
              part-way through gets no review; the plan that replaced it will have one.
            </p>
          </div>
        </section>
      ) : null}

      {ended && arrivedToMeasure && (compute.isIdle || compute.isPending) ? (
        <p className="nx-review-note" role="status" data-testid="review-measuring">
          Measuring this cycle…
        </p>
      ) : null}

      {ended && arrivedToMeasure && compute.isError ? (
        <section className="nx-box" data-testid="review-not-computed">
          <h2 className="nx-box-head">Not measured yet</h2>
          <div className="nx-review-body">
            <p>
              Measuring did not finish. It finishes the cycle and shows you what moved,
              and it needs a connection.
            </p>
            <Button
              variant="primary"
              icon="chartLine"
              onClick={() => measure()}
              data-testid="compute-review"
            >
              Review the cycle
            </Button>
          </div>
        </section>
      ) : null}

      {ended && !arrivedToMeasure ? (
        <section className="nx-box" data-testid="review-not-computed">
          <h2 className="nx-box-head">Ready to review</h2>
          <div className="nx-review-body">
            <p>
              Every day of this cycle is done. Measuring it finishes the cycle and shows
              you what moved.
            </p>
            <Button
              variant="primary"
              icon="chartLine"
              disabled={compute.isPending}
              onClick={() => void compute.mutateAsync().catch(() => undefined)}
              data-testid="compute-review"
            >
              {compute.isPending ? "Measuring…" : "Review the cycle"}
            </Button>
          </div>
        </section>
      ) : null}

      <FieldError
        message={
          compute.isError && !isStaleAccountError(compute.error)
            ? compute.error.message
            : undefined
        }
        testId="compute-review-error"
      />

      {view === null ? null : (
        <>
          {stale ? (
            <section className="nx-box" data-testid="review-stale">
              <h2 className="nx-box-head">Out of date</h2>
              <div className="nx-review-body">
                <p>{STALE_REASON}</p>
                <Button
                  variant="primary"
                  icon="reset"
                  disabled={compute.isPending}
                  onClick={() => void compute.mutateAsync().catch(() => undefined)}
                  data-testid="refresh-review"
                >
                  {compute.isPending ? "Measuring…" : "Refresh review"}
                </Button>
              </div>
            </section>
          ) : null}

          <ReviewBody review={view} unitSystem={unitSystem} />

          <section
            className="nx-box nx-merge"
            aria-labelledby="review-next-head"
            data-testid="review-next-cycle"
          >
            <div
              className="nx-merge-status"
              data-state={planError ? "error" : stale ? "blocked" : undefined}
            >
              <span className="nx-merge-icon" aria-hidden="true">
                <Icon name="clipboard" />
              </span>
              <div>
                <h2 className="nx-merge-title" id="review-next-head">
                  Next cycle
                </h2>
                <p className="nx-merge-text">
                  Keeps this cycle&rsquo;s structure and applies only the moves above
                  that are ready. Nothing is live until you start it on the plan screen.
                </p>
                {aiEnabled ? (
                  <p className="nx-merge-text">
                    A model can plan it instead, choosing among those same moves and
                    nothing else. You read what it changed and approve it yourself.
                  </p>
                ) : null}
              </div>
            </div>

            <div className="nx-merge-acts">
              {stale ? (
                <p
                  className="nx-merge-text"
                  data-testid="use-deterministic-plan-blocked"
                >
                  {STALE_REASON}
                </p>
              ) : null}
              <FieldError
                message={
                  plan.isError && !isStaleAccountError(plan.error)
                    ? plan.error.message
                    : undefined
                }
                testId="deterministic-plan-error"
              />
              <FieldError
                message={
                  aiPlan.isError && !isStaleAccountError(aiPlan.error)
                    ? aiPlan.error.message
                    : undefined
                }
                testId="ai-plan-error"
              />

              <DraftingProgress state={draftingStateOf(aiPlan)} />

              {/* Asking twice must not plan a second cycle, so once a draft is
                  waiting the two offers become the one way into it. */}
              {draftedCycleId === null ? (
                <>
                  {aiEnabled ? (
                    <Button
                      variant="primary"
                      icon="sparkles"
                      disabled={stale || aiPlan.isPending || plan.isPending}
                      onClick={() => void aiPlan.mutateAsync().catch(() => undefined)}
                      data-testid="use-ai-plan"
                    >
                      {aiPlan.isPending ? "Planning…" : "Let the coach plan it"}
                    </Button>
                  ) : null}
                  <Button
                    variant={aiEnabled ? "tinted" : "primary"}
                    icon="clipboard"
                    disabled={stale || plan.isPending || aiPlan.isPending}
                    onClick={() => void plan.mutateAsync().catch(() => undefined)}
                    data-testid="use-deterministic-plan"
                  >
                    {plan.isPending ? "Planning…" : "Plan next cycle"}
                  </Button>
                </>
              ) : (
                <Link
                  href={`/plan/${draftedCycleId}`}
                  className="nx-btn"
                  data-variant="primary"
                  data-testid="open-drafted-plan"
                >
                  <Icon name="clipboard" />
                  <span>Open the drafted plan</span>
                </Link>
              )}
            </div>
          </section>
        </>
      )}
    </main>
  );
}
