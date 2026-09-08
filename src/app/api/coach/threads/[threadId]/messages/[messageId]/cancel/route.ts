import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit } from "@/server/http/request";
import { CoachRepositoryError } from "@/server/repositories/coach";
import { cancelCoachMessage } from "@/server/services/coach-conversation";

export const dynamic = "force-dynamic";

/**
 * Cancels a reply still being generated. The database decides: the message is
 * marked cancelled if it is still pending, and any answer arriving afterwards
 * is discarded. The upstream call is aborted when this process holds it;
 * across workers it may run to its deadline, and its billing is not promised
 * stopped.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ threadId: string; messageId: string }> },
): Promise<NextResponse> {
  const limited = enforceRateLimit(
    request,
    "coach-message-cancel",
    MUTATION_RATE_LIMIT,
  );
  if (limited) return limited;
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;
  const { threadId, messageId } = await context.params;
  if (!z.uuid().safeParse(threadId).success || !z.uuid().safeParse(messageId).success)
    return apiError("not_found", "That message does not exist.");

  try {
    const cancelled = await cancelCoachMessage(auth.user.id, threadId, messageId);
    if (!cancelled)
      return apiError("conflict", "That reply is no longer pending.", {
        details: { reason: "not_pending" },
      });
    return NextResponse.json(
      { message: cancelled },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof CoachRepositoryError)
      return apiError(error.reason, error.message, {
        details: { reason: error.reason },
      });
    throw error;
  }
}
