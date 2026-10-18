import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { Pool } from "pg";

import { register } from "./support/auth";
import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import {
  fillAboutYou,
  fillEquipment,
  fillYourWeek,
  submitOnboarding,
} from "./support/onboarding";
import { E2E_DATABASE_URL, resetIdentity } from "./support/reset-database";

/**
 * A new release reaching a phone that is already running the old one.
 *
 * The new worker installs behind the running one and waits, because taking over
 * mid-session would swap the cached chunks under a page still using the old
 * ones. Today offers the update; one tap tells the waiting worker to take over,
 * and the page reloads once so the document and its chunks agree. The unit tests
 * hold each half of that; this proves a real worker and a real page agree.
 */

test.describe.configure({ mode: "serial", timeout: 120_000 });
test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.swUpdate),
});

test.beforeAll(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
  } finally {
    await pool.end();
  }
});

/**
 * The worker script the standalone server serves, which `start:standalone`
 * copies from `public/` when the server boots.
 *
 * Playwright cannot intercept a worker script fetch, so the next release is
 * simulated by changing the bytes at the source the server reads from.
 */
const SERVED_WORKER = path.join(
  process.cwd(),
  ".next",
  "standalone",
  "public",
  "sw.js",
);

type MarkedWindow = { __document?: string };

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
  await fillAboutYou(page);
  const today = await page.evaluate(() => new Date().getDay());
  await fillYourWeek(page, { weekdays: new Set([1, 3, 5, today]) });
  await fillEquipment(page);
  await submitOnboarding(page);
  await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 30_000 });
  await page.getByTestId("activate-cycle").click();
  await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
}

test.describe("applying a service worker update", () => {
  test("a waiting worker is offered on Today and one tap takes over with a single reload", async ({
    page,
  }) => {
    await register(page, "Una Update");
    await onboard(page);
    await controlledByWorker(page);
    await expect(page.getByTestId("today-update-ready")).toHaveCount(0);

    const marker = "one-document";
    await page.evaluate((value) => {
      (window as unknown as MarkedWindow).__document = value;
    }, marker);
    // Document loads, not navigations: the router also records same-document
    // history changes, which are not reloads.
    const loads: string[] = [];
    page.on("load", (loaded) => loads.push(loaded.url()));

    const served = await readFile(SERVED_WORKER, "utf8");
    try {
      // The next deploy: the same script with different bytes, which is all the
      // browser needs to treat it as a new version.
      await writeFile(SERVED_WORKER, `${served}\n// the next release\n`);
      await page.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        await registration?.update();
      });

      // Installed and waiting, offered and not applied: the page is untouched.
      await expect(page.getByTestId("today-update-ready")).toBeVisible({
        timeout: 30_000,
      });
    } finally {
      await writeFile(SERVED_WORKER, served);
    }
    expect(
      await page.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        return {
          waiting: registration?.waiting != null,
          active: registration?.active != null,
          document: (window as unknown as MarkedWindow).__document,
        };
      }),
    ).toEqual({ waiting: true, active: true, document: marker });
    expect(loads).toEqual([]);

    await page.getByTestId("today-update-apply").click();

    // The page reloaded onto the new worker: the marker is gone and nothing waits.
    await expect
      .poll(() =>
        page
          .evaluate(() => (window as unknown as MarkedWindow).__document ?? null)
          .catch(() => marker),
      )
      .toBeNull();
    await expect(page.getByTestId("today-greeting")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("today-update-ready")).toHaveCount(0);
    expect(
      await page.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        return {
          waiting: registration?.waiting ?? null,
          state: navigator.serviceWorker.controller?.state ?? null,
        };
      }),
    ).toEqual({ waiting: null, state: "activated" });

    // One reload, not a loop: a second change of controller must not reload again.
    await page.waitForTimeout(3_000);
    expect(loads).toHaveLength(1);
  });
});
