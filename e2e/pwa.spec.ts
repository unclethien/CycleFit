import { expect, test, type Page } from "@playwright/test";

/** What the worker replies with; `src/lib/offline/shell-probe-protocol.ts`. */
type ProbeEntry = { url: string; kind: "route" | "script" | "style"; cached: boolean };
type ProbeReply = { buildId: string; entries: ProbeEntry[] };

const SHELL_ROUTES = ["/today", "/workout", "/~offline"];

/**
 * Asks the controlling worker the same question the app asks it.
 *
 * The request is posted from inside the page rather than through the client
 * module, because `page.evaluate` runs a serialized function in the browser and
 * cannot import one. The protocol literal is therefore restated here, which is
 * the point: if the worker's half of the contract drifts, this goes red.
 */
async function probeShell(page: Page, id: string): Promise<ProbeReply> {
  const reply = await page.evaluate(async (probeId) => {
    await navigator.serviceWorker.ready;
    const controller = navigator.serviceWorker.controller;
    if (controller === null) return null;

    return await new Promise<unknown>((resolve) => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => resolve(null), 10_000);

      channel.port1.onmessage = (event: MessageEvent) => {
        clearTimeout(timer);
        resolve(event.data);
      };

      controller.postMessage(
        { type: "cyclefit:shell-probe", version: 1, id: probeId },
        [channel.port2],
      );
    });
  }, id);

  if (reply === null) {
    throw new Error("no controlling worker answered the shell probe");
  }

  return reply as ProbeReply;
}

/**
 * The page-side reading of a reply, restated for the same reason as above.
 *
 * The rule itself belongs to `probeShellReadiness` and is pinned in
 * `tests/unit/shell-readiness.test.ts`; what this proves is that a real worker
 * with a real precache produces entries the rule reads as a whole shell.
 */
function summarize(reply: ProbeReply) {
  const missing = reply.entries.filter((entry) => !entry.cached).map((e) => e.url);
  const routes = reply.entries
    .filter((entry) => entry.kind === "route")
    .map((entry) => entry.url);

  return {
    missing,
    complete:
      reply.entries.length > 0 &&
      missing.length === 0 &&
      SHELL_ROUTES.every((route) => routes.includes(route)),
  };
}

/** Puts the page under the worker's control, which a first load is not. */
async function controlledPage(page: Page) {
  await page.goto("/today");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
}

/**
 * PWA shell journeys (PWA.md §6 test list).
 *
 * Phase 1 covers the manifest, the offline fallback document, and the rule
 * that `/api/*` is never served from the service worker cache. The offline
 * cold-start of `/today` with real data is a Phase 3 criterion — there is no
 * workout to render yet.
 *
 * Note on Lighthouse: its PWA category was removed in v12 (2024). Manifest and
 * installability are asserted directly here instead.
 */

