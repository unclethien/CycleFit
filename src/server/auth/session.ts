import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { and, desc, eq, gt, lt, ne } from "drizzle-orm";

import { db } from "@/server/db/client";
import { sessions, users } from "@/server/db/schema";
import { env, isSecureOrigin } from "@/server/env";
import { USER_COOKIE_NAME } from "@/lib/auth/user-cookie";

/**
 * Opaque-token sessions (ARCHITECTURE.md "Auth").
 *
 * The cookie holds a random token; the database holds only its keyed hash. A
 * database leak therefore yields nothing replayable, and AUTH_SECRET is a
 * second factor an attacker needs even to brute-force candidates.
 */

export const SESSION_COOKIE_NAME = "cyclefit_session";

/**
 * The signed-in user's id, readable by client JavaScript.
 *
 * The app cannot authenticate offline: the session token is httpOnly by design,
 * and the service worker never caches `/api/*` (src/app/sw.ts). But the offline
 * queue is one IndexedDB database per user, so an offline cold start needs the
 * id to know which database to open — and without it, a force-quit into
 * airplane mode opens onto nothing, which is the scenario the whole offline
 * design exists for.
 *
 * This is deliberately not a credential and grants nothing. It is an opaque
 * uuid, and anything reaching the server still needs the session cookie above.
 * Whoever can read this can already read the IndexedDB it names, which holds
 * the workout data itself — so it is not a guard being removed.
 *
 * What it does change, and what was accepted as a decision: offline, "signed
 * in" degrades to "this device was last used by this person". Set and cleared
 * beside the session rather than from the client, so the two cannot drift apart
 * and leave a browser opening one user's queue under another's session.
 */
export { USER_COOKIE_NAME };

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

/**
 * Proof that the person authenticated a moment ago.
 *
 * A session lasts 75 days, so holding one proves little about who is at the
 * keyboard now. Adding a way to sign in — a first password, a passkey — asks
 * for this on top: a short-lived cookie that only a sign-in or an explicit
 * confirmation sets, bound to the one session it was earned in. Stateless on
 * purpose: nothing is stored, and a cookie copied to another session verifies
 * against nothing.
 */
export const RECENT_AUTH_COOKIE_NAME = "cyclefit_reauth";

/** How long a sign-in or confirmation counts as recent. */
const RECENT_AUTH_TTL_MS = 10 * 60 * 1000;

export type SessionUser = {
  id: string;
  /** Sign-in name. Immutable, so the UI can show it as the account's identity. */
  username: string;
  displayName: string;
  isAdmin: boolean;
};

function hashToken(token: string): string {
  return createHmac("sha256", env.AUTH_SECRET).update(token).digest("hex");
}

function recentAuthProof(tokenHash: string, expiresAt: number): string {
  return createHmac("sha256", env.AUTH_SECRET)
    .update(`reauth:${tokenHash}:${String(expiresAt)}`)
    .digest("hex");
}

type CookieStore = Awaited<ReturnType<typeof cookies>>;

function setRecentAuthCookie(cookieStore: CookieStore, tokenHash: string): void {
  const expiresAt = Date.now() + RECENT_AUTH_TTL_MS;

  cookieStore.set(
    RECENT_AUTH_COOKIE_NAME,
    `${String(expiresAt)}.${recentAuthProof(tokenHash, expiresAt)}`,
    {
      httpOnly: true,
      secure: isSecureOrigin,
      sameSite: "lax",
      path: "/",
      maxAge: Math.floor(RECENT_AUTH_TTL_MS / 1000),
    },
  );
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
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);

  cookieStore.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    // TRUENAS_DEPLOYMENT.md: cookies are Secure on a real deployment. Local
    // http://localhost development would otherwise be unable to hold a session.
    secure: isSecureOrigin,
    sameSite: "lax",
    path: "/",
    maxAge,
  });

  // Same lifetime as the session it accompanies, so an offline cold start never
  // finds an id outliving the session that justified it.
  cookieStore.set(USER_COOKIE_NAME, userId, {
    httpOnly: false,
    secure: isSecureOrigin,
    sameSite: "lax",
    path: "/",
    maxAge,
  });

  // Signing in is itself a fresh authentication.
  setRecentAuthCookie(cookieStore, hashToken(token));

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
      username: users.username,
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

  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    isAdmin: row.isAdmin,
  };
}

