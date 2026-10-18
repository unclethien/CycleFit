import type { PrecacheEntry, SerwistGlobalConfig, SerwistPlugin } from "serwist";
import {
  CacheFirst,
  ExpirationPlugin,
  NetworkOnly,
  Serwist,
  StaleWhileRevalidate,
} from "serwist";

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
 * The one part of `/media/` that is the same for every account: exercise
 * animations, stored under `exercises/<exercise-id>/` (`storagePathFor` in
 * src/server/imports/exercise-media/fetch.ts).
 *
 * PWA.md §2 allows cache-first for these because dataset animations are the
 * same bytes for everyone. Inspiration uploads under `/media/inspirations/` are
 * not, and a cache hit answers without a request — so the route's ownership
 * check would stop running for any file this browser had already seen,
 * including after a sign-out.
 *
 * An allowlist, not a denylist of the private prefix. The route decides
 * privacy on the percent-decoded first segment, and this worker sees the raw
 * path: `/media/%69nspirations/…` is an upload to the server and not
 * `/media/inspirations/` to a string test. The literal `exercises` segment
 * decodes to itself, so everything this admits the server also treats as
 * public; everything else under `/media/` is never cached.
 */
const PUBLIC_MEDIA_PREFIX = "/media/exercises/";

function isPublicMedia(pathname: string): boolean {
  return pathname.startsWith(PUBLIC_MEDIA_PREFIX);
}

/**
 * A request for a page's React Server Components payload rather than its HTML.
 *
 * The router asks for one on every client-side move and every prefetch, and the
 * answer is the page rendered for whoever is signed in: their settings, their
 * cycle, their coach thread. It is recognised the two ways the router marks it
 * — the `RSC` header, which prefetches carry too, and the `_rsc` cache-busting
 * parameter — and either one is enough.
 */
function isFlightRequest(request: Request, url: URL): boolean {
  return request.headers.get("RSC") === "1" || url.searchParams.has("_rsc");
}

/**
 * Runtime caches earlier workers wrote and this one never reads or writes.
 *
 * They are Serwist's `defaultCache` names, from when this worker spread that
 * list into its routes. Cache Storage belongs to the origin, not to the account
 * and not to the worker, so a cache outlives the worker that filled it: left
 * alone, `pages-rsc`, `pages` and `others` would go on holding one account's
 * rendered pages where the next account's session can read them. Every name
 * here is deleted on activation; see the `activate` listener below.
 *
 * The rest had nothing private in them — fonts from another origin, audio,
 * video, `next/image` output, Pages Router data — but no route below writes
 * them any more either, and a cache nothing maintains is only a quota cost.
 * The static caches this worker still uses keep their old names, so an upgrade
 * does not throw away assets that are still good.
 */
const RETIRED_CACHE_NAMES = [
  "pages-rsc-prefetch",
  "pages-rsc",
  "pages",
  "others",
  "apis",
  "next-data",
  "static-data-assets",
  "next-image",
  "static-audio-assets",
  "static-video-assets",
  "google-fonts-webfonts",
  "google-fonts-stylesheets",
  "cross-origin",
] as const;

/**
 * Stores a response only when it is a plain success that does not ask to stay
 * private.
 *
 * The second guard behind every caching rule, after the matchers. A matcher
 * can only judge a URL; the server knows what it sent, and says so. The media
 * route answers an upload `private`, and Next answers a dynamic page and its
 * flight payload `private, no-store`. So a private response that ever reaches
 * a caching rule — an odd spelling of a private path, a route nobody expected
 * under a static-looking name — is answered and not kept.
 *
 * It also restates the status check: a strategy stops applying its own
 * "cache only a 200" default as soon as any plugin decides instead.
 */
const refusePrivateResponses: SerwistPlugin = {
  cacheWillUpdate: ({ response }) => {
    if (response.status !== 200) return Promise.resolve(null);
    const cacheControl = response.headers.get("Cache-Control")?.toLowerCase() ?? "";
    if (/\b(?:private|no-store)\b/.test(cacheControl)) return Promise.resolve(null);
    return Promise.resolve(response);
  },
};

