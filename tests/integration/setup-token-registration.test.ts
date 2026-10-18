import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import { db, pool } from "@/server/db/client";
import {
  authChallenges,
  sessions,
  userCredentials,
  userInvites,
  userProfiles,
  users,
} from "@/server/db/schema";
import { resetRateLimits } from "@/server/http/rate-limit";

/**
 * The empty-instance window, with `SETUP_TOKEN` configured, against real
 * Postgres.
 *
 * The variable has to be in place before `@/server/env` is first evaluated, so it
 * is set in a hoisted block; this file runs in its own module registry and
 * removes it again when it finishes. The cookie store is faked
 * like in the account route suite, so `createSession` and `getSessionUser` run
 * for real.
 */

// Hoisted above the static imports: the server modules they pull in evaluate
// `@/server/env` as they load.
const SETUP_TOKEN = vi.hoisted(() => {
  const token = "setup-token-for-the-test-0123456789";
  process.env.SETUP_TOKEN = token;
  return token;
});

const cookieJar = new Map<string, string>();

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
  headers: () => Promise.resolve(new Headers()),
}));

const { POST: register } = await import("@/app/api/auth/password/register/route");
const { GET: registrationMode } =
  await import("@/app/api/auth/registration-mode/route");
const { createInvite } = await import("@/server/auth/invites");

const PASSWORD = "a-long-enough-password";

function registerRequest(body: Record<string, unknown>): Request {
  return new Request("http://localhost/api/auth/password/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      username: "owner",
      displayName: "Owner",
      password: PASSWORD,
      ...body,
    }),
  });
}

async function userCount(): Promise<number> {
  return (await db.select().from(users)).length;
}

beforeEach(async () => {
  await db.delete(sessions);
  await db.delete(authChallenges);
  await db.delete(userCredentials);
  await db.delete(userInvites);
  await db.delete(userProfiles);
  await db.delete(users);
  cookieJar.clear();
  resetRateLimits();
});

afterAll(async () => {
  delete process.env.SETUP_TOKEN;
  await pool.end();
});

describe("registration on an empty instance that requires a setup token", () => {
  it("does not advertise open bootstrap, so an empty instance looks like any other", async () => {
    expect(
      await (
        await registrationMode(
          new Request("http://localhost/api/auth/registration-mode"),
        )
      ).json(),
    ).toEqual({ bootstrap: false });
  });

  it("refuses the first registration that presents no token", async () => {
    const response = await register(registerRequest({}));

    expect(response.status).toBe(403);
    expect(await userCount()).toBe(0);
  });

  it("refuses a wrong token with the same answer as a missing one", async () => {
    const missing = await register(registerRequest({}));
    const wrong = await register(
      registerRequest({ inviteToken: `${SETUP_TOKEN}-but-not-quite` }),
    );

    expect(wrong.status).toBe(403);
    expect(await wrong.json()).toEqual(await missing.json());
    expect(await userCount()).toBe(0);
  });

  it("registers the first user, as administrator, when the token matches", async () => {
    const response = await register(registerRequest({ inviteToken: SETUP_TOKEN }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, isFirstUser: true });

    const [row] = await db.select().from(users).where(eq(users.username, "owner"));
    expect(row?.isAdmin).toBe(true);
  });

  it("stops mattering once a user exists: the token is not an invite", async () => {
    expect((await register(registerRequest({ inviteToken: SETUP_TOKEN }))).status).toBe(
      200,
    );
    cookieJar.clear();

    const second = await register(
      registerRequest({ username: "second", inviteToken: SETUP_TOKEN }),
    );

    expect(second.status).toBe(403);
    expect(await userCount()).toBe(1);
  });

  it("leaves invites exactly as they were for everyone after the first user", async () => {
    await register(registerRequest({ inviteToken: SETUP_TOKEN }));
    cookieJar.clear();
    const [owner] = await db.select().from(users);
    const invite = await createInvite(owner?.id as string);

    const joined = await register(
      registerRequest({ username: "invited", inviteToken: invite.token }),
    );

    expect(joined.status).toBe(200);
    expect(await joined.json()).toEqual({ ok: true, isFirstUser: false });
    expect(await userCount()).toBe(2);
  });

  it("reports bootstrap as closed once a user exists, token or not", async () => {
    await register(registerRequest({ inviteToken: SETUP_TOKEN }));

    expect(
      await (
        await registrationMode(
          new Request("http://localhost/api/auth/registration-mode"),
        )
      ).json(),
    ).toEqual({ bootstrap: false });
  });
});
