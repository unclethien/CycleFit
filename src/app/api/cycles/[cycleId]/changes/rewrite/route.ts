import { NextResponse } from "next/server";
import { z } from "zod";

import { requireApiUser } from "@/server/auth/middleware";
import { enforceAiQuota } from "@/server/http/ai-quota";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";
import { uuidParams } from "@/server/http/route-params";
import { PlannerBusyError } from "@/server/repositories/ai-runs";
import {
  generateRewrite,
  readRewriteDraft,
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
  const params = await uuidParams(context.params);
  if (!params.ok) return params.response;
  const { cycleId } = params.value;

  const overQuota = enforceAiQuota(auth.user.id, "planner");
  if (overQuota) return overQuota;

  let outcome;
  try {
    outcome = await generateRewrite(auth.user.id, cycleId, body.data);
  } catch (error) {
    // The planner is already drafting another plan for this user; this request
    // wrote nothing and can be sent again once that one lands.
    if (error instanceof PlannerBusyError)
      return apiError("conflict", error.message, {
        details: { reason: "planning_in_progress" },
      });
    throw error;
  }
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

/**
 * The draft bound to a recorded rewrite, or `{ rewrite: null }` while the server
 * is still planning it.
 *
 * Planning with the model outlasts what a tunnel waits for, so the screen whose
 * POST was cut reads here until the draft appears instead of asking again, which
 * would start a second plan.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ cycleId: string }> },
): Promise<NextResponse> {
  const limited = enforceRateLimit(
    request,
    "cycle-change-rewrite-read",
    MUTATION_RATE_LIMIT,
  );
  if (limited) return limited;
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;
  const requestId = z
    .uuid()
    .safeParse(new URL(request.url).searchParams.get("requestId"));
  if (!requestId.success)
    return apiError("bad_request", "A rewrite request id is required.");
  const params = await uuidParams(context.params);
  if (!params.ok) return params.response;
  const { cycleId } = params.value;

  const outcome = await readRewriteDraft(auth.user.id, cycleId, requestId.data);
  if (!outcome.ok) {
    return apiError(
      outcome.reason === "not_found" ? "not_found" : "conflict",
      MESSAGES[outcome.reason],
      { details: { reason: outcome.reason } },
    );
  }
  return NextResponse.json(
    { rewrite: outcome.rewrite },
    { headers: { "Cache-Control": "no-store" } },
  );
}
