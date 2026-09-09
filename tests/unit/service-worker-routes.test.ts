import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * How `/api/*` is excluded from the service worker cache.
 *
 * The exclusion used to be a hand-rolled `fetch` listener registered before
 * Serwist's, with a comment asserting that running first meant the other
 * listener would not also handle the event. That is not how `fetch` listeners
 * work — every listener receives every `FetchEvent`. So `defaultCache`'s
 * NetworkFirst rule for same-origin `/api/` GETs also ran and called
 * `respondWith` on an already-answered event, throwing `InvalidStateError` once
 * per API request. The response still arrived from the first handler, so
 * nothing user-visible broke and no test noticed.
 *
 * Routes, unlike listeners, are ordered and exclusive: first match wins. That
 * is the property this file pins, and it is pinned against the source because
 * the failure is an uncaught exception inside a worker — Playwright exposes no
 * service-worker exception event to assert on, so an e2e test cannot tell the
 * two shapes apart. Verified by reverting to the old shape: this goes red,
 * every e2e test stays green.
 */

const SOURCE = "src/app/sw.ts";

function source(): string {
  return readFileSync(SOURCE, "utf8");
}

describe("service worker /api exclusion", () => {
  it("registers no fetch listener of its own", () => {
    expect(source()).not.toMatch(/addEventListener\(\s*["']fetch["']/);
  });

  it("expresses the exclusion as a NetworkOnly route", () => {
    const text = source();

    expect(text).toContain("NetworkOnly");
    expect(text).toMatch(/pathname\.startsWith\(\s*["']\/api\/["']\s*\)/);
  });

  it("puts that route ahead of the default cache, where order decides", () => {
    const text = source();
    const exclusion = text.indexOf("new NetworkOnly()");
    const defaults = text.indexOf("...defaultCache");

    expect(exclusion).toBeGreaterThan(-1);
    expect(defaults).toBeGreaterThan(-1);
    // Behind defaultCache the NetworkFirst rule for `/api/` GETs would match
    // first and the exclusion would never run.
    expect(exclusion).toBeLessThan(defaults);
  });
});

describe("service worker document navigation", () => {
  it("keeps non-precached documents out of the runtime response cache", () => {
    const text = source();
    const documentRoute = text.indexOf('request.mode === "navigate"');
    const defaults = text.indexOf("...defaultCache");

    expect(documentRoute).toBeGreaterThan(-1);
    expect(defaults).toBeGreaterThan(-1);
    expect(text.slice(documentRoute, defaults)).toContain("new NetworkOnly()");
    expect(documentRoute).toBeLessThan(defaults);
  });
});

describe("service worker media caching", () => {
  it("serves /media/ cache-first, bounded, ahead of the default cache", () => {
    const text = source();
    const media = text.indexOf('pathname.startsWith("/media/")');
    const defaults = text.indexOf("...defaultCache");

    expect(media).toBeGreaterThan(-1);

    // Ahead of defaultCache for the same reason the /api/ exclusion is: first
    // match wins, and defaultCache has its own opinion about images.
    expect(media).toBeLessThan(defaults);

    const entry = text.slice(media, defaults);
    expect(entry).toContain("new CacheFirst(");
    // Unbounded is the failure mode worth pinning: a full library of animations
    // is around 140 MB and would evict the app shell before the browser
    // evicted it.
    expect(entry).toContain("maxEntries: 400");
    expect(entry).toContain("maxAgeSeconds: 30 * 24 * 60 * 60");
  });

  /**
   * PWA.md §2 allows cache-first for `/media/` because dataset animations are
   * the same bytes for everyone. Inspiration uploads are not: the route serves
   * them only to their owner, and a cache hit answers with no request at all —
   * so a cached private upload would keep being served to this browser after a
   * sign-out, and to whoever signed in next on the same device.
   */
  it("keeps private uploads out of every cache", () => {
    const text = source();
    const constant = text.indexOf('PRIVATE_MEDIA_PREFIX = "/media/inspirations/"');
    const exclusion = text.indexOf("url.pathname.startsWith(PRIVATE_MEDIA_PREFIX)");
    const media = text.indexOf('pathname.startsWith("/media/")');
    const defaults = text.indexOf("...defaultCache");

    expect(constant).toBeGreaterThan(-1);
    // Ahead of the media cache and of defaultCache, which has its own opinion
    // about images and video.
    expect(exclusion).toBeGreaterThan(-1);
    expect(exclusion).toBeLessThan(media);
    expect(text.slice(exclusion, media)).toContain("new NetworkOnly()");
    expect(exclusion).toBeLessThan(defaults);
  });

  it("excludes the prefix in the media matcher too, not only by route order", () => {
    const text = source();
    const media = text.indexOf('pathname.startsWith("/media/")');
    const defaults = text.indexOf("...defaultCache");

    // Route order already excludes it; stating it again means a reordering of
    // the list cannot quietly start caching someone's uploads.
    expect(text.slice(media, defaults)).toContain(
      "!url.pathname.startsWith(PRIVATE_MEDIA_PREFIX)",
    );
  });

  it("leaves the /api/ exclusion ahead of it", () => {
    const text = source();

    // PWA.md §2 "What is NOT cached" is unchanged by adding a cached
    // route: /media/ is not under /api/, and the API exclusion still matches
    // first regardless.
    expect(text.indexOf("new NetworkOnly()")).toBeLessThan(
      text.indexOf('pathname.startsWith("/media/")'),
    );
  });
});
