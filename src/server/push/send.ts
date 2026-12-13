import "server-only";
import * as webpush from "web-push";

import {
  pushPayloadSchema,
  pushServiceEndpoint,
  type PushMessage,
  type PushTopic,
} from "@/lib/push/contract";
import { env } from "@/server/env";
import {
  requestPublicHttp,
  type PublicHttpRequest,
  type PublicHttpResult,
} from "@/server/media/public-http";
import {
  claimDelivery,
  deleteSubscriptionByEndpoint,
  listPushSubscriptions,
  markDelivery,
  readNotificationPreferences,
  touchSubscription,
  type DeliveryStatus,
  type StoredSubscription,
} from "@/server/push/subscriptions";

/**
 * Sending a notification (docs/PWA.md "Web Push").
 *
 * `web-push` only builds the request — VAPID signature, payload encryption,
 * TTL — and never sends it: its own client resolves the host itself, so a
 * push host answering a private address, or answering differently a second
 * time, would be connected to. The POST goes out through the pinned transport
 * instead, which resolves once, refuses any non-public answer and connects
 * only to what it checked.
 *
 * Both are injected rather than imported by the sender itself, so the decision
 * logic — is the topic wanted, has this event already been notified, which
 * endpoints are dead — is testable without a network. `getPushSender()` is
 * what the app calls, and with `ENABLE_PUSH` false it hands back a sender that
 * does nothing: a caller that had to ask about the flag first would be a
 * caller that could forget to.
 */

/**
 * What this module needs from `web-push`, stated structurally.
 *
 * Narrower than the library's own type on purpose: the double a test injects
 * has to satisfy this and nothing more, and the real module is checked against
 * it once, at `getPushSender()`. Nothing here can open a socket.
 */
export type PushRequestBuilder = {
  setVapidDetails(subject: string, publicKey: string, privateKey: string): void;
  generateRequestDetails(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
  ): {
    // Typed as strings by the library; TTL and Content-Length arrive as numbers.
    headers: Readonly<Record<string, string | number>>;
    body: Uint8Array | null;
  };
};

/** The pinned transport's shape: `requestPublicHttp` in the app. */
export type PushHttp = (
  url: string,
  request: PublicHttpRequest,
) => Promise<PublicHttpResult>;

/** One exchange with a push service: the deadline and the answer's cap. */
const PUSH_REQUEST_TIMEOUT_MS = 10_000;
const PUSH_RESPONSE_MAX_BYTES = 16 * 1024;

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

/**
 * What one push service said about one message.
 *
 * The failure messages are the ones `web-push` used, because they are what a
 * delivery's `error` column has always held.
 */
type Outcome = { kind: "sent" } | { kind: "gone" | "failed"; error: string };

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "Unknown push failure";
}

/**
 * This user's subscriptions that name a push service, each with the parsed URL
 * it is sent to; every other row is deleted.
 *
 * Checked again here, not only at the route, because a row may predate the
 * check. A host that is not a push service can never deliver, which is the
 * same verdict a 404/410 is, so it gets the same sweep instead of lingering to
 * be re-judged on every send. It is swept before the claim and not counted as
 * attempted: it was never somewhere a notification could go. Logged by id,
 * because the endpoint itself is a capability to message the browser.
 */
async function deliverableSubscriptions(
  userId: string,
): Promise<{ stored: StoredSubscription; url: URL }[]> {
  const deliverable: { stored: StoredSubscription; url: URL }[] = [];

  for (const stored of await listPushSubscriptions(userId)) {
    const url = pushServiceEndpoint(stored.endpoint);
    if (url !== null) {
      deliverable.push({ stored, url });
      continue;
    }

    console.warn(
      `Push subscription ${stored.id} does not name a known push service; removing it.`,
    );
    await deleteSubscriptionByEndpoint(stored.endpoint);
  }

  return deliverable;
}

/**
 * Builds, signs and sends one message, and reads nothing back: the answer is
 * discarded whatever it was, so no connection is left open.
 */
async function deliver(
  deps: { webpush: PushRequestBuilder; http: PushHttp },
  stored: StoredSubscription,
  url: URL,
  payload: string,
): Promise<Outcome> {
  let request: PublicHttpRequest;
  try {
    // Built for the normalised URL too: `web-push` derives the VAPID audience
    // with its own parser, which must not read another host out of the text.
    const details = deps.webpush.generateRequestDetails(
      { ...stored, endpoint: url.href },
      payload,
    );
    request = {
      method: "POST",
      headers: Object.fromEntries(
        Object.entries(details.headers).map(([name, value]) => [name, String(value)]),
      ),
      ...(details.body === null ? {} : { body: details.body }),
      timeoutMs: PUSH_REQUEST_TIMEOUT_MS,
      maxBodyBytes: PUSH_RESPONSE_MAX_BYTES,
    };
  } catch (error) {
    // Keys the library cannot encrypt for; nothing was sent.
    return { kind: "failed", error: messageOf(error) };
  }

  const response = await deps.http(url.href, request);
  if (!response.ok) {
    return {
      kind: "failed",
      error: `Push service could not be reached (${response.reason})`,
    };
  }
  response.discard();

  if (response.status >= 200 && response.status <= 299) return { kind: "sent" };

  const error = `Received unexpected response code ${String(response.status)}`;
  return GONE_STATUS_CODES.includes(response.status)
    ? { kind: "gone", error }
    : { kind: "failed", error };
}

export function createPushSender(deps: {
  webpush: PushRequestBuilder;
  http: PushHttp;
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

      const subscriptions = await deliverableSubscriptions(userId);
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

      for (const { stored, url } of subscriptions) {
        let outcome: Outcome;
        try {
          outcome = await deliver(deps, stored, url, payload);
          if (outcome.kind === "sent") {
            sent += 1;
            await touchSubscription(stored.id, now());
            continue;
          }
        } catch (error) {
          // One endpoint's trouble is recorded, not allowed to cost the rest
          // of this user's browsers their notification.
          outcome = { kind: "failed", error: messageOf(error) };
        }

        failed += 1;
        firstError ??= outcome.error;
        if (outcome.kind === "gone") {
          await deleteSubscriptionByEndpoint(stored.endpoint);
          removed += 1;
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
    http: requestPublicHttp,
    env: {
      vapidSubject: env.VAPID_SUBJECT,
      vapidPublicKey: env.VAPID_PUBLIC_KEY,
      vapidPrivateKey: env.VAPID_PRIVATE_KEY,
    },
  }));
}
