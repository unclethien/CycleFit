import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db, pool } from "@/server/db/client";
import { authChallenges, sessions, userCredentials, users } from "@/server/db/schema";
import { consumeChallenge } from "@/server/auth/webauthn";
import { sweepExpiredSessions } from "@/server/auth/session";
import { isUniqueViolation } from "@/server/db/errors";

/**
 * Challenge binding and the opportunistic session sweep, against a real
 * Postgres.
 *
 * Both are properties of what the database holds after an operation, which is
 * the thing that was wrong: `auth_challenges.user_id` was written on every
 * add-passkey ceremony and then never read, and expired session rows were
 * filtered out of reads instead of deleted.
 */

async function resetTables(): Promise<void> {
  await db.delete(authChallenges);
  await db.delete(sessions);
  await db.delete(userCredentials);
  await db.delete(users);
}

async function createUser(displayName: string): Promise<string> {
  const [user] = await db
    .insert(users)
    .values({
      username: displayName.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      displayName,
    })
    .returning({ id: users.id });

  if (!user) throw new Error("failed to create user");
  return user.id;
}

async function storeChallenge(
  challenge: string,
  userId: string | null,
  expiresInMs = 60_000,
): Promise<void> {
  await db.insert(authChallenges).values({
    challenge,
    kind: "registration",
    ...(userId === null ? {} : { userId }),
    expiresAt: new Date(Date.now() + expiresInMs),
  });
}

async function challengeExists(challenge: string): Promise<boolean> {
  const rows = await db
    .select({ id: authChallenges.id })
    .from(authChallenges)
    .where(eq(authChallenges.challenge, challenge));

  return rows.length > 0;
}

beforeEach(async () => {
  await resetTables();
});

afterAll(async () => {
  await resetTables();
  await pool.end();
});

describe("challenge binding", () => {
  it("consumes a challenge for the user it was minted for", async () => {
    const userId = await createUser("Owner");
    await storeChallenge("c-owned", userId);

    expect(await consumeChallenge("c-owned", "registration", userId)).toBe(true);
    expect(await challengeExists("c-owned")).toBe(false);
  });

  it("refuses a challenge minted for a different user", async () => {
    // The shared-browser window: one person starts adding a passkey, another
    // holds the session by the time the authenticator responds. Without the
    // binding the credential lands on whoever is signed in at verify time.
    const owner = await createUser("Owner");
    const other = await createUser("Other");
    await storeChallenge("c-owned", owner);

    expect(await consumeChallenge("c-owned", "registration", other)).toBe(false);
  });

  it("leaves a refused challenge in place for its rightful owner", async () => {
    const owner = await createUser("Owner");
    const other = await createUser("Other");
    await storeChallenge("c-owned", owner);

    await consumeChallenge("c-owned", "registration", other);

    // A mismatched attempt must not consume the row, or it becomes a way to
    // cancel someone else's ceremony.
    expect(await consumeChallenge("c-owned", "registration", owner)).toBe(true);
  });

  it("refuses a user-bound challenge for a new-account registration", async () => {
    // Otherwise an add-passkey challenge could be redirected into bootstrapping
    // an account, which is the path that decides `is_admin`.
    const userId = await createUser("Owner");
    await storeChallenge("c-owned", userId);

    expect(await consumeChallenge("c-owned", "registration", null)).toBe(false);
    expect(await challengeExists("c-owned")).toBe(true);
  });

  it("refuses an unbound challenge for an add-passkey ceremony", async () => {
    const userId = await createUser("Owner");
    await storeChallenge("c-anonymous", null);

    expect(await consumeChallenge("c-anonymous", "registration", userId)).toBe(false);
  });

  it("consumes an unbound challenge for a new account", async () => {
    await storeChallenge("c-anonymous", null);

    expect(await consumeChallenge("c-anonymous", "registration", null)).toBe(true);
  });

  it("refuses a challenge of the wrong kind", async () => {
    await storeChallenge("c-anonymous", null);

    expect(await consumeChallenge("c-anonymous", "authentication", null)).toBe(false);
  });

  it("refuses an expired challenge", async () => {
    await storeChallenge("c-stale", null, -1_000);

    expect(await consumeChallenge("c-stale", "registration", null)).toBe(false);
  });

  it("cannot be replayed", async () => {
    await storeChallenge("c-anonymous", null);

    expect(await consumeChallenge("c-anonymous", "registration", null)).toBe(true);
    expect(await consumeChallenge("c-anonymous", "registration", null)).toBe(false);
  });
});

describe("credential uniqueness", () => {
  it("rejects a duplicate credential id with the code the guard matches on", async () => {
    // `verifyAdditionalCredential` tells "already registered" from a genuine
    // server fault by SQLSTATE. If node-postgres ever stopped surfacing `code`,
    // that guard would silently degrade back into a raw 500.
    const userId = await createUser("Owner");

    const credential = {
      userId,
      credentialId: "duplicate-credential",
      publicKey: Buffer.from([1, 2, 3]),
      counter: 0,
      transports: [],
      label: "Passkey",
      deviceType: "singleDevice" as const,
      backedUp: false,
      lastUsedAt: new Date(),
    };

    await db.insert(userCredentials).values(credential);

    // Drizzle wraps the driver error, so the SQLSTATE is on `cause`, not on
    // the thrown object. Pinned here against the real database because that is
    // the assumption the guard rests on.
    await expect(db.insert(userCredentials).values(credential)).rejects.toMatchObject({
      cause: { code: "23505" },
    });

    const error = await db
      .insert(userCredentials)
      .values(credential)
      .then(
        () => null,
        (thrown: unknown) => thrown,
      );

    expect(isUniqueViolation(error)).toBe(true);
  });
});

describe("sweepExpiredSessions", () => {
  async function addSession(userId: string, expiresInMs: number): Promise<void> {
    await db.insert(sessions).values({
      userId,
      tokenHash: `hash-${String(expiresInMs)}`,
      expiresAt: new Date(Date.now() + expiresInMs),
      lastSeenAt: new Date(),
    });
  }

  it("deletes expired rows and leaves live ones alone", async () => {
    const userId = await createUser("Owner");
    await addSession(userId, -1_000);
    await addSession(userId, 60_000);

    await sweepExpiredSessions();

    const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(sessions);
    expect(row?.count).toBe(1);
  });
});
