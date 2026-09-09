"use client";

import {
  PUSH_TOPICS,
  REST_NOTIFICATION_MESSAGE,
  type NotificationPreferences,
  type PushSubscriptionInput,
  type PushTopic,
  type RestNotificationMessage,
  type TopicSwitches,
} from "@/lib/push/contract";
import { fetchJson } from "@/lib/query/fetch-json";

/**
 * The browser half of Web Push (docs/PWA.md "Web Push").
 *
 * Every capability question lives here rather than in the section that renders
 * the switch, because the answers decide what the user is shown: a browser
 * with no `PushManager` is told nothing at all, and an uninstalled iOS Safari
 * is told to install first — iOS grants push to a Home-Screen app and to
 * nothing else.
 */

/** Whether this browser can subscribe at all. */
export function pushSupported(): boolean {
  if (typeof window === "undefined") return false;
  return (
    "serviceWorker" in navigator && "PushManager" in window && "Notification" in window
  );
}

/**
 * Whether the app is running as an installed PWA.
 *
 * `navigator.standalone` is the iOS-only answer and is checked first because
 * it is the platform the distinction matters on; the media query is what every
 * other browser reports.
 */
export function runningStandalone(): boolean {
  if (typeof window === "undefined") return false;

  const iosStandalone = (navigator as { standalone?: boolean }).standalone;
  if (iosStandalone === true) return true;

  return window.matchMedia("(display-mode: standalone)").matches;
}

/** iOS, where push requires the installed app rather than a Safari tab. */
export function looksLikeIos(): boolean {
  if (typeof window === "undefined") return false;

  const agent = navigator.userAgent;
  // iPadOS reports itself as a Mac; the touch-point count is what separates a
  // tablet from a desktop that would not need the install hint.
  const isIpad = /Macintosh/.test(agent) && navigator.maxTouchPoints > 1;
  return /iphone|ipad|ipod/i.test(agent) || isIpad;
}

/**
 * The registration a subscription hangs off.
 *
 * `getRegistration()` rather than `ready`, which never resolves when there is
 * no worker at all — and there is none in a development build, where Serwist
 * compiles nothing. A named error beats a tap that hangs forever.
 */
export async function pushRegistration(): Promise<ServiceWorkerRegistration> {
  const registration = await navigator.serviceWorker.getRegistration();
  if (registration === undefined) {
    throw new Error(
      "CycleFit's service worker is not running in this browser yet. Reload the app and try again.",
    );
  }
  return registration;
}

export async function fetchVapidKey(): Promise<string> {
  const { publicKey } = await fetchJson<{ publicKey: string }>("/api/push/vapid-key");
  return publicKey;
}

export async function fetchNotificationPreferences(): Promise<NotificationPreferences> {
  const { preferences } = await fetchJson<{ preferences: NotificationPreferences }>(
    "/api/settings/notifications",
  );
  rememberTopics(preferences.topics);
  return preferences;
}

export async function putNotificationPreferences(
  input: NotificationPreferences,
): Promise<NotificationPreferences> {
  const { preferences } = await fetchJson<{ preferences: NotificationPreferences }>(
    "/api/settings/notifications",
    { method: "PUT", body: JSON.stringify(input) },
  );
  rememberTopics(preferences.topics);
  return preferences;
}

export async function postPushSubscription(
  input: PushSubscriptionInput,
): Promise<void> {
  await fetchJson<{ subscription: { id: string } }>("/api/push/subscriptions", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function deletePushSubscription(endpoint: string): Promise<void> {
  await fetchJson<{ removed: boolean }>("/api/push/subscriptions", {
    method: "DELETE",
    body: JSON.stringify({ endpoint }),
  });
}

/** Tells the server to evaluate the cycle-ending and reminder triggers. */
export async function checkTodayTriggers(): Promise<void> {
  await fetchJson<{ checked: boolean }>("/api/push/today", { method: "POST" });
}

/**
 * `applicationServerKey` wants raw bytes; the served key is base64url text.
 *
 * `atob` needs standard base64 with padding, and the VAPID encoding is neither
 * padded nor standard — skipping this conversion produces a subscription the
 * push service rejects at send time rather than at subscribe time, which is
 * the worst possible place to find out.
 *
 * The return type names its backing buffer: `BufferSource` excludes a view
 * over a `SharedArrayBuffer`, so the default `Uint8Array<ArrayBufferLike>`
 * cannot be passed to `subscribe()` at all.
 */
export function applicationServerKeyOf(base64Url: string): Uint8Array<ArrayBuffer> {
  const padded = base64Url.padEnd(Math.ceil(base64Url.length / 4) * 4, "=");
  const binary = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/** `PushSubscription.toJSON()`, narrowed to what the route accepts. */
export function subscriptionInputOf(
  subscription: PushSubscription,
): PushSubscriptionInput {
  const json = subscription.toJSON();
  const keys = json.keys ?? {};

  if (
    typeof json.endpoint !== "string" ||
    typeof keys.p256dh !== "string" ||
    typeof keys.auth !== "string"
  ) {
    throw new Error("This browser produced a subscription without encryption keys.");
  }

  return {
    endpoint: json.endpoint,
    keys: { p256dh: keys.p256dh, auth: keys.auth },
    expirationTime: subscription.expirationTime,
  };
}

/**
 * Which topics this browser last saw enabled, mirrored in `localStorage`.
 *
 * The same device-local mirror shape the theme uses, and for the same reason:
 * two screens have to answer a preference question without making a request —
 * the workout screen, which must work with no signal at all, and Today, which
 * would otherwise post a trigger check on every open for every user in the
 * world including the ones who never enabled anything.
 *
 * It cannot be stale in a way that matters. Push permission is per browser, so
 * a browser receiving notifications has necessarily saved them from the
 * settings screen here, and every read and every write of the real preferences
 * refreshes this. The database stays authoritative: nothing is decided from
 * this mirror except whether to bother asking.
 */
export const TOPIC_MIRROR_STORAGE_KEY = "cyclefit.push.topics";

export function rememberTopics(topics: TopicSwitches): void {
  const enabled = PUSH_TOPICS.filter((topic) => topics[topic]);
  try {
    localStorage.setItem(TOPIC_MIRROR_STORAGE_KEY, enabled.join(","));
  } catch {
    // Private-mode Safari refuses writes. Notifications still arrive; the two
    // locally-decided features (the rest timer's and Today's) go quiet.
  }
}

function mirroredTopics(): string[] {
  try {
    const stored = localStorage.getItem(TOPIC_MIRROR_STORAGE_KEY);
    return stored === null || stored === "" ? [] : stored.split(",");
  } catch {
    return [];
  }
}

export function topicRemembered(topic: PushTopic): boolean {
  return mirroredTopics().includes(topic);
}

export function anyTopicRemembered(): boolean {
  return mirroredTopics().length > 0;
}

/**
 * Asks the active worker to announce the end of a rest.
 *
 * Best effort by construction, and the settings copy says so: the timer lives
 * in a service worker the operating system may stop before the deadline, and
 * iOS routinely does. There is no server hop — the deadline is local, and a
 * push round trip would need a connection the gym does not have.
 */
export function scheduleRestNotification(at: number, title: string): void {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;

  const worker = navigator.serviceWorker.controller;
  if (worker === null) return;

  const message: RestNotificationMessage = {
    type: REST_NOTIFICATION_MESSAGE,
    at,
    title,
  };
  worker.postMessage(message);
}
