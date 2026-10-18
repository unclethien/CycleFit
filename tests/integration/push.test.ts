import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  type NotificationPreferences,
  type PushMessage,
  type PushSubscriptionInput,
} from "@/lib/push/contract";
import { db, pool } from "@/server/db/client";
import { pushDeliveries, pushSubscriptions, users } from "@/server/db/schema";
import { createPushSender, type PushHttp } from "@/server/push/send";
import {
  claimDelivery,
  deletePushSubscription,
  deleteSubscriptionByEndpoint,
  listPushSubscriptions,
  markDelivery,
  PushEndpointOwnedError,
  readNotificationPreferences,
  saveNotificationPreferences,
  upsertPushSubscription,
} from "@/server/push/subscriptions";

/**
 * Notifications against real Postgres (DATA_MODEL.md "Domain: notifications").
 *
 * Three things are only true because of the database and are therefore only
 * provable here: a re-subscribe of the same browser updates the row it already
 * has instead of piling up dead ones, a `time` column round-trips as the
 * `HH:MM` the screen offered, and "notify once" is the unique key on
 * `dedupe_key` rather than a check that could race with itself.
 *
 * The last cases run the real sender over the real tables with only the
 * request builder and the pinned transport doubled — the deduplication, the
 * dead-endpoint sweep and the removal of a stored endpoint that names no push
 * service are exactly the parts a mocked repository would let pass.
 */

const PUSH_ENV = {
  vapidSubject: "mailto:test@example.com",
  vapidPublicKey: "a-public-key",
  vapidPrivateKey: "a-private-key",
};

const MESSAGE: PushMessage = {
  title: "Your cycle is nearly over",
  body: "Two days left in this cycle.",
  url: "/plan",
  tag: "cycle-ending:c1",
};

let userId = "";
let otherUserId = "";

function subscription(overrides: Partial<PushSubscriptionInput> = {}) {
  return {
    endpoint: "https://fcm.googleapis.com/fcm/send/abc",
    keys: { p256dh: "a-public-key", auth: "an-auth-secret" },
    ...overrides,
  } satisfies PushSubscriptionInput;
}

function preferences(
  overrides: Partial<NotificationPreferences> = {},
): NotificationPreferences {
  return { ...DEFAULT_NOTIFICATION_PREFERENCES, ...overrides };
}

/**
 * The request builder and the pinned transport, both doubled: the builder
 * seals nothing and the transport answers each endpoint with the status the
 * case gives it, so no socket is opened.
 */
function transport(status: (endpoint: string) => number = () => 201) {
  const http = vi.fn<PushHttp>((url) =>
    Promise.resolve({
      ok: true as const,
      status: status(url.toString()),
      headers: new Headers(),
      remoteAddress: "203.0.113.10",
      readBody: () => Promise.resolve({ ok: true as const, bytes: new Uint8Array() }),
      discard: () => undefined,
    }),
  );
  return {
    webpush: {
      setVapidDetails: vi.fn(),
      generateRequestDetails: vi.fn(() => ({ headers: {}, body: new Uint8Array([1]) })),
    },
    http,
  };
}

async function storedRows() {
  return db
    .select({
      id: pushSubscriptions.id,
      userId: pushSubscriptions.userId,
      endpoint: pushSubscriptions.endpoint,
      keys: pushSubscriptions.keys,
      userAgent: pushSubscriptions.userAgent,
      expirationTime: pushSubscriptions.expirationTime,
      lastUsedAt: pushSubscriptions.lastUsedAt,
    })
    .from(pushSubscriptions)
    .orderBy(pushSubscriptions.endpoint);
}

beforeEach(async () => {
  await db.delete(users);

  userId = uuidv7();
  otherUserId = uuidv7();
  await db.insert(users).values([
    { id: userId, username: "push-1", displayName: "Lifter", isAdmin: false },
    { id: otherUserId, username: "push-2", displayName: "Other", isAdmin: false },
  ]);
});

afterAll(async () => {
  await pool.end();
});

