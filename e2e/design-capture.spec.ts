import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import { buildAndActivate, onboard, register, withPool } from "./support/cycle-journey";
import { resetIdentity } from "./support/reset-database";

/**
 * Screenshots of the redesigned surfaces for review, not assertions.
 *
 * Skipped unless CAPTURE_DIR is set. Each state is its own named test, titled
 * `<surface> <state>`, so one surface or one state can be taken on its own:
 *
 *   CAPTURE_DIR=out/captures pnpm test:e2e e2e/design-capture.spec.ts -g "shell"
 *
 * Every state is written at the three widths the redesign is judged at, as
 * `<surface>-<state>-<width>.png`. Later surfaces add their states here.
 */

const CAPTURE_DIR = process.env.CAPTURE_DIR;
const WIDTHS = [375, 390, 1440] as const;
const HEIGHT: Record<(typeof WIDTHS)[number], number> = {
  375: 812,
  390: 844,
  1440: 900,
};

test.skip(!CAPTURE_DIR, "set CAPTURE_DIR to take design captures");
test.describe.configure({ mode: "serial", timeout: 180_000 });
test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.designCapture),
});

async function capture(page: Page, surface: string, state: string): Promise<void> {
  const dir = CAPTURE_DIR!;
  mkdirSync(dir, { recursive: true });
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: HEIGHT[width] });
    // The screenshot itself flushes layout at the new width; wait only for the
    // face. Not a frame callback: the toast state pauses the page's clock, and
    // a paused clock holds requestAnimationFrame too.
    await page.evaluate(() => document.fonts.ready.then(() => null));
    // Entrance animations are finished, not caught halfway.
    await page.screenshot({
      path: join(dir, `${surface}-${state}-${width}.png`),
      animations: "disabled",
    });
  }
  await page.setViewportSize({ width: WIDTHS[0], height: HEIGHT[WIDTHS[0]] });
}

