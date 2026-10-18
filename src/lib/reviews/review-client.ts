import { z } from "zod";

import {
  DRAFT_POLL_PACE,
  planOrAwaitDraft,
  type PlannerStatus,
  type PollPace,
} from "@/lib/cycles/await-written-cycle";
import { newOperationId } from "@/lib/offline/uuid";
import { fetchJson } from "@/lib/query/fetch-json";
import {
  cycleReviewViewSchema,
  nextCycleResultSchema,
  reviewEligibilitySchema,
  type CycleReviewView,
  type NextCycleResult,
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
  return postDeterministicPlan(cycleId, {}, signal);
}

/**
 * Plans the next cycle deterministically, optionally in place of the draft
 * that is already waiting.
 *
 * `replaceDraft` is the "use the deterministic plan instead" action taken from
 * a drafted plan: the draft the user is looking at is thrown away and the
 * engine's own fortnight is planned in its place, in one transaction, so they
 * are never left with two plans or none.
 */
export async function postDeterministicPlan(
  cycleId: string,
  options: { replaceDraft?: boolean } = {},
  signal?: AbortSignal,
): Promise<DeterministicPlanResult> {
  return deterministicPlanResponseSchema.parse(
    await fetchJson<unknown>(reviewUrl(cycleId, "/deterministic-plan"), {
      method: "POST",
      body: JSON.stringify({ replaceDraft: options.replaceDraft ?? false }),
      ...(signal ? { signal } : {}),
    }),
  );
}

/**
 * Asks the model for the next cycle, and reports what actually got planned.
 *
 * The answer may say `deterministic`: the model can be unreachable, answer with
 * something that is not a plan, or answer with one the gates refuse — which is
 * reported differently again when the fortnight being adapted was not one week
 * repeated. In all of those the user still gets a fortnight, with
 * `fallbackReason` saying which happened, so the screen can tell them rather
 * than quietly presenting the engine's plan as the model's.
 *
 * A refusal (no review, a stale one, no model bound) arrives as an `HttpError`
 * carrying the server's own sentence; the response body also names the reason
 * for a caller that wants to branch on it (`nextCycleRefusalSchema`).
 *
 * Planning outlasts what a tunnel waits for, so a request cut that way is read
 * back until the draft lands instead of being asked again, which would start a
 * second plan. `replacing` names the draft a regenerate is replacing, so the
 * one still waiting is not mistaken for the answer. A draft found that way
 * carries only its cycle, since the summary was never sent.
 */
export async function postAiPlan(
  cycleId: string,
  options: { regenerate?: boolean; replacing?: string | null } = {},
  signal?: AbortSignal,
  pace: PollPace = DRAFT_POLL_PACE,
): Promise<NextCycleResult | { cycleId: string; existing: false }> {
  const requestId = newOperationId();
  return planOrAwaitDraft(
    async () =>
      nextCycleResultSchema.parse(
        await fetchJson<unknown>(reviewUrl(cycleId, "/ai-plan"), {
          method: "POST",
          body: JSON.stringify({ regenerate: options.regenerate ?? false, requestId }),
          ...(signal ? { signal } : {}),
        }),
      ),
    (readSignal) => readAiPlanStatus(cycleId, readSignal),
    options.replacing ?? null,
    pace,
    signal,
  );
}

const plannerStatusSchema = z.strictObject({
  planning: z.boolean(),
  cycleId: z.uuid().nullable(),
});

/**
 * Whether the server is still drafting this review's next cycle, and the draft
 * waiting for it. For a request the connection gave up on; it plans nothing.
 */
export async function readAiPlanStatus(
  cycleId: string,
  signal?: AbortSignal,
): Promise<PlannerStatus> {
  return plannerStatusSchema.parse(
    await fetchJson<unknown>(reviewUrl(cycleId, "/ai-plan"), {
      ...(signal ? { signal } : {}),
    }),
  );
}
