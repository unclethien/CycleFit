import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";

import { db } from "@/server/db/client";
import { userCredentials } from "@/server/db/schema";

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
  | { ok: true }
  | { ok: false; reason: "not_found" | "last_passkey" };

/**
 * Removes a passkey.
 *
 * Refuses to remove the last one: on a single-user instance that would lock
 * the owner out of their own data, recoverable only through the break-glass
 * SQL path in TRUENAS_DEPLOYMENT.md. Making that unreachable by accident is
 * worth the extra check.
 */
export async function removePasskey(
  userId: string,
  passkeyId: string,
): Promise<RemovePasskeyResult> {
  return db.transaction(async (tx) => {
    const [counted] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(userCredentials)
      .where(eq(userCredentials.userId, userId));

    if ((counted?.count ?? 0) <= 1) {
      return { ok: false, reason: "last_passkey" } as const;
    }

    const deleted = await tx
      .delete(userCredentials)
      .where(and(eq(userCredentials.id, passkeyId), eq(userCredentials.userId, userId)))
      .returning({ id: userCredentials.id });

    if (deleted.length === 0) return { ok: false, reason: "not_found" } as const;
    return { ok: true } as const;
  });
}
