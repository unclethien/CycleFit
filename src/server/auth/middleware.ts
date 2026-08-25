import "server-only";
import { redirect } from "next/navigation";
import type { NextResponse } from "next/server";

import { apiError } from "@/server/http/request";
import { getSessionUser, type SessionUser } from "@/server/auth/session";

/**
 * Authorization guards.
 *
 * Two shapes on purpose: pages redirect a signed-out visitor to the login
 * screen, while Route Handlers must return a 401 body. OFFLINE_SYNC.md's
 * drain logic distinguishes "needs reauth" from "network failed" by that
 * status code, so a queued write must never receive an HTML redirect.
 */

export type ApiAuth =
  | { ok: true; user: SessionUser }
  | { ok: false; response: NextResponse };

/** Route Handler guard: 401 JSON when signed out. */
export async function requireApiUser(): Promise<ApiAuth> {
  const user = await getSessionUser();
  if (!user) {
    return { ok: false, response: apiError("unauthorized", "Sign in required.") };
  }
  return { ok: true, user };
}

/** Route Handler guard for admin-only endpoints (invites). */
export async function requireApiAdmin(): Promise<ApiAuth> {
  const auth = await requireApiUser();
  if (!auth.ok) return auth;

  if (!auth.user.isAdmin) {
    return {
      ok: false,
      response: apiError("forbidden", "Administrator access required."),
    };
  }
  return auth;
}

/** Server Component guard: redirects to /login when signed out. */
export async function requirePageUser(): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  return user;
}
