import { defaultCache } from "@serwist/next/worker";
import type { PrecacheEntry, SerwistGlobalConfig } from "serwist";
import { CacheFirst, ExpirationPlugin, NetworkOnly, Serwist } from "serwist";

/**
 * Service worker (PWA.md §2).
 *
 * Compiled to public/sw.js by @serwist/next. The precache manifest is injected
 * as `self.__SW_MANIFEST`; next.config.ts adds `/~offline` and `/today` with an
 * explicit git-SHA revision so every deploy invalidates the shell atomically
 * rather than leaving a stale one cached.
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

const serwist = new Serwist({
  // `__SW_MANIFEST` is injected at build time and is undefined in a dev build
  // where the SW is disabled; an empty list is the correct "nothing precached".
  precacheEntries: self.__SW_MANIFEST ?? [],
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
