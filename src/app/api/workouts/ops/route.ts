import { NextResponse } from "next/server";

import { workoutOperationSchema } from "@/lib/workouts/operations";
import {
  MAX_START_OPERATION_BYTES,
  workoutOperationByteLimit,
} from "@/lib/workouts/payload-limits";
import { QUEUE_OWNER_HEADER } from "@/lib/offline/queue-owner";
import { requireApiUser } from "@/server/auth/middleware";
import { apiError, parseJsonBody } from "@/server/http/request";
import { applyWorkoutOperation } from "@/server/services/workout-ops";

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
 * Deliberately NOT rate limited. A queue drain legitimately bursts a whole
 * offline session's operations at once, and §6 maps every 4xx to permanent
 * failure — a 429 here would park real workout data as `failed`. The endpoint
 * is auth-gated, single-user, and each request has a bounded body (starts have
 * a larger allowance for captured targets). If a rate limit is added, treat 429 as
 * retryable first.
 */

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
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