describe("subscriptions", () => {
  it("updates the row a browser already has instead of adding another", async () => {
    const first = await upsertPushSubscription(userId, subscription(), {
      userAgent: "Safari/18",
    });

    const second = await upsertPushSubscription(
      userId,
      subscription({
        keys: { p256dh: "rotated-key", auth: "rotated-auth" },
        expirationTime: 1_800_000_000_000,
      }),
      { userAgent: "Safari/19" },
    );

    expect(second).toBe(first);

    const rows = await storedRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.keys).toEqual({ p256dh: "rotated-key", auth: "rotated-auth" });
    expect(rows[0]?.userAgent).toBe("Safari/19");
    expect(rows[0]?.expirationTime).toEqual(new Date(1_800_000_000_000));
  });

  it("moves an endpoint to whoever is signed in on that browser now", async () => {
    await upsertPushSubscription(userId, subscription());
    await upsertPushSubscription(otherUserId, subscription());

    const rows = await storedRows();
    expect(rows).toHaveLength(1);
    // Leaving the row with the previous user would deliver their notifications
    // to this browser, which is the one outcome that must not happen.
    expect(rows[0]?.userId).toBe(otherUserId);
    expect(await listPushSubscriptions(userId)).toEqual([]);
  });

  it("refuses an endpoint another account holds when the keys do not match", async () => {
    await upsertPushSubscription(userId, subscription());

    // Knowing an endpoint is not owning it: the keys came with the browser that
    // subscribed, and a different set means someone else is offering the URL.
    await expect(
      upsertPushSubscription(
        otherUserId,
        subscription({
          keys: { p256dh: "another-public-key", auth: "another-secret" },
        }),
      ),
    ).rejects.toBeInstanceOf(PushEndpointOwnedError);

    const rows = await storedRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.userId).toBe(userId);
    expect(await listPushSubscriptions(otherUserId)).toEqual([]);
  });

  it("keeps each user's endpoints separate and reads back its keys", async () => {
    await upsertPushSubscription(userId, subscription());
    await upsertPushSubscription(
      userId,
      subscription({ endpoint: "https://fcm.googleapis.com/fcm/send/def" }),
    );
    await upsertPushSubscription(
      otherUserId,
      subscription({ endpoint: "https://fcm.googleapis.com/fcm/send/ghi" }),
    );

    const mine = await listPushSubscriptions(userId);
    expect(mine).toHaveLength(2);
    expect(mine.map((row) => row.endpoint).sort()).toEqual([
      "https://fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com/fcm/send/def",
    ]);
    expect(mine[0]?.keys).toEqual({ p256dh: "a-public-key", auth: "an-auth-secret" });
  });

  it("refuses to remove another user's endpoint but sweeps a dead one whoever owns it", async () => {
    await upsertPushSubscription(otherUserId, subscription());

    await deletePushSubscription(userId, subscription().endpoint);
    expect(await storedRows()).toHaveLength(1);

    // A 404/410 is a statement about the endpoint itself, so the sweep is not
    // scoped to the user the send was for.
    await deleteSubscriptionByEndpoint(subscription().endpoint);
    expect(await storedRows()).toHaveLength(0);
  });

  it("skips a row whose keys cannot be read rather than failing the others", async () => {
    await upsertPushSubscription(userId, subscription());
    await db.insert(pushSubscriptions).values({
      userId,
      endpoint: "https://fcm.googleapis.com/fcm/send/broken",
      keys: { p256dh: 42 },
    });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const usable = await listPushSubscriptions(userId);
    warn.mockRestore();

    expect(usable).toHaveLength(1);
    expect(usable[0]?.endpoint).toBe(subscription().endpoint);
  });
});

