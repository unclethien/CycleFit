import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  PUSH_ENDPOINT_REFUSAL,
} from "@/lib/push/contract";

/**
 * The push route handlers (docs/PWA.md "Web Push").
 *
 * The flag is the contract worth pinning: with `ENABLE_PUSH` false NO push
 * route answers 200, which is what lets the settings screen be absent rather
 * than hidden and what stops an unauthenticated probe from learning whether a
 * deployment runs notifications at all.
 *
 * The env module is mocked with a MUTABLE object so both sides of the flag can
 * be exercised in one file: the routes read `env.ENABLE_PUSH` per request, and
 * the module they read it from is the same object these tests mutate.
 */

const stubs = vi.hoisted(() => ({
  env: {
    ENABLE_PUSH: true,
    TRUSTED_PROXY_HOPS: 0,
    VAPID_PUBLIC_KEY: "a-public-key",
  },
  user: { ok: true as boolean, id: "user-id" },
  upsert: vi.fn(),
  remove: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
  triggers: vi.fn(),
}));

vi.mock("@/server/env", () => ({ env: stubs.env }));
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () =>
    Promise.resolve(
      stubs.user.ok
        ? { ok: true, user: { id: stubs.user.id } }
        : {
            ok: false,
            response: new Response(null, { status: 401 }),
          },
    ),
}));
vi.mock("@/server/push/subscriptions", () => ({
  upsertPushSubscription: stubs.upsert,
  deletePushSubscription: stubs.remove,
  readNotificationPreferences: stubs.read,
  saveNotificationPreferences: stubs.save,
}));
vi.mock("@/server/push/today-triggers", () => ({
  notifyTodayTriggers: stubs.triggers,
}));

const { GET: getVapidKey } = await import("@/app/api/push/vapid-key/route");
const { POST: postSubscription, DELETE: deleteSubscription } =
  await import("@/app/api/push/subscriptions/route");
const { GET: getPreferences, PUT: putPreferences } =
  await import("@/app/api/settings/notifications/route");
const { POST: postTodayCheck } = await import("@/app/api/push/today/route");

const SUBSCRIPTION = {
  endpoint: "https://fcm.googleapis.com/fcm/send/abc:APA91b-def",
  keys: { p256dh: "a-public-key", auth: "an-auth-secret" },
  expirationTime: null,
};

