import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import { db, pool } from "@/server/db/client";
import { userInvites, userPasswords, userProfiles, users } from "@/server/db/schema";
import { authenticateWithPassword } from "@/server/auth/password";
import { consumeInvite, createInvite } from "@/server/auth/invites";
import {
  createAccount,
  registerWithPassword,
  type CreateAccountResult,
} from "@/server/auth/register-account";

/**
 * Account creation against a real Postgres.
 *
 * Every rule here is a property of the database rather than of the TypeScript:
 * the first-user decision is taken under an advisory lock, the invite guard is
 * a conditional UPDATE, and the taken-name answer comes from a unique index. A
 * mock would prove none of them.
 *
 * The route handlers are not exercised — they call `createSession`, which needs
 * `cookies()` and therefore a request scope.
 */

const PASSWORD = "correct horse battery";

async function resetTables(): Promise<void> {
  await db.delete(userInvites);
  await db.delete(userPasswords);
  await db.delete(userProfiles);
  await db.delete(users);
}

/** Aborts the transaction so a refused creation leaves nothing behind. */
class Rollback extends Error {
  constructor(readonly result: CreateAccountResult) {
    super("rolled back");
  }
}

/**
 * Runs `createAccount` the way its callers must: in a transaction that is
 * rolled back unless the account was actually created.
 */
async function create(params: {
  username: string;
  displayName: string;
  inviteId?: string;
}): Promise<CreateAccountResult> {
  try {
    return await db.transaction(async (tx) => {
      const result = await createAccount(tx, params);
      if (!result.ok) throw new Rollback(result);
      return result;
    });
  } catch (error) {
    if (error instanceof Rollback) return error.result;
    throw error;
  }
}

async function countUsers(): Promise<number> {
  return (await db.select({ id: users.id }).from(users)).length;
}

async function readUser(userId: string) {
  const [row] = await db.select().from(users).where(eq(users.id, userId));
  if (!row) throw new Error("expected a user row");
  return row;
}

beforeEach(async () => {
  await resetTables();
});

afterAll(async () => {
  await resetTables();
  await pool.end();
});

