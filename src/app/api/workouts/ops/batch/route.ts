import { NextResponse } from "next/server";

import { QUEUE_OWNER_HEADER } from "@/lib/offline/queue-owner";
import {
  MAX_BATCH_BODY_BYTES,
  operationBatchRequestSchema,
  type OperationBatchResponse,
  type OperationBatchStopped,
} from "@/lib/workouts/operation-batch";
import { workoutOperationSchema } from "@/lib/workouts/operations";
import {
  MAX_WORKOUT_MUTATION_BYTES,
  serializedJsonBytes,
} from "@/lib/workouts/payload-limits";
import { requireApiUser } from "@/server/auth/middleware";
import { OPERATIONS_RATE_LIMIT } from "@/server/http/rate-limit";
import {
  apiError,
  apiErrorStatus,
  enforceRateLimit,
  parseJsonBody,
  type ApiErrorCode,
} from "@/server/http/request";
import { applyWorkoutOperation } from "@/server/services/workout-ops";

/**
 * `POST /api/workouts/ops/batch` — the offline queue's drain, several
 * operations to a request (docs/OFFLINE_SYNC.md §6).
 *
 * The same operations through the same function as `POST /api/workouts/ops`,
 * one transaction and one ledger row each, so a failure is isolated to the
 * operation that caused it and a replay of any of them is answered from the
 * ledger exactly as before. What changes is the round trips: a phone back
 * online with a workout's worth of sets sends one request instead of fifty.
 *
 * Applied in the order sent, stopping at the first operation that is not
 * applied. The answer is 200 with the operations that were applied and, when
 * there is one, the operation it stopped at with the status and code the single
 * route would have answered it. The status stays in the body because the HTTP
 * status describes the request, and this request did what it could.
 *
 * Rate limited with the single route's ceiling, under its own key: a refusal is
 * a 429, which the sync engine retries rather than parking the operations, and a
 * batch carries many operations, so a drain stays far below it.
 */

export const dynamic = "force-dynamic";

type Step =
  { ok: true; operationId: string } | { ok: false; stopped: OperationBatchStopped };

export async function POST(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "workout-ops-batch", OPERATIONS_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  if (request.headers.get(QUEUE_OWNER_HEADER) !== auth.user.id) {
    return apiError("forbidden", "This change belongs to a different account.");
  }

  const body = await parseJsonBody(
    request,
    operationBatchRequestSchema,
    MAX_BATCH_BODY_BYTES,
  );
  if (!body.ok) return body.response;

  const applied: OperationBatchResponse["applied"] = [];
  let stopped: OperationBatchStopped | null = null;

  for (const entry of body.data.operations) {
    const step = await applyOne(auth.user.id, entry);
    if (!step.ok) {
      stopped = step.stopped;
      break;
    }
    applied.push({ operationId: step.operationId });
  }

  return NextResponse.json({ applied, stopped } satisfies OperationBatchResponse);
}

async function applyOne(userId: string, entry: unknown): Promise<Step> {
  const operationId = operationIdOf(entry);

  // Before validation, as on the single route, so an enormous entry never
  // becomes parse work.
  if (serializedJsonBytes(entry) > MAX_WORKOUT_MUTATION_BYTES) {
    return refusal(operationId, "payload_too_large", "Request body is too large.");
  }

  const parsed = workoutOperationSchema.safeParse(entry);
  if (!parsed.success) {
    return refusal(operationId, "bad_request", "Request body failed validation.");
  }

  // A start carries captured targets and has its own, far larger allowance on
  // the single route; it is never sent in a batch.
  if (parsed.data.kind === "start_session") {
    return refusal(
      operationId,
      "bad_request",
      "A workout start is sent on its own, not in a batch.",
    );
  }

  try {
    const outcome = await applyWorkoutOperation({ userId, operation: parsed.data });

    if (outcome.status === "rejected") {
      return refusal(
        operationId,
        outcome.code ?? (outcome.reason === "conflict" ? "conflict" : "not_found"),
        outcome.message,
      );
    }

    return { ok: true, operationId };
  } catch (error) {
    // What the single route leaves to the framework: log it, answer a 500 the
    // client retries, and keep what earlier operations already committed.
    console.error("A batched workout operation failed.", error);
    return refusal(operationId, "internal_error", "The change could not be saved.");
  }
}

function refusal(operationId: string, code: ApiErrorCode, message: string): Step {
  return {
    ok: false,
    stopped: { operationId, status: apiErrorStatus(code), code, message },
  };
}

function operationIdOf(entry: unknown): string {
  return typeof entry === "object" &&
    entry !== null &&
    "operationId" in entry &&
    typeof entry.operationId === "string"
    ? entry.operationId
    : "";
}
