import { NextResponse } from "next/server";

import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit } from "@/server/http/request";
import { uuidParams } from "@/server/http/route-params";
import { activateCycle } from "@/server/services/cycle-activation";

/**
 * Make a cycle live.
 *
 * Its own endpoint rather than a status field on the update, because activation
 * is a transition with its own rules — one active cycle per user, drafts only,
 * every one of its days present — and folding it into a general update would make those
 * rules reachable by any client that happened to send a status.
 */
export const dynamic = "force-dynamic";

const FAILURES = {
  not_found: ["not_found", "That cycle does not exist."],
  not_draft: ["conflict", "Only a draft cycle can be activated."],
  invalid: ["bad_request", "Fix the invalid cycle plan before activating it."],
  already_active: ["conflict", "You already have an active cycle."],
  window_passed: [
    "conflict",
    "Every day of this plan has already passed. Change its start date or plan a new one.",
  ],
} as const;

export async function POST(
  request: Request,
  context: { params: Promise<{ cycleId: string }> },
): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "cycle-activate", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const params = await uuidParams(context.params);

  if (!params.ok) return params.response;

  const { cycleId } = params.value;
  const outcome = await activateCycle(auth.user.id, cycleId);

  if (!outcome.ok) {
    const [code, message] = FAILURES[outcome.reason];
    return apiError(code, message);
  }

  return NextResponse.json({
    cycleId,
    activatedAt: outcome.activatedAt.toISOString(),
  });
}
