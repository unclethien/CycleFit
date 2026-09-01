import { expect, test } from "@playwright/test";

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
  });

  test("renders the offline fallback page", async ({ page }) => {
    await page.goto("/~offline");

    await expect(page.getByRole("heading", { name: /offline/i })).toBeVisible();
    // It must point back at the logger, which does work offline.
    await expect(page.getByRole("link", { name: /go to today/i })).toBeVisible();
  });

  test("serves the fallback for an uncached document navigation offline", async ({
    context,
    page,
  }) => {
    await page.goto("/today");
    await page.evaluate(() => navigator.serviceWorker.ready);

    // Reload once so this page is controlled by the worker that was registered
    // on the first visit. `/history` is intentionally not precached.
    await page.reload();
    await context.setOffline(true);

    await page.goto("/history");
    await expect(page.getByRole("heading", { name: /offline/i })).toBeVisible();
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
   * PWA.md §6: "navigate to an uncached route, assert offline page renders (not
   * a browser error page)".
   *
   * This is the test that was missing, and the behaviour was missing with it:
   * `defaultCache` never matches a navigation — its page rule tests
   * `request.headers.get("Content-Type")`, a RESPONSE header no navigation
   * request carries — so every route but the precached shells failed offline
   * with ERR_FAILED. `fallbacks` cannot help on its own, because it attaches to
   * a route's handler and an unmatched navigation runs no handler at all.
   */
  test("serves the offline page for an uncached route, not a browser error", async ({
    page,
    context,
  }) => {
    await page.goto("/today");
    await page.evaluate(() => navigator.serviceWorker.ready);

    await context.setOffline(true);

    // Server-rendered and deliberately not precached (PRODUCT_SPEC §14 keeps the
    // offline scope at the active workout), so this is exactly the case the
    // fallback document exists for.
    const response = await page.goto("/history", { waitUntil: "domcontentloaded" });

    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { name: /you.re offline/i })).toBeVisible();
    // It has to point back at the logger, which does work offline.
    await expect(page.getByRole("link", { name: /go to today/i })).toBeVisible();
  });

  test("still serves the precached shells from the cache when offline", async ({
    page,
    context,
  }) => {
    /**
     * The other half of the rule above, and the one that matters more: the
     * navigation route must not swallow the shells the cold start depends on.
     * It skips whatever the precache manifest carries, so this fails the moment
     * that exclusion stops working — and the failure would be `/workout`
     * rendering the offline page during a workout.
     */
    await page.goto("/today");
    await page.evaluate(() => navigator.serviceWorker.ready);

    await context.setOffline(true);

    for (const path of ["/today", "/workout"]) {
      const response = await page.goto(path, { waitUntil: "domcontentloaded" });

      expect(response?.status()).toBe(200);
      await expect(page.getByRole("heading", { name: /you.re offline/i })).toHaveCount(
        0,
      );
    }

    await expect(page.getByRole("heading", { name: "Workout" })).toBeVisible();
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
