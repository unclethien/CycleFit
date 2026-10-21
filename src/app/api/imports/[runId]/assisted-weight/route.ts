import { NextResponse } from "next/server";

import { assistedWeightDecisionSchema } from "@/lib/imports/contract";
import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import {
  apiError,
  enforceRateLimit,
  isPayloadTooLarge,
  parseJsonBody,
} from "@/server/http/request";
import { uuidParams } from "@/server/http/route-params";
import { resolveAssistedWeight } from "@/server/services/workout-import";

import { importRefusal } from "../../refusals";

/**
 * `POST /api/imports/[runId]/assisted-weight` — "this is how to read the weight
 * the file gives for that assisted exercise".
 *
 * Asked once per name per run, because Strong's sign convention for assisted
 * exercises is not known: the person says whether the number is the help a band
 * or machine gave or is left out. The answer belongs to the run, not to the
 * person, and every workout that was only waiting on it is written in the same
 * transaction.
 */

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ runId: string }> },
): Promise<NextResponse> {
  const limited = enforceRateLimit(
    request,
    "import-assisted-weight",
    MUTATION_RATE_LIMIT,
  );
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, assistedWeightDecisionSchema);
  if (!body.ok) {
    if (isPayloadTooLarge(body.response)) return body.response;
    return apiError("bad_request", "That is not an answer this endpoint accepts.");
  }

  const params = await uuidParams(context.params);

  if (!params.ok) return params.response;

  const { runId } = params.value;
  const outcome = await resolveAssistedWeight(auth.user.id, runId, body.data);

  if (!outcome.ok) return importRefusal(outcome.reason);

  return NextResponse.json({ run: outcome.run });
}
