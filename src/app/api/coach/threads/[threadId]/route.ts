import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit } from "@/server/http/request";
import {
  CoachRepositoryError,
  findCoachThread,
  readCoachMessages,
} from "@/server/repositories/coach";
import { deleteCoachConversation, toView } from "@/server/services/coach-conversation";

import { threadView } from "@/server/services/coach-thread-view";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ threadId: string }> };

/** The thread and its recent messages; a pending reply past its deadline reads as timed out. */
export async function GET(request: Request, context: Params): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "coach-thread-read", MUTATION_RATE_LIMIT);
  if (limited) return limited;
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;
  const { threadId } = await context.params;
  if (!z.uuid().safeParse(threadId).success)
    return apiError("not_found", "That conversation does not exist.");

  try {
    const thread = await findCoachThread(auth.user.id, threadId);
    if (!thread) return apiError("not_found", "That conversation does not exist.");
    const messages = await readCoachMessages(auth.user.id, threadId);
    return NextResponse.json(
      { thread: threadView(thread), messages: messages.map(toView) },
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

/**
 * Deletes the conversation and everything in it. Deletion wins against a reply
 * still being generated: the row it would complete is gone, and the upstream
 * call this process holds is aborted. Any proposal the conversation left open
 * is withdrawn with it, so nothing it suggested survives to be approved.
 */
export async function DELETE(request: Request, context: Params): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "coach-thread-delete", MUTATION_RATE_LIMIT);
  if (limited) return limited;
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;
  const { threadId } = await context.params;
  if (!z.uuid().safeParse(threadId).success)
    return apiError("not_found", "That conversation does not exist.");

  try {
    await deleteCoachConversation(auth.user.id, threadId);
    return new NextResponse(null, {
      status: 204,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof CoachRepositoryError)
      return apiError(error.reason, error.message, {
        details: { reason: error.reason },
      });
    throw error;
  }
}
