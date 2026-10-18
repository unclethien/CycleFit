import { describe, expect, it } from "vitest";

import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  PUSH_TOPICS,
  PUSH_ENDPOINT_REFUSAL,
  PUSH_TOPIC_COPY,
  notificationPreferencesSchema,
  pushServiceEndpoint,
  pushPayloadSchema,
  pushSubscriptionSchema,
  cancelRestNotificationMessageSchema,
  restNotificationMessageSchema,
} from "@/lib/push/contract";

/**
 * The push contract (docs/PWA.md "Web Push").
 *
 * What is worth asserting here is the closed-ness of the topic set and the
 * boundaries the schemas exist to defend: an endpoint that is not a URL or not
 * a real push service, a reminder time that is not a wall clock, and a
 * notification URL that would send a tap to another origin.
 */

describe("push topics", () => {
  it("keeps consent, defaults and copy in step with the topic list", () => {
    expect(PUSH_TOPICS).toEqual([
      "rest_complete",
      "workout_reminder",
      "cycle_ending",
      "ai_plan_ready",
      "inspiration_analyzed",
    ]);

    for (const topic of PUSH_TOPICS) {
      expect(PUSH_TOPIC_COPY[topic].title.length).toBeGreaterThan(0);
      expect(PUSH_TOPIC_COPY[topic].body.length).toBeGreaterThan(0);
      // Nothing is on until somebody says so: a row created by any other
      // write must never amount to consent.
      expect(DEFAULT_NOTIFICATION_PREFERENCES.topics[topic]).toBe(false);
    }

    expect(DEFAULT_NOTIFICATION_PREFERENCES.reminderLocalTime).toBeNull();
  });

  it("refuses a preferences body missing a topic", () => {
    const { rest_complete: _dropped, ...rest } =
      DEFAULT_NOTIFICATION_PREFERENCES.topics;

    expect(
      notificationPreferencesSchema.safeParse({ topics: rest, reminderLocalTime: null })
        .success,
    ).toBe(false);
  });
});

describe("reminder time", () => {
  it("accepts a 24-hour wall clock and null", () => {
    for (const value of ["00:00", "06:30", "18:05", "23:59", null]) {
      expect(
        notificationPreferencesSchema.safeParse({
          topics: DEFAULT_NOTIFICATION_PREFERENCES.topics,
          reminderLocalTime: value,
        }).success,
      ).toBe(true);
    }
  });

  it("refuses anything that is not one", () => {
    for (const value of ["24:00", "6:30", "18:60", "18:30:00", "evening", ""]) {
      expect(
        notificationPreferencesSchema.safeParse({
          topics: DEFAULT_NOTIFICATION_PREFERENCES.topics,
          reminderLocalTime: value,
        }).success,
      ).toBe(false);
    }
  });
});

describe("subscription input", () => {
  const valid = {
    endpoint: "https://fcm.googleapis.com/fcm/send/abc:APA91b-def",
    keys: { p256dh: "a-public-key", auth: "an-auth-secret" },
  };

  it("accepts what a browser produces, with or without an expiry", () => {
    expect(pushSubscriptionSchema.safeParse(valid).success).toBe(true);
    expect(
      pushSubscriptionSchema.safeParse({ ...valid, expirationTime: null }).success,
    ).toBe(true);
    expect(
      pushSubscriptionSchema.safeParse({ ...valid, expirationTime: 1_800_000_000_000 })
        .success,
    ).toBe(true);
  });

  it("refuses an endpoint that is not a URL and keys that are missing", () => {
    expect(
      pushSubscriptionSchema.safeParse({ ...valid, endpoint: "not-a-url" }).success,
    ).toBe(false);
    expect(
      pushSubscriptionSchema.safeParse({ ...valid, keys: { p256dh: "only" } }).success,
    ).toBe(false);
  });

  it("refuses an endpoint on a host that is not a push service, and says why", () => {
    const result = pushSubscriptionSchema.safeParse({
      ...valid,
      endpoint: "https://push.example.com/subscription/abc",
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({ path: ["endpoint"], message: PUSH_ENDPOINT_REFUSAL }),
    ]);
  });
});

