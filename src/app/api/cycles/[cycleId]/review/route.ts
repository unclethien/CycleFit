import { NextResponse } from "next/server";

import { cycleReviewViewSchema, reviewEligibilitySchema } from "@/lib/reviews/contract";
import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit } from "@/server/http/request";
import { uuidParams } from "@/server/http/route-params";
import {
  computeCycleReview,
  readCycleReviewState,
} from "@/server/services/cycle-review";

/**
 * A cycle's review.
 *
 * `GET` reports the state as well as the review, because "not reviewable yet",
 * "reviewable", "reviewed" and "reset, so never" need four different things on
 * screen and a nullable review cannot tell them apart.
 *
 * `POST` is what computes one — and, since a fortnight that has run out is over
 * whether or not anything noticed, what completes the cycle. It is a mutation
 * rather than a lazy read on the `GET` so the user's own request is what closes
 * their cycle, and a rate limiter can bound the recomputation.
 */
export const dynamic = "force-dynamic";

const FAILURES = {
  not_found: ["not_found", "That cycle does not exist."],
  open: ["conflict", "This cycle is still running; it can be reviewed once it ends."],
  archived: ["conflict", "A cycle you reset does not get a review."],
} as const;

export async function GET(
  _request: Request,
  context: { params: Promise<{ cycleId: string }> },
): Promise<NextResponse> {
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const params = await uuidParams(context.params);

  if (!params.ok) return params.response;

  const { cycleId } = params.value;
  const state = await readCycleReviewState(auth.user.id, cycleId);
  if (!state) return apiError("not_found", FAILURES.not_found[1]);

  return NextResponse.json({
    eligibility: reviewEligibilitySchema.parse(state.eligibility),
    review: state.review === null ? null : cycleReviewViewSchema.parse(state.review),
  });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ cycleId: string }> },
): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "cycle-review", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const params = await uuidParams(context.params);

  if (!params.ok) return params.response;

  const { cycleId } = params.value;
  const outcome = await computeCycleReview(auth.user.id, cycleId);

  if (!outcome.ok) {
    const [code, message] = FAILURES[outcome.reason];
    return apiError(code, message);
  }

  return NextResponse.json({ review: cycleReviewViewSchema.parse(outcome.review) });
}
