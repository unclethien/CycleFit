import { NextResponse } from "next/server";

import { getSessionUser } from "@/server/auth/session";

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
  return NextResponse.json({ user: await getSessionUser() });
}