describe("push service endpoints", () => {
  it("accepts the endpoints each browser's push service hands out", () => {
    for (const endpoint of [
      // Chrome, Edge and Android.
      "https://fcm.googleapis.com/fcm/send/abc:APA91b-def",
      "https://fcm.googleapis.com/wp/abc:APA91b-def",
      // Safari, on macOS and iOS.
      "https://web.push.apple.com/QGuQyavXutnMH6jrCm8jGl",
      // Firefox.
      "https://updates.push.services.mozilla.com/wpush/v2/gAAAAABk",
      // Legacy Edge, through WNS.
      "https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB%2bab/cd==",
    ]) {
      expect(pushServiceEndpoint(endpoint)?.href, endpoint).toBe(endpoint);
    }
  });

  it("matches the host after the URL parser has normalised it", () => {
    // Case, an explicit default port and a full-width spelling all parse to
    // the push service's own host, so they are the same endpoint.
    expect(pushServiceEndpoint("https://FCM.GoogleAPIs.com/fcm/send/a")?.hostname).toBe(
      "fcm.googleapis.com",
    );
    expect(pushServiceEndpoint("https://fcm.googleapis.com:443/fcm/send/a")?.href).toBe(
      "https://fcm.googleapis.com/fcm/send/a",
    );
    expect(
      pushServiceEndpoint("https://ｆｃｍ.googleapis.com/fcm/send/a")?.hostname,
    ).toBe("fcm.googleapis.com");
    // An encoded dot is decoded by the URL parser; what is sent to is the
    // normalised URL, never the text a legacy parser would read as `fcm`.
    expect(pushServiceEndpoint("https://fcm%2egoogleapis.com/fcm/send/a")?.href).toBe(
      "https://fcm.googleapis.com/fcm/send/a",
    );
  });

  it("refuses every host that only looks like a push service", () => {
    for (const endpoint of [
      "https://fcm.googleapis.com.evil.com/fcm/send/a",
      "https://evil-fcm.googleapis.com.attacker.com/fcm/send/a",
      "https://evilfcm.googleapis.com/fcm/send/a",
      "https://googleapis.com/fcm/send/a",
      "https://push.apple.com/a",
      "https://evilpush.apple.com/a",
      "https://web.push.apple.com.evil.com/a",
      "https://notify.windows.com/w/?token=a",
      "https://evilnotify.windows.com/w/?token=a",
      "https://push.services.mozilla.com/wpush/v2/a",
      "https://a.updates.push.services.mozilla.com/wpush/v2/a",
      "https://push.example.com/subscription/abc",
      "https://127.0.0.1/fcm/send/a",
      "https://[::1]/fcm/send/a",
      "https://localhost/fcm/send/a",
    ]) {
      expect(pushServiceEndpoint(endpoint), endpoint).toBeNull();
    }
  });

  it("refuses a push service host spelled with a trailing dot or an empty label", () => {
    for (const endpoint of [
      "https://fcm.googleapis.com./fcm/send/a",
      "https://fcm.googleapis.com../fcm/send/a",
      "https://web.push.apple.com./a",
      "https://a..notify.windows.com/w/?token=a",
    ]) {
      expect(pushServiceEndpoint(endpoint), endpoint).toBeNull();
    }
  });

  it("refuses anything but plain HTTPS on the default port", () => {
    for (const endpoint of [
      "http://fcm.googleapis.com/fcm/send/a",
      "wss://fcm.googleapis.com/fcm/send/a",
      "https://fcm.googleapis.com:8443/fcm/send/a",
      "https://fcm.googleapis.com:80/fcm/send/a",
      "https://user@fcm.googleapis.com/fcm/send/a",
      "https://user:secret@fcm.googleapis.com/fcm/send/a",
      "https://evil.com%2f@fcm.googleapis.com/fcm/send/a",
      "not-a-url",
      "",
    ]) {
      expect(pushServiceEndpoint(endpoint), endpoint).toBeNull();
    }
  });
});

describe("payload", () => {
  const valid = {
    topic: "cycle_ending",
    title: "Your cycle is nearly over",
    body: "Two days left.",
    url: "/plan",
    tag: "cycle-ending:c1",
  };

  it("accepts an app-relative URL and refuses an absolute one", () => {
    expect(pushPayloadSchema.safeParse(valid).success).toBe(true);
    // A tap must land in this app. An absolute URL in a payload is either a
    // mistake or somebody else's idea of where the user should go.
    expect(
      pushPayloadSchema.safeParse({ ...valid, url: "https://elsewhere.example.com" })
        .success,
    ).toBe(false);
  });

  it("refuses a URL that a browser reads as another site", () => {
    // `//host` is relative to the scheme and lands on `host`; a backslash is
    // read as a slash by the same parsers.
    for (const url of ["//elsewhere.example.com", "/\\elsewhere.example.com", "///x"]) {
      expect(pushPayloadSchema.safeParse({ ...valid, url }).success).toBe(false);
    }
    expect(pushPayloadSchema.safeParse({ ...valid, url: "/plan?tab=2" }).success).toBe(
      true,
    );
  });

  it("refuses an unknown topic and an empty title", () => {
    expect(pushPayloadSchema.safeParse({ ...valid, topic: "invented" }).success).toBe(
      false,
    );
    expect(pushPayloadSchema.safeParse({ ...valid, title: "" }).success).toBe(false);
  });
});

describe("rest notification message", () => {
  it("requires a positive deadline and a title", () => {
    expect(
      restNotificationMessageSchema.safeParse({
        type: "schedule-rest-notification",
        at: 1_800_000_000_000,
        title: "Rest is over",
      }).success,
    ).toBe(true);

    expect(
      restNotificationMessageSchema.safeParse({
        type: "schedule-rest-notification",
        at: 0,
        title: "Rest is over",
      }).success,
    ).toBe(false);

    expect(
      restNotificationMessageSchema.safeParse({
        type: "something-else",
        at: 1_800_000_000_000,
        title: "Rest is over",
      }).success,
    ).toBe(false);
  });
});

describe("cancel rest notification message", () => {
  it("is the cancel type and nothing else", () => {
    expect(
      cancelRestNotificationMessageSchema.safeParse({
        type: "cancel-rest-notification",
      }).success,
    ).toBe(true);
    expect(
      cancelRestNotificationMessageSchema.safeParse({
        type: "schedule-rest-notification",
      }).success,
    ).toBe(false);
  });
});
