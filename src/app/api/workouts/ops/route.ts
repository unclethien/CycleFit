import { NextResponse } from "next/server";

import { workoutOperationSchema } from "@/lib/workouts/operations";
import {
  MAX_START_OPERATION_BYTES,
  workoutOperationByteLimit,
} from "@/lib/workouts/payload-limits";
import { QUEUE_OWNER_HEADER } from "@/lib/offline/queue-owner";
import { requireApiUser } from "@/server/auth/middleware";
import { apiError, parseJsonBody, enforceRateLimit } from "@/server/http/request";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import { OPERATIONS_RATE_LIMIT } from "@/server/http/rate-limit";

/**
 * `POST /api/workouts/ops` — the single idempotent write the offline queue
 * drains into (docs/OFFLINE_SYNC.md §6, §7).
 *
 * One endpoint rather than one per entity, per this phase's architecture: the
 * queue posts `{operationId, kind, entityId, payload}` and the ledger decides
 * whether that is a first delivery or a replay. Being a Route Handler and not a
 * Server Action is load-bearing — action ids are per-build, so an operation
 * enqueued before a deploy would drain into an id that no longer exists.
 *
 * Rate limited, but far above any real session. A queue drain legitimately
 * bursts a whole offline session's operations at once, and §6 maps every 4xx
 * to permanent failure except 408 and 429 — so a refusal here is a 429, which
 * the sync engine retries instead of parking real workout data as `failed`. The
 * ceiling is there for a client stuck in a loop, not for a person; the endpoint
 * is also auth-gated, single-user, and each request has a bounded body (starts
 * have a larger allowance for captured targets).
 */

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "workout-ops", OPERATIONS_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  if (request.headers.get(QUEUE_OWNER_HEADER) !== auth.user.id) {
    return apiError("forbidden", "This change belongs to a different account.");
  }

  const body = await parseJsonBody(
    request,
    workoutOperationSchema,
    MAX_START_OPERATION_BYTES,
    workoutOperationByteLimit,
  );
  if (!body.ok) return body.response;

  const outcome = await applyWorkoutOperation({
    userId: auth.user.id,
    operation: body.data,
  });

  if (outcome.status === "rejected") {
    return apiError(
      outcome.code ?? (outcome.reason === "conflict" ? "conflict" : "not_found"),
      outcome.message,
    );
  }

  // A replay answers with the same body and the same status as the delivery
  // that applied it; the drain cannot tell them apart, which is the point.
  return NextResponse.json(outcome.result);
}
