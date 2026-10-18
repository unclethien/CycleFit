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
import { nameCandidate, nameCandidateSchema } from "@/server/services/inspirations";

import { inspirationRefusal } from "../../refusals";

/**
 * `POST /api/inspirations/[id]/candidates` — the exercise the user named.
 *
 * The path every entry has, whether or not this deployment has a model: an
 * analysis that found nothing, a model that is switched off and a clip nobody
 * asked to analyse all end at the same form, and the candidate it writes goes
 * through the same matching ladder as the model's.
 */

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "inspiration-name", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, nameCandidateSchema);
  if (!body.ok) {
    if (isPayloadTooLarge(body.response)) return body.response;
    return apiError("bad_request", "That is not a name this endpoint accepts.");
  }

  const params = await uuidParams(context.params);

  if (!params.ok) return params.response;

  const { id } = params.value;
  const outcome = await nameCandidate(auth.user.id, id, body.data);

  if (!outcome.ok) return inspirationRefusal(outcome.reason);

  return NextResponse.json({ inspiration: outcome.inspiration }, { status: 201 });
}
