import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { NextResponse } from "next/server";

import {
  ACCOUNT_MISMATCH_REASON,
  EXPECTED_OWNER_HEADER,
} from "@/lib/auth/expected-owner";
import { apiError } from "@/server/http/request";
import { getSessionUser, hasRecentAuth, type SessionUser } from "@/server/auth/session";

/**
 * Authorization guards.
 *
 * Two shapes on purpose: pages redirect a signed-out visitor to the login
 * screen, while Route Handlers must return a 401 body. OFFLINE_SYNC.md's
 * drain logic distinguishes "needs reauth" from "network failed" by that
 * status code, so a queued write must never receive an HTML redirect.
 */

export type ApiAuth =
  { ok: true; user: SessionUser } | { ok: false; response: NextResponse };

/**
 * Route Handler guard: 401 JSON when signed out, 403 when the request was
 * built for a different account than the session now belongs to.
 *
 * The second check applies only to requests carrying `EXPECTED_OWNER_HEADER`
 * (src/lib/auth/expected-owner.ts has the full contract). It lives here rather
 * than in each route so that every authenticated handler enforces it, and it
 * runs after the session check so that a signed-out request is still the 401 the
 * offline drain reads as "reauthenticate". Routes with their own mandatory
 * queue-owner comparison keep it; the two headers answer different questions.
 */
export async function requireApiUser(): Promise<ApiAuth> {
  const user = await getSessionUser();
  if (!user) {
    return { ok: false, response: apiError("unauthorized", "Sign in required.") };
  }

  const expectedOwner = (await headers()).get(EXPECTED_OWNER_HEADER);
  if (expectedOwner !== null && expectedOwner !== user.id) {
    return {
      ok: false,
      response: apiError("forbidden", "A different account is signed in now.", {
        details: { reason: ACCOUNT_MISMATCH_REASON },
      }),
    };
  }

  return { ok: true, user };
}

/**
 * Route Handler guard for adding a way to sign in.
 *
 * A signed-in session is not proof the owner is there: it lasts 75 days and may
 * be a copied cookie. A new credential would outlive the cookie it was added
 * with, so it asks for a sign-in or confirmation from the last few minutes.
 * Null when that holds, otherwise the 403 the client answers by asking the
 * person to confirm.
 */
export async function requireRecentAuth(): Promise<NextResponse | null> {
  if (await hasRecentAuth()) return null;

  return apiError("reauth_required", "Confirm it's you to continue.");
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
