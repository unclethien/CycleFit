import { NextResponse } from "next/server";

import { requireApiUser } from "@/server/auth/middleware";
import {
  currentSessionTokenHash,
  destroyAllSessionsForUser,
  listSessionsForUser,
} from "@/server/auth/session";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { enforceRateLimit } from "@/server/http/request";

/**
 * The devices signed in to this account.
 *
 * Sessions last 75 days by design, so the way to end one early is here: the
 * list shows when each started and was last used, with this device marked, and
 * a single action signs every other device out. It never ends the session
 * making the request.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "sessions-read", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const sessions = await listSessionsForUser(
    auth.user.id,
    await currentSessionTokenHash(),
  );

  return NextResponse.json(
    {
      sessions: sessions.map((session) => ({
        id: session.id,
        current: session.current,
        createdAt: session.createdAt.toISOString(),
        lastSeenAt: session.lastSeenAt?.toISOString() ?? null,
      })),
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

/** Signs out every device except this one. */
export async function DELETE(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "sessions-revoke", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const sessionsRevoked = await destroyAllSessionsForUser(auth.user.id, {
    exceptTokenHash: await currentSessionTokenHash(),
  });

  return NextResponse.json({ ok: true, sessionsRevoked });
}
