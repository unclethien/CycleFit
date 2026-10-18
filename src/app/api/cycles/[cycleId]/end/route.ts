import { NextResponse } from "next/server";

import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit } from "@/server/http/request";
import { uuidParams } from "@/server/http/route-params";
import { endActiveCycle } from "@/server/services/plan-ending";

/**
 * Stop the active plan now.
 *
 * The plan is archived rather than completed: it keeps its logged workouts but
 * gets no review, and the next plan follows nothing. Ending an already-ended
 * plan answers as if it had just happened, so a retried tap is harmless.
 */
export const dynamic = "force-dynamic";

const FAILURES = {
  not_found: ["not_found", "That cycle does not exist."],
  not_active: ["conflict", "Only the active plan can be ended."],
  workout_in_progress: [
    "conflict",
    "Finish or abandon the workout in progress before ending this plan.",
  ],
} as const;

export async function POST(
  request: Request,
  context: { params: Promise<{ cycleId: string }> },
): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "cycle-end", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const params = await uuidParams(context.params);

  if (!params.ok) return params.response;

  const { cycleId } = params.value;
  const outcome = await endActiveCycle(auth.user.id, cycleId);

  if (!outcome.ok) {
    const [code, message] = FAILURES[outcome.reason];
    return outcome.reason === "not_found"
      ? apiError(code, message)
      : apiError(code, message, { details: { reason: outcome.reason } });
  }

  return NextResponse.json({ cycleId, status: "archived" });
}
