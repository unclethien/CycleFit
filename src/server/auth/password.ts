import { eq } from "drizzle-orm";
import { z } from "zod";

// Type-only on purpose: `../db/client.ts` imports `server-only` and the
// validated app environment, and this module has to load under plain Node for
// the recovery script. A type import is erased before Node resolves anything.
import type { TransactionRunner } from "../db/client.ts";
import { userPasswords, users } from "../db/schema/auth.ts";
import { normalizeUsername } from "../../lib/auth/username.ts";
import {
  DECOY,
  hashPassword,
  needsRehash,
  verifyHash,
  type PasswordHash,
  type ScryptParams,
} from "./password-hash.ts";

/**
 * Reading and writing `user_passwords`.
 *
 * Takes a Drizzle executor rather than importing the client, so registration
 * can write the password inside the same transaction that creates the account
 * and the recovery script can pass its own one-connection handle. Same shape,
 * and for the same reason, as `src/server/services/records.ts`.
 */

/**
 * Shape check for the `params` jsonb column.
 *
 * The column stores whatever was current when the row was written, so a read
 * cannot assume today's fields are there — an older or hand-edited row has to
 * be recognised rather than trusted into `scrypt`, which would otherwise throw
 * on `undefined` cost values.
 */
const scryptParamsSchema: z.ZodType<ScryptParams> = z.object({
  N: z.number().int().positive(),
  r: z.number().int().positive(),
  p: z.number().int().positive(),
  keyLength: z.number().int().positive(),
});

export type PasswordUser = PasswordHash & { userId: string };

/**
 * Writes the user's password, replacing any existing one.
 *
 * `updated_at` is set explicitly because a conflict update bypasses the
 * column's default; without it a replaced password would keep the timestamp of
 * the one it replaced.
 */
export async function setPassword(
  executor: TransactionRunner,
  userId: string,
  password: string,
): Promise<void> {
  const { hash, salt, params } = await hashPassword(password);

  await executor
    .insert(userPasswords)
    .values({ userId, hash, salt, params })
    .onConflictDoUpdate({
      target: userPasswords.userId,
      set: { hash, salt, params, updatedAt: new Date() },
    });
}

/** Whether the user can sign in with a password at all. */
export async function hasPassword(
  executor: TransactionRunner,
  userId: string,
): Promise<boolean> {
  const rows = await executor
    .select({ userId: userPasswords.userId })
    .from(userPasswords)
    .where(eq(userPasswords.userId, userId))
    .limit(1);

  return rows.length > 0;
}

/**
 * The stored hash behind a sign-in name, or null when no such name has one.
 *
 * An inner join, so a passkey-only account is indistinguishable here from a
 * name nobody holds — both leave the caller on the decoy path.
 */
export async function findPasswordUser(
  executor: TransactionRunner,
  username: string,
): Promise<PasswordUser | null> {
  const [row] = await executor
    .select({
      userId: users.id,
      hash: userPasswords.hash,
      salt: userPasswords.salt,
      params: userPasswords.params,
    })
    .from(users)
    .innerJoin(userPasswords, eq(userPasswords.userId, users.id))
    .where(eq(users.username, normalizeUsername(username)))
    .limit(1);

  if (!row) return null;

  const params = scryptParamsSchema.safeParse(row.params);
  if (!params.success) {
    // Unverifiable either way; warn so the row is fixable rather than silently
    // rejecting a correct password forever.
    console.warn(`Stored password for user ${row.userId} has unusable parameters.`);
    return null;
  }

  return { userId: row.userId, hash: row.hash, salt: row.salt, params: params.data };
}

/**
 * Checks a name and password, returning the user id on success.
 *
 * Every failure costs one full scrypt, whether the name exists or not, and the
 * caller is told nothing beyond null — which of the two was wrong is exactly
 * what an enumeration attempt is asking for.
 */
export async function authenticateWithPassword(
  executor: TransactionRunner,
  username: string,
  password: string,
): Promise<string | null> {
  const found = await findPasswordUser(executor, username);

  if (!found) {
    await verifyHash(password, DECOY);
    return null;
  }

  if (!(await verifyHash(password, found))) return null;

  if (needsRehash(found.params)) {
    // The one moment the plaintext is in hand, so raising the cost happens
    // here or never. A failed rewrite must not deny a login that succeeded.
    try {
      await setPassword(executor, found.userId, password);
    } catch (error) {
      console.warn(`Could not rehash the password for user ${found.userId}.`, error);
    }
  }

  return found.userId;
}
