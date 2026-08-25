import "server-only";
import { createHmac, randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";

import { db } from "@/server/db/client";
import { userInvites, users } from "@/server/db/schema";
import { env } from "@/server/env";

/**
 * Invite-only registration after the first user (validation decision
 * 2026-08-24, DATA_MODEL.md `user_invites`).
 *
 * Tokens are stored as keyed hashes for the same reason session tokens are: a
 * database copy must not be enough to register an account.
 */

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function hashToken(token: string): string {
  return createHmac("sha256", env.AUTH_SECRET).update(token).digest("hex");
}

/** True while the instance has no users — the first-user bootstrap window. */
export async function isFirstUserBootstrap(): Promise<boolean> {
  const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(users);
  return (row?.count ?? 0) === 0;
}

export type CreatedInvite = {
  id: string;
  /** Plaintext token — returned exactly once, at creation, and never stored. */
  token: string;
  expiresAt: Date;
};

export async function createInvite(
  createdBy: string,
  label?: string,
): Promise<CreatedInvite> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS);

  const [row] = await db
    .insert(userInvites)
    .values({
      tokenHash: hashToken(token),
      createdBy,
      ...(label ? { label } : {}),
      expiresAt,
    })
    .returning({ id: userInvites.id });

  if (!row) throw new Error("Failed to create invite");

  return { id: row.id, token, expiresAt };
}

/** Returns the invite id when the token is valid, unexpired, and unused. */
export async function findUsableInvite(token: string): Promise<string | null> {
  const [row] = await db
    .select({ id: userInvites.id })
    .from(userInvites)
    .where(
      and(
        eq(userInvites.tokenHash, hashToken(token)),
        gt(userInvites.expiresAt, new Date()),
        isNull(userInvites.usedBy),
      ),
    )
    .limit(1);

  return row?.id ?? null;
}

/**
 * Marks an invite consumed.
 *
 * The `usedBy IS NULL` guard makes this a compare-and-set: two registrations
 * racing on the same link produce one success and one zero-row update, so a
 * single invite can never mint two accounts.
 */
export async function consumeInvite(
  inviteId: string,
  userId: string,
  tx: Pick<typeof db, "update"> = db,
): Promise<boolean> {
  const updated = await tx
    .update(userInvites)
    .set({ usedBy: userId, usedAt: new Date() })
    .where(and(eq(userInvites.id, inviteId), isNull(userInvites.usedBy)))
    .returning({ id: userInvites.id });

  return updated.length > 0;
}

export type InviteSummary = {
  id: string;
  label: string | null;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
};

export async function listInvites(): Promise<InviteSummary[]> {
  return db
    .select({
      id: userInvites.id,
      label: userInvites.label,
      expiresAt: userInvites.expiresAt,
      usedAt: userInvites.usedAt,
      createdAt: userInvites.createdAt,
    })
    .from(userInvites)
    .orderBy(desc(userInvites.createdAt))
    .limit(50);
}

export async function revokeInvite(inviteId: string): Promise<boolean> {
  const deleted = await db
    .delete(userInvites)
    .where(and(eq(userInvites.id, inviteId), isNull(userInvites.usedBy)))
    .returning({ id: userInvites.id });

  return deleted.length > 0;
}
