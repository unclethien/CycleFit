import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import { db, pool } from "@/server/db/client";
import { sessions, userCredentials, userPasswords, users } from "@/server/db/schema";
import { listPasskeys, removePasskey } from "@/server/auth/passkeys";
import { setPassword } from "@/server/auth/password";

/**
 * Removing a passkey is refused only when it is the account's LAST way to sign
 * in, which since passwords exist means: the last passkey of an account that
 * has no password.
 *
 * The rule is read inside the removal transaction, under its advisory lock, so
 * the check and the delete cannot be split by a concurrent change.
 */

const PASSWORD = "correct horse battery";

async function resetTables(): Promise<void> {
  await db.delete(sessions);
  await db.delete(userCredentials);
  await db.delete(userPasswords);
  await db.delete(users);
}

async function createUser(username: string): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({ username, displayName: "Lifter" })
    .returning({ id: users.id });

  if (!row) throw new Error("failed to create user");
  return row.id;
}

let credentialCounter = 0;

async function addPasskey(userId: string): Promise<string> {
  credentialCounter += 1;

  const [row] = await db
    .insert(userCredentials)
    .values({
      userId,
      // Only uniqueness matters here; these bytes are never verified.
      credentialId: `last-method-credential-${String(credentialCounter)}`,
      publicKey: Buffer.from(`public-key-${String(credentialCounter)}`),
      counter: 0,
      transports: ["internal"],
      label: "iPhone",
      deviceType: "singleDevice",
      backedUp: false,
    })
    .returning({ id: userCredentials.id });

  if (!row) throw new Error("failed to add passkey");
  return row.id;
}

let sessionCounter = 0;

async function addSession(userId: string): Promise<string> {
  sessionCounter += 1;
  const tokenHash = `last-method-hash-${String(sessionCounter)}`;

  await db.insert(sessions).values({
    userId,
    tokenHash,
    expiresAt: new Date(Date.now() + 60_000),
    lastSeenAt: new Date(),
  });

  return tokenHash;
}

async function liveSessionHashes(userId: string): Promise<string[]> {
  const rows = await db
    .select({ tokenHash: sessions.tokenHash })
    .from(sessions)
    .where(eq(sessions.userId, userId));

  return rows.map((row) => row.tokenHash);
}

beforeEach(async () => {
  await resetTables();
});

afterAll(async () => {
  await resetTables();
  await pool.end();
});

describe("the last sign-in method", () => {
  it("refuses the only passkey of an account with no password", async () => {
    const userId = await createUser("passkey-only");
    const only = await addPasskey(userId);

    expect(await removePasskey(userId, only)).toEqual({
      ok: false,
      reason: "last_method",
    });
    expect(await listPasskeys(userId)).toHaveLength(1);
  });

  it("allows the only passkey of an account that has a password", async () => {
    const userId = await createUser("has-password");
    await setPassword(db, userId, PASSWORD);
    const only = await addPasskey(userId);

    const result = await removePasskey(userId, only);

    expect(result).toMatchObject({ ok: true });
    // The password is the way back in, so nobody is locked out.
    expect(await listPasskeys(userId)).toHaveLength(0);
  });

  it("revokes the account's other sessions but keeps the one doing the removal", async () => {
    const userId = await createUser("revoker");
    await setPassword(db, userId, PASSWORD);
    const only = await addPasskey(userId);

    const keep = await addSession(userId);
    await addSession(userId);
    await addSession(userId);

    const result = await removePasskey(userId, only, {
      keepSessionTokenHash: keep,
    });

    // Removing a credential must end the sessions it could have created, or a
    // lost device stays signed in for the rest of the session lifetime.
    expect(result).toEqual({ ok: true, sessionsRevoked: 2 });
    expect(await liveSessionHashes(userId)).toEqual([keep]);
  });

  it("keeps a refused removal free of side effects", async () => {
    const userId = await createUser("refused");
    const only = await addPasskey(userId);
    const keep = await addSession(userId);

    expect(await removePasskey(userId, only)).toEqual({
      ok: false,
      reason: "last_method",
    });

    expect(await listPasskeys(userId)).toHaveLength(1);
    expect(await liveSessionHashes(userId)).toEqual([keep]);
  });

  it("still refuses a passkey-only account holding several passkeys down to one", async () => {
    const userId = await createUser("down-to-one");
    const first = await addPasskey(userId);
    const second = await addPasskey(userId);

    expect(await removePasskey(userId, first)).toMatchObject({ ok: true });
    expect(await removePasskey(userId, second)).toEqual({
      ok: false,
      reason: "last_method",
    });
  });

  it("reads the password inside the guard, so setting one unblocks the removal", async () => {
    const userId = await createUser("sets-a-password");
    const only = await addPasskey(userId);

    expect(await removePasskey(userId, only)).toMatchObject({ reason: "last_method" });

    await setPassword(db, userId, PASSWORD);

    expect(await removePasskey(userId, only)).toMatchObject({ ok: true });
  });
});
