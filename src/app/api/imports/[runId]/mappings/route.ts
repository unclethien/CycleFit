import { NextResponse } from "next/server";

import { mappingDecisionSchema } from "@/lib/imports/contract";
import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import {
  apiError,
  enforceRateLimit,
  isPayloadTooLarge,
  parseJsonBody,
} from "@/server/http/request";
import { uuidParams } from "@/server/http/route-params";
import { resolveMapping } from "@/server/services/workout-import";

import { importRefusal } from "../../refusals";

/**
 * `POST /api/imports/[runId]/mappings` — "this name is that exercise".
 *
 * The only place a source name is bound to an exercise, and always because a
 * person said so: the ladder scores, and only its exact and alias rungs answer
 * for them. The answer is remembered per user, so the next export never asks
 * again, and every session that was waiting on this one name is written in the
 * same transaction.
 */

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ runId: string }> },
): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "import-mapping", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, mappingDecisionSchema);
  if (!body.ok) {
    if (isPayloadTooLarge(body.response)) return body.response;
    return apiError("bad_request", "That is not a mapping this endpoint accepts.");
  }

  const params = await uuidParams(context.params);

  if (!params.ok) return params.response;

  const { runId } = params.value;
  const outcome = await resolveMapping(auth.user.id, runId, body.data);

  if (!outcome.ok) return importRefusal(outcome.reason);

  return NextResponse.json({ run: outcome.run });
}