test.describe("shell", () => {
  let page: Page;
  let active = false;

  test.beforeAll(async ({ browser }) => {
    await withPool(resetIdentity);
    page = await browser.newPage({
      viewport: { width: WIDTHS[0], height: HEIGHT[WIDTHS[0]] },
      timezoneId: "America/Chicago",
      extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.designCapture),
    });
    await register(page, "Capture");
    // Leaves onboarding's generated draft open on /plan/<id>.
    await onboard(page);
  });

  test.afterAll(async () => {
    await page.close();
  });

  /** A plan under way, for the states that need Today to have a workout. */
  async function ensureActive(): Promise<void> {
    if (active) return;
    await buildAndActivate(page);
    active = true;
  }

  test("shell center modal", async () => {
    // The draft's discard confirmation is a centred dialog. Runs first, while
    // onboarding's draft is still the open plan.
    test.skip(active, "needs onboarding's draft, which activation discards");
    await page.getByTestId("delete-cycle").click();
    await expect(page.getByTestId("delete-cycle-confirm")).toBeVisible();
    await capture(page, "shell", "center-modal");
    await page.getByTestId("delete-cycle-cancel").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("shell tab bar", async () => {
    await ensureActive();
    await page.goto("/today");
    await expect(page.getByTestId("bottom-nav")).toBeVisible({ timeout: 20_000 });
    await capture(page, "shell", "tab-bar");
  });

  test("shell sheet open", async () => {
    await ensureActive();
    await page.goto("/settings");
    await page.getByTestId("preferences-experience").click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await capture(page, "shell", "sheet-open");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("shell toast", async () => {
    await ensureActive();
    // The toast clears itself after two seconds; a paused clock holds it for
    // the three captures.
    await page.clock.install();
    await page.goto("/today");
    await page.getByTestId("rest-today-preview").click();
    await expect(page.getByTestId("rest-today-review")).toBeVisible({
      timeout: 20_000,
    });
    await page.getByTestId("rest-today-confirm").click();
    await expect(page.getByTestId("toast")).toHaveAttribute("data-shown", "true", {
      timeout: 20_000,
    });
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1));
    await capture(page, "shell", "toast");
    await page.clock.resume();
  });

  test("shell offline page", async () => {
    await page.goto("/~offline");
    await expect(page.getByRole("heading").first()).toBeVisible();
    await capture(page, "shell", "offline-page");
  });
});

test.describe("workout", () => {
  let page: Page;
  let started = false;

  test.beforeAll(async ({ browser }) => {
    await withPool(resetIdentity);
    page = await browser.newPage({
      viewport: { width: WIDTHS[0], height: HEIGHT[WIDTHS[0]] },
      timezoneId: "America/Chicago",
      extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.designCapture),
    });
    await register(page, "Capture");
    await onboard(page);
    // Onboarding's own draft, activated as proposed: a real day of several
    // exercises rather than the one-row cycle the journeys build.
    await page.getByTestId("activate-cycle").click();
    await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
  });

  test.afterAll(async () => {
    await page.close();
  });

  const rows = () => page.getByTestId(/^set-row-/);

  async function ensureStarted(): Promise<void> {
    if (started) return;
    await page.goto("/today");
    await page.getByTestId("start-workout").click();
    await expect(page.getByTestId("workout-header")).toBeVisible({ timeout: 20_000 });
    await expect(rows().first()).toBeVisible({ timeout: 20_000 });
    started = true;
  }

  /** The whole session on screen, for states that may sit past the first unit. */
  async function overview(): Promise<void> {
    const pick = page.getByTestId("pick-workout-view-overview");
    if ((await pick.count()) > 0) await pick.click();
  }

  test("workout idle", async () => {
    test.skip(started, "needs the logger before a workout is started");
    await page.goto("/workout");
    await expect(page.getByTestId("workout-none")).toBeVisible({ timeout: 20_000 });
    await capture(page, "workout", "idle");
  });

  test("workout active set", async () => {
    await ensureStarted();
    await capture(page, "workout", "active-set");
  });

  test("workout rest bar", async () => {
    await ensureStarted();
    const row = rows().first();
    await row.getByTestId(/^complete-set-/).click();
    await expect(page.getByTestId("timer-bar")).toBeVisible({ timeout: 20_000 });
    await capture(page, "workout", "rest-bar");
  });

  test("workout unilateral row", async () => {
    await ensureStarted();
    await overview();
    const side = page.getByTestId(/^set-side-/).first();
    test.skip(
      (await side.count()) === 0,
      "today's plan has no one-side-at-a-time exercise",
    );
    await side.scrollIntoViewIfNeeded();
    await capture(page, "workout", "unilateral-row");
  });

  test("workout work timer", async () => {
    await ensureStarted();
    await overview();
    const toggle = page.getByTestId(/^work-toggle-/).first();
    test.skip((await toggle.count()) === 0, "today's plan has no timed set");
    await toggle.scrollIntoViewIfNeeded();
    await toggle.click();
    await expect(page.getByTestId("work-timer")).toBeVisible({ timeout: 20_000 });
    await capture(page, "workout", "work-timer");
    await page.getByTestId("work-stop").click();
    await expect(page.getByTestId("work-timer")).toHaveCount(0);
  });

  test("workout folded exercise", async () => {
    await ensureStarted();
    await overview();
    // Every set of the first exercise recorded, so its box folds to a line.
    const first = page.getByTestId(/^exercise-[0-9a-f-]{36}$/).first();
    const checks = first.getByTestId(/^complete-set-/);
    const count = await checks.count();
    for (let index = 0; index < count; index += 1) {
      const check = checks.nth(index);
      if (await check.isDisabled()) continue;
      await check.click();
      await expect(check).toBeDisabled({ timeout: 20_000 });
    }
    await expect(first).toHaveAttribute("data-folded", "true", { timeout: 20_000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await capture(page, "workout", "folded");
  });

  test("workout finish sheet", async () => {
    await ensureStarted();
    await page.getByTestId("finish-workout").click();
    await expect(page.getByTestId("finish-form")).toBeVisible();
    await capture(page, "workout", "finish-sheet");
    await page.getByTestId("finish-cancel").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
});

test.describe("today", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    await withPool(resetIdentity);
    page = await browser.newPage({
      viewport: { width: WIDTHS[0], height: HEIGHT[WIDTHS[0]] },
      timezoneId: "America/Chicago",
      extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.designCapture),
    });
    await register(page, "Capture");
    await onboard(page);
    await page.getByTestId("activate-cycle").click();
    await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("today workout day", async () => {
    await page.goto("/today");
    await expect(page.getByTestId("today-workout")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("today-graph")).toBeVisible({ timeout: 20_000 });
    await capture(page, "today", "workout-day");
  });

  test("today check-in prompt open", async () => {
    await page.goto("/today");
    await page.getByTestId("checkin-prompt-open").click();
    await expect(page.getByTestId("checkin-form")).toBeVisible({ timeout: 20_000 });
    await capture(page, "today", "checkin-open");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("today offline badge", async () => {
    await page.goto("/today");
    await expect(page.getByTestId("today-workout")).toBeVisible({ timeout: 20_000 });
    // Offline needs the worker to answer the reload from the precached shell.
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => null));
    if (await page.evaluate(() => navigator.serviceWorker.controller === null)) {
      await page.reload();
    }
    await expect
      .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
      .toBe(true);
    await page.context().setOffline(true);
    await page.reload();
    await expect(page.getByTestId("today-offline-notice")).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId("today-workout")).toBeVisible({ timeout: 20_000 });
    await capture(page, "today", "offline");
    await page.context().setOffline(false);
  });
});

test.describe("today rest day", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    await withPool(resetIdentity);
    page = await browser.newPage({
      viewport: { width: WIDTHS[0], height: HEIGHT[WIDTHS[0]] },
      timezoneId: "America/Chicago",
      extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.designCapture),
    });
    await register(page, "Capture");
    await onboard(page);
    // One workout today and rest after it, so there is always a later rest
    // day to bring forward, whichever weekday the captures run on.
    await buildAndActivate(page);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("today rest day", async () => {
    await page.goto("/today");
    await expect(page.getByTestId("today-workout")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("rest-today-preview").click();
    await expect(page.getByTestId("rest-today-review")).toBeVisible({
      timeout: 20_000,
    });
    // The review opens under the workout; bring it up to where it is read.
    await page
      .getByTestId("rest-today-review")
      .evaluate((review) => review.scrollIntoView({ block: "start" }));
    await capture(page, "today", "rest-review");
    await page.getByTestId("rest-today-confirm").click();
    await expect(page.getByTestId("today-workout-rest")).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId("toast")).not.toHaveAttribute("data-shown", "true", {
      timeout: 20_000,
    });
    await capture(page, "today", "rest-day");
  });
});

test.describe("today before start", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    await withPool(resetIdentity);
    page = await browser.newPage({
      viewport: { width: WIDTHS[0], height: HEIGHT[WIDTHS[0]] },
      timezoneId: "America/Chicago",
      extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.designCapture),
    });
    await register(page, "Capture");
    await onboard(page);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("today before cycle start", async () => {
    // The draft moved to start three days out, then activated as proposed.
    const startsOn = page.getByTestId("starts-on-input");
    const current = await startsOn.inputValue();
    const later = new Date(`${current}T12:00:00Z`);
    later.setUTCDate(later.getUTCDate() + 3);
    await startsOn.fill(later.toISOString().slice(0, 10));
    await page.getByTestId("save-cycle").click();
    await expect(page.getByTestId("save-cycle")).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId("activate-cycle").click();
    await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
    await expect(page.getByTestId("today-workout-upcoming")).toBeVisible({
      timeout: 20_000,
    });
    await capture(page, "today", "before-start");
  });
});