describe("preferences", () => {
  it("reads every topic off for a user who never opened the screen", async () => {
    expect(await readNotificationPreferences(userId)).toEqual(
      DEFAULT_NOTIFICATION_PREFERENCES,
    );
  });

  it("round-trips a reminder time as the wall clock the screen offered", async () => {
    const saved = await saveNotificationPreferences(
      userId,
      preferences({
        topics: {
          ...DEFAULT_NOTIFICATION_PREFERENCES.topics,
          workout_reminder: true,
          cycle_ending: true,
        },
        reminderLocalTime: "18:30",
      }),
    );

    // A `time` column comes back as `HH:MM:SS`; the seconds were never offered.
    expect(saved.reminderLocalTime).toBe("18:30");
    expect(saved.topics).toEqual({
      ...DEFAULT_NOTIFICATION_PREFERENCES.topics,
      workout_reminder: true,
      cycle_ending: true,
    });
    expect(await readNotificationPreferences(userId)).toEqual(saved);
  });

  it("replaces every topic on the second save rather than merging", async () => {
    await saveNotificationPreferences(
      userId,
      preferences({
        topics: { ...DEFAULT_NOTIFICATION_PREFERENCES.topics, rest_complete: true },
        reminderLocalTime: "07:00",
      }),
    );

    const replaced = await saveNotificationPreferences(
      userId,
      preferences({
        topics: { ...DEFAULT_NOTIFICATION_PREFERENCES.topics, ai_plan_ready: true },
      }),
    );

    expect(replaced).toEqual(
      preferences({
        topics: { ...DEFAULT_NOTIFICATION_PREFERENCES.topics, ai_plan_ready: true },
      }),
    );
  });

  it("keeps one user's answer out of another's", async () => {
    await saveNotificationPreferences(
      userId,
      preferences({
        topics: { ...DEFAULT_NOTIFICATION_PREFERENCES.topics, rest_complete: true },
      }),
    );

    expect(await readNotificationPreferences(otherUserId)).toEqual(
      DEFAULT_NOTIFICATION_PREFERENCES,
    );
  });
});

describe("delivery claims", () => {
  it("hands the claim to the first caller and refuses the second", async () => {
    const first = await claimDelivery({
      userId,
      topic: "cycle_ending",
      dedupeKey: "cycle-ending:c1",
    });
    const second = await claimDelivery({
      userId,
      topic: "cycle_ending",
      dedupeKey: "cycle-ending:c1",
    });

    expect(first).not.toBeNull();
    expect(second).toBeNull();
    expect(await db.select().from(pushDeliveries)).toHaveLength(1);
  });

  it("refuses the same event for a second user, because the key names the event", async () => {
    await claimDelivery({
      userId,
      topic: "cycle_ending",
      dedupeKey: "cycle-ending:c1",
    });

    // Every key a trigger builds carries the user or an id owned by one, so
    // the global uniqueness is the guarantee and not a collision.
    expect(
      await claimDelivery({
        userId: otherUserId,
        topic: "cycle_ending",
        dedupeKey: "cycle-ending:c1",
      }),
    ).toBeNull();
  });

  it("records a failure against the claim it was made for", async () => {
    const id = await claimDelivery({
      userId,
      topic: "cycle_ending",
      dedupeKey: "cycle-ending:c1",
    });
    if (id === null) throw new Error("The first claim must succeed.");

    await markDelivery(id, "failed", "Received unexpected response code 500");

    const [row] = await db
      .select({ status: pushDeliveries.status, error: pushDeliveries.error })
      .from(pushDeliveries)
      .where(eq(pushDeliveries.id, id));
    expect(row).toEqual({
      status: "failed",
      error: "Received unexpected response code 500",
    });
  });
});

