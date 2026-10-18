import { NextResponse } from "next/server";
import { z } from "zod";
import { coachClientCapabilitiesSchema, coachSendSchema } from "@/lib/coach/contracts";
import { requireApiUser } from "@/server/auth/middleware";
import { acquireAiSlot, enforceAiQuota } from "@/server/http/ai-quota";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { hasRecordedCoachTurn } from "@/server/repositories/coach";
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

  // One model turn at a time per person, across every thread: the per-thread
  // check only stops a second reply in the same conversation.
  const release = acquireAiSlot(auth.user.id, "coach");
  if (release === null) {
    return apiError("conflict", "Kai is still answering your last message.", {
      details: { reason: "conflict" },
    });
  }

  try {
    // A request id already recorded is answered from the saved reply and asks
    // the model nothing, so it spends nothing: retrying a send that succeeded
    // must still show its reply when the person is at their limit.
    const replay = await hasRecordedCoachTurn(auth.user.id, body.data.requestId);
    if (!replay) {
      const overQuota = enforceAiQuota(auth.user.id, "coach");
      if (overQuota) return overQuota;
    }

    return await sendAndRespond(auth.user.id, threadId, body.data);
  } finally {
    release();
  }
}

async function sendAndRespond(
  userId: string,
  threadId: string,
  data: z.infer<typeof sendBodySchema>,
): Promise<NextResponse> {
  const { capabilities = [], ...send } = data;
  const outcome = await sendCoachMessage(userId, threadId, send, {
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
