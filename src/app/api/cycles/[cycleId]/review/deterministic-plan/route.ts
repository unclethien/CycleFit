import { NextResponse } from "next/server";
import { z } from "zod";

import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";
import { uuidParams } from "@/server/http/route-params";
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

const requestSchema = z.strictObject({
  /**
   * Throw away the draft planned from this review and plan the engine's
   * fortnight in its place — the "use the deterministic plan instead" action,
   * taken from a plan the model wrote. Without it a waiting draft is handed
   * back untouched.
   */
  replaceDraft: z.boolean().default(false),
});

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
  draft_changed: [
    "conflict",
    "The plan you were replacing changed in the meantime. Reload and look again.",
  ],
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

  const body = await parseJsonBody(request, requestSchema);
  if (!body.ok) return body.response;

  const params = await uuidParams(context.params);

  if (!params.ok) return params.response;

  const { cycleId } = params.value;
  const outcome = await createDeterministicNextCycle(
    auth.user.id,
    cycleId,
    new Date(),
    { replaceDraft: body.data.replaceDraft },
  );

  if (!outcome.ok) {
    const [code, message] = FAILURES[outcome.reason];
    return apiError(code, message, outcome.message ? { details: outcome.message } : {});
  }

  return NextResponse.json({ cycleId: outcome.cycleId, existing: outcome.existing });
}
