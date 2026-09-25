import "fake-indexeddb/auto";

import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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

/**
 * The first identity-free caching rule. Everything that must win over a
 * caching rule has to be registered before it.
 */
const FIRST_STATIC_RULE = 'cacheName: "next-static-js-assets"';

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

  it("puts that route ahead of every caching rule, where order decides", () => {
    const text = source();
    const exclusion = text.indexOf("new NetworkOnly()");
    const caching = text.indexOf(FIRST_STATIC_RULE);

    expect(exclusion).toBeGreaterThan(-1);
    expect(caching).toBeGreaterThan(-1);
    // Behind a caching rule, a matching `/api/` GET would be cached first and
    // the exclusion would never run.
    expect(exclusion).toBeLessThan(caching);
  });
});

describe("service worker document navigation", () => {
  it("keeps non-precached documents out of the runtime response cache", () => {
    const text = source();
    const documentRoute = text.indexOf('request.mode === "navigate"');
    // The navigation rule's own handler, and nothing past it: the rules after
    // it are NetworkOnly too, so a slice running on to the static rules would
    // stay green if this handler became a caching strategy.
    const nextRule = text.indexOf("matcher(", documentRoute);
    const caching = text.indexOf(FIRST_STATIC_RULE);

    expect(documentRoute).toBeGreaterThan(-1);
    expect(nextRule).toBeGreaterThan(documentRoute);
    expect(caching).toBeGreaterThan(-1);
    expect(text.slice(documentRoute, nextRule)).toContain("handler: new NetworkOnly()");
    expect(documentRoute).toBeLessThan(caching);
  });
});

