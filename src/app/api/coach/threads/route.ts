import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";
import {
  CoachRepositoryError,
  createCoachThread,
  listCoachThreads,
} from "@/server/repositories/coach";

export const dynamic = "force-dynamic";

const createThreadSchema = z.strictObject({
  /** Pins the conversation to one plan; otherwise the active plan is used per turn. */
  cycleId: z.uuid().optional(),
});

/** Opens a conversation. Nothing is sent to a model until a message is posted. */
export async function POST(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "coach-thread-create", MUTATION_RATE_LIMIT);
  if (limited) return limited;
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;
  const body = await parseJsonBody(request, createThreadSchema, 1024);
  if (!body.ok) return body.response;

  try {
    const thread = await createCoachThread(auth.user.id, body.data.cycleId);
    if (!thread)
      return apiError("internal_error", "The conversation could not be created.");
    return NextResponse.json(
      { thread: threadView(thread) },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof CoachRepositoryError)
      return apiError(error.reason, error.message, {
        details: { reason: error.reason },
      });
    throw error;
  }
}

export async function GET(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "coach-thread-list", MUTATION_RATE_LIMIT);
  if (limited) return limited;
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const threads = await listCoachThreads(auth.user.id);
  return NextResponse.json(
    { threads: threads.map(threadView) },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export function threadView(thread: {
  id: string;
  cycleId: string | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: thread.id,
    cycleId: thread.cycleId,
    createdAt: thread.createdAt.toISOString(),
    updatedAt: thread.updatedAt.toISOString(),
  };
}
