import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { scryptSync } from "node:crypto";
import { eq } from "drizzle-orm";

import { db, pool } from "@/server/db/client";
import { userPasswords, users } from "@/server/db/schema";
import {
  authenticateWithPassword,
  findPasswordUser,
  hasPassword,
  setPassword,
} from "@/server/auth/password";
import { SCRYPT_PARAMS } from "@/server/auth/password-hash";

/**
 * Password storage and sign-in against a real Postgres.
 *
 * The route handlers cannot be tested here — they call `createSession`, which
 * needs `cookies()` and therefore a request scope — so this covers everything
 * below them: the upsert, the normalised lookup, and the rehash that only ever
 * happens while the plaintext is in hand.
 */

const PASSWORD = "correct horse battery";

async function resetTables(): Promise<void> {
  await db.delete(userPasswords);
  await db.delete(users);
}

async function createUser(username: string): Promise<string> {
  const [user] = await db
    .insert(users)
    .values({ username, displayName: "Lifter" })
    .returning({ id: users.id });

  if (!user) throw new Error("failed to create user");
  return user.id;
}

async function readRow(userId: string) {
  const [row] = await db
    .select({
      hash: userPasswords.hash,
      params: userPasswords.params,
      createdAt: userPasswords.createdAt,
      updatedAt: userPasswords.updatedAt,
    })
    .from(userPasswords)
    .where(eq(userPasswords.userId, userId));

  if (!row) throw new Error("expected a stored password");
  return row;
}

beforeEach(async () => {
  await resetTables();
});

afterAll(async () => {
  await resetTables();
  await pool.end();
});

describe("setPassword", () => {
  it("stores a password the user can then sign in with", async () => {
    const userId = await createUser("thien");
    await setPassword(db, userId, PASSWORD);

    expect(await authenticateWithPassword(db, "thien", PASSWORD)).toBe(userId);
  });

  it("replaces an existing password and records when", async () => {
    const userId = await createUser("thien");
    await setPassword(db, userId, PASSWORD);
    const first = await readRow(userId);

    await setPassword(db, userId, "a different passphrase");
    const second = await readRow(userId);

    expect(second.hash.equals(first.hash)).toBe(false);
    // A conflict update bypasses the column default, so the timestamp only
    // moves if the upsert sets it — otherwise a changed password would look
    // untouched since the day it was first set.
    expect(second.updatedAt.getTime()).toBeGreaterThan(first.updatedAt.getTime());
    expect(second.createdAt.getTime()).toBe(first.createdAt.getTime());

    expect(await authenticateWithPassword(db, "thien", PASSWORD)).toBeNull();
    expect(await authenticateWithPassword(db, "thien", "a different passphrase")).toBe(
      userId,
    );
  });
});

describe("hasPassword", () => {
  it("tells a password account from a passkey-only one", async () => {
    const userId = await createUser("thien");
    expect(await hasPassword(db, userId)).toBe(false);

    await setPassword(db, userId, PASSWORD);
    expect(await hasPassword(db, userId)).toBe(true);
  });
});

describe("findPasswordUser", () => {
  it("finds nothing for an account that has no password", async () => {
    // The join, not a separate existence check: a passkey-only account has to
    // be indistinguishable from a name nobody holds.
    await createUser("thien");

    expect(await findPasswordUser(db, "thien")).toBeNull();
  });
});

describe("authenticateWithPassword", () => {
  it("refuses a wrong password", async () => {
    const userId = await createUser("thien");
    await setPassword(db, userId, PASSWORD);

    expect(await authenticateWithPassword(db, "thien", "wrong passphrase")).toBeNull();
  });

  it("refuses a username nobody holds", async () => {
    expect(await authenticateWithPassword(db, "nobody", PASSWORD)).toBeNull();
  });

  it("normalises what was typed before looking it up", async () => {
    // Phone keyboards capitalise the first letter and copy-paste brings
    // spaces; neither is a different account.
    const userId = await createUser("thien.n");
    await setPassword(db, userId, PASSWORD);

    expect(await authenticateWithPassword(db, "  Thien.N ", PASSWORD)).toBe(userId);
  });

  it("rewrites a row stored under a weaker cost, once, on a good password", async () => {
    const userId = await createUser("thien");
    const weak = { ...SCRYPT_PARAMS, N: 16_384 };
    const salt = Buffer.alloc(16, 7);

    await db.insert(userPasswords).values({
      userId,
      hash: scryptSync(PASSWORD, salt, weak.keyLength, {
        N: weak.N,
        r: weak.r,
        p: weak.p,
        maxmem: 128 * weak.N * weak.r * 2,
      }),
      salt,
      params: weak,
    });

    expect(await authenticateWithPassword(db, "thien", PASSWORD)).toBe(userId);

    const upgraded = await readRow(userId);
    expect(upgraded.params).toEqual(SCRYPT_PARAMS);
    // And the upgraded row is what the next sign-in verifies against.
    expect(await authenticateWithPassword(db, "thien", PASSWORD)).toBe(userId);
    expect((await readRow(userId)).hash.equals(upgraded.hash)).toBe(true);
  });

  it("leaves a weak row alone when the password is wrong", async () => {
    const userId = await createUser("thien");
    const weak = { ...SCRYPT_PARAMS, N: 16_384 };
    const salt = Buffer.alloc(16, 7);

    await db.insert(userPasswords).values({
      userId,
      hash: scryptSync(PASSWORD, salt, weak.keyLength, {
        N: weak.N,
        r: weak.r,
        p: weak.p,
        maxmem: 128 * weak.N * weak.r * 2,
      }),
      salt,
      params: weak,
    });

    expect(await authenticateWithPassword(db, "thien", "wrong passphrase")).toBeNull();
    expect((await readRow(userId)).params).toEqual(weak);
  });
});
