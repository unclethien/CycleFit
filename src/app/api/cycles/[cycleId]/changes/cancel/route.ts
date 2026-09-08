import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";
import { cancelPlanChange } from "@/server/services/plan-replacement";

export const dynamic = "force-dynamic";

const cancelSchema = z.strictObject({ requestId: z.uuid() });

/** Withdraws a pending plan change and discards any replacement drafted for it. */
export async function POST(
  request: Request,
  context: { params: Promise<{ cycleId: string }> },
): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "cycle-change-cancel", MUTATION_RATE_LIMIT);
  if (limited) return limited;
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;
  const body = await parseJsonBody(request, cancelSchema, 512);
  if (!body.ok) return body.response;
  const { cycleId } = await context.params;

  const outcome = await cancelPlanChange(auth.user.id, cycleId, body.data.requestId);
  if (!outcome.ok) {
    return apiError(
      outcome.reason === "not_found" ? "not_found" : "conflict",
      outcome.reason === "not_found"
        ? "That plan change request does not exist."
        : "That plan change request is no longer open.",
      { details: { reason: outcome.reason } },
    );
  }
  return NextResponse.json(outcome, { headers: { "Cache-Control": "no-store" } });
}
