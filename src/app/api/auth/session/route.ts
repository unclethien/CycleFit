import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import {
  getSessionUser,
  refreshUserCookie,
  USER_COOKIE_NAME,
} from "@/server/auth/session";
import { enforceRateLimit } from "@/server/http/request";
import { PUBLIC_READ_RATE_LIMIT } from "@/server/http/rate-limit";

/**
 * Current user for client routes.
 *
 * `/today` and the logger are client routes (they must cold-start offline), so
 * they cannot use the Server Component guard and ask here instead. Returns 200
 * with `user: null` rather than 401 when signed out — "nobody is signed in" is
 * the answer to this question, not a failure to answer it.
 *
 * This is the question the client's account lifecycle asks
 * (src/lib/auth/account-state.ts), so two things follow. The answer is never
 * stored — `private, no-store` keeps it out of the browser's HTTP cache and any
 * proxy, where a remembered answer would be exactly the stale identity the
 * lifecycle exists to catch. And it deliberately does not go through
 * `requireApiUser`, so an expected-owner header cannot turn it into a 403: when
 * the caller expected someone else, who is actually signed in is the answer.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "session-read", PUBLIC_READ_RATE_LIMIT);
  if (limited) return limited;

  const user = await getSessionUser();

  /**
   * Backfill the companion cookie for a session that predates it.
   *
   * A session created before the cookie existed is still perfectly valid, and
   * its owner should not have to sign out and back in to get an offline cold
   * start. This is the one place that can repair it: the client calls it on
   * every load, and a Route Handler may write cookies where the Server
   * Component that also resolves the session may not.
   */
  if (user !== null && (await cookies()).get(USER_COOKIE_NAME)?.value !== user.id) {
    await refreshUserCookie(user.id);
  }

  return NextResponse.json(
    { user },
    { headers: { "cache-control": "private, no-store" } },
  );
}
