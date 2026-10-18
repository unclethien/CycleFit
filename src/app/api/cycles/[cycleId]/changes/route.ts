import { NextResponse } from "next/server";
import { planChangeRequestSchema } from "@/lib/cycles/plan-controls";
import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";
import { uuidParams } from "@/server/http/route-params";
import {
  CoachRepositoryError,
  recordPlanChangeRequest,
} from "@/server/repositories/coach";

export const dynamic = "force-dynamic";

/**
 * Records the intent behind a plan change the owner has previewed.
 *
 * Nothing changes here. The row pins the revision and context fingerprint the
 * user saw so that approval can prove the plan is still the one they reviewed.
 * Replaying the same request returns the existing row; the same id with a
 * different body is refused.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ cycleId: string }> },
): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "cycle-change-record", MUTATION_RATE_LIMIT);
  if (limited) return limited;
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;
  const body = await parseJsonBody(request, planChangeRequestSchema, 4096);
  if (!body.ok) return body.response;
  const params = await uuidParams(context.params);
  if (!params.ok) return params.response;
  const { cycleId } = params.value;
  if (body.data.cycleId !== cycleId)
    return apiError(
      "bad_request",
      "The request names a different cycle than the path.",
    );

  try {
    const recorded = await recordPlanChangeRequest(auth.user.id, body.data);
    return NextResponse.json(
      {
        replayed: recorded.replayed,
        request: {
          requestId: recorded.request.requestId,
          kind: recorded.request.kind,
          status: recorded.request.status,
          expectedRevision: recorded.request.baseRevision,
          contextHash: recorded.request.contextHash,
          draftId: recorded.request.draftId,
        },
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof CoachRepositoryError) {
      return apiError(error.reason, error.message, {
        details: { reason: error.reason },
      });
    }
    throw error;
  }
}
