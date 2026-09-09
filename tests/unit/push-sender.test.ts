import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  type NotificationPreferences,
  type PushMessage,
  type TopicSwitches,
} from "@/lib/push/contract";
import { createPushSender, type PushTransport } from "@/server/push/send";
import * as repository from "@/server/push/subscriptions";

/**
 * The sending decision (docs/PWA.md "Web Push").
 *
 * The transport is a double and the repository is mocked, so what is under
 * test is exactly the part that must never be wrong: consent is checked before
 * anything is sent, the same event is never sent twice, an endpoint the push
 * service says is gone is forgotten, and a failure is recorded rather than
 * swallowed.
 *
 * No network is reachable from this project and none is wanted — a test that
 * needed a push service would be a test of somebody else's uptime.
 */

vi.mock("@/server/env", () => ({ env: { ENABLE_PUSH: false } }));
vi.mock("@/server/push/subscriptions", () => ({
  readNotificationPreferences: vi.fn(),
  listPushSubscriptions: vi.fn(),
  claimDelivery: vi.fn(),
  markDelivery: vi.fn(),
  touchSubscription: vi.fn(),
  deleteSubscriptionByEndpoint: vi.fn(),
}));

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

const SUBSCRIPTION = {
  id: "s1",
  endpoint: "https://push.example.com/one",
  keys: { p256dh: "key", auth: "auth" },
};

/** A `web-push`-shaped double whose `sendNotification` a test decides. */
function transport(
  send: PushTransport["sendNotification"] = () => Promise.resolve({}),
): { double: PushTransport; setVapidDetails: ReturnType<typeof vi.fn> } {
  const setVapidDetails = vi.fn();
  return {
    double: { setVapidDetails, sendNotification: vi.fn(send) },
    setVapidDetails,
  };
}

/** What `web-push` throws: an ordinary error carrying the HTTP status. */
function pushError(statusCode: number): Error {
  return Object.assign(new Error(`Received unexpected response code ${statusCode}`), {
    statusCode,
  });
}

const mocked = {
  preferences: vi.mocked(repository.readNotificationPreferences),
  subscriptions: vi.mocked(repository.listPushSubscriptions),
  claim: vi.mocked(repository.claimDelivery),
  mark: vi.mocked(repository.markDelivery),
  touch: vi.mocked(repository.touchSubscription),
  remove: vi.mocked(repository.deleteSubscriptionByEndpoint),
};

/** Consent with `cycle_ending` on, since that is the topic these cases send. */
function preferences(overrides: Partial<TopicSwitches> = {}): NotificationPreferences {
  return {
    topics: {
      ...DEFAULT_NOTIFICATION_PREFERENCES.topics,
      cycle_ending: true,
      ...overrides,
    },
    reminderLocalTime: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocked.preferences.mockResolvedValue(preferences());
  mocked.subscriptions.mockResolvedValue([SUBSCRIPTION]);
  mocked.claim.mockResolvedValue("d1");
  mocked.mark.mockResolvedValue(undefined);
  mocked.touch.mockResolvedValue(undefined);
  mocked.remove.mockResolvedValue(undefined);
});