describe("service worker media caching", () => {
  it("serves public media cache-first, bounded, ahead of the static rules", () => {
    const text = source();
    const exclusion = text.indexOf("!isPublicMedia(url.pathname)");
    const media = text.indexOf('cacheName: "cyclefit-media"');
    const caching = text.indexOf(FIRST_STATIC_RULE);

    expect(media).toBeGreaterThan(-1);

    // Ahead of the static rules for the same reason the /api/ exclusion is:
    // first match wins, and the image rule would otherwise claim the stills.
    expect(media).toBeLessThan(caching);

    const entry = text.slice(exclusion, caching);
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
   *
   * So the worker names what is public rather than what is private: the server
   * decides privacy on the percent-decoded segment, and a denylist tested
   * against the raw path misses `/media/%69nspirations/…`.
   */
  it("keeps everything under /media/ but the public prefix out of every cache", () => {
    const text = source();
    const constant = text.indexOf('PUBLIC_MEDIA_PREFIX = "/media/exercises/"');
    const exclusion = text.indexOf("!isPublicMedia(url.pathname)");
    const media = text.indexOf('cacheName: "cyclefit-media"');
    const caching = text.indexOf(FIRST_STATIC_RULE);

    expect(constant).toBeGreaterThan(-1);
    // Ahead of the media cache and of the static image rule.
    expect(exclusion).toBeGreaterThan(-1);
    expect(exclusion).toBeLessThan(media);
    expect(text.slice(exclusion, media)).toContain("new NetworkOnly()");
    expect(exclusion).toBeLessThan(caching);
  });

  it("leaves the /api/ exclusion ahead of it", () => {
    const text = source();

    // PWA.md §2 "What is NOT cached" is unchanged by adding a cached
    // route: /media/ is not under /api/, and the API exclusion still matches
    // first regardless.
    expect(text.indexOf("new NetworkOnly()")).toBeLessThan(
      text.indexOf('cacheName: "cyclefit-media"'),
    );
  });
});

/* -------------------------------------------------------------------------- */
/* The worker, run                                                            */
/* -------------------------------------------------------------------------- */

/**
 * The compiled rules, exercised rather than read.
 *
 * The worker module is evaluated in a stand-in for its global scope: an
 * in-memory Cache Storage, a network that answers every request, and a listener
 * registry. Requests are then dispatched to the real `fetch` listener Serwist
 * registered, so what is asserted is what Serwist's router and strategies do
 * with this worker's rule list — including which rule wins — and not what the
 * source looks like.
 *
 * Document navigations are not covered here: Node's `Request` refuses
 * `mode: "navigate"`, so those stay pinned by the source checks above and by
 * the e2e suite.
 */

const ORIGIN = "https://cyclefit.test";

/**
 * Every cache Serwist's `defaultCache` writes, from the compiled list earlier
 * workers spread into their routes (out of `public/sw.js`, not a guess).
 */
const DEFAULT_CACHE_NAMES = [
  "google-fonts-webfonts",
  "google-fonts-stylesheets",
  "static-font-assets",
  "static-image-assets",
  "next-static-js-assets",
  "next-image",
  "static-audio-assets",
  "static-video-assets",
  "static-js-assets",
  "static-style-assets",
  "next-data",
  "static-data-assets",
  "apis",
  "pages-rsc-prefetch",
  "pages-rsc",
  "pages",
  "others",
  "cross-origin",
];

/**
 * `RETIRED_CACHE_NAMES`, read out of the worker source.
 *
 * Read rather than restated: the worker exports nothing (an `export` in a
 * classic worker script is a syntax error), and a copy here could drift from
 * the list the worker actually deletes without either side noticing.
 */
function retiredCacheNames(): string[] {
  const list = /const RETIRED_CACHE_NAMES = \[([^\]]*)\]/.exec(source());
  if (list?.[1] === undefined)
    throw new Error("RETIRED_CACHE_NAMES not found in sw.ts");
  return [...list[1].matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? "");
}

/** Every cache name a rule in the worker source still writes. */
function cacheNamesInUse(): string[] {
  return [...source().matchAll(/cacheName: "([^"]+)"/g)].map((match) => match[1] ?? "");
}

function keyOf(request: RequestInfo | URL): string {
  if (request instanceof Request) return request.url;
  return new URL(String(request), ORIGIN).href;
}

/** Exact-URL matching is all these routes need: none of them varies. */
class MemoryCache {
  readonly entries = new Map<string, Response>();

  match(request: RequestInfo | URL): Promise<Response | undefined> {
    return Promise.resolve(this.entries.get(keyOf(request))?.clone());
  }

  put(request: RequestInfo | URL, response: Response): Promise<void> {
    this.entries.set(keyOf(request), response.clone());
    return Promise.resolve();
  }

  delete(request: RequestInfo | URL): Promise<boolean> {
    return Promise.resolve(this.entries.delete(keyOf(request)));
  }

  keys(): Promise<Request[]> {
    return Promise.resolve([...this.entries.keys()].map((url) => new Request(url)));
  }
}

class MemoryCacheStorage {
  readonly caches = new Map<string, MemoryCache>();

  open(name: string): Promise<MemoryCache> {
    let cache = this.caches.get(name);
    if (cache === undefined) {
      cache = new MemoryCache();
      this.caches.set(name, cache);
    }
    return Promise.resolve(cache);
  }

  has(name: string): Promise<boolean> {
    return Promise.resolve(this.caches.has(name));
  }

  delete(name: string): Promise<boolean> {
    return Promise.resolve(this.caches.delete(name));
  }

  keys(): Promise<string[]> {
    return Promise.resolve([...this.caches.keys()]);
  }

  async match(
    request: RequestInfo | URL,
    options?: MultiCacheQueryOptions,
  ): Promise<Response | undefined> {
    const names =
      options?.cacheName === undefined ? [...this.caches.keys()] : [options.cacheName];
    for (const name of names) {
      const hit = await this.caches.get(name)?.match(request);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }

  /** `cache name → URLs`, for the caches that hold anything at all. */
  contents(): Record<string, string[]> {
    const contents: Record<string, string[]> = {};
    for (const [name, cache] of this.caches) {
      if (cache.entries.size > 0) contents[name] = [...cache.entries.keys()];
    }
    return contents;
  }

  clear(): void {
    this.caches.clear();
  }
}

type Listener = (event: unknown) => void;

/**
 * Stands in for `ExtendableEvent` and `FetchEvent`, which Node does not have.
 * Serwist's strategies check `instanceof FetchEvent` before they will use an
 * event, so the stand-in has to be a class the globals point at.
 */
class WorkerEvent {
  constructor(readonly type: string) {}
}

const storage = new MemoryCacheStorage();
const listeners = new Map<string, Listener[]>();

/** What the server would send, typed the way the real one types it. */
function networkResponse(request: Request): Response {
  const { pathname } = new URL(request.url);
  const type =
    request.headers.get("RSC") === "1"
      ? "text/x-component"
      : /\.js$/.test(pathname)
        ? "text/javascript"
        : /\.css$/.test(pathname)
          ? "text/css"
          : /\.png$/.test(pathname)
            ? "image/png"
            : /\.woff2$/.test(pathname)
              ? "font/woff2"
              : "text/html; charset=utf-8";

  return new Response(`network ${request.url}`, {
    status: 200,
    headers: { "content-type": type },
  });
}

const network = vi.fn((input: RequestInfo | URL) =>
  Promise.resolve(
    networkResponse(input instanceof Request ? input : new Request(input)),
  ),
);

/**
 * Dispatches one event to every listener of its type, then waits for all the
 * work the listeners extended it with — including work added while waiting,
 * which is how a strategy's cache write arrives.
 */
async function dispatch(type: string, extra: Record<string, unknown> = {}) {
  const pending: Promise<unknown>[] = [];
  let responded: Promise<Response> | undefined;

  const event = Object.assign(new WorkerEvent(type), extra, {
    waitUntil(promise: Promise<unknown>) {
      pending.push(promise);
    },
    respondWith(response: Response | Promise<Response>) {
      responded = Promise.resolve(response);
    },
  });

  for (const listener of listeners.get(type) ?? []) listener(event);

  const outcome =
    responded === undefined
      ? undefined
      : await responded.then(
          (response) => ({ ok: true as const, body: response }),
          (error: unknown) => ({ ok: false as const, error }),
        );

  const failures: unknown[] = [];
  for (let settled = 0; settled < pending.length;) {
    const batch = pending.slice(settled);
    settled = pending.length;
    for (const result of await Promise.allSettled(batch)) {
      if (result.status === "rejected") failures.push(result.reason);
    }
  }

  return { handled: responded !== undefined, outcome, failures };
}

function fetchThroughWorker(path: string, init?: RequestInit) {
  const request = new Request(new URL(path, ORIGIN), init);
  return dispatch("fetch", {
    request,
    clientId: "",
    resultingClientId: "",
    preloadResponse: Promise.resolve(undefined),
  });
}

/** Everything cached, anywhere, under any name. */
function everythingCached(): string[] {
  return Object.values(storage.contents()).flat();
}

beforeAll(async () => {
  const registration = {
    scope: `${ORIGIN}/`,
    navigationPreload: {
      enable: () => Promise.resolve(),
      setHeaderValue: () => Promise.resolve(),
    },
    showNotification: () => Promise.resolve(),
  };

  /*
   * The worker is only ever compiled for production, and what it does there is
   * the question. Serwist reads the mode when its modules load — some of its
   * exports differ outside production — so it is set before the import.
   */
  vi.stubEnv("NODE_ENV", "production");
  vi.stubGlobal("self", globalThis);
  vi.stubGlobal("ExtendableEvent", WorkerEvent);
  vi.stubGlobal("FetchEvent", WorkerEvent);
  vi.stubGlobal("__WB_DISABLE_DEV_LOGS", true);
  vi.stubGlobal("location", new URL(`${ORIGIN}/sw.js`));
  vi.stubGlobal("registration", registration);
  vi.stubGlobal("caches", storage);
  vi.stubGlobal("fetch", network);
  vi.stubGlobal("skipWaiting", () => Promise.resolve());
  vi.stubGlobal("clients", {
    claim: () => Promise.resolve(),
    matchAll: () => Promise.resolve([]),
  });
  vi.stubGlobal("addEventListener", (type: string, listener: Listener) => {
    listeners.set(type, [...(listeners.get(type) ?? []), listener]);
  });

  await import("@/app/sw");
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

beforeEach(() => {
  storage.clear();
  network.mockClear();
  network.mockImplementation((input: RequestInfo | URL) =>
    Promise.resolve(
      networkResponse(input instanceof Request ? input : new Request(input)),
    ),
  );
});

describe("service worker rules, run: nothing private is stored", () => {
  /**
   * A flight payload is the rendered page for one person: their settings, their
   * cycle, their coach thread. Cache Storage is shared by every account on this
   * browser, so a stored payload is one account's page waiting to be served to
   * the next.
   */
  it.each([
    ["a full flight request", { RSC: "1" }],
    ["a prefetch flight request", { RSC: "1", "Next-Router-Prefetch": "1" }],
    [
      "a segment prefetch",
      {
        RSC: "1",
        "Next-Router-Prefetch": "1",
        "Next-Router-Segment-Prefetch": "/_tree",
      },
    ],
  ])("answers %s from the network and stores nothing", async (_name, headers) => {
    const result = await fetchThroughWorker("/settings?_rsc=a1b2c", { headers });

    expect(result.handled).toBe(true);
    expect(result.outcome?.ok).toBe(true);
    expect(network).toHaveBeenCalledTimes(1);
    expect(storage.contents()).toEqual({});
  });

  it("treats the flight marker in the URL as a flight request on its own", async () => {
    await fetchThroughWorker("/plan/5f6e?_rsc=a1b2c");

    expect(network).toHaveBeenCalledTimes(1);
    expect(storage.contents()).toEqual({});
  });

  it("never answers a flight request out of a cache, offline included", async () => {
    // What an earlier worker could have left behind for another account.
    const stale = await storage.open("pages-rsc");
    const url = `${ORIGIN}/settings?_rsc=a1b2c`;
    await stale.put(url, new Response("someone else's settings"));
    network.mockRejectedValue(new TypeError("Failed to fetch"));

    const result = await fetchThroughWorker(url, { headers: { RSC: "1" } });

    // The failure reaches the router, which falls back to a document load.
    expect(result.outcome?.ok).toBe(false);
  });

  it("stores no HTML fetched outside a navigation", async () => {
    const result = await fetchThroughWorker("/settings", {
      headers: { "Content-Type": "text/html", Accept: "text/html" },
    });

    expect(result.outcome?.ok).toBe(true);
    expect(storage.contents()).toEqual({});
  });

  it.each(["/settings/security", "/manifest.webmanifest", "/stats?tab=history"])(
    "sends any other same-origin GET, %s, to the network and stores nothing",
    async (path) => {
      const result = await fetchThroughWorker(path);

      expect(result.handled).toBe(true);
      expect(result.outcome?.ok).toBe(true);
      expect(storage.contents()).toEqual({});
    },
  );

  it("stores no API response, even one that looks like a flight or a script", async () => {
    await fetchThroughWorker("/api/settings?_rsc=a1b2c", { headers: { RSC: "1" } });
    await fetchThroughWorker("/api/export.js");

    expect(storage.contents()).toEqual({});
  });

  /**
   * The flight rule's own job: a payload on a path a static rule would match.
   * Every other flight case above would also be stopped by the catch-all, so
   * without these the rule could go and nothing here would notice.
   */
  it.each([
    ["/plan/x.png", { RSC: "1" }],
    ["/plan/x.js", { RSC: "1", "Next-Router-Prefetch": "1" }],
    ["/plan/x.js?_rsc=a1b2c", {}],
    ["/settings/a.css?_rsc=a1b2c", {}],
  ])(
    "stores no flight payload for %s, though its path looks static",
    async (path, headers) => {
      const result = await fetchThroughWorker(path, { headers });

      expect(result.outcome?.ok).toBe(true);
      expect(network).toHaveBeenCalledTimes(1);
      expect(storage.contents()).toEqual({});
    },
  );

  /**
   * The server decides privacy on the percent-decoded first segment, so
   * anything but the literal public prefix could be someone's upload: an
   * encoded spelling, a doubled slash, another case, a prefix nobody serves.
   */
  it.each([
    "/media/inspirations/entry-1/frame.png",
    "/media/%69nspirations/entry-1/frame.png",
    "/media//inspirations/entry-1/frame.png",
    "/media/Inspirations/entry-1/frame.png",
    "/media/unknown/frame.png",
  ])("stores no media outside the public prefix: %s", async (path) => {
    const result = await fetchThroughWorker(path);

    expect(result.outcome?.ok).toBe(true);
    expect(storage.contents()).toEqual({});
  });

  /**
   * A response that says it is not for sharing is not shared, whatever its
   * path looks like: the second guard behind every caching rule, for a private
   * route that ever ends up matching one.
   */
  it.each(
    [
      "/media/exercises/5f6e/bench.mp4",
      "/_next/static/chunks/app-3f2a.js",
      "/_next/static/media/inter-latin.woff2",
      "/plan/5f6e.png",
      "/plan/5f6e.js",
      "/_next/static/chunks/app-3f2a.css",
    ].flatMap((path) =>
      ["private, max-age=86400", "no-store", "private, no-cache, no-store"].map(
        (cacheControl) => [path, cacheControl] as const,
      ),
    ),
  )("stores no %s answered with Cache-Control: %s", async (path, cacheControl) => {
    network.mockImplementation(() =>
      Promise.resolve(
        new Response("someone's own bytes", {
          status: 200,
          headers: { "cache-control": cacheControl },
        }),
      ),
    );

    const result = await fetchThroughWorker(path);

    expect(result.outcome?.ok).toBe(true);
    expect(storage.contents()).toEqual({});
  });

  it.each(["/icons/missing.png", "/_next/static/chunks/gone.js"])(
    "stores no error response for %s",
    async (path) => {
      network.mockImplementation(() =>
        Promise.resolve(new Response("Not found", { status: 404 })),
      );

      await fetchThroughWorker(path);

      expect(storage.contents()).toEqual({});
    },
  );

  it("caches nothing from another origin", async () => {
    await fetchThroughWorker("https://fonts.googleapis.com/css2?family=Inter");
    await fetchThroughWorker("https://cdn.example.com/widget.js");

    expect(storage.contents()).toEqual({});
  });
});

describe("service worker rules, run: static assets still cache", () => {
  it.each([
    ["/_next/static/chunks/app-3f2a.js", "next-static-js-assets"],
    ["/_next/static/media/inter-latin.woff2", "static-font-assets"],
    ["/icons/icon-192.png", "static-image-assets"],
    ["/_next/static/chunks/app-3f2a.css", "static-style-assets"],
    ["/media/exercises/bench-press.mp4", "cyclefit-media"],
    [
      "/media/exercises/0b7c2f5e-1c9a-4d2e-9f00-3a1b2c3d4e5f/c42ba6b-bench.gif",
      "cyclefit-media",
    ],
  ])("keeps %s in %s", async (path, cacheName) => {
    await fetchThroughWorker(path);

    expect(storage.contents()).toEqual({ [cacheName]: [`${ORIGIN}${path}`] });
  });

  it("puts nothing but static assets anywhere, after a mixed session", async () => {
    await fetchThroughWorker("/_next/static/chunks/app-3f2a.js");
    await fetchThroughWorker("/settings?_rsc=a1b2c", { headers: { RSC: "1" } });
    await fetchThroughWorker("/coach", { headers: { RSC: "1" } });
    await fetchThroughWorker("/inspiration");
    await fetchThroughWorker("/icons/icon-192.png");

    expect(everythingCached().sort()).toEqual([
      `${ORIGIN}/_next/static/chunks/app-3f2a.js`,
      `${ORIGIN}/icons/icon-192.png`,
    ]);
  });
});

describe("service worker activation", () => {
  /**
   * Both directions of drift: a `defaultCache` name dropped from the list
   * stays on the device with whatever it held, and a name the worker still
   * writes would be emptied on every activation.
   */
  it("retires exactly the default cache names no rule still writes", () => {
    const inUse = cacheNamesInUse();

    expect(inUse).toContain("cyclefit-media");
    expect([...retiredCacheNames()].sort()).toEqual(
      DEFAULT_CACHE_NAMES.filter((name) => !inUse.includes(name)).sort(),
    );
  });

  it("deletes exactly the caches this worker no longer uses", async () => {
    const kept = [
      `serwist-precache-v2-${ORIGIN}/`,
      ...cacheNamesInUse(),
      // Not the worker's to judge: a name it never wrote survives.
      "someone-elses-cache",
    ];
    for (const name of [...retiredCacheNames(), ...kept]) {
      const cache = await storage.open(name);
      await cache.put(`${ORIGIN}/seed/${name}`, new Response("seed"));
    }

    const activation = await dispatch("activate");

    expect(activation.failures).toEqual([]);
    expect((await storage.keys()).sort()).toEqual([...kept].sort());
  });

  /**
   * The media cache is kept, but not everything in it is public. A worker from
   * before the allowlist decided privacy with a denylist on the raw path, so an
   * oddly spelled upload could have been stored here, and cache-first would go
   * on serving it without asking the server whose it is.
   */
  it("empties the media cache of everything outside the public prefix", async () => {
    const media = await storage.open("cyclefit-media");
    const publicKeys = [
      `${ORIGIN}/media/exercises/0b7c2f5e-1c9a-4d2e-9f00-3a1b2c3d4e5f/c42ba6b-bench.gif`,
      `${ORIGIN}/media/exercises/bench-press.mp4`,
    ];
    const privateKeys = [
      `${ORIGIN}/media/%69nspirations/entry-1/frame.png`,
      `${ORIGIN}/media/Inspirations/entry-1/frame.png`,
      `${ORIGIN}/media//inspirations/entry-1/frame.png`,
      `${ORIGIN}/media/inspirations/entry-1/frame.png?v=2`,
      `${ORIGIN}/media/unknown/frame.png`,
    ];
    for (const key of [...publicKeys, ...privateKeys]) {
      await media.put(key, new Response("bytes"));
    }

    const activation = await dispatch("activate");

    expect(activation.failures).toEqual([]);
    expect([...media.entries.keys()].sort()).toEqual([...publicKeys].sort());
  });

  /**
   * One refused delete must not hide another: each is reported, every other
   * delete still runs, and the activation itself does not fail over it.
   */
  it("reports every delete the browser refuses and still does the rest", async () => {
    const [first, second, ...rest] = retiredCacheNames();
    if (first === undefined || second === undefined) {
      throw new Error("RETIRED_CACHE_NAMES has fewer than two names");
    }
    for (const name of [first, second, ...rest]) await storage.open(name);
    const media = await storage.open("cyclefit-media");
    await media.put(
      `${ORIGIN}/media/inspirations/entry-1/frame.png`,
      new Response("x"),
    );

    const refused = new Set([first, second]);
    const realDelete = storage.delete.bind(storage);
    const deleteSpy = vi
      .spyOn(storage, "delete")
      .mockImplementation((name: string) =>
        refused.has(name)
          ? Promise.reject(new Error(`refused ${name}`))
          : realDelete(name),
      );
    const entryDelete = vi
      .spyOn(media, "delete")
      .mockRejectedValue(new Error("refused a media entry"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    try {
      const activation = await dispatch("activate");

      expect(activation.failures).toEqual([]);
      const reported = warn.mock.calls.map((call) => String(call[1]));
      expect(reported).toEqual(
        expect.arrayContaining([
          `Error: refused ${first}`,
          `Error: refused ${second}`,
          "Error: refused a media entry",
        ]),
      );
      expect(reported).toHaveLength(3);
      // The refused two are still there; every other retired name is gone.
      const left = await storage.keys();
      expect(
        retiredCacheNames()
          .filter((name) => left.includes(name))
          .sort(),
      ).toEqual([first, second].sort());
      expect(left).toContain("cyclefit-media");
    } finally {
      deleteSpy.mockRestore();
      entryDelete.mockRestore();
      warn.mockRestore();
    }
  });

  /**
   * A media cache that cannot be read is its own failure, reported as such: the
   * retired-cache message would send whoever reads the log to the wrong list.
   */
  it("reports a media cache it cannot read under its own message", async () => {
    await storage.open("cyclefit-media");
    const realOpen = storage.open.bind(storage);
    const openSpy = vi
      .spyOn(storage, "open")
      .mockImplementation((name: string) =>
        name === "cyclefit-media"
          ? Promise.reject(new Error("media cache unreadable"))
          : realOpen(name),
      );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    try {
      const activation = await dispatch("activate");

      expect(activation.failures).toEqual([]);
      expect(warn.mock.calls.map((call) => [String(call[0]), String(call[1])])).toEqual(
        [
          [
            "Could not read the media cache to evict private entries",
            "Error: media cache unreadable",
          ],
        ],
      );
    } finally {
      openSpy.mockRestore();
      warn.mockRestore();
    }
  });

  it("activates cleanly on a browser that never had those caches", async () => {
    await storage.open("cyclefit-media");

    const activation = await dispatch("activate");

    // Deleting a name that is not there is a no-op, not a failed activation.
    expect(activation.failures).toEqual([]);
    expect(await storage.keys()).toContain("cyclefit-media");
  });
});
