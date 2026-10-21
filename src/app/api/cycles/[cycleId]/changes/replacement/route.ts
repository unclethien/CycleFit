import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiUser } from "@/server/auth/middleware";
import { enforceAiQuota } from "@/server/http/ai-quota";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";
import { uuidParams } from "@/server/http/route-params";
import { WrongCycleLengthError } from "@/server/repositories/cycle-editor";
import {
  generateReplacementCycle,
  readReplacementDraft,
  replacementGenerationSchema,
} from "@/server/services/plan-replacement";

export const dynamic = "force-dynamic";

const MESSAGES = {
  not_found: "That reset request does not exist.",
  not_pending: "That reset request is no longer open.",
  not_active: "Only an active plan can be reset.",
  stale_revision: "The plan changed since you reviewed it. Preview again.",
  context_changed:
    "Your plan or preferences changed since you reviewed it. Preview again.",
  workout_in_progress:
    "Finish or abandon the workout in progress before planning a replacement.",
  trained_today:
    "You trained today, so a new plan can start tomorrow at the earliest. Ask Kai to start it tomorrow.",
  invalid_start_date:
    "That start day is no longer available. Ask for a new plan again.",
  not_onboarded: "Finish onboarding before planning a replacement.",
  unsupported_schedule: "Adjust your training schedule before planning a replacement.",
  no_replacement: "Plan a replacement before approving the reset.",
  replacement_changed:
    "The replacement changed since you reviewed it. Review the new one before approving.",
  replacement_invalid:
    "The replacement no longer passes its checks. Plan it again before approving.",
  planning_in_progress: "A plan is already being drafted. Give it a moment.",
  draft_changed:
    "The plan you were replacing changed in the meantime. Reload and look again.",
} as const;

/**
 * Plans the replacement for a recorded reset. The current plan stays live; the
 * generated cycle waits as a draft until the owner approves the reset.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ cycleId: string }> },
): Promise<NextResponse> {
  const limited = enforceRateLimit(
    request,
    "cycle-change-replacement",
    MUTATION_RATE_LIMIT,
  );
  if (limited) return limited;
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;
  const body = await parseJsonBody(request, replacementGenerationSchema, 1024);
  if (!body.ok) return body.response;
  const params = await uuidParams(context.params);
  if (!params.ok) return params.response;
  const { cycleId } = params.value;

  // The replacement is a model call like any other plan, so it spends the same
  // per-person planning budget.
  const overQuota = enforceAiQuota(auth.user.id, "planner");
  if (overQuota) return overQuota;

  let outcome;
  try {
    outcome = await generateReplacementCycle(auth.user.id, cycleId, body.data);
  } catch (error) {
    // The replacement's length is chosen before the write and checked again at
    // it, so this only fires when the user's cycle history changed in between.
    if (error instanceof WrongCycleLengthError)
      return apiError("conflict", error.message, {
        details: { reason: "wrong_cycle_length", expectedDays: error.expectedDays },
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
    { replacement: outcome },
    { headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * The replacement bound to a recorded reset, or `{ replacement: null }` while the
 * server is still planning it.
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
    "cycle-change-replacement-read",
    MUTATION_RATE_LIMIT,
  );
  if (limited) return limited;
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;
  const requestId = z
    .uuid()
    .safeParse(new URL(request.url).searchParams.get("requestId"));
  if (!requestId.success)
    return apiError("bad_request", "A reset request id is required.");
  const params = await uuidParams(context.params);
  if (!params.ok) return params.response;
  const { cycleId } = params.value;

  const outcome = await readReplacementDraft(auth.user.id, cycleId, requestId.data);
  if (!outcome.ok) {
    return apiError(
      outcome.reason === "not_found" ? "not_found" : "conflict",
      MESSAGES[outcome.reason],
      { details: { reason: outcome.reason } },
    );
  }
  return NextResponse.json(
    { replacement: outcome.replacement },
    { headers: { "Cache-Control": "no-store" } },
  );
}
