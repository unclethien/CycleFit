import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import { sessions, users } from "@/server/db/schema";
import {
  MUTATION_RATE_LIMIT,
  resetRateLimits,
  ruleForKey,
} from "@/server/http/rate-limit";

/**
 * Renaming the account at the HTTP boundary, against real Postgres.
 *
 * The auth guard is NOT mocked here, unlike the preferences suite: the claim
 * worth proving is that the name the session reports changes with the write,
 * and mocking `requireApiUser` would replace exactly the read that has to
 * follow it. A fake cookie store stands in for the request context instead, so
 * `createSession` and `getSessionUser` run for real.
 */

const cookieJar = new Map<string, string>();
const requestHeaders = new Map<string, string>();

vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const value = cookieJar.get(name);
        return value === undefined ? undefined : { name, value };
      },
      set: (name: string, value: string) => cookieJar.set(name, value),
      delete: (name: string) => cookieJar.delete(name),
    }),
  headers: () => Promise.resolve(new Headers([...requestHeaders])),
}));

const { PUT } = await import("@/app/api/settings/account/route");
const { createSession, getSessionUser } = await import("@/server/auth/session");
const { renameUser, UnknownUserError } = await import("@/server/repositories/account");
const { EXPECTED_OWNER_HEADER } = await import("@/lib/auth/expected-owner");

function put(body: unknown): Request {
  return new Request("http://localhost/api/settings/account", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function storedName(userId: string): Promise<string | undefined> {
  const [row] = await db
    .select({ displayName: users.displayName })
    .from(users)
    .where(eq(users.id, userId));
  return row?.displayName;
}

let userId = "";

beforeEach(async () => {
  await db.delete(sessions);
  await db.delete(users);
  cookieJar.clear();
  requestHeaders.clear();
  resetRateLimits();

  const [row] = await db
    .insert(users)
    .values({ username: "account-route-1", displayName: "Lifter", isAdmin: false })
    .returning({ id: users.id });
  if (!row) throw new Error("failed to create the test user");
  userId = row.id;

  await createSession(userId);
});

afterAll(async () => {
  await pool.end();
});

describe("PUT /api/settings/account", () => {
  it("persists the new name and answers with the session's view of the user", async () => {
    const response = await PUT(put({ displayName: "  Thien  " }));

    expect(response.status).toBe(200);
    // Trimmed by the shared schema, so registration and this route cannot
    // disagree about what the stored name is.
    expect(await response.json()).toEqual({
      user: {
        id: userId,
        // The sign-in name is not what this route writes, and it comes back
        // unchanged: it is immutable after registration.
        username: "account-route-1",
        displayName: "Thien",
        isAdmin: false,
      },
    });
    expect(await storedName(userId)).toBe("Thien");
  });

  it("changes what the session reports, which is what /today greets by", async () => {
    expect((await getSessionUser())?.displayName).toBe("Lifter");

    await PUT(put({ displayName: "Thien" }));

    expect(await getSessionUser()).toEqual({
      id: userId,
      username: "account-route-1",
      displayName: "Thien",
      isAdmin: false,
    });
  });

  it("refuses a name the registration rule would refuse, leaving the old one", async () => {
    for (const displayName of ["", "   ", "x".repeat(81), null, 42, undefined]) {
      const response = await PUT(put({ displayName }));
      expect(response.status).toBe(400);
    }

    expect(await storedName(userId)).toBe("Lifter");
  });

  it("accepts exactly the longest allowed name", async () => {
    const longest = "x".repeat(80);
    expect((await PUT(put({ displayName: longest }))).status).toBe(200);
    expect(await storedName(userId)).toBe(longest);
  });

  it("stores markup as untrusted text rather than refusing it", async () => {
    // Names are display data, never markup or model instructions; the renderers
    // escape them, so the write does not need to police the characters.
    await PUT(put({ displayName: "<b>Thien</b>" }));
    expect(await storedName(userId)).toBe("<b>Thien</b>");
  });

  it("refuses an anonymous caller", async () => {
    cookieJar.clear();
    const response = await PUT(put({ displayName: "Thien" }));

    expect(response.status).toBe(401);
    expect(await storedName(userId)).toBe("Lifter");
  });

  it("refuses a rename built for a different account than the session's", async () => {
    // Another tab signed in as someone else after this request was built.
    requestHeaders.set(EXPECTED_OWNER_HEADER, uuidv7());

    const response = await PUT(put({ displayName: "Thien" }));

    expect(response.status).toBe(403);
    expect(await storedName(userId)).toBe("Lifter");
  });

  it("renames when the expected owner is the session's user", async () => {
    requestHeaders.set(EXPECTED_OWNER_HEADER, userId);

    expect((await PUT(put({ displayName: "Thien" }))).status).toBe(200);
    expect(await storedName(userId)).toBe("Thien");
  });

  it("does not report success for an account that no longer exists", async () => {
    // What the route turns into a 404. Deleting the user cascades its sessions
    // away, so the guard answers 401 first in practice; the writer still has to
    // refuse rather than silently update zero rows.
    await expect(renameUser(uuidv7(), "Ghost")).rejects.toBeInstanceOf(
      UnknownUserError,
    );
  });

  it("rate limits repeated renames and supplies a retry window", async () => {
    let limited: Response | undefined;
    // These callers send no address, so they share the wider unidentified bucket.
    const { limit } = ruleForKey("scope:unknown", MUTATION_RATE_LIMIT);
    for (let index = 0; index <= limit; index += 1) {
      const response = await PUT(put({ displayName: `Name ${String(index)}` }));
      if (response.status === 429) {
        limited = response;
        break;
      }
      expect(response.status).toBe(200);
    }

    expect(limited?.status).toBe(429);
    expect(Number(limited?.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});
