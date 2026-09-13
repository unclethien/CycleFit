import "server-only";
import { sql } from "drizzle-orm";

import { normalizeUsername } from "@/lib/auth/username";
import { consumeInvite } from "@/server/auth/invites";
import { setPassword } from "@/server/auth/password";
import { db, type Database } from "@/server/db/client";
import { isUniqueViolation } from "@/server/db/errors";
import { userProfiles, users } from "@/server/db/schema";
import { env } from "@/server/env";

/**
 * Account creation: the one place a `users` row is written.
 *
 * Every path that can mint an account — today the password register route —
 * goes through `createAccount`, so the first-user decision, the invite rule and
 * the profile row cannot drift between callers.
 */

/**
 * Advisory-lock key serialising account creation. Arbitrary but fixed; it only
 * has to be distinct from any other advisory lock this app takes.
 */
export const REGISTRATION_LOCK_KEY = 8_471_023;

/** The handle Drizzle hands to a `db.transaction` callback. */
export type AccountTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export type CreateAccountFailure =
  "username_taken" | "invite_required" | "invite_unavailable";

export type CreateAccountResult =
  | { ok: true; userId: string; isFirstUser: boolean }
  | { ok: false; reason: CreateAccountFailure };

/**
 * Creates a user, its profile, and consumes the invite that allowed it.
 *
 * Takes the caller's transaction rather than opening one, so whatever else the
 * registration needs — the password row — commits with the account or not at
 * all. A half-created account nobody can sign in to would be unreachable and
 * un-deletable through the UI.
 *
 * Whether this is the first user is decided INSIDE the transaction, under an
 * advisory lock, rather than trusted from the caller. The caller's check is
 * necessarily stale by the time it gets here, and on a publicly-reachable
 * origin two registrations racing during the setup window would otherwise both
 * observe an empty users table and both self-grant admin without an invite.
 * The lock makes account creation serial, so exactly one can be the first.
 *
 * A failed result leaves the transaction unusable — a rejected username has
 * already aborted it in Postgres' eyes, and an unconsumed invite must not
 * commit the row that was written for it. Callers roll back on anything but
 * `ok: true`.
 */
export async function createAccount(
  tx: AccountTransaction,
  params: { username: string; displayName: string; inviteId?: string },
): Promise<CreateAccountResult> {
  // Held until this transaction commits or rolls back; concurrent
  // registrations queue here rather than racing the count below.
  await tx.execute(sql`select pg_advisory_xact_lock(${REGISTRATION_LOCK_KEY})`);

  const [counted] = await tx.select({ count: sql<number>`count(*)::int` }).from(users);
  const isFirstUser = (counted?.count ?? 0) === 0;

  // Anyone who is not the first user must present an invite. Re-checked here
  // because the route's check happened before the lock was held.
  if (!isFirstUser && !params.inviteId) {
    return { ok: false, reason: "invite_required" };
  }

  let userId: string;
  try {
    const [user] = await tx
      .insert(users)
      .values({
        // Normalised here as well as in the schema the route parses with: the
        // column CHECKs lower-case, so a caller that skipped the schema would
        // get a constraint error instead of an account.
        username: normalizeUsername(params.username),
        displayName: params.displayName,
        // The bootstrapping user administers the instance; there is nobody
        // else who could grant it.
        isAdmin: isFirstUser,
      })
      .returning({ id: users.id });

    if (!user) throw new Error("Failed to create user");
    userId = user.id;
  } catch (error) {
    // `username` is unique, and two people can pick the same name in the same
    // second. Without this the constraint violation would reach the route as a
    // raw Postgres message instead of the taken-name answer it has.
    if (isUniqueViolation(error)) return { ok: false, reason: "username_taken" };
    throw error;
  }

  await tx.insert(userProfiles).values({
    userId,
    timezone: env.DEFAULT_TIMEZONE,
  });

  if (params.inviteId) {
    const consumed = await consumeInvite(params.inviteId, userId, tx);
    // Lost the race for this invite — the caller rolls the whole account back
    // rather than let one link mint two users.
    if (!consumed) return { ok: false, reason: "invite_unavailable" };
  }

  return { ok: true, userId, isFirstUser };
}

/**
 * Thrown to abort the transaction when `createAccount` refuses, so the rows it
 * already wrote never commit. Private: `registerWithPassword` turns it back
 * into the result its caller reads.
 */
class AccountRollback extends Error {
  constructor(readonly result: { ok: false; reason: CreateAccountFailure }) {
    super(result.reason);
    this.name = "AccountRollback";
  }
}

/**
 * Creates an account and its password in one transaction.
 *
 * The password is written with the user, not after it: an account created
 * without the password it was registered with could not be signed into at all.
 */
export async function registerWithPassword(params: {
  username: string;
  displayName: string;
  password: string;
  inviteId?: string;
}): Promise<CreateAccountResult> {
  try {
    return await db.transaction(async (tx) => {
      const created = await createAccount(tx, {
        username: params.username,
        displayName: params.displayName,
        ...(params.inviteId ? { inviteId: params.inviteId } : {}),
      });

      if (!created.ok) throw new AccountRollback(created);

      await setPassword(tx, created.userId, params.password);
      return created;
    });
  } catch (error) {
    if (error instanceof AccountRollback) return error.result;
    throw error;
  }
}