describe("createAccount", () => {
  it("creates the first user as an administrator without an invite", async () => {
    const result = await create({ username: "thien", displayName: "Thien" });

    expect(result).toMatchObject({ ok: true, isFirstUser: true });
    if (!result.ok) return;

    const user = await readUser(result.userId);
    expect(user.username).toBe("thien");
    // Nobody else exists who could grant it.
    expect(user.isAdmin).toBe(true);

    // The profile is written with the account, so preferences never have to
    // cope with a user that has none.
    const profiles = await db
      .select({ userId: userProfiles.userId })
      .from(userProfiles)
      .where(eq(userProfiles.userId, result.userId));
    expect(profiles).toHaveLength(1);
  });

  it("stores the sign-in name lower-case whatever the caller passed", async () => {
    const result = await create({ username: "  Thien.N  ", displayName: "Thien" });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The column CHECKs lower-case; a stray writer must not be able to create
    // a row that only the application thinks is unique.
    expect((await readUser(result.userId)).username).toBe("thien.n");
  });

  it("refuses a second account with no invite, leaving no row behind", async () => {
    await create({ username: "owner", displayName: "Owner" });

    expect(await create({ username: "gatecrasher", displayName: "Gate" })).toEqual({
      ok: false,
      reason: "invite_required",
    });

    expect(await countUsers()).toBe(1);
  });

  it("creates a later account as a non-administrator and marks the invite used", async () => {
    const owner = await create({ username: "owner", displayName: "Owner" });
    expect(owner.ok).toBe(true);
    if (!owner.ok) return;

    const invite = await createInvite(owner.userId, "Phone");

    const joiner = await create({
      username: "joiner",
      displayName: "Joiner",
      inviteId: invite.id,
    });

    expect(joiner).toMatchObject({ ok: true, isFirstUser: false });
    if (!joiner.ok) return;
    expect((await readUser(joiner.userId)).isAdmin).toBe(false);

    const [row] = await db
      .select({ usedBy: userInvites.usedBy })
      .from(userInvites)
      .where(eq(userInvites.id, invite.id));
    expect(row?.usedBy).toBe(joiner.userId);
  });

  it("refuses an invite that was already spent, rolling the account back", async () => {
    const owner = await create({ username: "owner", displayName: "Owner" });
    if (!owner.ok) throw new Error("expected the first account");

    const invite = await createInvite(owner.userId, "Phone");
    await consumeInvite(invite.id, owner.userId);

    expect(
      await create({
        username: "latecomer",
        displayName: "Late",
        inviteId: invite.id,
      }),
    ).toEqual({ ok: false, reason: "invite_unavailable" });

    // The row was inserted before the invite was consumed, so only a rollback
    // keeps one spent link from minting an account anyway.
    expect(await countUsers()).toBe(1);
  });

  it("lets one invite mint exactly one account under concurrency", async () => {
    const owner = await create({ username: "owner", displayName: "Owner" });
    if (!owner.ok) throw new Error("expected the first account");

    const invite = await createInvite(owner.userId, "Shared link");

    const attempts = await Promise.all([
      create({ username: "racer-a", displayName: "Racer A", inviteId: invite.id }),
      create({ username: "racer-b", displayName: "Racer B", inviteId: invite.id }),
    ]);

    expect(attempts.filter((attempt) => attempt.ok)).toHaveLength(1);
    expect(
      attempts.filter(
        (attempt) => !attempt.ok && attempt.reason === "invite_unavailable",
      ),
    ).toHaveLength(1);
    expect(await countUsers()).toBe(2);
  });

  it("reports a taken name rather than escaping as a constraint error", async () => {
    const owner = await create({ username: "thien", displayName: "Thien" });
    if (!owner.ok) throw new Error("expected the first account");

    const invite = await createInvite(owner.userId);

    expect(
      await create({ username: "thien", displayName: "Other", inviteId: invite.id }),
    ).toEqual({ ok: false, reason: "username_taken" });

    expect(await countUsers()).toBe(1);
    // The invite was not spent on the attempt that failed.
    const [row] = await db
      .select({ usedBy: userInvites.usedBy })
      .from(userInvites)
      .where(eq(userInvites.id, invite.id));
    expect(row?.usedBy).toBeNull();
  });
});

describe("registerWithPassword", () => {
  it("creates the account and a password that signs in", async () => {
    const result = await registerWithPassword({
      username: "thien",
      displayName: "Thien",
      password: PASSWORD,
    });

    expect(result).toMatchObject({ ok: true, isFirstUser: true });
    if (!result.ok) return;

    expect(await authenticateWithPassword(db, "thien", PASSWORD)).toBe(result.userId);
  });

  it("writes no password when the account itself is refused", async () => {
    await registerWithPassword({
      username: "thien",
      displayName: "Thien",
      password: PASSWORD,
    });

    expect(
      await registerWithPassword({
        username: "someone",
        displayName: "Someone",
        password: PASSWORD,
      }),
    ).toEqual({ ok: false, reason: "invite_required" });

    // One transaction: an account that was rolled back cannot leave a password
    // row pointing at nothing.
    expect(await db.select().from(userPasswords)).toHaveLength(1);
  });

  it("reports a taken name to the caller", async () => {
    const owner = await registerWithPassword({
      username: "thien",
      displayName: "Thien",
      password: PASSWORD,
    });
    if (!owner.ok) throw new Error("expected the first account");

    const invite = await createInvite(owner.userId);

    expect(
      await registerWithPassword({
        username: "thien",
        displayName: "Impostor",
        password: "a different passphrase",
        inviteId: invite.id,
      }),
    ).toEqual({ ok: false, reason: "username_taken" });

    // …and the original password still works, so nothing was overwritten.
    expect(await authenticateWithPassword(db, "thien", PASSWORD)).toBe(owner.userId);
  });
});
