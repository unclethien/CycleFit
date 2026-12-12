import { z } from "zod";

/**
 * The Web Push contract shared by the server, the settings screen and the
 * service worker (docs/PWA.md "Web Push", PRODUCT_SPEC.md §21).
 *
 * Isomorphic on purpose: the sender assembles a payload here, the settings
 * screen reads and writes preferences against the same schemas, and the
 * endpoint the browser hands us is validated by the same shape the route
 * stores. A second, hand-kept notion of "what a topic is called" is exactly
 * how a preference silently reads as "not subscribed" — `notification_preferences`
 * has one column per topic for the same reason (DATA_MODEL.md).
 */

/**
 * The closed topic set. Adding one is code plus a migration for the
 * preferences column; `push_deliveries.topic` is text and needs neither.
 */
export const PUSH_TOPICS = [
  "rest_complete",
  "workout_reminder",
  "cycle_ending",
  "ai_plan_ready",
  "inspiration_analyzed",
] as const;

export type PushTopic = (typeof PUSH_TOPICS)[number];

/**
 * What each switch says on the settings screen.
 *
 * The descriptions carry the honest caveats rather than hiding them in docs:
 * the workout reminder is sent by a scheduler within minutes of its time and,
 * if it could not go out within the hour, waits for the app to be opened; the
 * cycle warning always waits for an open; and the rest notification is a local
 * timer an operating system may discard.
 */
export const PUSH_TOPIC_COPY: Record<PushTopic, { title: string; body: string }> = {
  rest_complete: {
    title: "Rest is over",
    body: "Scheduled on this device when a rest starts. Best effort: iOS may suspend the timer before it fires.",
  },
  workout_reminder: {
    title: "Workout reminder",
    body: "Sent at your reminder time on a planned day you have not started yet, even with the app closed.",
  },
  cycle_ending: {
    title: "Cycle ending",
    body: "Sent when the app is next opened and your active cycle has two days or fewer left.",
  },
  ai_plan_ready: {
    title: "Plan ready",
    body: "Sent when a next cycle has finished drafting.",
  },
  inspiration_analyzed: {
    title: "Inspiration analysed",
    body: "Sent when a clip you attached has candidates waiting for review.",
  },
};

/**
 * `HH:MM`, 24-hour, in the user's own zone.
 *
 * Wall-clock rather than an instant: "remind me at 18:30" survives the user
 * moving between zones, which an instant would not, and the reminder is
 * evaluated against the same profile zone the plan's days are measured in.
 */
export const REMINDER_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

const topicSwitchShape = {
  rest_complete: z.boolean(),
  workout_reminder: z.boolean(),
  cycle_ending: z.boolean(),
  ai_plan_ready: z.boolean(),
  inspiration_analyzed: z.boolean(),
  // A missing key here would compile as "topic not offered" and silently never
  // reach a switch on the screen; this makes it a type error instead.
} satisfies Record<PushTopic, z.ZodBoolean>;

export const topicSwitchesSchema = z.object(topicSwitchShape);

export type TopicSwitches = z.infer<typeof topicSwitchesSchema>;

export const notificationPreferencesSchema = z.object({
  topics: topicSwitchesSchema,
  reminderLocalTime: z
    .string()
    .regex(REMINDER_TIME_PATTERN, "Reminder time must be HH:MM in 24-hour form")
    .nullable(),
});

export type NotificationPreferences = z.infer<typeof notificationPreferencesSchema>;

/** Every topic off and no reminder time — what a user who never chose has. */
export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  topics: {
    rest_complete: false,
    workout_reminder: false,
    cycle_ending: false,
    ai_plan_ready: false,
    inspiration_analyzed: false,
  },
  reminderLocalTime: null,
};

/**
 * The push services a subscription may point at.
 *
 * The server POSTs to whatever endpoint is stored, so an endpoint is a URL a
 * signed-in user gets this server to request; left open, that is a request to
 * any internal host, with the 404/410 cleanup reporting what answered. Every
 * browser hands out an endpoint on its vendor's service, so these four cover
 * every browser that can subscribe: Chrome and Android on FCM, Edge on WNS,
 * Safari on Apple's, Firefox on Mozilla's. A host dropped from here is a
 * browser refused and its stored rows deleted at the next send.
 */
const PUSH_SERVICE_HOSTS: readonly string[] = [
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
];
/** Matched as a proper suffix: any subdomain, never the bare domain. */
const PUSH_SERVICE_DOMAINS: readonly string[] = [
  ".push.apple.com",
  ".notify.windows.com",
];