function request(path: string, method: string, body?: unknown): Request {
  return new Request(`https://cyclefit.test${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  stubs.env.ENABLE_PUSH = true;
  stubs.user.ok = true;
  stubs.upsert.mockResolvedValue("subscription-id");
  stubs.remove.mockResolvedValue(undefined);
  stubs.read.mockResolvedValue(DEFAULT_NOTIFICATION_PREFERENCES);
  stubs.save.mockImplementation((_userId: string, input: unknown) =>
    Promise.resolve(input),
  );
  stubs.triggers.mockResolvedValue(undefined);
});

afterEach(() => {
  stubs.env.ENABLE_PUSH = true;
});

describe("with ENABLE_PUSH off", () => {
  beforeEach(() => {
    stubs.env.ENABLE_PUSH = false;
  });

  it("answers 404 on every push route and touches no repository", async () => {
    const responses = await Promise.all([
      getVapidKey(new Request("http://localhost/api/push/vapid-key")),
      postSubscription(request("/api/push/subscriptions", "POST", SUBSCRIPTION)),
      deleteSubscription(
        request("/api/push/subscriptions", "DELETE", {
          endpoint: SUBSCRIPTION.endpoint,
        }),
      ),
      getPreferences(),
      putPreferences(
        request("/api/settings/notifications", "PUT", DEFAULT_NOTIFICATION_PREFERENCES),
      ),
      postTodayCheck(request("/api/push/today", "POST")),
    ]);

    for (const response of responses) expect(response.status).toBe(404);

    expect(stubs.upsert).not.toHaveBeenCalled();
    expect(stubs.remove).not.toHaveBeenCalled();
    expect(stubs.read).not.toHaveBeenCalled();
    expect(stubs.save).not.toHaveBeenCalled();
    expect(stubs.triggers).not.toHaveBeenCalled();
  });

  it("refuses before it asks who is calling", async () => {
    // The flag check comes first on purpose: a signed-out probe must not learn
    // the difference between "no push here" and "no session".
    stubs.user.ok = false;
    expect(
      (await getVapidKey(new Request("http://localhost/api/push/vapid-key"))).status,
    ).toBe(404);
  });
});

describe("GET /api/push/vapid-key", () => {
  it("serves the configured public key", async () => {
    const response = await getVapidKey(
      new Request("http://localhost/api/push/vapid-key"),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ publicKey: "a-public-key" });
  });

  it("needs a session", async () => {
    stubs.user.ok = false;
    expect(
      (await getVapidKey(new Request("http://localhost/api/push/vapid-key"))).status,
    ).toBe(401);
  });
});

describe("POST /api/push/subscriptions", () => {
  it("stores the endpoint the browser produced", async () => {
    const response = await postSubscription(
      request("/api/push/subscriptions", "POST", SUBSCRIPTION),
    );

    expect(response.status).toBe(200);
    expect(stubs.upsert).toHaveBeenCalledWith("user-id", SUBSCRIPTION, {
      userAgent: null,
    });
  });

  it("refuses a body that is not a subscription", async () => {
    const response = await postSubscription(
      request("/api/push/subscriptions", "POST", { endpoint: "not-a-url" }),
    );

    expect(response.status).toBe(400);
    expect(stubs.upsert).not.toHaveBeenCalled();
  });

  it("refuses an endpoint that is not a browser push service", async () => {
    // Stored, this would be a URL the server POSTs to on the user's behalf.
    const response = await postSubscription(
      request("/api/push/subscriptions", "POST", {
        ...SUBSCRIPTION,
        endpoint: "https://169.254.169.254/latest/meta-data",
      }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: {
        code: "bad_request",
        message: "Request body failed validation.",
        details: [{ path: "endpoint", message: PUSH_ENDPOINT_REFUSAL }],
      },
    });
    expect(stubs.upsert).not.toHaveBeenCalled();
  });

  it("needs a session", async () => {
    stubs.user.ok = false;
    const response = await postSubscription(
      request("/api/push/subscriptions", "POST", SUBSCRIPTION),
    );

    expect(response.status).toBe(401);
    expect(stubs.upsert).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/push/subscriptions", () => {
  it("forgets one endpoint of the calling user", async () => {
    const response = await deleteSubscription(
      request("/api/push/subscriptions", "DELETE", {
        endpoint: SUBSCRIPTION.endpoint,
      }),
    );

    expect(response.status).toBe(200);
    expect(stubs.remove).toHaveBeenCalledWith("user-id", SUBSCRIPTION.endpoint);
  });

  it("forgets an endpoint that names no push service", async () => {
    // A row stored before the allowlist must still be removable by its owner.
    const endpoint = "https://push.example.com/subscription/abc";
    const response = await deleteSubscription(
      request("/api/push/subscriptions", "DELETE", { endpoint }),
    );

    expect(response.status).toBe(200);
    expect(stubs.remove).toHaveBeenCalledWith("user-id", endpoint);
  });

  it("refuses a removal with no endpoint to remove", async () => {
    const response = await deleteSubscription(
      request("/api/push/subscriptions", "DELETE", {}),
    );

    expect(response.status).toBe(400);
    expect(stubs.remove).not.toHaveBeenCalled();
  });
});

describe("/api/settings/notifications", () => {
  it("reads every topic off for a user who never chose", async () => {
    const response = await getPreferences();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      preferences: DEFAULT_NOTIFICATION_PREFERENCES,
    });
  });

  it("replaces every topic in one write", async () => {
    const input = {
      topics: { ...DEFAULT_NOTIFICATION_PREFERENCES.topics, workout_reminder: true },
      reminderLocalTime: "18:30",
    };

    const response = await putPreferences(
      request("/api/settings/notifications", "PUT", input),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ preferences: input });
    expect(stubs.save).toHaveBeenCalledWith("user-id", input);
  });

  it("refuses a partial patch and a bad reminder time", async () => {
    const partial = await putPreferences(
      request("/api/settings/notifications", "PUT", { reminderLocalTime: "18:30" }),
    );
    expect(partial.status).toBe(400);

    const badTime = await putPreferences(
      request("/api/settings/notifications", "PUT", {
        topics: DEFAULT_NOTIFICATION_PREFERENCES.topics,
        reminderLocalTime: "evening",
      }),
    );
    expect(badTime.status).toBe(400);

    expect(stubs.save).not.toHaveBeenCalled();
  });
});

describe("POST /api/push/today", () => {
  it("evaluates the triggers for the calling user and says nothing about them", async () => {
    const response = await postTodayCheck(request("/api/push/today", "POST"));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ checked: true });
    expect(stubs.triggers).toHaveBeenCalledWith("user-id");
  });

  it("needs a session", async () => {
    stubs.user.ok = false;
    const response = await postTodayCheck(request("/api/push/today", "POST"));

    expect(response.status).toBe(401);
    expect(stubs.triggers).not.toHaveBeenCalled();
  });
});
