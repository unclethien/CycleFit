import { defaultCache } from "@serwist/next/worker";
import type { PrecacheEntry, SerwistGlobalConfig } from "serwist";
import { CacheFirst, ExpirationPlugin, NetworkOnly, Serwist } from "serwist";

/*
 * The one module this worker shares with the app, by a relative path.
 *
 * It imports nothing itself (see its header), so bringing it in here does not
 * drag the app graph into the worker. The path is relative rather than the `@/`
 * alias because this file is compiled by the Serwist build, not by Next, and
 * that build resolves no tsconfig paths.
 */
import {
  extractShellAssetReferences,
  isShellProbeRequest,
  REQUIRED_SHELL_ROUTES,
  SHELL_PROBE_RESULT_TYPE,
  SHELL_PROBE_VERSION,
  shellBuildId,
  type ShellProbeEntry,
  type ShellProbeResult,
} from "../lib/offline/shell-probe-protocol";

/**
 * Service worker (PWA.md §2).
 *
 * Compiled to public/sw.js by @serwist/next. The precache manifest is injected
 * as `self.__SW_MANIFEST`; serwist.config.js adds `/today`, `/workout` and
 * `/~offline` with an explicit revision — the deploy's SHA joined to a digest
 * of the emitted static assets — so every deploy, and every rebuild that
 * emitted different assets, invalidates the shell atomically rather than
 * leaving a stale one cached.
 */

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig {
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
  }
}

declare const self: ServiceWorkerGlobalScope;

/**
 * Inspiration uploads: one person's own media, served with an ownership check.
 *
 * PWA.md §2 allows cache-first for `/media/` because dataset animations are the
 * same bytes for everyone. These are not, and a cache hit answers without a
 * request — so the route's ownership check would stop running for any file this
 * browser had already seen, including after a sign-out.
 */
const PRIVATE_MEDIA_PREFIX = "/media/inspirations/";

/**
 * This worker's own manifest, read exactly once.
 *
 * Once, because `self.__SW_MANIFEST` is an injection point rather than a
 * variable: the Serwist build substitutes the generated array for it and
 * rejects a source that names it more than once. Everything that needs the
 * manifest — the precache below, and the shell probe's build identity — reads
 * this constant instead.
 *
 * It is injected at build time and undefined in a development build where the
 * SW is disabled; an empty list is the correct "nothing precached".
 */
const precacheManifest: (PrecacheEntry | string)[] = self.__SW_MANIFEST ?? [];

