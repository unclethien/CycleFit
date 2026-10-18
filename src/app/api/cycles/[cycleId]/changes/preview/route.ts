import { NextResponse } from "next/server";
import { planControlPreviewSchema } from "@/lib/cycles/plan-controls";
import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";
import { uuidParams } from "@/server/http/route-params";
import { previewPlanControl } from "@/server/services/plan-controls";

export const dynamic = "force-dynamic";

/** Previews only. Applying changes remains unavailable until offline recovery ships. */
export async function POST(
  request: Request,
  context: { params: Promise<{ cycleId: string }> },
): Promise<NextResponse> {
  const limited = enforceRateLimit(
    request,
    "cycle-change-preview",
    MUTATION_RATE_LIMIT,
  );
  if (limited) return limited;
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;
  const body = await parseJsonBody(request, planControlPreviewSchema, 2048);
  if (!body.ok) return body.response;
  const params = await uuidParams(context.params);
  if (!params.ok) return params.response;
  const { cycleId } = params.value;
  const outcome = await previewPlanControl(auth.user.id, cycleId, body.data);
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
    { preview: outcome.preview },
    { headers: { "Cache-Control": "no-store" } },
  );
}
