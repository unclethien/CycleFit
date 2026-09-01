import { defaultCache } from "@serwist/next/worker";
import type { PrecacheEntry, SerwistGlobalConfig } from "serwist";
import { NetworkOnly, Serwist } from "serwist";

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
     * `fallbacks` below cannot do this on its own. It attaches to a route's
     * handler, and `defaultCache` never matches a navigation — its page rule
     * tests `request.headers.get("Content-Type")`, a RESPONSE header that a
     * navigation request does not carry. So navigations ran no handler at all
     * and `/history`, `/plan` and `/library` failed offline with ERR_FAILED
     * instead of rendering `/~offline`, which is precisely what PWA.md §2 says
     * the fallback document is for.
     *
     * `NetworkOnly` rather than a caching strategy, on purpose: PWA.md §2 keeps
     * the precached shell as the ONLY offline document source, and caching
     * arbitrary HTML would add a second, silent one — the same argument the
     * `/api/` rule above makes about stale JSON. Nothing is lost by not caching
     * these: they are server-rendered and their data lives behind the network,
     * so a cached copy could not function offline anyway.
     *
     * The precached shells are NOT excluded here, because they do not need to
     * be: the precache route is matched before any `runtimeCaching` route, so
     * `/today` and `/workout` are still served from the cache offline. That
     * ordering is what the sibling e2e test asserts — an exclusion here would be
     * belt-and-braces that no test could distinguish, and it was removed for
     * that reason.
     */
    {
      matcher({ request, url }) {
        return url.origin === self.location.origin && request.mode === "navigate";
      },
      handler: new NetworkOnly(),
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