const serwist = new Serwist({
  precacheEntries: precacheManifest,
  // A half-updated app — new shell, old chunks — is worse than a brief reload,
  // so a new worker takes over immediately rather than waiting for every tab.
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: true,
  runtimeCaching: [
    /**
     * PWA.md §2 "What is NOT cached": `/api/*` is never served from the SW
     * cache.
     *
     * Offline reads come from Dexie (Phase 3), so there is exactly one offline
     * data source to reason about. A stale SW-cached JSON body would be a
     * second, silent one — and for auth endpoints it would be a security
     * problem outright.
     *
     * This is a route rather than a separate `fetch` listener because routes
     * are ordered and listeners are not. The previous shape registered its own
     * listener ahead of Serwist's and assumed registration order excluded the
     * second one; it does not — both listeners receive every `FetchEvent`, so
     * `defaultCache`'s NetworkFirst rule for same-origin `/api/` GETs called
     * `respondWith` on an already-answered event and threw `InvalidStateError`
     * on every API request. First matching route wins, so being first here is
     * an exclusion that actually excludes.
     *
     * Serwist routes match GET unless a method is named, which is all this
     * needs: no default strategy caches a non-GET request, so a POST to an auth
     * endpoint matches no route at all and reaches the network unhandled. Adding
     * a `runtimeCaching` entry that caches non-GET `/api/*` would break that
     * reasoning and would need a matching method here.
     */
    {
      matcher({ url }) {
        return url.origin === self.location.origin && url.pathname.startsWith("/api/");
      },
      handler: new NetworkOnly(),
    },

    /**
     * Every other document navigation: the network, or the offline fallback.
     *
     * `fallbacks` attaches to the handler of whichever runtime route matched the
     * request, and `defaultCache` hands it none for a navigation: without this
     * route an uncached document requested offline fails with a network error
     * instead of `/~offline`. Disable the matcher below and the uncached-route
     * PWA e2e test fails. `NetworkOnly` rather than a caching strategy keeps the
     * declared app shells the only documents available offline; every other
     * document falls back to `/~offline` when the network fails.
     *
     * Precache routes are registered before runtime routes, so `/today` and
     * `/workout` still resolve from precache while offline.
     */
    {
      matcher({ request, url }) {
        return url.origin === self.location.origin && request.mode === "navigate";
      },
      handler: new NetworkOnly(),
    },

    /**
     * Private media, ahead of every caching rule that would otherwise claim it:
     * the bounded media cache below, and `defaultCache`'s own opinion about
     * images and video. See `PRIVATE_MEDIA_PREFIX`.
     */
    {
      matcher({ url }) {
        return (
          url.origin === self.location.origin &&
          url.pathname.startsWith(PRIVATE_MEDIA_PREFIX)
        );
      },
      handler: new NetworkOnly(),
    },

    /**
     * Media: cache-first, because these bytes never change.
     *
     * Exercise animation file names carry the dataset commit
     * (docs/DATA_SOURCES.md), so a re-fetch at a new commit writes a new name
     * rather than new bytes at an old one. That is what makes cache-first
     * correct here and wrong almost everywhere else: there is no such thing as
     * a stale hit. The route already answers with `immutable`; this entry is
     * what makes the second view of an exercise cost nothing on a phone with no
     * signal.
     *
     * Bounded rather than unbounded. A full library of animations is on the
     * order of 140 MB and a phone's cache quota is not, so 400 entries — around
     * 200 exercises, both files each — is the working set someone actually
     * revisits, and the least recently used ones go first.
     */
    {
      matcher({ url }) {
        return (
          url.origin === self.location.origin &&
          url.pathname.startsWith("/media/") &&
          // Stated again rather than left to route order: a reordering of this
          // list must not quietly start caching someone's private uploads.
          !url.pathname.startsWith(PRIVATE_MEDIA_PREFIX)
        );
      },
      handler: new CacheFirst({
        cacheName: "cyclefit-media",
        plugins: [
          new ExpirationPlugin({
            maxEntries: 400,
            maxAgeSeconds: 30 * 24 * 60 * 60,
            purgeOnQuotaError: true,
          }),
        ],
      }),
    },

    ...defaultCache,
  ],
  fallbacks: {
    entries: [
      {
        url: "/~offline",
        matcher({ request }) {
          return request.destination === "document";
        },
      },
    ],
  },
});

serwist.addEventListeners();

/* -------------------------------------------------------------------------- */
/* Web Push (PWA.md "Web Push")                                               */
/* -------------------------------------------------------------------------- */

/**
 * The payload shape, checked here rather than imported.
 *
 * This module is a separate compilation unit — @serwist/next bundles it on its
 * own — and it deliberately imports nothing from the app graph, so it stays a
 * worker rather than becoming a second copy of the client. The check is
 * therefore hand-written, and it is a check rather than a cast because any
 * application server holding this browser's subscription could have sent the
 * message: `src/lib/push/contract.ts` is the schema our own sender validates
 * against before it ever reaches the wire.
 */
type WorkerPushPayload = {
  title: string;
  body: string;
  url: string;
  tag: string;
};

function payloadOf(event: PushEvent): WorkerPushPayload | null {
  if (!event.data) return null;

  let parsed: unknown;
  try {
    parsed = event.data.json();
  } catch {
    return null;
  }

  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;

  if (
    typeof record.title !== "string" ||
    typeof record.body !== "string" ||
    typeof record.url !== "string" ||
    typeof record.tag !== "string" ||
    record.title === "" ||
    !record.url.startsWith("/")
  ) {
    return null;
  }

  return {
    title: record.title,
    body: record.body,
    url: record.url,
    tag: record.tag,
  };
}

