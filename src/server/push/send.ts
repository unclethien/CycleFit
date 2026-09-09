import "server-only";
import webpush from "web-push";

import {
  pushPayloadSchema,
  type PushMessage,
  type PushTopic,
} from "@/lib/push/contract";
import { env } from "@/server/env";
import {
  claimDelivery,
  deleteSubscriptionByEndpoint,
  listPushSubscriptions,
  markDelivery,
  readNotificationPreferences,
  touchSubscription,
  type DeliveryStatus,
} from "@/server/push/subscriptions";

/**
 * Sending a notification (docs/PWA.md "Web Push").
 *
 * The transport is injected rather than imported by the sender itself, so the
 * decision logic — is the topic wanted, has this event already been notified,
 * which endpoints are dead — is testable without a network. `getPushSender()`
 * is what the app calls, and with `ENABLE_PUSH` false it hands back a sender
 * that does nothing: a caller that had to ask about the flag first would be a
 * caller that could forget to.
 */

/**
 * What this module needs from `web-push`, stated structurally.
 *
 * Narrower than the library's own type on purpose: the double a test injects
 * has to satisfy this and nothing more, and the real module is checked against
 * it once, at `getPushSender()`.
 */
export type PushTransport = {
  setVapidDetails(subject: string, publicKey: string, privateKey: string): void;
  sendNotification(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
  ): Promise<unknown>;
};

export type PushEnv = {
  vapidSubject: string;
  vapidPublicKey: string;
  vapidPrivateKey: string;
};

/**
 * Why nothing was sent, when nothing was.
 *
 * Named rather than collapsed into a boolean because the four reasons are the
 * behaviour worth asserting: consent, deduplication, having somewhere to send
 * at all, and the deployment having push switched off.
 */
export type PushSendResult =
  | { status: "disabled" }
  | { status: "topic_off" }
  | { status: "duplicate" }
  | { status: "no_subscriptions" }
  | { status: "attempted"; sent: number; failed: number; removed: number };

export type PushSender = {
  sendToUser(
    userId: string,
    topic: PushTopic,
    message: PushMessage,
    dedupeKey: string,
  ): Promise<PushSendResult>;
};

/** A push service saying the endpoint is gone for good, not busy. */
const GONE_STATUS_CODES: readonly number[] = [404, 410];

function statusCodeOf(error: unknown): number | null {
  if (typeof error !== "object" || error === null) return null;
  const statusCode = (error as { statusCode?: unknown }).statusCode;
  return typeof statusCode === "number" ? statusCode : null;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "Unknown push failure";
}

export function createPushSender(deps: {
  webpush: PushTransport;
  env: PushEnv;
  now?: () => Date;
}): PushSender {
  const now = deps.now ?? (() => new Date());

  deps.webpush.setVapidDetails(
    deps.env.vapidSubject,
    deps.env.vapidPublicKey,
    deps.env.vapidPrivateKey,
  );

  return {
    async sendToUser(userId, topic, message, dedupeKey) {
      const preferences = await readNotificationPreferences(userId);
      if (!preferences.topics[topic]) return { status: "topic_off" };

      const subscriptions = await listPushSubscriptions(userId);
      // Checked before the claim so the dedupe key is not spent on an event
      // nobody could have been told about; enabling push later must still see
      // the next one.
      if (subscriptions.length === 0) return { status: "no_subscriptions" };

      const deliveryId = await claimDelivery({
        userId,
        topic,
        dedupeKey,
        now: now(),
      });
      if (deliveryId === null) return { status: "duplicate" };

      // Validated here rather than trusted: the worker refuses a payload that
      // does not match, so a caller's typo must fail on this side of the wire.
      const payload = JSON.stringify(pushPayloadSchema.parse({ topic, ...message }));

      let sent = 0;
      let failed = 0;
      let removed = 0;
      let firstError: string | null = null;

      for (const subscription of subscriptions) {
        try {
          await deps.webpush.sendNotification(subscription, payload);
          sent += 1;
          await touchSubscription(subscription.id, now());
        } catch (error) {
          failed += 1;
          firstError ??= messageOf(error);

          const statusCode = statusCodeOf(error);
          if (statusCode !== null && GONE_STATUS_CODES.includes(statusCode)) {
            await deleteSubscriptionByEndpoint(subscription.endpoint);
            removed += 1;
          }
        }
      }

      if (sent === 0) {
        // Every endpoint gone is a different fact from every endpoint failing:
        // the first says this user has no reachable browser left, the second
        // says the push service or the network let us down.
        const status: DeliveryStatus = removed === failed ? "expired" : "failed";
        await markDelivery(deliveryId, status, firstError);
      }

      return { status: "attempted", sent, failed, removed };
    },
  };
}

/** Does nothing, successfully — the shape a caller gets with the flag off. */
const DISABLED_SENDER: PushSender = {
  sendToUser: () => Promise.resolve({ status: "disabled" }),
};

let sender: PushSender | null = null;

/**
 * The app's sender, built once.
 *
 * Cached because `setVapidDetails` is module-level state in `web-push` and
 * re-setting it per request would be pure waste. The disabled case is cached
 * too, so the flag is read exactly once per process — the same shape
 * `getAiGateway()` uses for its own boundary.
 */
export function getPushSender(): PushSender {
  if (sender !== null) return sender;

  if (
    !env.ENABLE_PUSH ||
    env.VAPID_SUBJECT === undefined ||
    env.VAPID_PUBLIC_KEY === undefined ||
    env.VAPID_PRIVATE_KEY === undefined
  ) {
    // Boot validation already refuses a deployment with the flag on and a key
    // missing, so this is the flag-off path; the checks are what makes that
    // provable to the compiler rather than asserted.
    return (sender = DISABLED_SENDER);
  }

  return (sender = createPushSender({
    webpush,
    env: {
      vapidSubject: env.VAPID_SUBJECT,
      vapidPublicKey: env.VAPID_PUBLIC_KEY,
      vapidPrivateKey: env.VAPID_PRIVATE_KEY,
    },
  }));
}
