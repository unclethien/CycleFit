import { NextResponse } from "next/server";

import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit } from "@/server/http/request";
import { createDeterministicNextCycle } from "@/server/services/deterministic-plan";

/**
 * The next fortnight, planned from this cycle's review.
 *
 * Under the review rather than under `/cycles` because the review is the only
 * thing it is built from: the moves were already chosen and stored, and this
 * turns them into a draft cycle. It produces a draft and never activates it —
 * a person decides what goes live (docs/AI_SAFETY.md).
 */
export const dynamic = "force-dynamic";

const FAILURES = {
  not_found: ["not_found", "That cycle does not exist."],
  not_onboarded: ["conflict", "Finish onboarding before planning another cycle."],
  no_review: ["conflict", "Review this cycle before planning the next one."],
  stale_review: [
    "conflict",
    "A workout was logged after this review; refresh it before planning.",
  ],
  already_active: ["conflict", "You already have an active cycle."],
  draft_exists: ["conflict", "Decide about the plan already waiting for you first."],
  invalid: ["bad_request", "The planned cycle no longer fits your profile."],
} as const;

export async function POST(
  request: Request,
  context: { params: Promise<{ cycleId: string }> },
): Promise<NextResponse> {
  const limited = enforceRateLimit(
    request,
    "cycle-deterministic-plan",
    MUTATION_RATE_LIMIT,
  );
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const { cycleId } = await context.params;
  const outcome = await createDeterministicNextCycle(auth.user.id, cycleId);

  if (!outcome.ok) {
    const [code, message] = FAILURES[outcome.reason];
    return apiError(code, message, outcome.message ? { details: outcome.message } : {});
  }

  return NextResponse.json({ cycleId: outcome.cycleId, existing: outcome.existing });
}
