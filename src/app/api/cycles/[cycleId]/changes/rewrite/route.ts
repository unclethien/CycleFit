import { NextResponse } from "next/server";
import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";
import {
  generateRewrite,
  REWRITE_MESSAGES,
  rewriteGenerationSchema,
} from "@/server/services/plan-rewrite";

export const dynamic = "force-dynamic";

const MESSAGES = {
  not_found: "That rewrite request does not exist.",
  not_pending: "That rewrite request is no longer open.",
  not_active: "Only an active plan can be rewritten.",
  stale_revision: "The plan changed since you reviewed it. Preview again.",
  context_changed:
    "Your plan, workouts or preferences changed since you reviewed it. Preview again.",
  outside_cycle: "Today is outside this plan's dates.",
  not_onboarded: "Finish onboarding before rewriting your plan.",
  ...REWRITE_MESSAGES,
} as const;

/**
 * Writes the replacement days for a recorded rewrite. The live plan is not
 * touched; the days wait as a draft until the owner approves the rewrite.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ cycleId: string }> },
): Promise<NextResponse> {
  const limited = enforceRateLimit(
    request,
    "cycle-change-rewrite",
    MUTATION_RATE_LIMIT,
  );
  if (limited) return limited;
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;
  const body = await parseJsonBody(request, rewriteGenerationSchema, 1024);
  if (!body.ok) return body.response;
  const { cycleId } = await context.params;

  const outcome = await generateRewrite(auth.user.id, cycleId, body.data);
  if (!outcome.ok) {
    return apiError(
      outcome.reason === "not_found" ? "not_found" : "conflict",
      outcome.message ?? MESSAGES[outcome.reason],
      { details: { reason: outcome.reason } },
    );
  }
  return NextResponse.json(
    { rewrite: outcome },
    { headers: { "Cache-Control": "no-store" } },
  );
}