/** Expiry for the static caches below, counted from last use as before. */
function staticExpiration(maxEntries: number, maxAgeSeconds: number): ExpirationPlugin {
  return new ExpirationPlugin({ maxEntries, maxAgeSeconds, maxAgeFrom: "last-used" });
}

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
  // but a reload in the middle of a workout is worse than either. A new worker
  // therefore waits, and the page tells it to take over (the "SKIP_WAITING"
  // message below) once no workout is open and the queue is empty. Closing every
  // tab lets it activate by itself, so an update is never stuck for good. A
  // first install has nothing to wait behind and activates at once.
  skipWaiting: false,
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
     * request, so a navigation needs a route of its own: without this one an
     * uncached document requested offline fails with a network error instead
     * of `/~offline`. Disable the matcher below and the uncached-route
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
     * Page payloads: always the network, never a cache. See `isFlightRequest`.
     *
     * Ahead of every caching rule, because those match on what a URL looks like
     * and a payload is private whatever its URL looks like. Offline, the fetch
     * fails and the router falls back to loading the page as a document — which
     * the navigation route above answers, from the precache for `/today` and
     * `/workout` and with `/~offline` for everything else. That fallback is the
     * whole offline story for a client-side move; nothing here stands in for
     * the payload.
     */
    {
      matcher({ request, url }) {
        return url.origin === self.location.origin && isFlightRequest(request, url);
      },
      handler: new NetworkOnly(),
    },

    /**
     * Every `/media/` path but the public one, ahead of every caching rule that
     * would otherwise claim it: the bounded media cache below, and the static
     * image rule after it. See `PUBLIC_MEDIA_PREFIX`.
     *
     * "Network" here still means the browser's HTTP cache first: this
     * worker's `fetch` goes through it like the page's does. What keeps a
     * private upload out of that cache is the route's `private, no-store`, not
     * this rule.
     */
    {
      matcher({ url }) {
        return (
          url.origin === self.location.origin &&
          url.pathname.startsWith("/media/") &&
          !isPublicMedia(url.pathname)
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
          // The allowlist itself, not the rest of `/media/` minus the route
          // above: a reordering of this list must not quietly start caching
          // someone's private uploads.
          url.origin === self.location.origin && isPublicMedia(url.pathname)
        );
      },
      handler: new CacheFirst({
        cacheName: "cyclefit-media",
        plugins: [
          refusePrivateResponses,
          new ExpirationPlugin({
            maxEntries: 400,
            maxAgeSeconds: 30 * 24 * 60 * 60,
            purgeOnQuotaError: true,
          }),
        ],
      }),
    },

    /*
     * Static assets: the same bytes for every account, so a cached copy is
     * never someone else's.
     *
     * These are the identity-free rules of Serwist's `defaultCache`, kept with
     * their names, strategies and bounds; the rest of that list cached pages,
     * API responses and whatever else the origin served, and is gone. Each
     * matches the path alone, on this origin only — anything under
     * `/_next/static/` is content-hashed by the compiler, and the other
     * extensions are files in `public/`. The precache already holds every
     * chunk the build emitted; these cover what it does not, such as a chunk a
     * newer deploy references before this worker is replaced.
     */
    {
      matcher({ url }) {
        return (
          url.origin === self.location.origin &&
          /^\/_next\/static\/.+\.js$/i.test(url.pathname)
        );
      },
      handler: new CacheFirst({
        cacheName: "next-static-js-assets",
        plugins: [refusePrivateResponses, staticExpiration(64, 24 * 60 * 60)],
      }),
    },
    {
      matcher({ url }) {
        return (
          url.origin === self.location.origin &&
          /\.(?:eot|otf|ttc|ttf|woff|woff2|font\.css)$/i.test(url.pathname)
        );
      },
      handler: new StaleWhileRevalidate({
        cacheName: "static-font-assets",
        plugins: [refusePrivateResponses, staticExpiration(4, 7 * 24 * 60 * 60)],
      }),
    },
    {
      matcher({ url }) {
        return (
          url.origin === self.location.origin &&
          /\.(?:jpg|jpeg|gif|png|svg|ico|webp)$/i.test(url.pathname)
        );
      },
      handler: new StaleWhileRevalidate({
        cacheName: "static-image-assets",
        plugins: [refusePrivateResponses, staticExpiration(64, 30 * 24 * 60 * 60)],
      }),
    },
    {
      matcher({ url }) {
        return url.origin === self.location.origin && /\.js$/i.test(url.pathname);
      },
      handler: new StaleWhileRevalidate({
        cacheName: "static-js-assets",
        plugins: [refusePrivateResponses, staticExpiration(48, 24 * 60 * 60)],
      }),
    },
    {
      matcher({ url }) {
        return (
          url.origin === self.location.origin && /\.(?:css|less)$/i.test(url.pathname)
        );
      },
      handler: new StaleWhileRevalidate({
        cacheName: "static-style-assets",
        plugins: [refusePrivateResponses, staticExpiration(32, 24 * 60 * 60)],
      }),
    },

    /**
     * Everything else on this origin: the network, and nothing kept.
     *
     * HTML fetched outside a navigation, the manifest, a route handler outside
     * `/api/` — none of it is known to be the same for every account, so none
     * of it is stored. Stated as a route rather than left unmatched so the
     * rule is visible here, and so a caching rule appended after it can never
     * match first.
     *
     * Other origins match nothing and go to the network untouched: the app
     * loads nothing cross-origin at runtime, and a response from another
     * origin is not this worker's to vouch for.
     */
    {
      matcher({ url }) {
        return url.origin === self.location.origin;
      },
      handler: new NetworkOnly(),
    },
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

