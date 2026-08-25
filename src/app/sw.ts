import { defaultCache } from "@serwist/next/worker";
import type { PrecacheEntry, SerwistGlobalConfig } from "serwist";
import { Serwist } from "serwist";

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

const serwist = new Serwist({
  // `__SW_MANIFEST` is injected at build time and is undefined in a dev build
  // where the SW is disabled; an empty list is the correct "nothing precached".
  precacheEntries: self.__SW_MANIFEST ?? [],
  // A half-updated app — new shell, old chunks — is worse than a brief reload,
  // so a new worker takes over immediately rather than waiting for every tab.
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: true,
  runtimeCaching: defaultCache,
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

/**
 * PWA.md §2 "What is NOT cached": `/api/*` is never served from the SW cache.
 *
 * Offline reads come from Dexie (Phase 3), so there is exactly one offline data
 * source to reason about. A stale SW-cached JSON body would be a second, silent
 * one — and for auth endpoints it would be a security problem outright.
 *
 * This runs before Serwist's own listeners are registered below, so returning
 * without calling `respondWith` hands the request to the network, unhandled.
 */
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin === self.location.origin && url.pathname.startsWith("/api/")) {
    event.respondWith(fetch(event.request));
  }
});

serwist.addEventListeners();
