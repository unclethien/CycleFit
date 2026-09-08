import { z } from "zod";

import { fetchJson } from "@/lib/query/fetch-json";
import {
  cycleReviewViewSchema,
  reviewEligibilitySchema,
  type CycleReviewView,
  type ReviewEligibility,
} from "@/lib/reviews/contract";

/**
 * The client half of the cycle review.
 *
 * Every response is parsed with the shared contract rather than cast: the
 * server that answers may be newer than the client asking, and a review the
 * screen misreads is a number the user would act on. A stored envelope from an
 * older metrics version fails the parse on purpose — the review is cheap to
 * recompute and half of one is not worth showing.
 *
 * Browser-safe: `fetchJson` and Zod only, no server imports.
 */

const reviewResponseSchema = z.strictObject({
  eligibility: reviewEligibilitySchema,
  review: cycleReviewViewSchema.nullable(),
});

export type ReviewResponse = {
  eligibility: ReviewEligibility;
  review: CycleReviewView | null;
};

const computedResponseSchema = z.strictObject({ review: cycleReviewViewSchema });

/**
 * The draft cycle a deterministic plan landed in. `existing` says the draft was
 * already there, which is why the button that asks for one reads as "open" once
 * it has been made: asking twice must not plan a second cycle.
 */
const deterministicPlanResponseSchema = z.strictObject({
  cycleId: z.uuid(),
  existing: z.boolean(),
});

export type DeterministicPlanResult = z.infer<typeof deterministicPlanResponseSchema>;

const reviewUrl = (cycleId: string, path = ""): string =>
  `/api/cycles/${cycleId}/review${path}`;

export async function fetchCycleReview(
  cycleId: string,
  signal?: AbortSignal,
): Promise<ReviewResponse> {
  return reviewResponseSchema.parse(
    await fetchJson<unknown>(reviewUrl(cycleId), { ...(signal ? { signal } : {}) }),
  );
}

/**
 * Computes the review, or recomputes a stale one.
 *
 * A POST rather than a lazy GET because it is a write: a cycle whose window has
 * closed is completed by the same transaction that measures it (no cron runs
 * anywhere), so it happens when the user asks for it and not when a screen
 * happens to load.
 */
export async function computeCycleReview(
  cycleId: string,
  signal?: AbortSignal,
): Promise<CycleReviewView> {
  const { review } = computedResponseSchema.parse(
    await fetchJson<unknown>(reviewUrl(cycleId), {
      method: "POST",
      ...(signal ? { signal } : {}),
    }),
  );
  return review;
}

export async function createDeterministicPlan(
  cycleId: string,
  signal?: AbortSignal,
): Promise<DeterministicPlanResult> {
  return deterministicPlanResponseSchema.parse(
    await fetchJson<unknown>(reviewUrl(cycleId, "/deterministic-plan"), {
      method: "POST",
      ...(signal ? { signal } : {}),
    }),
  );
}