/**
 * A pushed notification.
 *
 * iOS grants push to an installed PWA only and allows no silent push, so there
 * is no branch where a payload arrives and nothing is shown: `showNotification`
 * is mandatory, and skipping it on a malformed payload would spend the
 * browser's patience for delivering one at all. Hence the fallback text —
 * something honest rather than nothing.
 *
 * `tag` collapses repeats of the same event into one notification rather than
 * stacking them; `data.url` is what `notificationclick` navigates to.
 */
self.addEventListener("push", (event) => {
  const payload = payloadOf(event);

  event.waitUntil(
    self.registration.showNotification(payload?.title ?? "CycleFit", {
      body: payload?.body ?? "Open CycleFit to see what changed.",
      tag: payload?.tag ?? "cyclefit",
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      data: { url: payload?.url ?? "/today" },
    }),
  );
});

/**
 * A tap on a notification.
 *
 * Focusing an open client beats opening a window: the app is a single-page
 * client with an offline queue per browser, and a second window would mean a
 * second engine draining the same queue. Only when nothing is open does this
 * open one.
 */
self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const data: unknown = event.notification.data;
  const url =
    typeof data === "object" &&
    data !== null &&
    typeof (data as { url?: unknown }).url === "string"
      ? (data as { url: string }).url
      : "/today";
  const target = new URL(url, self.location.origin);

  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      const open = clients.find(
        (client) => new URL(client.url).origin === target.origin,
      );

      if (open === undefined) {
        await self.clients.openWindow(target.href);
        return;
      }

      // Focused first, then navigated: a client that refuses navigation (some
      // iOS versions do) still comes forward showing the app.
      await open.focus().catch(() => undefined);
      await open.navigate(target.href).catch(() => undefined);
    })(),
  );
});

/**
 * The browser rotating this subscription behind our back.
 *
 * Without this the endpoint in the database goes dead silently and the person
 * never hears from the app again while their settings still say notifications
 * are on. Re-subscribing needs the same application server key, which the
 * expiring subscription still carries.
 */
self.addEventListener("pushsubscriptionchange", (event) => {
  /*
   * `lib.dom` types this event as a bare `Event` — the spec's
   * `PushSubscriptionChangeEvent` has no TypeScript definition — so the two
   * subscriptions and `waitUntil` are asserted here. Both are read
   * defensively below, which is what makes the assertion safe rather than
   * hopeful.
   */
  const change = event as ExtendableEvent & {
    oldSubscription?: PushSubscription | null;
    newSubscription?: PushSubscription | null;
  };

  change.waitUntil(
    (async () => {
      const applicationServerKey =
        change.oldSubscription?.options.applicationServerKey ?? null;

      const subscription =
        change.newSubscription ??
        (applicationServerKey === null
          ? null
          : await self.registration.pushManager
              .subscribe({ userVisibleOnly: true, applicationServerKey })
              .catch(() => null));

      if (subscription === null) return;

      const json = subscription.toJSON();
      const keys = json.keys ?? {};
      if (
        typeof json.endpoint !== "string" ||
        typeof keys.p256dh !== "string" ||
        typeof keys.auth !== "string"
      ) {
        return;
      }

      await fetch("/api/push/subscriptions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          endpoint: json.endpoint,
          keys: { p256dh: keys.p256dh, auth: keys.auth },
          expirationTime: subscription.expirationTime,
        }),
      }).catch(() => undefined);
    })(),
  );
});

/**
 * A rest deadline the page asks the worker to announce.
 *
 * A local timer, not a push: the deadline is known on the device, the gym has
 * no signal, and a server round trip would add a dependency to the one feature
 * that must work without one. It is best effort and documented as such — the
 * worker can be stopped at any time, and iOS stops it routinely — so the page
 * remains the thing that actually shows the rest.
 *
 * Nothing fires while a window is visible: the bar on screen is already saying
 * it, and a notification over the top of the page you are looking at is noise.
 */