test.describe("progressive web app shell", () => {
  test("serves a standalone manifest with the required icons", async ({ request }) => {
    const response = await request.get("/manifest.webmanifest");
    expect(response.status()).toBe(200);

    const manifest = (await response.json()) as {
      name: string;
      display: string;
      start_url: string;
      icons: { sizes: string; purpose?: string }[];
    };

    expect(manifest.name).toBe("CycleFit");
    // `standalone` is what puts iOS in the Home-Screen storage context, which
    // is the whole basis of the offline guarantee (PWA.md §3).
    expect(manifest.display).toBe("standalone");
    expect(manifest.start_url).toBe("/today");

    const sizes = manifest.icons.map((icon) => icon.sizes);
    expect(sizes).toContain("192x192");
    expect(sizes).toContain("512x512");
    expect(manifest.icons.some((icon) => icon.purpose === "maskable")).toBe(true);
  });

  test("serves the apple-touch-icon that iOS needs separately", async ({ request }) => {
    // iOS does not honour the manifest icons array the way Chrome does.
    const response = await request.get("/icons/apple-touch-icon.png");

    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("image/png");
  });

  test("builds a service worker carrying the shell routes and a revision", async ({
    request,
  }) => {
    const response = await request.get("/sw.js");
    expect(response.status()).toBe(200);

    const source = await response.text();

    // Both offline-critical documents must be precached (PWA.md §2).
    expect(source).toContain("/~offline");
    expect(source).toContain("/today");

    // …each with an explicit revision, so a redeploy cannot leave a stale
    // shell cached. Without this the precache entry would be bare.
    expect(source).toMatch(/revision:\s*"[^"]+"/);

    /*
     * And that revision is the deploy joined to a digest of the assets the
     * shell references, not the deploy alone. A bare commit SHA cannot tell two
     * builds of the same commit apart, so a rebuild that emitted different
     * chunk names would leave the old shell HTML cached beside the new chunks
     * it does not reference.
     */
    expect(source).toMatch(/revision:\s*"[^".]+\.[0-9a-f]{16}"/);
  });

  test("serves the pre-paint theme script in a form the browser will run", async ({
    request,
  }) => {
    /*
     * The script sets the theme and accent while the HTML is still parsing, so
     * a returning light-theme user never sees a black flash. It carries an
     * inert `type` on the client render, because React re-renders the layout on
     * a soft navigation and warns about `<script>` tags it produces there — and
     * an inert type in the SERVED html would silently kill the prepaint while
     * every other test still passed.
     */
    const html = await (await request.get("/login")).text();

    expect(html).toContain("h.dataset.theme");
    expect(html).toMatch(/<script type="text\/javascript"[^>]*>\(function\(\)/);
    expect(html).not.toMatch(/<script type="text\/plain"[^>]*>\(function\(\)/);
  });

  test("renders the offline fallback page", async ({ page }) => {
    await page.goto("/~offline");

    await expect(page.getByRole("heading", { name: /offline/i })).toBeVisible();
    // It must point back at the logger, which does work offline.
    await expect(page.getByRole("link", { name: /go to today/i })).toBeVisible();
  });

  test("registers the service worker and precaches the shell", async ({ page }) => {
    await page.goto("/today");

    const registered = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      return registration.active !== null;
    });

    expect(registered).toBe(true);
  });

  test("never serves /api/* from the service worker cache", async ({ page }) => {
    // PWA.md §2 "What is NOT cached": offline reads come from Dexie, not from
    // a stale SW-cached JSON body — and for auth that would be a security bug.
    await page.goto("/today");
    await page.evaluate(() => navigator.serviceWorker.ready);

    await page.request.get("/api/health");

    const cachedApiEntries = await page.evaluate(async () => {
      const names = await caches.keys();
      const found: string[] = [];

      for (const name of names) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) {
          if (new URL(request.url).pathname.startsWith("/api/")) {
            found.push(request.url);
          }
        }
      }

      return found;
    });

    expect(cachedApiEntries).toEqual([]);
  });

  test("serves an /api request through the worker, uncached", async ({ page }) => {
    /**
     * The sibling test above uses `page.request`, which bypasses the service
     * worker entirely — so it says nothing about what the worker does. This one
     * fetches from inside the page, which is the path a real API call takes.
     *
     * It does NOT discriminate the double-listener bug this route replaced:
     * that bug threw inside the worker while still returning the right
     * response, and Playwright surfaces no service-worker exception event to
     * assert on. The ordering invariant is guarded structurally instead, in
     * tests/unit/service-worker-routes.test.ts.
     */
    await page.goto("/today");
    await page.evaluate(() => navigator.serviceWorker.ready);

    const status = await page.evaluate(async () => {
      const response = await fetch("/api/health");
      return response.status;
    });

    expect(status).toBe(200);

    const cachedApiEntries = await page.evaluate(async () => {
      const names = await caches.keys();
      const found: string[] = [];

      for (const name of names) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) {
          if (new URL(request.url).pathname.startsWith("/api/"))
            found.push(request.url);
        }
      }

      return found;
    });

    expect(cachedApiEntries).toEqual([]);
  });

  /**
   * PWA.md §6: navigate to an uncached route and assert that the offline page
   * renders instead of a browser error. This is the test that proves the explicit
   * navigation route in sw.ts is load-bearing: disable its matcher and this
   * fails with net::ERR_FAILED.
   */
  test("serves the offline page for an uncached route, not a browser error", async ({
    page,
    context,
  }) => {
    await page.goto("/today");
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();

    await context.setOffline(true);

    // Server-rendered and deliberately not precached (PRODUCT_SPEC §14 keeps the
    // offline scope at the active workout), so this is exactly the case the
    // fallback document exists for.
    const response = await page.goto("/stats", { waitUntil: "domcontentloaded" });

    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { name: /you.re offline/i })).toBeVisible();
    // It has to point back at the logger, which does work offline.
    await expect(page.getByRole("link", { name: /go to today/i })).toBeVisible();
    // One static page for every address, naming on the device where the
    // lifter was going, and never the address itself.
    await expect(page.getByTestId("offline-destination")).toHaveText(
      "Stats needs a connection, but logging a workout does not.",
    );
    await page.goto("/library", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("offline-destination")).toHaveText(
      "Library needs a connection, but logging a workout does not.",
    );
    expect(await page.locator("main").textContent()).not.toContain("/library");
  });

  test("still serves the precached shells from the cache when offline", async ({
    page,
    context,
  }) => {
    /**
     * The other half of the rule above, and the one that matters more: the
     * navigation route must not swallow the shells the cold start depends on.
     * Nothing in sw.ts excludes them; the guarantee is that precache routes are
     * matched before any runtime route. This fails the moment that precedence
     * stops holding — and the failure would be `/workout` rendering the offline
     * page during a workout.
     */
    await page.goto("/today");
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();

    await context.setOffline(true);

    for (const path of ["/today", "/workout"]) {
      const response = await page.goto(path, { waitUntil: "domcontentloaded" });

      expect(response?.status()).toBe(200);
      await expect(page.getByRole("heading", { name: /you.re offline/i })).toHaveCount(
        0,
      );
      // The shell includes the (app) layout's bar, so it must precache with it.
      await expect(page.getByTestId("nav-today")).toBeVisible();
    }

    await expect(page.getByRole("heading", { name: "Workout" })).toBeVisible();
  });

  test("answers a shell probe out of its own precache", async ({ page }) => {
    await controlledPage(page);

    const reply = await probeShell(page, "e2e-shell-probe-complete");

    /*
     * The build identity is the shell's precache revision: the deploy joined to
     * a digest of the emitted assets. The dot is what says both halves are
     * there — a bare SHA would mean the binding was lost.
     */
    expect(reply.buildId).toMatch(/^[^.]+\.[0-9a-f]{16}$/);

    for (const route of SHELL_ROUTES) {
      expect(reply.entries).toContainEqual({ url: route, kind: "route", cached: true });
    }

    // The worker reads the chunks out of the cached documents, so a shell that
    // referenced nothing would be a broken extraction rather than a light page.
    const assets = reply.entries.filter((entry) => entry.kind !== "route");
    expect(assets.length).toBeGreaterThan(0);
    expect(assets.every((entry) => entry.url.startsWith("/_next/static/"))).toBe(true);

    expect(summarize(reply)).toEqual({ missing: [], complete: true });
  });

  test("reports a partial shell once a required asset is evicted", async ({ page }) => {
    /**
     * The check has to answer for what is in the cache now, not for what was
     * put there at install. Browsers evict, iOS most of all (PWA.md §3), and a
     * status line that could not notice would be promising a cold start that
     * fails in the gym.
     */
    await controlledPage(page);

    const before = await probeShell(page, "e2e-shell-probe-before-eviction");
    const asset = before.entries.find((entry) => entry.kind === "script");
    expect(asset).toBeDefined();
    const evictedUrl = asset?.url ?? "";

    const deleted = await page.evaluate(async (pathname) => {
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) {
          if (new URL(request.url).pathname === pathname) {
            return await cache.delete(request);
          }
        }
      }
      return false;
    }, evictedUrl);

    expect(deleted).toBe(true);

    const after = await probeShell(page, "e2e-shell-probe-after-eviction");

    expect(after.entries).toContainEqual({
      url: evictedUrl,
      kind: "script",
      cached: false,
    });
    expect(summarize(after)).toEqual({ missing: [evictedUrl], complete: false });
    // The same worker, so the same shell — only its contents changed.
    expect(after.buildId).toBe(before.buildId);

    // An evicted chunk costs the offline cold start, not the app: online, the
    // precache route falls back to the network and the page still renders.
    await page.reload();
    await expect(page.getByTestId("nav-today")).toBeVisible();
  });

  test("deletes the caches earlier workers wrote when it activates", async ({
    page,
  }) => {
    /**
     * Earlier workers kept page payloads and catch-all responses in runtime
     * caches of their own, and a cache outlives the worker that wrote it: left
     * alone, those entries stay readable on the origin for whoever signs in
     * next. The source of truth is `RETIRED_CACHE_NAMES` in src/app/sw.ts; the
     * names are restated rather than imported because the worker is its own
     * compilation unit, and tests/unit/service-worker-routes.test.ts reads that
     * list out of the source and pins it against every `defaultCache` name.
     *
     * The caches are written in the page before the worker is registered, which
     * is the state a returning browser is in when a new deploy's worker
     * installs over an old one. `register` is held until the writes land, so
     * the activation cannot race them.
     */
    const retired = [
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
    ];
    const kept = ["cyclefit-media", "static-image-assets"];

    await page.addInitScript(
      ({ names }) => {
        // Only the first, uncontrolled load seeds; later loads must not
        // recreate what the worker deleted.
        if (navigator.serviceWorker.controller !== null) return;

        const seeded = (async () => {
          for (const name of names) {
            const cache = await caches.open(name);
            await cache.put(`/__seed/${name}`, new Response(`seeded ${name}`));
          }
        })();

        const container = ServiceWorkerContainer.prototype;
        const register = container.register;
        container.register = async function (
          this: ServiceWorkerContainer,
          ...args: Parameters<ServiceWorkerContainer["register"]>
        ) {
          await seeded;
          return register.apply(this, args);
        };
      },
      { names: [...retired, ...kept] },
    );

    await page.goto("/today");
    await page.evaluate(() => navigator.serviceWorker.ready);

    // `ready` resolves as activation begins, not when its cleanup settles.
    await expect
      .poll(async () => {
        const names = await page.evaluate(() => caches.keys());
        return names.filter((name) => retired.includes(name));
      })
      .toEqual([]);

    const names = await page.evaluate(() => caches.keys());
    for (const name of kept) expect(names).toContain(name);
    expect(names.some((name) => name.includes("precache"))).toBe(true);
  });

  test("shows install guidance when not running standalone", async ({ page }) => {
    await page.goto("/today");

    // A headless browser is never in standalone display mode, so the hint
    // should be offered — this is the state a Safari-tab user is in.
    await expect(page.getByTestId("install-guidance")).toBeVisible();

    await page.getByTestId("dismiss-install-guidance").click();
    await expect(page.getByTestId("install-guidance")).toHaveCount(0);

    // Dismissal sticks across a reload rather than nagging.
    await page.reload();
    await expect(page.getByTestId("install-guidance")).toHaveCount(0);
  });
});
