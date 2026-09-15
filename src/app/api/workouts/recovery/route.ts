import { NextResponse } from "next/server";
import { workoutRecoveryRequestSchema } from "@/lib/workouts/recovery";
import { QUEUE_OWNER_HEADER } from "@/lib/offline/queue-owner";
import { requireApiUser } from "@/server/auth/middleware";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";
import { MAX_WORKOUT_RECOVERY_BYTES } from "@/lib/workouts/payload-limits";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import {
  previewWorkoutRecovery,
  recoverWorkout,
} from "@/server/services/workout-recovery";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  // Limit before authenticating, as every other handler does: this endpoint has
  // the largest body allowance in the app, and the session lookup is a database
  // round trip that an unauthenticated flood should not reach.
  const limited = enforceRateLimit(request, "workout-recovery", MUTATION_RATE_LIMIT);
  if (limited) return limited;
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;
  if (request.headers.get(QUEUE_OWNER_HEADER) !== auth.user.id)
    return apiError("forbidden", "This queued workout belongs to a different account.");
  // The original queue operation may already occupy its full body allowance.
  // Recovery adds a bounded signed token and wrapper without shrinking that limit.
  const body = await parseJsonBody(
    request,
    workoutRecoveryRequestSchema,
    MAX_WORKOUT_RECOVERY_BYTES,
  );
  if (!body.ok) return body.response;
  if (body.data.action === "preview") {
    const outcome = await previewWorkoutRecovery(auth.user.id, body.data.operation);
    if (!outcome.ok) return apiError(outcome.reason, outcome.message);
    return NextResponse.json(outcome, { headers: { "Cache-Control": "no-store" } });
  }
  const outcome = await recoverWorkout(
    auth.user.id,
    body.data.operation,
    body.data.token,
  );
  if (outcome.status === "rejected") return apiError(outcome.reason, outcome.message);
  return NextResponse.json(outcome.result, {
    headers: { "Cache-Control": "no-store" },
  });
}
