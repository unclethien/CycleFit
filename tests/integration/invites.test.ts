import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import { db, pool } from "@/server/db/client";
import { userInvites, users } from "@/server/db/schema";
import {
  consumeInvite,
  createInvite,
  findUsableInvite,
  isFirstUserBootstrap,
  listInvites,
  revokeInvite,
} from "@/server/auth/invites";

/**
 * Invite lifecycle against a real Postgres.
 *
 * The behaviour worth proving here is single-use enforcement: the guard is a
 * conditional UPDATE, and whether it actually holds under a race is a property
 * of the database, not of the TypeScript — a mock would prove nothing.
 */

async function resetTables(): Promise<void> {
  // user_invites references users; delete it first so the intent is explicit
  // rather than relying on cascade ordering.
  await db.delete(userInvites);
  await db.delete(users);
}

async function createUser(displayName: string, isAdmin = false): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({
      username: displayName.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      displayName,
      isAdmin,
    })
    .returning({ id: users.id });

  if (!row) throw new Error(`failed to create user ${displayName}`);
  return row.id;
}

beforeEach(async () => {
  await resetTables();
});

afterAll(async () => {
  await resetTables();
  await pool.end();
});

describe("first-user bootstrap", () => {
  it("reports bootstrap while no users exist, and not after", async () => {
    expect(await isFirstUserBootstrap()).toBe(true);

    await createUser("Admin", true);

    expect(await isFirstUserBootstrap()).toBe(false);
  });
});

describe("invites", () => {
  it("issues a token that validates, and stores only its hash", async () => {
    const adminId = await createUser("Admin", true);
    const invite = await createInvite(adminId, "Phone");

    expect(await findUsableInvite(invite.token)).toBe(invite.id);

    // The plaintext token must not be recoverable from the database.
    const [stored] = await db.select().from(userInvites);
    expect(stored?.tokenHash).toBeTruthy();
    expect(stored?.tokenHash).not.toBe(invite.token);
    expect(JSON.stringify(stored)).not.toContain(invite.token);
  });

  it("rejects a token that was never issued", async () => {
    await createUser("Admin", true);

    expect(await findUsableInvite("not-a-real-token")).toBeNull();
  });

  it("rejects an expired invite", async () => {
    const adminId = await createUser("Admin", true);
    const invite = await createInvite(adminId);

    await db
      .update(userInvites)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(userInvites.id, invite.id));

    expect(await findUsableInvite(invite.token)).toBeNull();
  });

  it("consumes an invite exactly once", async () => {
    const adminId = await createUser("Admin", true);
    const invite = await createInvite(adminId);

    const firstId = await createUser("First");
    const secondId = await createUser("Second");

    expect(await consumeInvite(invite.id, firstId)).toBe(true);
    // The second attempt loses: the UPDATE is guarded on `used_by IS NULL`.
    expect(await consumeInvite(invite.id, secondId)).toBe(false);

    // …and the link no longer works for a new registration.
    expect(await findUsableInvite(invite.token)).toBeNull();
  });

  it("survives concurrent redemption of the same link", async () => {
    const adminId = await createUser("Admin", true);
    const invite = await createInvite(adminId);

    const candidates = await Promise.all([
      createUser("Racer A"),
      createUser("Racer B"),
      createUser("Racer C"),
    ]);

    // The real defence against one link minting several accounts.
    const results = await Promise.all(
      candidates.map((candidateId) => consumeInvite(invite.id, candidateId)),
    );

    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("revokes an unused invite but keeps a used one as an audit trail", async () => {
    const adminId = await createUser("Admin", true);

    const unused = await createInvite(adminId, "Unused");
    expect(await revokeInvite(unused.id)).toBe(true);
    expect(await findUsableInvite(unused.token)).toBeNull();

    const used = await createInvite(adminId, "Used");
    const joinerId = await createUser("Joiner");
    await consumeInvite(used.id, joinerId);

    expect(await revokeInvite(used.id)).toBe(false);

    const remaining = await listInvites();
    expect(remaining.map((row) => row.id)).toContain(used.id);
  });

  it("lists invites newest first", async () => {
    const adminId = await createUser("Admin", true);

    const first = await createInvite(adminId, "First");
    const second = await createInvite(adminId, "Second");

    const listed = await listInvites();

    expect(listed[0]?.id).toBe(second.id);
    expect(listed[1]?.id).toBe(first.id);
  });
});