describe("createPushSender", () => {
  it("signs with the configured VAPID identity once, at construction", () => {
    const { double, setVapidDetails } = transport();
    createPushSender({ webpush: double, env: PUSH_ENV });

    expect(setVapidDetails).toHaveBeenCalledWith(
      "mailto:test@example.com",
      "a-public-key",
      "a-private-key",
    );
  });

  it("sends the payload the contract describes, with the topic in it", async () => {
    const { double } = transport();
    const sender = createPushSender({ webpush: double, env: PUSH_ENV });

    const result = await sender.sendToUser("u1", "cycle_ending", MESSAGE, "cycle:c1");

    expect(result).toEqual({ status: "attempted", sent: 1, failed: 0, removed: 0 });

    const [subscription, payload] =
      vi.mocked(double.sendNotification).mock.calls[0] ?? [];
    expect(subscription).toEqual(SUBSCRIPTION);
    expect(JSON.parse(payload ?? "")).toEqual({ topic: "cycle_ending", ...MESSAGE });

    // A successful delivery leaves the claimed row as it was: `sent` is what
    // it was inserted as, so the happy path costs one write, not two.
    expect(mocked.mark).not.toHaveBeenCalled();
    expect(mocked.touch).toHaveBeenCalledWith("s1", expect.any(Date));
  });

  it("sends nothing for a topic that is off", async () => {
    mocked.preferences.mockResolvedValue(preferences({ cycle_ending: false }));
    const { double } = transport();
    const sender = createPushSender({ webpush: double, env: PUSH_ENV });

    const result = await sender.sendToUser("u1", "cycle_ending", MESSAGE, "cycle:c1");

    expect(result).toEqual({ status: "topic_off" });
    expect(double.sendNotification).not.toHaveBeenCalled();
    // Consent is checked before the dedupe key is spent, so turning the topic
    // on later still sees the next event.
    expect(mocked.claim).not.toHaveBeenCalled();
  });

  it("sends nothing when the event has already been notified", async () => {
    mocked.claim.mockResolvedValue(null);
    const { double } = transport();
    const sender = createPushSender({ webpush: double, env: PUSH_ENV });

    const result = await sender.sendToUser("u1", "cycle_ending", MESSAGE, "cycle:c1");

    expect(result).toEqual({ status: "duplicate" });
    expect(double.sendNotification).not.toHaveBeenCalled();
  });

  it("does not spend the dedupe key when there is nowhere to send", async () => {
    mocked.subscriptions.mockResolvedValue([]);
    const { double } = transport();
    const sender = createPushSender({ webpush: double, env: PUSH_ENV });

    const result = await sender.sendToUser("u1", "cycle_ending", MESSAGE, "cycle:c1");

    expect(result).toEqual({ status: "no_subscriptions" });
    expect(mocked.claim).not.toHaveBeenCalled();
  });

  it("forgets a subscription the push service says is gone", async () => {
    const gone = {
      ...SUBSCRIPTION,
      id: "s2",
      endpoint: "https://push.example.com/two",
    };
    mocked.subscriptions.mockResolvedValue([SUBSCRIPTION, gone]);

    const { double } = transport((subscription) =>
      subscription.endpoint === gone.endpoint
        ? Promise.reject(pushError(410))
        : Promise.resolve({}),
    );
    const sender = createPushSender({ webpush: double, env: PUSH_ENV });

    const result = await sender.sendToUser("u1", "cycle_ending", MESSAGE, "cycle:c1");

    expect(result).toEqual({ status: "attempted", sent: 1, failed: 1, removed: 1 });
    expect(mocked.remove).toHaveBeenCalledExactlyOnceWith(gone.endpoint);
    // One endpoint still took it, so the delivery stands as sent.
    expect(mocked.mark).not.toHaveBeenCalled();
  });

  it("treats a 404 the same as a 410", async () => {
    const { double } = transport(() => Promise.reject(pushError(404)));
    const sender = createPushSender({ webpush: double, env: PUSH_ENV });

    const result = await sender.sendToUser("u1", "cycle_ending", MESSAGE, "cycle:c1");

    expect(result).toEqual({ status: "attempted", sent: 0, failed: 1, removed: 1 });
    expect(mocked.remove).toHaveBeenCalledExactlyOnceWith(SUBSCRIPTION.endpoint);
    // Every endpoint gone is a different fact from every endpoint failing.
    expect(mocked.mark).toHaveBeenCalledWith("d1", "expired", expect.any(String));
  });

  it("records a failure and keeps a subscription that merely failed", async () => {
    const { double } = transport(() => Promise.reject(pushError(500)));
    const sender = createPushSender({ webpush: double, env: PUSH_ENV });

    const result = await sender.sendToUser("u1", "cycle_ending", MESSAGE, "cycle:c1");

    expect(result).toEqual({ status: "attempted", sent: 0, failed: 1, removed: 0 });
    expect(mocked.remove).not.toHaveBeenCalled();
    expect(mocked.mark).toHaveBeenCalledWith(
      "d1",
      "failed",
      "Received unexpected response code 500",
    );
  });

  it("refuses to send a payload the contract would not accept", async () => {
    const { double } = transport();
    const sender = createPushSender({ webpush: double, env: PUSH_ENV });

    await expect(
      sender.sendToUser(
        "u1",
        "cycle_ending",
        { ...MESSAGE, url: "https://elsewhere.example.com" },
        "cycle:c1",
      ),
    ).rejects.toThrow();

    expect(double.sendNotification).not.toHaveBeenCalled();
  });
});
