import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import {
  getSessionUser,
  refreshUserCookie,
  USER_COOKIE_NAME,
} from "@/server/auth/session";

/**
 * Current user for client routes.
 *
 * `/today` and the logger are client routes (they must cold-start offline), so
 * they cannot use the Server Component guard and ask here instead. Returns 200
 * with `user: null` rather than 401 when signed out — "nobody is signed in" is
 * the answer to this question, not a failure to answer it.
 */
export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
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

  return NextResponse.json({ user });
}