/**
 * Re-sets the companion cookie for an already-valid session.
 *
 * Only legal from a Route Handler — a Server Component render cannot write
 * cookies, which is why this is separate from `getSessionUser` rather than
 * folded into it.
 */
export async function refreshUserCookie(userId: string): Promise<void> {
  const cookieStore = await cookies();

  cookieStore.set(USER_COOKIE_NAME, userId, {
    httpOnly: false,
    secure: isSecureOrigin,
    sameSite: "lax",
    path: "/",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}

/** Deletes the current session row and clears the cookie. */
export async function destroySession(): Promise<void> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;

  if (token) {
    await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
  }

  cookieStore.delete(SESSION_COOKIE_NAME);
  cookieStore.delete(USER_COOKIE_NAME);
  cookieStore.delete(RECENT_AUTH_COOKIE_NAME);
}

/** The current request's session token hash, or null when unauthenticated. */
export async function currentSessionTokenHash(): Promise<string | null> {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  return token ? hashToken(token) : null;
}

/** Marks the current session as freshly authenticated, after a confirmation. */
export async function markRecentAuth(): Promise<void> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return;

  setRecentAuthCookie(cookieStore, hashToken(token));
}

/** Whether the current session authenticated within the last few minutes. */
export async function hasRecentAuth(): Promise<boolean> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  const proof = cookieStore.get(RECENT_AUTH_COOKIE_NAME)?.value;
  if (!token || !proof) return false;

  const [expires, signature, ...extra] = proof.split(".");
  const expiresAt = Number(expires);
  if (extra.length > 0 || signature === undefined || !Number.isSafeInteger(expiresAt)) {
    return false;
  }
  if (expiresAt <= Date.now()) return false;

  return safeEqual(signature, recentAuthProof(hashToken(token), expiresAt));
}

export type SessionSummary = {
  id: string;
  current: boolean;
  createdAt: Date;
  lastSeenAt: Date | null;
};

/**
 * The user's live sessions, newest first.
 *
 * A session records no device name, so the list is when each one was started
 * and last used, with the caller's own marked. That is enough to spot one that
 * should not be there.
 */
export async function listSessionsForUser(
  userId: string,
  currentTokenHash: string | null,
): Promise<SessionSummary[]> {
  const rows = await db
    .select({
      id: sessions.id,
      tokenHash: sessions.tokenHash,
      createdAt: sessions.createdAt,
      lastSeenAt: sessions.lastSeenAt,
    })
    .from(sessions)
    .where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, new Date())))
    .orderBy(desc(sessions.createdAt));

  return rows.map((row) => ({
    id: row.id,
    current: currentTokenHash !== null && row.tokenHash === currentTokenHash,
    createdAt: row.createdAt,
    lastSeenAt: row.lastSeenAt,
  }));
}

/**
 * Just enough of the database surface to delete rows, so a caller can hand in
 * its own transaction and have the revocation commit atomically with whatever
 * prompted it.
 */
type SessionDeleter = Pick<typeof db, "delete">;

/**
 * Revokes a user's sessions — called when a credential is removed, because
 * deleting a passkey otherwise leaves every cookie it ever created valid for
 * the rest of SESSION_TTL_DAYS. A revocation the UI presents as effective has
 * to actually end access on the device being revoked.
 *
 * `exceptTokenHash` keeps the caller signed in. Sessions carry no reference to
 * the credential that created them, so it is not possible to revoke only the
 * removed passkey's sessions; revoking all of them except the one performing
 * the removal ends access on every other device (which is the point) without
 * signing the owner out of the device they are working from.
 */
export async function destroyAllSessionsForUser(
  userId: string,
  options: { exceptTokenHash?: string | null; executor?: SessionDeleter } = {},
): Promise<number> {
  const executor = options.executor ?? db;
  const exceptTokenHash = options.exceptTokenHash ?? null;

  const revoked = await executor
    .delete(sessions)
    .where(
      exceptTokenHash === null
        ? eq(sessions.userId, userId)
        : and(eq(sessions.userId, userId), ne(sessions.tokenHash, exceptTokenHash)),
    )
    .returning({ id: sessions.id });

  return revoked.length;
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