/**
 * Deletes the caches earlier workers wrote, and any private entry an earlier
 * worker left in the media cache.
 *
 * On activation rather than install, so the worker being replaced — which
 * still reads those caches — keeps working until this one takes over. Nothing
 * outside Cache Storage is touched. A name that is not there deletes as a
 * no-op, which is every activation after the first.
 *
 * Every delete runs, and every one the browser refuses is reported on its own
 * rather than swallowed: `allSettled` waits for all of them and hands back each
 * failure, where `Promise.all` would have surfaced only the first. The
 * activation itself never fails over it; the next deploy's worker asks again.
 */
self.addEventListener("activate", (event) => {
  event.waitUntil(
    Promise.allSettled([
      ...RETIRED_CACHE_NAMES.map((name) => caches.delete(name)),
      evictPrivateMedia(),
    ]).then((results) => {
      reportRefusals(results, "Could not delete a retired cache");
    }),
  );
});

/**
 * Removes every `cyclefit-media` entry outside the public prefix; see
 * `PUBLIC_MEDIA_PREFIX`.
 *
 * The cache itself stays — its exercise animations are still good and are the
 * offline library. But a worker from before the allowlist excluded the private
 * prefix by a raw string test, so an oddly spelled upload (`%69nspirations`, a
 * doubled slash) could have been stored here, and cache-first serves a stored
 * entry without asking the server whose it is. Checked on every activation
 * rather than once: it costs one pass over at most 400 keys.
 */
async function evictPrivateMedia(): Promise<void> {
  let cache: Cache;
  let stale: Request[];

  // Reading the cache is a different failure from a refused delete, and is
  // reported as one: the retired-cache message would point at the wrong list.
  try {
    if (!(await caches.has("cyclefit-media"))) return;
    cache = await caches.open("cyclefit-media");
    stale = (await cache.keys()).filter(
      (request) => !isPublicMedia(new URL(request.url).pathname),
    );
  } catch (error: unknown) {
    console.warn("Could not read the media cache to evict private entries", error);
    return;
  }

  reportRefusals(
    await Promise.allSettled(stale.map((request) => cache.delete(request))),
    "Could not delete a private media entry",
  );
}

/** One warning per rejected delete, so none hides behind another. */
function reportRefusals(results: PromiseSettledResult<unknown>[], message: string) {
  for (const result of results) {
    if (result.status === "rejected") console.warn(message, result.reason);
  }
}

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

/**
 * Whether a notification URL stays on this app.
 *
 * Starting with `/` is not enough: `//evil.example` and `/\evil.example` both do
 * and both resolve to another origin. The URL is resolved against the worker's
 * own origin and the result compared, which is what a tap will do with it.
 */
function isAppUrl(url: string): boolean {
  if (!url.startsWith("/")) return false;

  try {
    return new URL(url, self.location.origin).origin === self.location.origin;
  } catch {
    return false;
  }
}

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
    !isAppUrl(record.url)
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
  const candidate =
    typeof data === "object" &&
    data !== null &&
    typeof (data as { url?: unknown }).url === "string"
      ? (data as { url: string }).url
      : "/today";
  // Checked again where the tap lands: the notification may have been shown by
  // an older worker that accepted what this one refuses.
  const url = isAppUrl(candidate) ? candidate : "/today";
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

/**
 * The one announcement waiting to fire. A new deadline replaces it (a restart or
 * a ±15 s change moves the end of the rest, and the old time is no longer true),
 * and the page can withdraw it when the set that began the rest is unticked.
 */
let pendingRestTimer: ReturnType<typeof setTimeout> | null = null;

function clearPendingRest(): void {
  if (pendingRestTimer === null) return;
  clearTimeout(pendingRestTimer);
  pendingRestTimer = null;
}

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

  // Sent by the page when it is safe to swap builds. Handled here as well as by
  // Serwist's own listener so the update applies whichever of the two answers.
  if ((data as { type?: unknown }).type === "SKIP_WAITING") {
    void self.skipWaiting();
    return;
  }

  if (isShellProbeRequest(data)) {
    const port = event.ports[0];
    // No port is a caller that cannot hear the answer; there is nothing to do
    // and nothing to report it to.
    if (port === undefined) return;

    event.waitUntil(answerShellProbe(data.id, port));
    return;
  }

  const message = data as { type?: unknown; at?: unknown; title?: unknown };
  if (message.type === "cancel-rest-notification") {
    clearPendingRest();
    return;
  }
  if (message.type !== "schedule-rest-notification") return;
  if (typeof message.at !== "number" || typeof message.title !== "string") return;

  const delay = message.at - Date.now();
  // A deadline already past has nothing to announce, and one an hour out is a
  // clock that disagrees with ours rather than a rest anybody is taking.
  if (delay <= 0 || delay > MAX_REST_NOTIFICATION_DELAY_MS) return;

  const title = message.title;

  clearPendingRest();
  pendingRestTimer = setTimeout(() => {
    pendingRestTimer = null;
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