describe("the sender over the real tables", () => {
  beforeEach(async () => {
    await saveNotificationPreferences(
      userId,
      preferences({
        topics: { ...DEFAULT_NOTIFICATION_PREFERENCES.topics, cycle_ending: true },
      }),
    );
  });

  it("sends an event once, however many times it is noticed", async () => {
    const double = transport();
    const sender = createPushSender({ ...double, env: PUSH_ENV });
    await upsertPushSubscription(userId, subscription());

    const first = await sender.sendToUser(userId, "cycle_ending", MESSAGE, "cycle:c1");
    const second = await sender.sendToUser(userId, "cycle_ending", MESSAGE, "cycle:c1");

    expect(first).toEqual({ status: "attempted", sent: 1, failed: 0, removed: 0 });
    expect(second).toEqual({ status: "duplicate" });
    expect(double.http).toHaveBeenCalledTimes(1);

    const [delivery] = await db
      .select({ status: pushDeliveries.status, topic: pushDeliveries.topic })
      .from(pushDeliveries);
    expect(delivery).toEqual({ status: "sent", topic: "cycle_ending" });
  });

  it("sends nothing for a topic the user left off, and does not spend the key", async () => {
    await saveNotificationPreferences(userId, DEFAULT_NOTIFICATION_PREFERENCES);
    await upsertPushSubscription(userId, subscription());

    const double = transport();
    const sender = createPushSender({ ...double, env: PUSH_ENV });

    expect(
      await sender.sendToUser(userId, "cycle_ending", MESSAGE, "cycle:c1"),
    ).toEqual({ status: "topic_off" });
    expect(double.http).not.toHaveBeenCalled();
    expect(await db.select().from(pushDeliveries)).toHaveLength(0);
  });

  it("forgets an endpoint the push service says is gone", async () => {
    const gone = "https://fcm.googleapis.com/fcm/send/gone";
    await upsertPushSubscription(userId, subscription());
    await upsertPushSubscription(userId, subscription({ endpoint: gone }));

    const double = transport((endpoint) => (endpoint === gone ? 410 : 201));
    const sender = createPushSender({ ...double, env: PUSH_ENV });

    const result = await sender.sendToUser(userId, "cycle_ending", MESSAGE, "cycle:c1");

    expect(result).toEqual({ status: "attempted", sent: 1, failed: 1, removed: 1 });
    const rows = await storedRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.endpoint).toBe(subscription().endpoint);
    // The live endpoint took it, so the delivery stands as sent…
    const [delivery] = await db
      .select({ status: pushDeliveries.status })
      .from(pushDeliveries);
    expect(delivery?.status).toBe("sent");
    // …and its subscription is stamped, which is what a sweep of dead rows
    // would read.
    expect(rows[0]?.lastUsedAt).not.toBeNull();
  });

  it("removes a stored endpoint that names no push service instead of sending to it", async () => {
    // Written straight to the table, as a row stored before the route checked
    // the host would have been.
    const rogue = "http://127.0.0.1:9/internal";
    await upsertPushSubscription(userId, subscription());
    await upsertPushSubscription(userId, subscription({ endpoint: rogue }));

    const double = transport();
    const sender = createPushSender({ ...double, env: PUSH_ENV });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const result = await sender.sendToUser(userId, "cycle_ending", MESSAGE, "cycle:c1");
    warn.mockRestore();

    expect(result).toEqual({ status: "attempted", sent: 1, failed: 0, removed: 0 });
    expect(double.http).toHaveBeenCalledOnce();
    expect(double.http.mock.calls[0]?.[0]).toBe(subscription().endpoint);
    expect((await storedRows()).map((row) => row.endpoint)).toEqual([
      subscription().endpoint,
    ]);
  });

  it("records every endpoint gone as expired rather than as a failure", async () => {
    await upsertPushSubscription(userId, subscription());

    const double = transport(() => 404);
    const sender = createPushSender({ ...double, env: PUSH_ENV });

    const result = await sender.sendToUser(userId, "cycle_ending", MESSAGE, "cycle:c1");

    expect(result).toEqual({ status: "attempted", sent: 0, failed: 1, removed: 1 });
    expect(await storedRows()).toHaveLength(0);

    const [delivery] = await db
      .select({ status: pushDeliveries.status, error: pushDeliveries.error })
      .from(pushDeliveries);
    expect(delivery?.status).toBe("expired");
    expect(delivery?.error).toContain("404");
  });

  it("says there is nowhere to send when the user has no browser subscribed", async () => {
    const double = transport();
    const sender = createPushSender({ ...double, env: PUSH_ENV });

    expect(
      await sender.sendToUser(userId, "cycle_ending", MESSAGE, "cycle:c1"),
    ).toEqual({ status: "no_subscriptions" });
    // The key is unspent, so enabling push later still sees the next event.
    expect(await db.select().from(pushDeliveries)).toHaveLength(0);
  });
});