export const PUSH_ENDPOINT_REFUSAL =
  "This browser's push service is not one notifications can be sent through.";

/**
 * The endpoint as a URL when it is HTTPS on one of the push services, or null.
 *
 * Judged on the WHATWG parse, which has already lowercased the host, decoded
 * and IDNA-mapped it and dropped a default `:443`; anything else in the port,
 * any userinfo, and a trailing dot or empty label are refused rather than
 * tidied, since no push service spells its endpoints that way. The sender
 * sends to the returned URL rather than the stored text, so a transport with
 * its own parser cannot read a different host out of the same string.
 */
export function pushServiceEndpoint(endpoint: string): URL | null {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }

  if (url.protocol !== "https:" || url.port !== "") return null;
  if (url.username !== "" || url.password !== "") return null;

  const host = url.hostname;
  if (host.split(".").includes("")) return null;

  const known =
    PUSH_SERVICE_HOSTS.includes(host) ||
    PUSH_SERVICE_DOMAINS.some((domain) => host.endsWith(domain));
  return known ? url : null;
}

/**
 * A browser's subscription, as `PushSubscription.toJSON()` produces it.
 *
 * `expirationTime` is epoch milliseconds when the browser reports one at all,
 * which is almost never; it is accepted rather than required because omitting
 * it and reporting `null` mean the same thing and both arrive in practice.
 */
export const pushSubscriptionSchema = z.object({
  endpoint: z
    .string()
    .url("A subscription endpoint must be an absolute URL")
    .max(2048)
    .refine(
      (endpoint) => pushServiceEndpoint(endpoint) !== null,
      PUSH_ENDPOINT_REFUSAL,
    ),
  keys: z.object({
    p256dh: z.string().min(1).max(255),
    auth: z.string().min(1).max(255),
  }),
  expirationTime: z.number().int().nonnegative().nullable().optional(),
});

export type PushSubscriptionInput = z.infer<typeof pushSubscriptionSchema>;

/**
 * Identifies which endpoint to forget; the only thing a removal needs. Not
 * held to the push services, so a row stored before they were checked can
 * still be removed by its owner.
 */
export const pushUnsubscribeSchema = z.object({
  endpoint: z.string().url().max(2048),
});

/**
 * The encrypted body a notification is delivered as.
 *
 * `tag` collapses repeats of the same event into one notification rather than
 * stacking them, and `url` is where a tap lands — both are read by the service
 * worker, which validates the payload itself because any application server
 * holding the subscription could have sent it.
 */
export const pushPayloadSchema = z.object({
  topic: z.enum(PUSH_TOPICS),
  title: z.string().min(1).max(120),
  body: z.string().min(1).max(400),
  /**
   * Always app-relative, so the worker can resolve it against its own origin.
   * `//host` and `/\host` start with a slash too but name another site, so
   * they are refused here and the worker resolves and compares the origin again.
   */
  url: z
    .string()
    .startsWith("/", "A notification URL must be app-relative")
    .refine((url) => !/^\/[/\\]/.test(url), "A notification URL must stay on this app"),
  tag: z.string().min(1).max(120),
});

export type PushPayload = z.infer<typeof pushPayloadSchema>;

/** A payload without the topic the sender already knows. */
export type PushMessage = Omit<PushPayload, "topic">;

/**
 * The message the workout screen posts to the active worker so a rest can be
 * announced while the page is hidden (docs/PWA.md "Web Push").
 *
 * `at` is epoch milliseconds rather than a duration: the page may be hidden
 * before the worker gets the message, and a deadline stays correct where a
 * countdown started at receipt would not.
 */
export const REST_NOTIFICATION_MESSAGE = "schedule-rest-notification";

export const restNotificationMessageSchema = z.object({
  type: z.literal(REST_NOTIFICATION_MESSAGE),
  at: z.number().int().positive(),
  title: z.string().min(1).max(120),
});

export type RestNotificationMessage = z.infer<typeof restNotificationMessageSchema>;

/**
 * Takes back the rest announcement the page asked for: the set that started the
 * rest was unticked, or the rest was skipped, so the deadline is gone.
 */
export const CANCEL_REST_NOTIFICATION_MESSAGE = "cancel-rest-notification";

export const cancelRestNotificationMessageSchema = z.object({
  type: z.literal(CANCEL_REST_NOTIFICATION_MESSAGE),
});

export type CancelRestNotificationMessage = z.infer<
  typeof cancelRestNotificationMessageSchema
>;
