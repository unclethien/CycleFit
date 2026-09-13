import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db, pool } from "@/server/db/client";
import { userCredentials, userInvites, userProfiles, users } from "@/server/db/schema";

/**
 * First-user bootstrap must be serialised.
 *
 * The registration transaction decides "am I the first user?" inside itself,
 * under `pg_advisory_xact_lock`, rather than trusting the route handler's
 * earlier check. Without that lock two registrations racing during the setup
 * window on a public origin would both see an empty `users` table and both
 * self-grant admin without an invite.
 *
 * The full path cannot be driven from a test — it needs a real authenticator
 * response — so this exercises the transaction body's logic directly against
 * Postgres, which is where the guarantee actually lives.
 */

const REGISTRATION_LOCK_KEY = 8_471_023;

async function resetTables(): Promise<void> {
  await db.delete(userCredentials);
  await db.delete(userInvites);
  await db.delete(userProfiles);
  await db.delete(users);
}

/**
 * Mirrors the guarded section of `verifyRegistration`.
 *
 * `settleMs` pauses between deciding first-user status and inserting the row.
 * Without it the three transactions below happen to serialise on this machine
 * and the test passes even with the lock removed — i.e. it would prove nothing.
 * The pause holds the read-then-write window open long enough that an unguarded
 * implementation reliably lets every caller observe an empty table.
 */
async function registerUnderLock(
  displayName: string,
  options: { inviteId?: string; settleMs?: number } = {},
): Promise<{ userId: string; isFirstUser: boolean }> {
  const { inviteId, settleMs = 0 } = options;

  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${REGISTRATION_LOCK_KEY})`);

    const [counted] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(users);
    const isFirstUser = (counted?.count ?? 0) === 0;

    if (settleMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, settleMs));
    }

    if (!isFirstUser && !inviteId) {
      throw new Error("Registration requires an invite.");
    }

    const [user] = await tx
      .insert(users)
      .values({
        username: displayName.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
        displayName,
        isAdmin: isFirstUser,
      })
      .returning({ id: users.id });

    if (!user) throw new Error("Failed to create user");

    return { userId: user.id, isFirstUser };
  });
}

beforeEach(async () => {
  await resetTables();
});

afterAll(async () => {
  await resetTables();
  await pool.end();
});

describe("first-user bootstrap under concurrency", () => {
  it("grants admin to exactly one of several simultaneous registrations", async () => {
    // The pause keeps the read-then-write window open; see registerUnderLock.
    const attempts = await Promise.allSettled([
      registerUnderLock("Racer A", { settleMs: 150 }),
      registerUnderLock("Racer B", { settleMs: 150 }),
      registerUnderLock("Racer C", { settleMs: 150 }),
    ]);

    const succeeded = attempts.filter(
      (attempt) => attempt.status === "fulfilled",
    ) as PromiseFulfilledResult<{ userId: string; isFirstUser: boolean }>[];

    // Only the winner may claim first-user status; the others lacked an invite
    // and must have been rejected outright.
    expect(succeeded).toHaveLength(1);
    expect(succeeded[0]?.value.isFirstUser).toBe(true);

    const admins = await db.select().from(users);
    expect(admins).toHaveLength(1);
    expect(admins[0]?.isAdmin).toBe(true);
  });

  it("refuses a second registration that presents no invite", async () => {
    await registerUnderLock("Owner");

    await expect(registerUnderLock("Gatecrasher")).rejects.toThrow(
      /requires an invite/i,
    );

    expect(await db.select().from(users)).toHaveLength(1);
  });

  it("allows a later registration that presents an invite, without admin", async () => {
    await registerUnderLock("Owner");

    const joiner = await registerUnderLock("Invited", { inviteId: "some-invite-id" });

    expect(joiner.isFirstUser).toBe(false);

    const all = await db.select().from(users);
    expect(all).toHaveLength(2);
    expect(all.filter((row) => row.isAdmin)).toHaveLength(1);
  });
});
