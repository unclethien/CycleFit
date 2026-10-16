import { NextResponse } from "next/server";
import { z } from "zod";
import { coachClientCapabilitiesSchema, coachSendSchema } from "@/lib/coach/contracts";
import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import {
  apiError,
  enforceRateLimit,
  parseJsonBody,
  type ApiErrorCode,
} from "@/server/http/request";
import {
  sendCoachMessage,
  type CoachSendFailure,
} from "@/server/services/coach-conversation";

export const dynamic = "force-dynamic";

/**
 * The body names the request; the thread comes from the path.
 *
 * `capabilities` sits beside the request rather than inside it: the request is
 * hashed to recognise a replay, and what this build can display is not part of
 * what the user asked. An installed PWA that updates between a failed send and
 * its retry must still replay, not collide.
 *
 * Absent means a build from before the capability existed — the oldest client
 * is the one that cannot say anything, so silence has to read as "nothing new".
 * Unknown names are dropped rather than refused, for the opposite direction of
 * the same skew: a newer bundle against an older server.
 */
const sendBodySchema = coachSendSchema.omit({ threadId: true }).extend({
  capabilities: coachClientCapabilitiesSchema.optional(),
});

const ERROR_CODES: Record<CoachSendFailure, ApiErrorCode> = {
  ai_disabled: "unavailable",
  not_found: "not_found",
  conflict: "conflict",
  context_too_large: "bad_request",
  failed: "unavailable",
  timeout: "unavailable",
  cancelled: "conflict",
};

/**
 * Sends one message and waits, up to the coach deadline, for the reply.
 *
 * The same request id returns the saved reply rather than asking again; a
 * deliberate retry after a failure uses a new id. A disconnected client finds
 * the outcome by reading the thread.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ threadId: string }> },
): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "coach-message-send", MUTATION_RATE_LIMIT);
  if (limited) return limited;
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;
  const body = await parseJsonBody(request, sendBodySchema, 16 * 1024);
  if (!body.ok) return body.response;
  const { threadId } = await context.params;
  if (!z.uuid().safeParse(threadId).success)
    return apiError("not_found", "That conversation does not exist.");

  const { capabilities = [], ...send } = body.data;
  const outcome = await sendCoachMessage(auth.user.id, threadId, send, {
    capabilities,
  });
  if (!outcome.ok) {
    return apiError(ERROR_CODES[outcome.reason], outcome.message, {
      details: { reason: outcome.reason, messageId: outcome.messageId },
    });
  }
  return NextResponse.json(
    {
      replayed: outcome.replayed,
      message: outcome.message,
      proposal: outcome.proposal,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
