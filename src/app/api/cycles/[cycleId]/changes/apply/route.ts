import { NextResponse } from "next/server";
import { planChangeApprovalSchema } from "@/lib/cycles/plan-controls";
import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";
import { uuidParams } from "@/server/http/route-params";
import { applyPlanChange } from "@/server/services/plan-controls";

export const dynamic = "force-dynamic";

/**
 * Applies a plan change the owner already recorded and reviewed.
 *
 * The recorded request decides what runs: a rest-day rotation moves days, a
 * reset archives the current plan and activates the replacement it generated.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ cycleId: string }> },
): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "cycle-change-apply", MUTATION_RATE_LIMIT);
  if (limited) return limited;
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;
  const body = await parseJsonBody(request, planChangeApprovalSchema, 2048);
  if (!body.ok) return body.response;

  const params = await uuidParams(context.params);

  if (!params.ok) return params.response;

  const { cycleId } = params.value;
  const outcome = await applyPlanChange(auth.user.id, cycleId, body.data);
  if (!outcome.ok) {
    return apiError(
      outcome.reason === "not_found"
        ? "not_found"
        : outcome.reason === "invalid_request"
          ? "bad_request"
          : "conflict",
      outcome.message,
      { details: { reason: outcome.reason } },
    );
  }
  return NextResponse.json(
    { result: outcome.result, replayed: outcome.replayed },
    { headers: { "Cache-Control": "no-store" } },
  );
}
