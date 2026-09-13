import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { eq, sql } from "drizzle-orm";

import { db, pool } from "@/server/db/client";
import { sessions, userCredentials, users } from "@/server/db/schema";
import { listPasskeys, removePasskey, renamePasskey } from "@/server/auth/passkeys";

/**
 * Passkey management against a real Postgres.
 *
 * Two invariants matter here and both are enforced in SQL rather than in the
 * UI: a user can only ever touch their own credentials, and an account is never
 * left with no way to sign in (which would lock a single-user instance out of
 * its own data, recoverable only through the break-glass path in
 * TRUENAS_DEPLOYMENT.md). The accounts here hold no password, so their last
 * passkey is their last method; the password side of that rule lives in
 * passkey-last-method.test.ts.
 */

async function resetTables(): Promise<void> {
  await db.delete(sessions);
  await db.delete(userCredentials);
  await db.delete(users);
}

/**
 * Inserts a session row directly.
 *
 * `createSession` from the session module cannot be used here: it writes a
 * cookie, which needs a request context this suite has none of. The row is what
 * matters — revocation is a DELETE against it.
 */
async function addSession(userId: string): Promise<void> {
  await db.insert(sessions).values({
    userId,
    tokenHash: `hash-${String(Math.abs((sessionCounter += 1)))}`,
    expiresAt: new Date(Date.now() + 60_000),
    lastSeenAt: new Date(),
  });
}

let sessionCounter = 0;

async function countSessions(userId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(sessions)
    .where(eq(sessions.userId, userId));

  return row?.count ?? 0;
}

async function countPasskeys(userId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(userCredentials)
    .where(eq(userCredentials.userId, userId));

  return row?.count ?? 0;
}

async function createUser(displayName: string): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({
      username: displayName.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      displayName,
    })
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

    // `sessionsRevoked` is part of the result now: removing a credential also
    // ends the sessions it could have created.
    expect(await removePasskey(userId, first)).toEqual({
      ok: true,
      sessionsRevoked: 0,
    });
    expect(await listPasskeys(userId)).toHaveLength(1);
  });

  it("refuses to remove the last passkey of a passkey-only account", async () => {
    const userId = await createUser("Owner");
    const only = await addPasskey(userId, "iPhone");

    expect(await removePasskey(userId, only)).toEqual({
      ok: false,
      reason: "last_method",
    });

    expect(await listPasskeys(userId)).toHaveLength(1);
  });

  it("refuses to remove someone else's passkey", async () => {
    const ownerId = await createUser("Owner");
    const attackerId = await createUser("Attacker");

    await addPasskey(ownerId, "iPhone");
    const target = await addPasskey(ownerId, "Laptop");

    // The attacker has two of their own, so the last-method guard is not what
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

describe("removing a passkey revokes sessions", () => {
  it("ends every other session for the user", async () => {
    const userId = await createUser("session revoker");
    await addPasskey(userId, "keep-me");
    const target = await addPasskey(userId, "remove-me");

    await addSession(userId);
    await addSession(userId);
    await addSession(userId);

    expect(await countSessions(userId)).toBe(3);

    const result = await removePasskey(userId, target);

    expect(result).toMatchObject({ ok: true });
    // Without this, a lost device's cookie stays valid for the rest of
    // SESSION_TTL_DAYS despite a revocation the settings UI calls effective.
    // Nothing is preserved here because this runs with no request cookie.
    expect(await countSessions(userId)).toBe(0);
    expect(result).toMatchObject({ sessionsRevoked: 3 });
  });

  it("leaves another user's sessions alone", async () => {
    const owner = await createUser("owner");
    await addPasskey(owner, "owner-a");
    const target = await addPasskey(owner, "owner-b");

    const bystander = await createUser("bystander");
    await addSession(bystander);
    await addSession(owner);

    await removePasskey(owner, target);

    expect(await countSessions(owner)).toBe(0);
    expect(await countSessions(bystander)).toBe(1);
  });

  it("revokes nothing when the removal is refused", async () => {
    const userId = await createUser("single key");
    const target = await addPasskey(userId, "only-one");
    await addSession(userId);

    const result = await removePasskey(userId, target);

    expect(result).toEqual({ ok: false, reason: "last_method" });
    // The guard returns before any delete, so the session must survive.
    expect(await countSessions(userId)).toBe(1);
  });

  it("never leaves an account with zero passkeys under concurrent removals", async () => {
    const userId = await createUser("racer");

    // More contenders than a pair: the race needs every transaction to SELECT
    // before any of them DELETEs, and a wider fan-out makes that interleaving
    // far likelier to actually occur rather than being serialized by chance.
    const passkeyIds = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        addPasskey(userId, `key-${String(index)}`),
      ),
    );

    const results = await Promise.all(
      passkeyIds.map((id) => removePasskey(userId, id)),
    );

    // The invariant, not the arithmetic: whatever the interleaving, the account
    // must never be left with nothing to sign in with.
    expect(await countPasskeys(userId)).toBeGreaterThanOrEqual(1);
    expect(results.filter((r) => r.ok)).toHaveLength(passkeyIds.length - 1);
    expect(results.some((r) => !r.ok && r.reason === "last_method")).toBe(true);
  });
});
