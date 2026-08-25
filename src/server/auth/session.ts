import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { and, eq, gt, lt } from "drizzle-orm";

import { db } from "@/server/db/client";
import { sessions, users } from "@/server/db/schema";
import { env, isSecureOrigin } from "@/server/env";

/**
 * Opaque-token sessions (ARCHITECTURE.md "Auth").
 *
 * The cookie holds a random token; the database holds only its keyed hash. A
 * database leak therefore yields nothing replayable, and AUTH_SECRET is a
 * second factor an attacker needs even to brute-force candidates.
 */

export const SESSION_COOKIE_NAME = "cyclefit_session";

/**
 * 75 days — the middle of ARCHITECTURE.md's 60-90 day window.
 *
 * Long by web standards, and deliberately so: this is a single-user app on the
 * user's own hardware, and an offline write queue that comes back from a gym
 * after two weeks must not find an expired session. OFFLINE_SYNC.md's
 * reauth-required path covers the rare case where it still does.
 */
const SESSION_TTL_DAYS = 75;
const SESSION_TTL_MS = SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;

/** Refresh `last_seen_at` at most this often, to avoid a write per request. */
const LAST_SEEN_REFRESH_MS = 60 * 60 * 1000;

export type SessionUser = {
  id: string;
  displayName: string;
  isAdmin: boolean;
};

function hashToken(token: string): string {
  return createHmac("sha256", env.AUTH_SECRET).update(token).digest("hex");
}

function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Creates a session row and sets the cookie. Returns the plaintext token only
 * so tests can assert on it; nothing else should need it.
 */
export async function createSession(userId: string): Promise<string> {
  const token = newToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  await db.insert(sessions).values({
    userId,
    tokenHash: hashToken(token),
    expiresAt,
    lastSeenAt: new Date(),
  });

  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    // TRUENAS_DEPLOYMENT.md: cookies are Secure on a real deployment. Local
    // http://localhost development would otherwise be unable to hold a session.
    secure: isSecureOrigin,
    sameSite: "lax",
    path: "/",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });

  return token;
}

/**
 * Resolves the current user from the session cookie, or null.
 *
 * Expiry is enforced in the query rather than in JS so a clock-skewed app
 * process cannot accept a session Postgres considers dead.
 */
export async function getSessionUser(): Promise<SessionUser | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return null;

  const tokenHash = hashToken(token);

  const [row] = await db
    .select({
      sessionId: sessions.id,
      lastSeenAt: sessions.lastSeenAt,
      id: users.id,
      displayName: users.displayName,
      isAdmin: users.isAdmin,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, new Date())))
    .limit(1);

  if (!row) return null;

  const staleBy = Date.now() - (row.lastSeenAt?.getTime() ?? 0);
  if (staleBy > LAST_SEEN_REFRESH_MS) {
    await db
      .update(sessions)
      .set({ lastSeenAt: new Date() })
      .where(eq(sessions.id, row.sessionId));
  }

  return { id: row.id, displayName: row.displayName, isAdmin: row.isAdmin };
}

/** Deletes the current session row and clears the cookie. */
export async function destroySession(): Promise<void> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;

  if (token) {
    await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
  }

  cookieStore.delete(SESSION_COOKIE_NAME);
}

/** Removes every session for a user — used when a credential is revoked. */
export async function destroyAllSessionsForUser(userId: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.userId, userId));
}

/** Drops expired rows. Cheap enough to run opportunistically from auth routes. */
export async function sweepExpiredSessions(): Promise<void> {
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
}

/**
 * Constant-time compare for secrets that arrive from a request.
 * Exported here because it is auth-shaped, not because sessions use it.
 */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
