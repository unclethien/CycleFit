import { NextResponse } from "next/server";

import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import {
  apiError,
  enforceRateLimit,
  isPayloadTooLarge,
  parseJsonBody,
} from "@/server/http/request";
import { uuidParams } from "@/server/http/route-params";
import {
  candidateDecisionSchema,
  decideCandidate,
} from "@/server/services/inspirations";

import { inspirationRefusal } from "../../../refusals";

/**
 * `POST /api/inspirations/candidates/[candidateId]/decision` — the human step.
 *
 * The one place `resolved_exercise_id` is ever written, and always because a
 * person clicked: the matching ladder scores, it never resolves
 * (docs/INSPIRATION_PIPELINE.md). Under the candidate rather than under the
 * entry because the decision is about one detected exercise, and an entry can
 * be half-decided.
 */

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ candidateId: string }> },
): Promise<NextResponse> {
  const limited = enforceRateLimit(
    request,
    "inspiration-decision",
    MUTATION_RATE_LIMIT,
  );
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, candidateDecisionSchema);
  if (!body.ok) {
    if (isPayloadTooLarge(body.response)) return body.response;
    return apiError("bad_request", "That is not a decision this endpoint accepts.");
  }

  const params = await uuidParams(context.params);

  if (!params.ok) return params.response;

  const { candidateId } = params.value;
  const outcome = await decideCandidate(auth.user.id, candidateId, body.data);

  if (!outcome.ok) return inspirationRefusal(outcome.reason);

  return NextResponse.json({
    inspiration: outcome.inspiration,
    exerciseId: outcome.exerciseId,
  });
}