const MAX_REST_NOTIFICATION_DELAY_MS = 60 * 60 * 1000;

/* -------------------------------------------------------------------------- */
/* Shell probe (PWA.md §2)                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Answers "can you still serve the shell?" from this worker's own precache.
 *
 * Two deliberate refusals. It never calls `caches.match`, which would search
 * every cache on the origin and answer with a previous deploy's shell that this
 * worker would not serve; `matchPrecache` resolves the revisioned key of THIS
 * manifest and nothing else. And it never fetches, because the question is what
 * survives with no network at all.
 *
 * The static entries are taken from the cached documents rather than from the
 * manifest. Asking the manifest whether the manifest's own entries are cached
 * is close to a tautology — after a rebuild of the same commit that emitted new
 * chunk names, every new entry can be present while the cached HTML still asks
 * for the old ones. Reading the references out of the cached HTML asks what the
 * cold start will ask.
 *
 * The reply carries URLs and booleans. No response body, no header, nothing
 * about the person using the app.
 */
async function answerShellProbe(id: string, port: MessagePort): Promise<void> {
  const entries: ShellProbeEntry[] = [];
  const answered = new Set<string>();
  const references: { url: string; kind: "script" | "style" }[] = [];

  const fromPrecache = async (url: string): Promise<Response | undefined> => {
    try {
      return await serwist.matchPrecache(url);
    } catch {
      // A cache the browser took away mid-read is a missing entry, not a
      // failed probe: the caller has to hear about the other two routes.
      return undefined;
    }
  };

  for (const route of REQUIRED_SHELL_ROUTES) {
    const response = await fromPrecache(route);
    entries.push({ url: route, kind: "route", cached: response !== undefined });
    answered.add(route);

    if (response === undefined) continue;

    const html = await response.text().catch(() => "");
    references.push(...extractShellAssetReferences(html));
  }

  for (const reference of references) {
    if (answered.has(reference.url)) continue;
    answered.add(reference.url);

    const asset = await fromPrecache(reference.url);
    entries.push({
      url: reference.url,
      kind: reference.kind,
      cached: asset !== undefined,
    });
  }

  const result: ShellProbeResult = {
    type: SHELL_PROBE_RESULT_TYPE,
    version: SHELL_PROBE_VERSION,
    id,
    // One shell revision covers all three documents, so `/today`'s names the
    // build the whole answer describes.
    buildId: shellBuildId(precacheManifest, "/today"),
    entries,
  };

  try {
    port.postMessage(result);
  } finally {
    // A port the page already neutered throws on post rather than answering,
    // and leaving it open would leak it for as long as this worker lives.
    port.close();
  }
}

self.addEventListener("message", (event) => {
  const data: unknown = event.data;
  if (typeof data !== "object" || data === null) return;

  if (isShellProbeRequest(data)) {
    const port = event.ports[0];
    // No port is a caller that cannot hear the answer; there is nothing to do
    // and nothing to report it to.
    if (port === undefined) return;

    event.waitUntil(answerShellProbe(data.id, port));
    return;
  }

  const message = data as { type?: unknown; at?: unknown; title?: unknown };
  if (message.type !== "schedule-rest-notification") return;
  if (typeof message.at !== "number" || typeof message.title !== "string") return;

  const delay = message.at - Date.now();
  // A deadline already past has nothing to announce, and one an hour out is a
  // clock that disagrees with ours rather than a rest anybody is taking.
  if (delay <= 0 || delay > MAX_REST_NOTIFICATION_DELAY_MS) return;

  const title = message.title;

  setTimeout(() => {
    void (async () => {
      const clients = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      if (clients.some((client) => client.visibilityState === "visible")) return;

      await self.registration.showNotification(title, {
        body: "Your rest is over.",
        tag: "rest-complete",
        icon: "/icons/icon-192.png",
        badge: "/icons/icon-192.png",
        data: { url: "/workout" },
      });
    })();
  }, delay);
});
