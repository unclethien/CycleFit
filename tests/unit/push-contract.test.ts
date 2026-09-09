import { describe, expect, it } from "vitest";

import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  PUSH_TOPICS,
  PUSH_TOPIC_COPY,
  notificationPreferencesSchema,
  pushPayloadSchema,
  pushSubscriptionSchema,
  restNotificationMessageSchema,
} from "@/lib/push/contract";

/**
 * The push contract (docs/PWA.md "Web Push").
 *
 * What is worth asserting here is the closed-ness of the topic set and the
 * boundaries the schemas exist to defend: an endpoint that is not a URL, a
 * reminder time that is not a wall clock, and a notification URL that would
 * send a tap to another origin.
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
    endpoint: "https://push.example.com/subscription/abc",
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
