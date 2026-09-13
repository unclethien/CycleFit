import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";

import { hasPassword } from "@/server/auth/password";
import { destroyAllSessionsForUser } from "@/server/auth/session";
import { db } from "@/server/db/client";
import { userCredentials } from "@/server/db/schema";

/**
 * Serializes the last-sign-in-method check against concurrent removals for the
 * SAME user. Distinct from the registration lock so the two never block each
 * other.
 */
const PASSKEY_REMOVAL_LOCK_KEY = 8_471_024;

/**
 * Passkey management for /settings/security (Phase 1 step 4).
 */

export type PasskeySummary = {
  id: string;
  label: string | null;
  deviceType: string | null;
  backedUp: boolean;
  createdAt: Date;
  lastUsedAt: Date | null;
};

export async function listPasskeys(userId: string): Promise<PasskeySummary[]> {
  return db
    .select({
      id: userCredentials.id,
      label: userCredentials.label,
      deviceType: userCredentials.deviceType,
      backedUp: userCredentials.backedUp,
      createdAt: userCredentials.createdAt,
      lastUsedAt: userCredentials.lastUsedAt,
    })
    .from(userCredentials)
    .where(eq(userCredentials.userId, userId))
    .orderBy(asc(userCredentials.createdAt));
}

export async function renamePasskey(
  userId: string,
  passkeyId: string,
  label: string,
): Promise<boolean> {
  const updated = await db
    .update(userCredentials)
    .set({ label })
    // Scoped by userId as well as id so one user can never rename another's key.
    .where(and(eq(userCredentials.id, passkeyId), eq(userCredentials.userId, userId)))
    .returning({ id: userCredentials.id });

  return updated.length > 0;
}

export type RemovePasskeyResult =
  | { ok: true; sessionsRevoked: number }
  | { ok: false; reason: "not_found" | "last_method" };

/**
 * Removes a passkey and revokes the sessions it could have created.
 *
 * Refuses when it is the account's last way to sign in — the last passkey of an
 * account that has no password. On a single-user instance that would lock the
 * owner out of their own data, recoverable only through the break-glass path in
 * TRUENAS_DEPLOYMENT.md. A password is a way back in, so an account that has
 * one may remove every passkey it holds.
 *
 * Both the count and the password check are taken under an advisory lock rather
 * than trusted from a plain SELECT. Without it, two concurrent removals of two
 * DIFFERENT passkeys both read 2 under READ COMMITTED, both pass the guard, and
 * both delete — leaving zero credentials and exactly the lockout the guard
 * exists to prevent. Same reasoning, and the same mechanism, as the first-user
 * check in register-account.ts.
 */
export async function removePasskey(
  userId: string,
  passkeyId: string,
  options: { keepSessionTokenHash?: string | null } = {},
): Promise<RemovePasskeyResult> {
  // The caller supplies this rather than this function reading the cookie
  // itself: `cookies()` throws outside a request scope, which would make the
  // whole function unusable from a script or a test and couple the data layer
  // to Next's request machinery for no benefit.
  const keepTokenHash = options.keepSessionTokenHash ?? null;

  return db.transaction(async (tx) => {
    // Held until commit or rollback; a concurrent removal for this user queues
    // here instead of racing the count below.
    await tx.execute(
      sql`select pg_advisory_xact_lock(${PASSKEY_REMOVAL_LOCK_KEY}, hashtext(${userId}))`,
    );

    const [counted] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(userCredentials)
      .where(eq(userCredentials.userId, userId));

    if ((counted?.count ?? 0) <= 1 && !(await hasPassword(tx, userId))) {
      return { ok: false, reason: "last_method" } as const;
    }

    const deleted = await tx
      .delete(userCredentials)
      .where(and(eq(userCredentials.id, passkeyId), eq(userCredentials.userId, userId)))
      .returning({ id: userCredentials.id });

    if (deleted.length === 0) return { ok: false, reason: "not_found" } as const;

    // Same transaction as the delete: a revocation that could be lost while the
    // credential removal committed would be worse than no revocation at all,
    // because the UI would report success either way.
    const sessionsRevoked = await destroyAllSessionsForUser(userId, {
      exceptTokenHash: keepTokenHash,
      executor: tx,
    });

    return { ok: true, sessionsRevoked } as const;
  });
}
