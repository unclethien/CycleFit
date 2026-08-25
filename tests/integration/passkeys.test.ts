import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { db, pool } from "@/server/db/client";
import { userCredentials, users } from "@/server/db/schema";
import {
  listPasskeys,
  removePasskey,
  renamePasskey,
} from "@/server/auth/passkeys";

/**
 * Passkey management against a real Postgres.
 *
 * Two invariants matter here and both are enforced in SQL rather than in the
 * UI: a user can only ever touch their own credentials, and the last passkey
 * cannot be removed (which would lock a single-user instance out of its own
 * data, recoverable only through the break-glass path in
 * TRUENAS_DEPLOYMENT.md).
 */

async function resetTables(): Promise<void> {
  await db.delete(userCredentials);
  await db.delete(users);
}

async function createUser(displayName: string): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({ displayName })
    .returning({ id: users.id });

  if (!row) throw new Error(`failed to create user ${displayName}`);
  return row.id;
}

let credentialCounter = 0;

async function addPasskey(userId: string, label: string): Promise<string> {
  credentialCounter += 1;

  const [row] = await db
    .insert(userCredentials)
    .values({
      userId,
      // Only uniqueness matters here; these bytes are never verified.
      credentialId: `credential-${String(credentialCounter)}`,
      publicKey: Buffer.from(`public-key-${String(credentialCounter)}`),
      counter: 0,
      transports: ["internal"],
      label,
      deviceType: "singleDevice",
      backedUp: false,
    })
    .returning({ id: userCredentials.id });

  if (!row) throw new Error("failed to add passkey");
  return row.id;
}

beforeEach(async () => {
  await resetTables();
});

afterAll(async () => {
  await resetTables();
  await pool.end();
});

describe("listing", () => {
  it("returns only the requesting user's passkeys, oldest first", async () => {
    const userId = await createUser("Owner");
    const otherId = await createUser("Someone Else");

    await addPasskey(userId, "iPhone");
    await addPasskey(userId, "Laptop");
    await addPasskey(otherId, "Not Yours");

    const listed = await listPasskeys(userId);

    expect(listed.map((row) => row.label)).toEqual(["iPhone", "Laptop"]);
  });

  it("never exposes the public key material", async () => {
    const userId = await createUser("Owner");
    await addPasskey(userId, "iPhone");

    const [listed] = await listPasskeys(userId);

    expect(listed).toBeDefined();
    expect(listed).not.toHaveProperty("publicKey");
  });
});

describe("renaming", () => {
  it("renames the user's own passkey", async () => {
    const userId = await createUser("Owner");
    const passkeyId = await addPasskey(userId, "iPhone");

    expect(await renamePasskey(userId, passkeyId, "iPhone 16 Pro")).toBe(true);

    const [listed] = await listPasskeys(userId);
    expect(listed?.label).toBe("iPhone 16 Pro");
  });

  it("refuses to rename someone else's passkey", async () => {
    const ownerId = await createUser("Owner");
    const attackerId = await createUser("Attacker");
    const passkeyId = await addPasskey(ownerId, "iPhone");

    expect(await renamePasskey(attackerId, passkeyId, "Pwned")).toBe(false);

    const [listed] = await listPasskeys(ownerId);
    expect(listed?.label).toBe("iPhone");
  });
});

describe("removal", () => {
  it("removes a passkey when the user has more than one", async () => {
    const userId = await createUser("Owner");
    const first = await addPasskey(userId, "iPhone");
    await addPasskey(userId, "Laptop");

    expect(await removePasskey(userId, first)).toEqual({ ok: true });
    expect(await listPasskeys(userId)).toHaveLength(1);
  });

  it("refuses to remove the last passkey, which would lock the user out", async () => {
    const userId = await createUser("Owner");
    const only = await addPasskey(userId, "iPhone");

    expect(await removePasskey(userId, only)).toEqual({
      ok: false,
      reason: "last_passkey",
    });

    expect(await listPasskeys(userId)).toHaveLength(1);
  });

  it("refuses to remove someone else's passkey", async () => {
    const ownerId = await createUser("Owner");
    const attackerId = await createUser("Attacker");

    await addPasskey(ownerId, "iPhone");
    const target = await addPasskey(ownerId, "Laptop");

    // The attacker has two of their own, so the last-passkey guard is not what
    // stops this — the ownership scope is.
    await addPasskey(attackerId, "Attacker A");
    await addPasskey(attackerId, "Attacker B");

    expect(await removePasskey(attackerId, target)).toEqual({
      ok: false,
      reason: "not_found",
    });

    expect(await listPasskeys(ownerId)).toHaveLength(2);
  });
});
