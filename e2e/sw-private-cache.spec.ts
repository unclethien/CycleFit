import { expect, test } from "@playwright/test";
import type { Page, Response } from "@playwright/test";
import { Pool } from "pg";

import { register, signInWithPassword, usernameFor } from "./support/auth";
import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import {
  fillAboutYou,
  fillEquipment,
  fillYourWeek,
  submitOnboarding,
} from "./support/onboarding";
import { E2E_DATABASE_URL, resetIdentity } from "./support/reset-database";

/**
 * What the service worker keeps for a signed-in person, and what it must not.
 *
 * Cache Storage belongs to the origin, not to the account. Anything the worker
 * writes there is readable by — and, offline, servable to — whoever signs in on
 * this browser next. So a private page's flight payload or HTML must never be
 * written there at all; the static shells and hashed assets are the only
 * documents and scripts it holds.
 *
 * The second test is the cost of that rule, paid back: with no page payload in
 * any cache, moving between the two offline screens has to work without one.
 *
 * Serial, and order-dependent: the first test creates the account the second
 * signs back in to, in a context of its own.
 */

test.describe.configure({ mode: "serial", timeout: 120_000 });
test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.swPrivateCache),
});

test.beforeAll(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
  } finally {
    await pool.end();
  }
});

const PERSON = { displayName: "Sam Shelter", goal: "Sam keeps a private goal" };

/**
 * The caches earlier workers used for page payloads and catch-all responses.
 * Restated rather than imported: the worker is a separate compilation unit, and
 * if the two lists drift this is where it shows.
 */
const PAGE_CACHES = ["pages-rsc-prefetch", "pages-rsc", "pages", "others"];

type CachedEntry = { cache: string; url: string; contentType: string | null };

/** Every entry in every cache on the origin, read from inside the page. */
async function cachedEntries(page: Page): Promise<CachedEntry[]> {
  return page.evaluate(async () => {
    const found: { cache: string; url: string; contentType: string | null }[] = [];

    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        const response = await cache.match(request);
        found.push({
          cache: name,
          url: request.url,
          contentType: response?.headers.get("content-type") ?? null,
        });
      }
    }

    return found;
  });
}

/** The worker, active and controlling this page. */
async function controlledByWorker(page: Page): Promise<void> {
  await page.evaluate(() => navigator.serviceWorker.ready);
  if (await page.evaluate(() => navigator.serviceWorker.controller === null)) {
    await page.reload();
  }
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true);
}

/** Onboarded with a plan that trains today, and that plan activated. */
async function onboard(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  await fillAboutYou(page, { goal: PERSON.goal });
  const today = await page.evaluate(() => new Date().getDay());
  await fillYourWeek(page, { weekdays: new Set([1, 3, 5, today]) });
  await fillEquipment(page);
  await submitOnboarding(page);
  await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 30_000 });
  await page.getByTestId("activate-cycle").click();
  await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
}

test.describe("service worker and private pages", () => {
  test("a private page passes through the worker and leaves nothing in Cache Storage", async ({
    page,
  }) => {
    await register(page, PERSON.displayName);
    await onboard(page);
    await controlledByWorker(page);

    /*
     * Every flight request for Settings, prefetch or full. Collected from the
     * start rather than awaited around the click, because the link's prefetch
     * may already have run by the time the click happens.
     */
    const settingsFlights: Response[] = [];
    page.on("response", (response) => {
      const url = new URL(response.url());
      if (url.pathname === "/settings" && response.request().headers()["rsc"] === "1") {
        settingsFlights.push(response);
      }
    });

    // A client-side move — the flight request the router makes — and then the
    // same private page as a document, the other way it is ever requested.
    await page.goto("/today");
    await page.getByTestId("settings-link").click();
    await expect(page.getByTestId("preferences-goal")).toHaveValue(PERSON.goal, {
      timeout: 20_000,
    });
    await page.goto("/settings/security");
    await expect(page.getByTestId("sign-out")).toBeVisible();
    await page.waitForLoadState("networkidle");

    /*
     * The flight request really did go through the worker, so an empty cache
     * below is the worker declining to store it — not a request that never
     * reached it.
     */
    expect(settingsFlights.length).toBeGreaterThan(0);
    expect(settingsFlights.some((response) => response.fromServiceWorker())).toBe(true);

    const entries = await cachedEntries(page);
    const names = [...new Set(entries.map((entry) => entry.cache))];

    expect(names.filter((name) => PAGE_CACHES.includes(name))).toEqual([]);

    // No flight payload anywhere, under any cache name.
    expect(
      entries.filter((entry) => new URL(entry.url).searchParams.has("_rsc")),
    ).toEqual([]);
    expect(
      entries.filter((entry) => entry.contentType?.includes("text/x-component")),
    ).toEqual([]);

    // Nothing of Settings, as a flight, a document or anything else.
    expect(
      entries.filter((entry) => new URL(entry.url).pathname.startsWith("/settings")),
    ).toEqual([]);

    // HTML only in the precache, which holds the three identity-free shells.
    expect(
      entries.filter(
        (entry) =>
          entry.contentType?.includes("text/html") && !entry.cache.includes("precache"),
      ),
    ).toEqual([]);
  });

  test("offline, the tab bar still moves between Today and Workout", async ({
    page,
    context,
  }) => {
    await signInWithPassword(page, { username: usernameFor(PERSON.displayName) });
    await controlledByWorker(page);

    // Online once, so this device holds the snapshot both screens read offline.
    await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url().includes("/api/workouts/snapshot") && response.ok(),
      ),
      page.goto("/today"),
    ]);
    await expect(page.getByTestId("today-greeting")).toBeVisible();

    await context.setOffline(true);

    /*
     * A cold start, not just a dropped network: the reload throws away the
     * router's in-memory copies of anything it prefetched while online, so the
     * moves below cannot be answered by one. The worker holds no flight payload
     * either, so each tap has to reach the precached shell some other way.
     */
    await page.reload();
    await expect(page.getByTestId("today-offline-notice")).toBeVisible({
      timeout: 20_000,
    });

    await page.getByTestId("nav-start").click();
    await expect(page).toHaveURL(/\/workout$/, { timeout: 20_000 });
    await expect(page.getByRole("heading", { name: /you.re offline/i })).toHaveCount(0);
    await expect(page.getByTestId("workout-none")).toBeVisible({ timeout: 20_000 });

    await page.getByTestId("nav-today").click();
    await expect(page).toHaveURL(/\/today$/, { timeout: 20_000 });
    await expect(page.getByRole("heading", { name: /you.re offline/i })).toHaveCount(0);
    await expect(page.getByTestId("today-offline-notice")).toBeVisible({
      timeout: 20_000,
    });

    await context.setOffline(false);
  });
});
