import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  type NotificationPreferences,
} from "@/lib/push/contract";
import { db, pool } from "@/server/db/client";
import { pushSubscriptions, sessions, users } from "@/server/db/schema";
import { resetRateLimits } from "@/server/http/rate-limit";

/**
 * Signing out at the HTTP boundary, against real Postgres.
 *
 * A sign-out names the browser's push endpoint so the server can forget it in
 * the same request that ends the session: the next person holding the phone
 * must not receive this account's notifications. What has to hold is that the
 * row goes only for the account whose session it is, that the account's other
 * devices and its topic choices are untouched, and that a sign-out naming no
 * endpoint is the sign-out it always was.
 *
 * A fake cookie store stands in for the request context, so `createSession`,
 * `getSessionUser` and `destroySession` run for real.
 */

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

const { POST } = await import("@/app/api/auth/logout/route");
const { createSession, getSessionUser, SESSION_COOKIE_NAME } =
  await import("@/server/auth/session");
const {
  readNotificationPreferences,
  saveNotificationPreferences,
  upsertPushSubscription,
} = await import("@/server/push/subscriptions");

const THIS_BROWSER = "https://fcm.googleapis.com/fcm/send/this-browser";
const OTHER_DEVICE = "https://fcm.googleapis.com/fcm/send/other-device";
const SOMEONE_ELSES = "https://fcm.googleapis.com/fcm/send/someone-elses";

const TOPICS: NotificationPreferences = {
  ...DEFAULT_NOTIFICATION_PREFERENCES,
  topics: {
    ...DEFAULT_NOTIFICATION_PREFERENCES.topics,
    rest_complete: true,
    cycle_ending: true,
  },
};

function logout(body?: unknown): Request {
  return new Request("http://localhost/api/auth/logout", {
    method: "POST",
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function createUser(username: string): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({ username, displayName: username, isAdmin: false })
    .returning({ id: users.id });
  if (!row) throw new Error("failed to create a test user");
  return row.id;
}

async function subscribe(userId: string, endpoint: string): Promise<void> {
  await upsertPushSubscription(
    userId,
    { endpoint, keys: { p256dh: "a-public-key", auth: "an-auth-secret" } },
    { userAgent: "Safari/18" },
  );
}

async function endpointsOf(userId: string): Promise<string[]> {
  const rows = await db
    .select({ endpoint: pushSubscriptions.endpoint })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId))
    .orderBy(pushSubscriptions.endpoint);
  return rows.map((row) => row.endpoint);
}

async function sessionCount(userId: string): Promise<number> {
  const rows = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(eq(sessions.userId, userId));
  return rows.length;
}

let annId = "";
let bobId = "";

beforeEach(async () => {
  await db.delete(sessions);
  await db.delete(users);
  cookieJar.clear();
  resetRateLimits();

  annId = await createUser("logout-ann");
  bobId = await createUser("logout-bob");
  await subscribe(annId, THIS_BROWSER);
  await subscribe(annId, OTHER_DEVICE);
  await subscribe(bobId, SOMEONE_ELSES);
  await saveNotificationPreferences(annId, TOPICS);

  // Ann is the one signed in on this browser.
  await createSession(annId);
});

afterAll(async () => {
  await db.delete(sessions);
  await db.delete(users);
  await pool.end();
});

describe("POST /api/auth/logout", () => {
  it("forgets this browser's endpoint for the signed-in account and ends the session", async () => {
    const response = await POST(logout({ pushEndpoint: THIS_BROWSER }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(await endpointsOf(annId)).toEqual([OTHER_DEVICE]);
    expect(await sessionCount(annId)).toBe(0);
    expect(cookieJar.has(SESSION_COOKIE_NAME)).toBe(false);
    expect(await getSessionUser()).toBeNull();
  });

  it("leaves the account's topic choices as they were", async () => {
    await POST(logout({ pushEndpoint: THIS_BROWSER }));

    expect(await readNotificationPreferences(annId)).toEqual(TOPICS);
  });

  it("ignores an endpoint that belongs to another account", async () => {
    const response = await POST(logout({ pushEndpoint: SOMEONE_ELSES }));

    expect(response.status).toBe(200);
    expect(await endpointsOf(bobId)).toEqual([SOMEONE_ELSES]);
    expect(await endpointsOf(annId)).toEqual([OTHER_DEVICE, THIS_BROWSER]);
    expect(await sessionCount(annId)).toBe(0);
  });

  it("signs out as before when no endpoint is named", async () => {
    for (const request of [logout(), logout({})]) {
      await db.delete(sessions);
      cookieJar.clear();
      await createSession(annId);

      const response = await POST(request);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
      expect(await sessionCount(annId)).toBe(0);
    }
    expect(await endpointsOf(annId)).toEqual([OTHER_DEVICE, THIS_BROWSER]);
    expect(await readNotificationPreferences(annId)).toEqual(TOPICS);
  });

  it("deletes nothing for a request with no session behind it", async () => {
    cookieJar.clear();

    const response = await POST(logout({ pushEndpoint: THIS_BROWSER }));

    expect(response.status).toBe(200);
    expect(await endpointsOf(annId)).toEqual([OTHER_DEVICE, THIS_BROWSER]);
  });

  it("refuses an endpoint that is not one, and changes nothing", async () => {
    const response = await POST(logout({ pushEndpoint: "not a url" }));

    expect(response.status).toBe(400);
    expect(await sessionCount(annId)).toBe(1);
    expect(await endpointsOf(annId)).toEqual([OTHER_DEVICE, THIS_BROWSER]);
  });
});
