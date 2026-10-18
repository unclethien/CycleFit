import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { db, pool } from "@/server/db/client";
import { sessions, users } from "@/server/db/schema";
import { destroyAllSessionsForUser, listSessionsForUser } from "@/server/auth/session";

/**
 * The device list and "sign out the others", against a real Postgres.
 *
 * Sessions last 75 days, so the way to end one early has to be exact: it lists
 * only live sessions of the asking user, marks the caller's own, and removing
 * the others never removes the caller's or anyone else's.
 */

async function createUser(name: string): Promise<string> {
  const [user] = await db
    .insert(users)
    .values({ username: name, displayName: name })
    .returning({ id: users.id });
  if (!user) throw new Error("failed to create user");
  return user.id;
}

async function addSession(
  userId: string,
  tokenHash: string,
  options: { createdAt?: Date; expiresInMs?: number } = {},
): Promise<void> {
  await db.insert(sessions).values({
    userId,
    tokenHash,
    expiresAt: new Date(Date.now() + (options.expiresInMs ?? 86_400_000)),
    ...(options.createdAt ? { createdAt: options.createdAt } : {}),
  });
}

beforeEach(async () => {
  await db.delete(sessions);
  await db.delete(users);
});

afterAll(async () => {
  await db.delete(sessions);
  await db.delete(users);
  await pool.end();
});

describe("listSessionsForUser", () => {
  it("lists this user's live sessions, newest first, with the caller's marked", async () => {
    const owner = await createUser("owner");
    const other = await createUser("other");
    await addSession(owner, "hash-old", {
      createdAt: new Date("2026-09-01T00:00:00Z"),
    });
    await addSession(owner, "hash-new", {
      createdAt: new Date("2026-10-01T00:00:00Z"),
    });
    await addSession(other, "hash-other");

    const list = await listSessionsForUser(owner, "hash-old");

    expect(list).toHaveLength(2);
    expect(list.map((row) => row.current)).toEqual([false, true]);
    expect(list[0]?.createdAt.toISOString()).toBe("2026-10-01T00:00:00.000Z");
  });

  it("leaves out a session that has already expired", async () => {
    const owner = await createUser("owner");
    await addSession(owner, "hash-live");
    await addSession(owner, "hash-dead", { expiresInMs: -1000 });

    const list = await listSessionsForUser(owner, null);

    expect(list).toHaveLength(1);
    expect(list.every((row) => !row.current)).toBe(true);
  });

  it("never exposes the stored token hash", async () => {
    const owner = await createUser("owner");
    await addSession(owner, "hash-secret");

    const [row] = await listSessionsForUser(owner, null);

    expect(JSON.stringify(row)).not.toContain("hash-secret");
  });
});

describe("destroyAllSessionsForUser keeping the caller", () => {
  it("removes every other session of the user and nobody else's", async () => {
    const owner = await createUser("owner");
    const other = await createUser("other");
    await addSession(owner, "hash-here");
    await addSession(owner, "hash-phone");
    await addSession(owner, "hash-laptop");
    await addSession(other, "hash-theirs");

    const revoked = await destroyAllSessionsForUser(owner, {
      exceptTokenHash: "hash-here",
    });

    expect(revoked).toBe(2);
    const left = await db.select({ tokenHash: sessions.tokenHash }).from(sessions);
    expect(left.map((row) => row.tokenHash).sort()).toEqual([
      "hash-here",
      "hash-theirs",
    ]);
    expect(
      await db.select().from(sessions).where(eq(sessions.userId, other)),
    ).toHaveLength(1);
  });
});
