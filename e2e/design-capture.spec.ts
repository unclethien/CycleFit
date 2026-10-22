import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import {
  ageCycle,
  buildAndActivate,
  editorDayCount,
  logAndFinishToday,
  onboard,
  register,
  withPool,
} from "./support/cycle-journey";
import { openPlanChange, openPlanChangeMenu } from "./support/plan-change";
import { resetIdentity } from "./support/reset-database";

/** Where a change that could not be saved shows: Review in a workout's header, a row elsewhere. */
const FAILED_CHANGES = /^failed-operations(-review)?$/;

/**
 * Screenshots of the redesigned surfaces for review, not assertions.
 *
 * Skipped unless CAPTURE_DIR is set. Each state is its own named test, titled
 * `<surface> <state>`, so one surface or one state can be taken on its own:
 *
 *   CAPTURE_DIR=out/captures pnpm test:e2e e2e/design-capture.spec.ts -g "shell"
 *
 * Every state is written at the four widths the redesign is judged at, as
 * `<surface>-<state>-<width>.png`. Later surfaces add their states here.
 */

const CAPTURE_DIR = process.env.CAPTURE_DIR;
const WIDTHS = [375, 390, 430, 1440] as const;
const HEIGHT: Record<(typeof WIDTHS)[number], number> = {
  375: 812,
  390: 844,
  430: 932,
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

/**
 * The same state in the light theme, as `<surface>-<state>-light-<width>.png`.
 * The theme belongs to the account, so the capture flips the root's attribute
 * for the screenshot and puts it back after.
 */
async function captureLight(page: Page, surface: string, state: string): Promise<void> {
  const was = await page.evaluate(() => {
    const root = document.documentElement;
    const previous = root.dataset.theme ?? "";
    root.dataset.theme = "light";
    return previous;
  });
  await capture(page, surface, `${state}-light`);
  await page.evaluate((previous) => {
    const root = document.documentElement;
    if (previous === "") delete root.dataset.theme;
    else root.dataset.theme = previous;
  }, was);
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
    // the captures.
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

  /**
   * Walks the focused workout forward until the control is on screen, for
   * states that may sit past the first exercise. False when the day has none.
   */
  async function walkTo(target: Locator): Promise<boolean> {
    const next = page.getByTestId("focus-next");
    for (let step = 0; step < 12; step += 1) {
      if ((await target.filter({ visible: true }).count()) > 0) return true;
      if ((await next.count()) === 0 || (await next.isDisabled())) return false;
      await next.click();
    }
    return false;
  }

  /** Back to the first exercise of the day. */
  async function walkToFirst(): Promise<void> {
    const previous = page.getByTestId("focus-previous");
    while ((await previous.count()) > 0 && (await previous.isEnabled())) {
      await previous.click();
    }
  }

  test("workout idle", async () => {
    test.skip(started, "needs the logger before a workout is started");
    await page.goto("/workout");
    await expect(page.getByTestId("workout-none")).toBeVisible({ timeout: 20_000 });
    await capture(page, "workout", "idle");
  });

  test("workout first set", async () => {
    await ensureStarted();
    await capture(page, "workout", "first-set");
  });

  test("workout menu open", async () => {
    await ensureStarted();
    await page
      .getByTestId(/^menu-[0-9a-f-]{36}$/)
      .filter({ visible: true })
      .first()
      .click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await capture(page, "workout", "menu-open");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("workout list sheet", async () => {
    await ensureStarted();
    await page.getByTestId("workout-list").click();
    await expect(page.getByTestId("workout-day-sheet")).toBeVisible();
    await capture(page, "workout", "list-sheet");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("workout mid set", async () => {
    await ensureStarted();
    // Two sets of the first exercise recorded, the third still to do.
    const onScreen = rows().filter({ visible: true });
    for (let index = 0; index < Math.min(2, await onScreen.count()); index += 1) {
      const row = onScreen.nth(index);
      await row.getByTestId(/^complete-set-/).click();
      await expect(row.getByTestId(/^complete-set-/)).toBeDisabled({ timeout: 20_000 });
    }
    await capture(page, "workout", "mid-set");
  });

  test("workout rest bar collapsed", async () => {
    await ensureStarted();
    await expect(page.getByTestId("timer-bar")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("rest-skip")).toHaveCount(0);
    await capture(page, "workout", "rest-collapsed");
  });

  test("workout rest bar expanded", async () => {
    await ensureStarted();
    await expect(page.getByTestId("timer-bar")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("rest-toggle").click();
    await expect(page.getByTestId("rest-skip")).toBeVisible();
    await capture(page, "workout", "rest-expanded");
    await page.getByTestId("rest-toggle").click();
    await expect(page.getByTestId("rest-skip")).toHaveCount(0);
  });

  test("workout unilateral row", async () => {
    await ensureStarted();
    const side = page.getByTestId(/^set-side-/);
    test.skip(!(await walkTo(side)), "today's plan has no one-side-at-a-time exercise");
    await side.filter({ visible: true }).first().scrollIntoViewIfNeeded();
    await capture(page, "workout", "unilateral-row");
  });

  test("workout work timer", async () => {
    await ensureStarted();
    const toggle = page.getByTestId(/^work-toggle-/);
    test.skip(!(await walkTo(toggle)), "today's plan has no timed set");
    const first = toggle.filter({ visible: true }).first();
    await first.scrollIntoViewIfNeeded();
    await first.click();
    await expect(page.getByTestId("work-timer")).toBeVisible({ timeout: 20_000 });
    await capture(page, "workout", "work-timer");
    await page.getByTestId("work-stop").click();
    await expect(page.getByTestId("work-timer")).toHaveCount(0);
  });

  test("workout folded exercise", async () => {
    await ensureStarted();
    await walkToFirst();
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

/**
 * The "How did it feel?" line under a ticked set, in the states the sign-off
 * looks at: just ticked, chosen, an earlier row showing only its word, and a
 * one-side-at-a-time pair. Each state is taken dark and light; the 375 px files
 * are the ones judged.
 *
 *   CAPTURE_DIR=out/captures-feel pnpm test:e2e e2e/design-capture.spec.ts -g "workout feel"
 */
test.describe("workout feel", () => {
  let page: Page;
  let feelSetId = "";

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
    await page.getByTestId("start-workout").click();
    await expect(page.getByTestId("workout-header")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId(/^set-row-/).first()).toBeVisible({
      timeout: 20_000,
    });
  });

  test.afterAll(async () => {
    await page.close();
  });

  const visibleRows = () => page.getByTestId(/^set-row-/).filter({ visible: true });

  /**
   * The ticked row's own "How did it feel?" line, waited for: the line draws a
   * beat after the tick, and reading it from the whole screen would catch the
   * previous row's line on its way out.
   */
  async function feelUnder(row: Locator): Promise<Locator | null> {
    const line = row.getByTestId(/^feel-[0-9a-f-]{36}$/);
    return (await line.waitFor({ state: "visible", timeout: 3_000 }).then(
      () => true,
      () => false,
    ))
      ? line
      : null;
  }

  /** Ticks the first set still to do on screen and returns its row. */
  async function tickNext(): Promise<Locator> {
    const rows = visibleRows();
    const count = await rows.count();
    for (let index = 0; index < count; index += 1) {
      const check = rows.nth(index).getByTestId(/^complete-set-/);
      if (await check.isEnabled()) {
        await check.click();
        await expect(check).toBeDisabled({ timeout: 20_000 });
        return rows.nth(index);
      }
    }
    throw new Error("no set left to tick on this exercise");
  }

  /** Both themes of the state on screen. */
  async function captureBoth(state: string): Promise<void> {
    await capture(page, "workout", state);
    await captureLight(page, "workout", state);
  }

  test("workout feel just ticked", async () => {
    // Walk to the first working set that takes a rating: warm-ups ask nothing,
    // so keep ticking inside an exercise before moving on to the next one.
    const next = page.getByTestId("focus-next");
    const toTick = () =>
      visibleRows()
        .getByTestId(/^complete-set-/)
        .and(page.locator(":enabled"));
    let line: Locator | null = null;
    for (let step = 0; step < 40 && line === null; step += 1) {
      if ((await toTick().count()) > 0) {
        line = await feelUnder(await tickNext());
        continue;
      }
      if ((await next.count()) === 0 || (await next.isDisabled())) break;
      await next.click();
    }
    test.skip(line === null, "today's plan has no lift to rate");

    feelSetId = ((await line!.getAttribute("data-testid")) ?? "").replace("feel-", "");
    await expect(page.getByTestId(`feel-${feelSetId}-hard`)).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await line!.scrollIntoViewIfNeeded();
    await captureBoth("feel-just-ticked");
  });

  test("workout feel chosen", async () => {
    test.skip(feelSetId === "", "no rated lift reached");
    const hard = page.getByTestId(`feel-${feelSetId}-hard`);
    await hard.click();
    await expect(hard).toHaveAttribute("aria-pressed", "true", { timeout: 20_000 });
    await hard.scrollIntoViewIfNeeded();
    await captureBoth("feel-chosen");
  });

  test("workout feel earlier row", async () => {
    test.skip(feelSetId === "", "no rated lift reached");
    // The next set ticked takes the taps; the first keeps only its word.
    const row = await tickNext();
    await expect(page.getByTestId(`feel-word-${feelSetId}`)).toHaveText("Hard", {
      timeout: 20_000,
    });
    await row.scrollIntoViewIfNeeded();
    await captureBoth("feel-earlier-row");
  });

  test("workout feel unilateral", async () => {
    const side = page.getByTestId(/^set-side-/);
    const next = page.getByTestId("focus-next");
    for (let step = 0; step < 12; step += 1) {
      if ((await side.filter({ visible: true }).count()) > 0) break;
      if ((await next.count()) === 0 || (await next.isDisabled())) break;
      await next.click();
    }
    test.skip(
      (await side.filter({ visible: true }).count()) === 0,
      "today's plan has no one-side-at-a-time exercise",
    );

    // Left rated Hard, then right rated Easy: each side has its own line.
    const leftLine = await feelUnder(await tickNext());
    test.skip(leftLine === null, "the one-side-at-a-time exercise takes no rating");
    const left = await leftLine!.getAttribute("data-testid");
    await page.getByTestId(`${left}-hard`).click();
    await expect(page.getByTestId(`${left}-hard`)).toHaveAttribute(
      "aria-pressed",
      "true",
      { timeout: 20_000 },
    );
    const rightLine = await feelUnder(await tickNext());
    expect(rightLine).not.toBeNull();
    const right = await rightLine!.getAttribute("data-testid");
    await page.getByTestId(`${right}-easy`).click();
    await expect(page.getByTestId(`${right}-easy`)).toHaveAttribute(
      "aria-pressed",
      "true",
      { timeout: 20_000 },
    );
    await page.getByTestId(`${right}-easy`).scrollIntoViewIfNeeded();
    await captureBoth("feel-unilateral");
  });
});

test.describe("workout confirms", () => {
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
    await page.getByTestId("start-workout").click();
    await expect(page.getByTestId("workout-header")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId(/^set-row-/).first()).toBeVisible({
      timeout: 20_000,
    });
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("workout discard confirm", async () => {
    // Nothing recorded yet, so the close button offers to discard.
    await page.getByTestId("abandon-workout").click();
    await expect(page.getByTestId("abandon-confirm")).toBeVisible();
    await capture(page, "workout", "discard-confirm");
    await page.getByTestId("abandon-cancel").click();
    await expect(page.getByTestId("abandon-confirm")).toHaveCount(0);
  });

  test("workout substitute picker", async () => {
    const menu = page
      .getByTestId(/^menu-[0-9a-f-]{36}$/)
      .filter({ visible: true })
      .first();
    await menu.scrollIntoViewIfNeeded();
    await menu.click();
    await page.getByTestId(/^substitute-[0-9a-f-]{36}$/).click();
    await expect(page.getByTestId(/^substitute-picker-/)).toBeVisible({
      timeout: 20_000,
    });
    await capture(page, "workout", "substitute-picker");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId(/^substitute-picker-/)).toHaveCount(0);
  });

  test("workout abandon confirm", async () => {
    // One set recorded, so the same button now offers to abandon.
    await page
      .getByTestId(/^set-row-/)
      .first()
      .getByTestId(/^complete-set-/)
      .click();
    await expect(page.getByTestId("timer-bar")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("abandon-workout").click();
    await expect(page.getByTestId("abandon-confirm")).toBeVisible();
    await capture(page, "workout", "abandon-confirm");
    await page.getByTestId("abandon-cancel").click();
    await expect(page.getByTestId("abandon-confirm")).toHaveCount(0);
  });
});

test.describe("workout failed", () => {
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
    // The server turns the workout's start down, which parks it as a failed
    // change with the recovery the planned start offers.
    await page.route("**/api/workouts/ops", async (route) => {
      const operation = route.request().postDataJSON() as { kind?: string } | null;
      if (operation?.kind !== "start_session") {
        await route.fallback();
        return;
      }
      await route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "conflict", message: "Today's workout moved." },
        }),
      });
    });
    await page.getByTestId("start-workout").click();
    await expect(page.getByTestId(FAILED_CHANGES).first()).toBeVisible({
      timeout: 30_000,
    });
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("workout failed row", async () => {
    await page.getByTestId(FAILED_CHANGES).first().scrollIntoViewIfNeeded();
    await capture(page, "workout", "failed-row");
  });

  test("workout failed sheet", async () => {
    await page.getByTestId(FAILED_CHANGES).first().click();
    await expect(page.getByTestId("failed-operations-sheet")).toBeVisible();
    await expect(page.getByTestId(/^recovery-/).first()).toBeVisible();
    await capture(page, "workout", "failed-sheet");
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

  test("today new account", async () => {
    // No workout logged yet: the graph is empty and says what fills it.
    await page.goto("/today");
    await expect(page.getByTestId("today-graph")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("Each workout fills a square")).toBeVisible();
    await capture(page, "today", "new-account");
  });

  test("today status row", async () => {
    // The install hint is the status row's line when nothing more urgent is.
    await page.goto("/today");
    await page.evaluate(() =>
      window.localStorage.removeItem("cyclefit:a2hs-dismissed"),
    );
    await page.reload();
    await expect(page.getByTestId("install-guidance")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("install-guidance").scrollIntoViewIfNeeded();
    await capture(page, "today", "status-row");
    await page.getByTestId("dismiss-install-guidance").click();
    await expect(page.getByTestId("install-guidance")).toHaveCount(0);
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

test.describe("plan empty", () => {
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

  test("plan list empty", async () => {
    // Onboarding's proposal turned down, which leaves nothing planned.
    await page.getByTestId("delete-cycle").click();
    await page.getByTestId("delete-cycle-confirmed").click();
    await expect(page).toHaveURL(/\/plan$/, { timeout: 20_000 });
    await expect(page.getByTestId("no-cycles")).toBeVisible({ timeout: 20_000 });
    await capture(page, "plan", "empty");
  });

  test("plan new form", async () => {
    await page.goto("/plan/new");
    await expect(page.getByTestId("cycle-form")).toBeVisible({ timeout: 20_000 });
    await capture(page, "plan", "new");
  });
});

test.describe("plan cycles", () => {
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
    // Onboarding's proposal started, then moved into the past so its window
    // has closed and it has a review waiting.
    const activeId = page.url().split("/plan/")[1]!;
    await page.getByTestId("activate-cycle").click();
    await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
    await ageCycle(activeId);
    // And a next plan started by hand and saved as a draft.
    await page.goto("/plan/new");
    await expect(page.getByTestId("cycle-form")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("cycle-goal-input").fill("Strength block");
    await page.getByTestId("day-name-0").fill("Full body");
    await page.getByTestId("add-exercise-0").click();
    await page.getByTestId("exercise-search-input").fill("Bench Variation 00");
    const offered = page.getByTestId(/^pick-exercise-/).first();
    await expect(offered).toBeVisible({ timeout: 10_000 });
    await offered.click();
    await expect(page.getByTestId("exercise-row-0-0")).toBeVisible();
    await page.getByTestId("save-cycle").click();
    await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("plan list with cycles", async () => {
    await page.goto("/plan");
    await expect(page.getByTestId(/^cycle-review-/)).toBeVisible({ timeout: 20_000 });
    await capture(page, "plan", "cycles");
  });
});

test.describe("plan editor", () => {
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
    // Leaves onboarding's generated draft open on /plan/<id>.
    await onboard(page);
  });

  test.afterAll(async () => {
    await page.close();
  });

  /** The same cycle, started, which locks it and brings its active controls. */
  async function ensureStarted(): Promise<void> {
    if (started) return;
    const cycleId = page.url().split("/plan/")[1]!;
    await page.getByTestId("activate-cycle").click();
    await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
    await page.goto(`/plan/${cycleId}`);
    await expect(page.getByTestId("cycle-locked-notice")).toBeVisible({
      timeout: 20_000,
    });
    started = true;
  }

  async function scrollTo(testId: string): Promise<void> {
    await page
      .getByTestId(testId)
      .evaluate((element) => element.scrollIntoView({ block: "start" }));
  }

  test("plan editor draft header", async () => {
    test.skip(started, "needs the draft before it is started");
    await expect(page.getByTestId("draft-status")).toBeVisible({ timeout: 20_000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await capture(page, "plan-editor", "draft-header");
  });

  test("plan editor day", async () => {
    test.skip(started, "needs the draft before it is started");
    await scrollTo("day-card-0");
    await capture(page, "plan-editor", "day");
  });

  test("plan editor actions", async () => {
    test.skip(started, "needs the draft before it is started");
    await scrollTo("activate-cycle");
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await capture(page, "plan-editor", "actions");
  });

  test("plan editor exercise sheet", async () => {
    test.skip(started, "needs the draft before it is started");
    await page.getByTestId("exercise-row-0-0").click();
    await expect(page.getByTestId("exercise-settings")).toBeVisible();
    await capture(page, "plan-editor", "exercise-sheet");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("plan editor exercise picker", async () => {
    test.skip(started, "needs the draft before it is started");
    await page.getByTestId("add-exercise-0").click();
    await expect(page.getByTestId("exercise-picker")).toBeVisible();
    await page.getByTestId("exercise-search-input").fill("Bench");
    await expect(page.getByTestId(/^pick-exercise-/).first()).toBeVisible({
      timeout: 10_000,
    });
    await capture(page, "plan-editor", "exercise-picker");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("plan editor rest days", async () => {
    test.skip(started, "needs the draft before it is started");
    // Two rest days in a row, between workout days, then back as they were so
    // starting the plan later starts the draft unchanged.
    for (const day of [1, 2]) await page.getByTestId(`rest-toggle-${day}`).click();
    await expect(page.getByTestId("day-card-2")).toContainText("Rest day");
    await scrollTo("day-card-1");
    await page.evaluate(() => window.scrollBy(0, -120));
    await capture(page, "plan-editor", "rest-days");
    for (const day of [1, 2]) await page.getByTestId(`rest-toggle-${day}`).click();
    await expect(page.getByTestId("day-name-2")).toBeVisible();
  });

  test("plan editor group", async () => {
    test.skip(started, "needs the draft before it is started");
    // The capture adds a group to the day: two of its ungrouped lifts, next to
    // each other, run as a new one. Which rows are ungrouped depends on the
    // day's shape (a push day has no core circuit and its arm superset needs
    // triceps lifts the catalog may not hold) and on the session length, so
    // they are read off the screen: the first such pair after the opening
    // lifts, or failing that the first pair anywhere.
    await expect(page.getByTestId("day-card-0")).toBeVisible({ timeout: 20_000 });
    const existing = await page.getByTestId(/^edit-group-0-\d+$/).count();
    const added = page.getByTestId(`edit-group-0-${String(existing)}`);
    const ungrouped = await page
      .locator('li:not([data-grouped]) [data-testid^="exercise-row-0-"]')
      .evaluateAll((rows) =>
        rows.map((row) =>
          Number(
            (row.getAttribute("data-testid") ?? "").replace("exercise-row-0-", ""),
          ),
        ),
      );
    const pairs = ungrouped.filter((index) => ungrouped.includes(index + 1));
    const first = pairs.find((index) => index >= 2) ?? pairs[0];
    if (first === undefined) {
      throw new Error(
        `day 0 has no two neighbouring ungrouped lifts to group: ${JSON.stringify(ungrouped)}`,
      );
    }
    await page.getByTestId("add-group-0").click();
    // A new group opens its own settings first.
    await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(added).toContainText("no exercises yet");
    for (const row of [first, first + 1].map((index) => `0-${String(index)}`)) {
      await page.getByTestId(`exercise-row-${row}`).click();
      await expect(page.getByTestId("exercise-settings")).toBeVisible();
      await page.getByTestId(`group-${row}`).click();
      await page
        .getByTestId(new RegExp(`^pick-group-${row}-(?!none$)`))
        .last()
        .click();
      await page.getByTestId(`exercise-settings-done-${row}`).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }
    // Its bracket now opens on a row rather than standing empty.
    await expect(added).toBeVisible();
    await expect(added).not.toContainText("no exercises yet");
    await scrollTo("day-card-0");
    await capture(page, "plan-editor", "group");
    // And ungrouped again: this generated draft will not start with a group
    // added, which is the plan's business rather than the capture's.
    await added.click();
    await page.getByTestId(/^remove-group-/).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(added).toHaveCount(0);
    await expect(page.getByTestId(/^edit-group-0-\d+$/)).toHaveCount(existing);
  });

  test("plan editor active", async () => {
    await ensureStarted();
    await page.evaluate(() => window.scrollTo(0, 0));
    await capture(page, "plan-editor", "active");
  });

  test("plan editor active controls", async () => {
    await ensureStarted();
    // Every change to the live plan sits behind the header's one ⋯.
    await page.evaluate(() => window.scrollTo(0, 0));
    await openPlanChangeMenu(page);
    await expect(page.getByTestId("plan-change-reset")).toBeVisible();
    await capture(page, "plan-editor", "active-controls");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("plan editor reset confirm", async () => {
    await ensureStarted();
    await openPlanChange(page, "plan-change-reset");
    await page.getByTestId("reset-plan-begin").click();
    await expect(page.getByTestId("reset-plan-confirm")).toBeVisible({
      timeout: 20_000,
    });
    await capture(page, "plan-editor", "reset-confirm");
    await page.getByTestId("reset-plan-keep").click();
    await expect(page.getByTestId("reset-plan-begin")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("plan editor swap picker", async () => {
    await ensureStarted();
    await openPlanChange(page, "plan-change-swap");
    await expect(page.getByTestId("swap-days")).toBeVisible();
    await page.getByTestId("swap-first").click();
    // The date picker opens on top of the swap's own sheet.
    await expect(page.getByRole("dialog")).toHaveCount(2);
    await capture(page, "plan-editor", "swap-picker");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("plan editor exit confirm", async () => {
    await ensureStarted();
    // The plan offers both exits; End is the one that keeps the history.
    await openPlanChange(page, "plan-end-begin");
    await expect(page.getByTestId("plan-end-confirm")).toBeVisible();
    await capture(page, "plan-editor", "exit-confirm");
    // Keeping the plan closes the sheet the menu opened.
    await page.getByTestId("plan-exit-keep").click();
    await expect(page.getByTestId("plan-exit-keep")).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
});

test.describe("review", () => {
  let page: Page;
  let computed = false;
  let cycleId = "";

  test.beforeAll(async ({ browser }) => {
    await withPool(resetIdentity);
    page = await browser.newPage({
      viewport: { width: WIDTHS[0], height: HEIGHT[WIDTHS[0]] },
      timezoneId: "America/Chicago",
      extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.designCapture),
    });
    await register(page, "Capture");
    await onboard(page);
    // A cycle with one workout logged at its target, so the engine has a
    // move to offer, then moved into the past so its review is waiting.
    cycleId = await buildAndActivate(page, {
      progression: "linear",
      reps: 8,
      targetLoadKg: 60,
    });
    await logAndFinishToday(page);
    await ageCycle(cycleId);
  });

  test.afterAll(async () => {
    await page.close();
  });

  async function ensureComputed(): Promise<void> {
    if (computed) return;
    await page.goto(`/review/${cycleId}`);
    await page.getByTestId("compute-review").click();
    await expect(page.getByTestId("review-tiles")).toBeVisible({ timeout: 30_000 });
    computed = true;
  }

  async function scrollTo(testId: string | RegExp): Promise<void> {
    await page
      .getByTestId(testId)
      .first()
      .evaluate((element) => element.scrollIntoView({ block: "start" }));
    await page.evaluate(() => window.scrollBy(0, -16));
  }

  test("review today card", async () => {
    test.skip(computed, "needs the cycle before it is measured");
    await page.goto("/today");
    await expect(page.getByTestId("cycle-ended")).toBeVisible({ timeout: 20_000 });
    await capture(page, "review", "today");
    // Not clicked: the entry link asks for the measuring, and the next test
    // needs the cycle as a plain visit finds it, still unmeasured.
  });

  test("review ready", async () => {
    test.skip(computed, "needs the review before it is measured");
    await page.goto(`/review/${cycleId}`);
    await expect(page.getByTestId("review-not-computed")).toBeVisible({
      timeout: 20_000,
    });
    await capture(page, "review", "ready");
  });

  test("review top", async () => {
    await ensureComputed();
    await page.evaluate(() => window.scrollTo(0, 0));
    await capture(page, "review", "top");
  });

  test("review exercise", async () => {
    await ensureComputed();
    await scrollTo(/^review-exercise-/);
    await capture(page, "review", "exercise");
  });

  test("review actions", async () => {
    await ensureComputed();
    await scrollTo(/^review-actions-/);
    await capture(page, "review", "actions");
  });

  test("review next cycle", async () => {
    await ensureComputed();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await capture(page, "review", "next");
  });
});

test.describe("coach", () => {
  const AI_BASE_URL = `http://localhost:${String(process.env.E2E_AI_PORT ?? 3101)}`;
  const STUB = `http://localhost:${String(process.env.MODEL_STUB_PORT ?? 3199)}`;
  let page: Page;

  /** What the model stub answers with from now on. */
  async function useScenario(scenario: {
    kind: string;
    reply?: string;
  }): Promise<void> {
    const response = await fetch(`${STUB}/__scenario`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(scenario),
    });
    if (!response.ok) throw new Error("the model stub refused the scenario");
  }

  /**
   * The same exercise on day 0 and day 2, the rest rest days, activated so day
   * 0 is today: with day 0 logged, a step up on day 2 is an option the coach
   * can propose.
   */
  async function buildTwoDayPlan(): Promise<void> {
    await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });
    await page.getByTestId("delete-cycle").click();
    await page.getByTestId("delete-cycle-confirmed").click();
    await expect(page).toHaveURL(/\/plan$/, { timeout: 20_000 });

    await page.goto("/plan/new");
    await expect(page.getByTestId("cycle-form")).toBeVisible();
    await page.getByTestId("cycle-goal-input").fill("Base building");
    for (const day of [0, 2]) {
      await page.getByTestId(`day-name-${String(day)}`).fill("Full body");
      await page.getByTestId(`add-exercise-${String(day)}`).click();
      await page.getByTestId("exercise-search-input").fill("Bench Variation 00");
      const offered = page.getByTestId(/^pick-exercise-/).first();
      await expect(offered).toBeVisible({ timeout: 10_000 });
      await offered.click();
      await expect(page.getByTestId(`exercise-row-${String(day)}-0`)).toBeVisible();
    }
    const dayCount = await editorDayCount(page);
    for (const day of [1, ...Array.from({ length: dayCount - 3 }, (_u, i) => i + 3)]) {
      await page.getByTestId(`rest-toggle-${String(day)}`).click();
    }
    await page.getByTestId("save-cycle").click();
    await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });
    await page.getByTestId("activate-cycle").click();
    await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
  }

  async function ask(question: string): Promise<void> {
    await page.getByTestId("coach-input").fill(question);
    await page.getByTestId("coach-send").click();
  }

  test.beforeAll(async ({ browser }) => {
    await withPool(resetIdentity);
    await useScenario({ kind: "answer", reply: "Your plan has one workout today." });
    page = await browser.newPage({
      baseURL: AI_BASE_URL,
      viewport: { width: WIDTHS[0], height: HEIGHT[WIDTHS[0]] },
      timezoneId: "America/Chicago",
      extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.designCapture),
    });
    await register(page, "Capture");
    await onboard(page);
    await buildTwoDayPlan();
    await logAndFinishToday(page);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("coach panel empty", async () => {
    await page.goto("/today");
    // Today carries no coach entry of its own: the bubble every screen has opens it.
    await page.getByTestId("coach-bubble").click();
    await expect(page.getByTestId("coach-panel")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("coach-starters")).toBeVisible();
    await capture(page, "coach", "panel-empty");
  });

  test("coach panel reply", async () => {
    await ask("How is my week looking?");
    await expect(page.getByTestId("coach-reply")).toBeVisible({ timeout: 60_000 });
    await capture(page, "coach", "panel-reply");
  });

  test("coach panel proposal", async () => {
    await useScenario({
      kind: "propose_option",
      reply: "Your logged sets support a small step up on the next session.",
    });
    await ask("Can I go up next time?");
    const proposal = page.getByTestId("coach-proposal");
    await expect(proposal).toBeVisible({ timeout: 60_000 });
    await proposal.evaluate((element) => element.scrollIntoView({ block: "start" }));
    await capture(page, "coach", "panel-proposal");
  });

  test("coach full", async () => {
    await page.goto("/coach");
    await expect(page.getByTestId("coach-panel")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("coach-reply").first()).toBeVisible({
      timeout: 20_000,
    });
    await capture(page, "coach", "full");
  });

  test("coach failure", async () => {
    await useScenario({ kind: "down" });
    await ask("And the week after?");
    await expect(page.getByTestId("coach-failure")).toBeVisible({ timeout: 60_000 });
    // The transcript does not follow the newest turn; bring the failure in.
    await page.getByTestId("coach-failure").scrollIntoViewIfNeeded();
    await capture(page, "coach", "failure");
  });

  test("coach delete", async () => {
    await page.getByTestId("coach-delete").click();
    await expect(page.getByTestId("coach-delete-confirm")).toBeVisible();
    await capture(page, "coach", "delete");
    await page.getByTestId("coach-delete-keep").click();
  });

  test("coach thinking", async () => {
    // The send never answers, so the turn stays on its "thinking" event.
    await page.route("**/api/coach/threads/*/messages", (route) =>
      route.request().method() === "POST" ? undefined : route.continue(),
    );
    await ask("What about the week after that?");
    const thinking = page.getByText(/is thinking…/);
    await expect(thinking).toBeVisible({ timeout: 20_000 });
    await thinking.scrollIntoViewIfNeeded();
    await capture(page, "coach", "thinking");
  });
});

test.describe("library", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    await withPool(resetIdentity);
    page = await browser.newPage({
      viewport: { width: WIDTHS[0], height: HEIGHT[WIDTHS[0]] },
      timezoneId: "America/Chicago",
      extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.designCapture),
    });
    await register(page, "Capture");
    await expect(page).toHaveURL(/\/(today|onboarding)/, { timeout: 20_000 });
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("library list", async () => {
    await page.goto("/library");
    await expect(page.getByTestId("exercise-link").first()).toBeVisible({
      timeout: 20_000,
    });
    await capture(page, "library", "list");
  });

  test("library facet sheet", async () => {
    await page.getByTestId("facet-muscle").click();
    await page
      .getByTestId(/^filter-muscle-/)
      .first()
      .click();
    await page
      .getByTestId(/^filter-muscle-/)
      .nth(1)
      .click();
    await capture(page, "library", "facet-sheet");
    await page.getByTestId("facet-done").click();
  });

  test("library filtered", async () => {
    await expect(page.getByTestId("facet-muscle")).toContainText("Muscle · 2");
    await capture(page, "library", "filtered");
  });

  test("library more sheet", async () => {
    await page.getByTestId("facet-more").click();
    await page.getByTestId("pick-status-all").click();
    await capture(page, "library", "more-sheet");
    await page.getByTestId("more-done").click();
  });

  test("library no match", async () => {
    await page.goto("/library");
    await page.getByTestId("library-search").fill("Zercher handstand");
    await expect(page.getByTestId("no-exercises")).toBeVisible({ timeout: 20_000 });
    await capture(page, "library", "no-match");
  });

  test("library detail", async () => {
    await page.goto("/library");
    await page.getByTestId("exercise-link").first().click();
    await expect(page.getByTestId("exercise-name")).toBeVisible({ timeout: 20_000 });
    await capture(page, "library", "detail");
  });

  test("library new exercise", async () => {
    await page.goto("/library/new");
    await expect(page.getByTestId("exercise-name-input")).toBeVisible({
      timeout: 20_000,
    });
    await page
      .getByTestId(/^pick-muscle-/)
      .nth(1)
      .click();
    await capture(page, "library", "new");
  });

  test("library new exercise errors", async () => {
    await page.goto("/library/new");
    await page.getByTestId("create-exercise").click();
    await expect(page.getByTestId("name-error")).toBeVisible({ timeout: 10_000 });
    await capture(page, "library", "new-errors");
  });
});

test.describe("history", () => {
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
    await buildAndActivate(page);
    await logAndFinishToday(page);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("history detail", async () => {
    const id = await withPool(async (pool) => {
      const { rows } = await pool.query<{ id: string }>(
        "select id from workout_sessions where status = 'completed' order by started_at desc limit 1",
      );
      return rows[0]!.id;
    });
    await page.goto(`/history/${id}`);
    await expect(page.getByTestId("detail-exercise-list")).toBeVisible({
      timeout: 20_000,
    });
    await capture(page, "history", "detail");
  });

  test("history import empty", async () => {
    await page.goto("/history/import");
    await expect(page.getByTestId("import-no-runs")).toBeVisible({ timeout: 20_000 });
    await capture(page, "history", "import-empty");
  });

  test("history import run", async () => {
    await page.getByTestId("import-file").setInputFiles({
      name: "strong.csv",
      mimeType: "text/csv",
      buffer: readFileSync("tests/fixtures/strong-comma.csv"),
    });
    await page.getByTestId("pick-import-unit-lb").click();
    await page.getByTestId("import-submit").click();
    await expect(page.getByTestId("import-summary")).toBeVisible({ timeout: 30_000 });
    await capture(page, "history", "import-run");
    await page
      .getByTestId("import-pending")
      .evaluate((section) => section.scrollIntoView({ block: "start" }));
    await capture(page, "history", "import-pending");
  });

  test("history import discard", async () => {
    await page.getByTestId("import-discard").click();
    await expect(page.getByTestId("import-discard-confirm")).toBeVisible({
      timeout: 10_000,
    });
    await capture(page, "history", "import-discard");
    await page.getByTestId("import-discard-cancel").click();
  });

  test("history imported detail", async () => {
    await page
      .getByTestId(/^import-session-/)
      .first()
      .click();
    await expect(page.getByTestId("detail-exercise-list")).toBeVisible({
      timeout: 20_000,
    });
    await capture(page, "history", "detail-imported");
  });

  test("history import list", async () => {
    await page.goto("/history/import");
    await expect(page.getByTestId("import-pending-runs")).toBeVisible({
      timeout: 20_000,
    });
    await capture(page, "history", "import-list");
  });

  // Stats reads the same account: one logged workout and the imported Strong
  // history, which is what fills the tables.
  async function openStats(tab: string, ready: string): Promise<void> {
    await page.goto(`/stats?tab=${tab}`);
    await expect(page.getByTestId(ready)).toBeVisible({ timeout: 20_000 });
  }

  async function scrollTo(testId: string): Promise<void> {
    await page
      .getByTestId(testId)
      .evaluate((node) => node.scrollIntoView({ block: "start" }));
  }

  test("stats overview", async () => {
    await openStats("overview", "summary-tiles");
    await expect(page.getByTestId("records-timeline")).toBeVisible({ timeout: 20_000 });
    await capture(page, "stats", "overview");
    await scrollTo("records-card");
    await capture(page, "stats", "overview-records");
  });

  test("stats body first reading", async () => {
    await openStats("body", "bodyweight-trend");
    await expect(page.getByTestId("bodyweight-current")).toBeVisible({
      timeout: 20_000,
    });
    await capture(page, "stats", "body-first");
  });

  test("stats body", async () => {
    // Eight weekly weigh-ins, drifting down, so the line has a shape.
    await withPool(async (pool) => {
      await pool.query(
        `insert into bodyweight_entries (id, user_id, measured_on, weight_kg)
         select gen_random_uuid(), s.user_id, current_date - (n * 7), 80.2 + n * 0.3 + (n % 3) * 0.2
         from (select user_id from workout_sessions where status = 'completed'
               order by started_at desc limit 1) s,
              generate_series(1, 8) n
         on conflict do nothing`,
      );
    });
    await openStats("body", "bodyweight-chart");
    await expect(page.getByTestId("body-map")).toBeVisible({ timeout: 20_000 });
    await capture(page, "stats", "body");
    await scrollTo("body-segment");
    await capture(page, "stats", "body-balance");
    await scrollTo("volume-trend");
    await capture(page, "stats", "body-volume");
    await scrollTo("bodyweight-trend");
    await captureLight(page, "stats", "body");
  });

  test("stats region sheet", async () => {
    await scrollTo("body-segment");
    // From the keyboard: a region's shapes overlap its neighbours', so a
    // pointer aimed at the group can land on another region's path.
    await page.getByTestId("body-region-quadriceps").first().focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId(/^region-sheet-/)).toBeVisible({ timeout: 10_000 });
    await capture(page, "stats", "region-sheet");
    await page.keyboard.press("Escape");
  });

  test("stats exercises", async () => {
    await openStats("exercises", "stats-exercise");
    await expect(page.getByTestId("e1rm-chart")).toBeVisible({ timeout: 20_000 });
    await capture(page, "stats", "exercises");
    await page
      .getByTestId(/^pick-stats-exercise-/)
      .nth(1)
      .click();
    await expect(page.getByTestId("series-caption")).toBeVisible({ timeout: 20_000 });
    await capture(page, "stats", "exercises-picked");
  });

  test("stats history", async () => {
    await openStats("history", "history-list");
    await capture(page, "stats", "history");
  });
});

test.describe("inspiration", () => {
  let page: Page;
  let failedId = "";

  /** A 1×1 red PNG: a real file the media pipeline accepts, and no more. */
  const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
    "base64",
  );

  test.beforeAll(async ({ browser }) => {
    await withPool(resetIdentity);
    page = await browser.newPage({
      viewport: { width: WIDTHS[0], height: HEIGHT[WIDTHS[0]] },
      timezoneId: "America/Chicago",
      extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.designCapture),
    });
    await register(page, "Capture");
    await expect(page).toHaveURL(/\/(today|onboarding)/, { timeout: 20_000 });
  });

  test.afterAll(async () => {
    await page.close();
  });

  async function scrollTo(testId: string): Promise<void> {
    await page.getByTestId(testId).first().scrollIntoViewIfNeeded();
  }

  test("inspiration empty", async () => {
    await page.goto("/inspiration");
    await expect(page.getByTestId("inspiration-empty")).toBeVisible({
      timeout: 20_000,
    });
    await capture(page, "inspiration", "empty");
  });

  test("inspiration inbox", async () => {
    // A link that asks for its file, then a photo that lands in review.
    await page
      .getByTestId("inspiration-url")
      .fill("https://www.instagram.com/reel/CyCleFitReel01/");
    await page.getByTestId("inspiration-submit").click();
    await expect(page.getByTestId(/^inspiration-status-/).first()).toHaveText(
      "Needs upload",
      { timeout: 30_000 },
    );
    await page
      .getByTestId("inspiration-file")
      .setInputFiles({ name: "split-squat.png", mimeType: "image/png", buffer: PNG });
    await page.getByTestId("inspiration-title").fill("Bulgarian split squat");
    await page.getByTestId("inspiration-submit").click();
    await expect(page.getByText("Needs your review").first()).toBeVisible({
      timeout: 60_000,
    });

    // Earlier runs, one of each settled status, so the days and icons show.
    failedId = await withPool(async (pool) => {
      const owner = `(select user_id from inspirations order by created_at desc limit 1)`;
      await pool.query(
        `insert into inspirations (id, user_id, status, title, source_url, created_at)
         values
           (gen_random_uuid(), ${owner}, 'approved', 'Cossack squat', null, now() - interval '1 day'),
           (gen_random_uuid(), ${owner}, 'rejected', 'Warm-up flow', null, now() - interval '1 day 2 hours')`,
      );
      const failed = await pool.query<{ id: string }>(
        `insert into inspirations (id, user_id, status, title, source_url, failure_reason, created_at)
         values (gen_random_uuid(), ${owner}, 'failed', 'Sled push',
                 'https://example.com/clips/sled-push.mp4', 'media_unreadable',
                 now() - interval '4 days')
         returning id`,
      );
      return failed.rows[0]!.id;
    });
    await page.reload();
    await expect(page.getByTestId(`inspiration-item-${failedId}`)).toBeVisible({
      timeout: 20_000,
    });
    await capture(page, "inspiration", "inbox");
    await scrollTo(`inspiration-item-${failedId}`);
    await capture(page, "inspiration", "runs");
    await captureLight(page, "inspiration", "runs");
    // Under the red ramp, Approved must not wear failure's colour.
    await page.evaluate(() => {
      document.documentElement.dataset.accent = "red";
    });
    await capture(page, "inspiration", "runs-red");
    await page.evaluate(() => {
      delete document.documentElement.dataset.accent;
    });
  });

  test("inspiration live runs", async () => {
    // Held where the drain would take them, so Queued and Analysing are seen.
    await page.route("**/drain", (route) => route.abort());
    await withPool(async (pool) => {
      const owner = `(select user_id from inspirations order by created_at desc limit 1)`;
      await pool.query(
        `insert into inspirations (id, user_id, status, title, source_url, created_at)
         values
           (gen_random_uuid(), ${owner}, 'pending', 'Landmine press', 'https://example.com/clips/landmine.mp4', now()),
           (gen_random_uuid(), ${owner}, 'processing', 'Copenhagen plank', 'https://example.com/clips/copenhagen.mp4', now() - interval '1 minute')`,
      );
    });
    await page.reload();
    await expect(page.getByText("Analysing").first()).toBeVisible({ timeout: 20_000 });
    await scrollTo("inspiration-screen");
    await page.getByRole("heading", { name: "Your inbox" }).scrollIntoViewIfNeeded();
    await capture(page, "inspiration", "live");
    await captureLight(page, "inspiration", "live");
    await page.unroute("**/drain");
    // Out of the way of the review states that follow.
    await withPool((pool) =>
      pool.query(
        `delete from inspirations where title in ('Landmine press', 'Copenhagen plank')`,
      ),
    );
    await page.reload();
  });

  test("inspiration review name", async () => {
    await page.getByRole("link", { name: "Open Bulgarian split squat" }).click();
    await expect(page.getByTestId("candidate-name")).toBeVisible({ timeout: 20_000 });
    await capture(page, "inspiration", "review-name");
  });

  test("inspiration review candidate", async () => {
    await page.getByTestId("candidate-name").fill("Air Squat Variation 18");
    await page.getByTestId("candidate-name-submit").click();
    await expect(page.getByTestId("candidate-link")).toBeVisible({ timeout: 30_000 });
    await scrollTo("inspiration-media");
    await capture(page, "inspiration", "review-candidate");
    await scrollTo("candidate-link");
    await capture(page, "inspiration", "review-link");
    await scrollTo("candidate-create");
    await capture(page, "inspiration", "review-add");
    await scrollTo("candidate-reject");
    await capture(page, "inspiration", "review-footer");
  });

  test("inspiration review delete", async () => {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.getByTestId("inspiration-delete").click();
    await expect(page.getByTestId("inspiration-delete-confirm")).toBeVisible({
      timeout: 10_000,
    });
    await capture(page, "inspiration", "review-delete");
    await page.getByTestId("inspiration-delete-cancel").click();
  });

  test("inspiration review decided", async () => {
    await page.getByTestId("candidate-link").click();
    await expect(page.getByTestId("inspiration-all-decided")).toBeVisible({
      timeout: 30_000,
    });
    await capture(page, "inspiration", "review-decided");
  });

  test("inspiration review failed", async () => {
    await page.goto(`/inspiration/${failedId}`);
    await expect(page.getByTestId("inspiration-failure")).toBeVisible({
      timeout: 20_000,
    });
    await capture(page, "inspiration", "review-failed");
  });
});

test.describe("settings", () => {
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

  async function scrollTo(testId: string): Promise<void> {
    await page.getByTestId(testId).first().scrollIntoViewIfNeeded();
  }

  /**
   * Settings is the one screen that shows which theme is on, so its light
   * captures pick Light for real, and the picker reads pressed, then go back.
   */
  async function captureSettingsLight(surface: string, state: string): Promise<void> {
    const picker = page.getByTestId("pick-theme-light");
    const keep = await page.evaluate(() => window.scrollY);
    await picker.click();
    await expect(picker).toHaveAttribute("aria-pressed", "true");
    await page.evaluate((y) => window.scrollTo(0, y), keep);
    await capture(page, surface, `${state}-light`);
    await page.getByTestId("pick-theme-dark").click();
    await page.evaluate((y) => window.scrollTo(0, y), keep);
  }

  test("settings top", async () => {
    await page.goto("/settings");
    await expect(page.getByTestId("preferences-form")).toBeVisible({ timeout: 20_000 });
    await capture(page, "settings", "top");
    await captureSettingsLight("settings", "top");
  });

  test("settings sections", async () => {
    await scrollTo("preferences-experience");
    await capture(page, "settings", "profile");
    await scrollTo("training-setup-link");
    await capture(page, "settings", "training");
    // The longest rest the field takes, unsaved: the widest value in the row.
    await page.getByTestId("preferences-rest-seconds-value").fill("3600");
    await scrollTo("appearance");
    await capture(page, "settings", "appearance");
    await captureSettingsLight("settings", "appearance");
    await scrollTo("save-preferences");
    await capture(page, "settings", "footer");
  });

  test("settings accent picked", async () => {
    // Picking previews at once: the swatch is checked and the page takes its ramp.
    await scrollTo("appearance");
    await page.getByTestId("pick-accent-violet").click();
    await expect(page.getByTestId("pick-accent-violet")).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await capture(page, "settings", "accent-violet");
    await captureSettingsLight("settings", "accent-violet");
    await page.getByTestId("pick-accent-lime").click();
  });

  test("settings errors", async () => {
    await scrollTo("preferences-rest-seconds");
    await page.getByTestId("preferences-rest-seconds-value").fill("0");
    await page.getByTestId("save-preferences").click();
    await expect(page.getByTestId("rest-seconds-error")).toBeVisible({
      timeout: 10_000,
    });
    await scrollTo("rest-seconds-error");
    await capture(page, "settings", "errors");
    // The refused value is still unsaved, so leaving the page asks first.
    page.once("dialog", (dialog) => void dialog.accept());
    await page.reload();
  });

  test("settings sheets", async () => {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.getByTestId("account-name").click();
    await expect(page.getByTestId("account-name-input")).toBeVisible();
    await capture(page, "settings", "account-name-sheet");
    await page.getByTestId("cancel-account-name").click();
    await scrollTo("licence-row");
    await page.getByTestId("licence-row").first().click();
    await expect(page.getByTestId("licence-text")).toBeVisible();
    await capture(page, "settings", "licence-sheet");
    await page.getByTestId("close-licence").click();
    await page.getByTestId("install-help-row").click();
    await expect(page.getByTestId("close-install-help")).toBeVisible();
    await capture(page, "entry", "install-help-sheet");
    await page.getByTestId("close-install-help").click();
  });

  test("security top", async () => {
    await page.goto("/settings/security");
    await expect(page.getByTestId("password-row")).toBeVisible({ timeout: 20_000 });
    await capture(page, "security", "top");
    await captureLight(page, "security", "top");
  });

  test("security invite", async () => {
    await page.getByTestId("create-invite-button").click();
    await expect(page.getByTestId("fresh-invite")).toBeVisible({ timeout: 10_000 });
    await scrollTo("fresh-invite");
    await capture(page, "security", "invite");
  });

  test("security password sheet", async () => {
    await page.getByTestId("password-row").click();
    await expect(page.getByTestId("save-password")).toBeVisible();
    await capture(page, "security", "password-sheet");
    await page.getByTestId("cancel-password").click();
  });

  test("entry today card", async () => {
    // The walkthrough's Continue silenced the card; clear that to see it.
    await page.goto("/today");
    await page.evaluate(() =>
      window.localStorage.removeItem("cyclefit:a2hs-dismissed"),
    );
    await page.reload();
    await expect(page.getByTestId("install-guidance")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("install-guidance").scrollIntoViewIfNeeded();
    await capture(page, "entry", "today-card");
  });
});

test.describe("auth", () => {
  let page: Page;
  let invite = "";

  test.beforeAll(async ({ browser }) => {
    await withPool(resetIdentity);
    page = await browser.newPage({
      viewport: { width: WIDTHS[0], height: HEIGHT[WIDTHS[0]] },
      timezoneId: "America/Chicago",
      extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.designCapture),
    });
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("auth register first user", async () => {
    await page.goto("/register");
    await expect(page.getByRole("heading", { name: "Set up CycleFit" })).toBeVisible({
      timeout: 20_000,
    });
    await capture(page, "auth", "register-bootstrap");
    await captureLight(page, "auth", "register-bootstrap");
  });

  test("auth register error", async () => {
    await page.getByTestId("username-input").fill("Not Valid");
    await page.getByTestId("register-button").click();
    await expect(page.getByTestId("auth-error")).toBeVisible();
    await capture(page, "auth", "register-error");
  });

  test("entry install", async () => {
    await page.getByTestId("username-input").fill("capture");
    await page.getByTestId("display-name-input").fill("Capture");
    await page.getByTestId("password-input").fill("correct horse battery");
    await page.getByTestId("register-button").click();
    await expect(page.getByTestId("install-continue")).toBeVisible({ timeout: 20_000 });
    await capture(page, "entry", "install");
    await captureLight(page, "entry", "install");
    await page.getByTestId("install-steps-ios").locator("summary").click();
    await capture(page, "entry", "install-open");
    await page.getByTestId("install-continue").click();
    await expect(page).toHaveURL(/\/(today|onboarding)/, { timeout: 20_000 });
  });

  test("entry offline", async () => {
    await page.goto("/~offline");
    await expect(page.getByRole("heading", { name: /offline/ })).toBeVisible();
    await capture(page, "entry", "offline");
    await captureLight(page, "entry", "offline");
  });

  test("auth sign-in", async () => {
    await page.goto("/settings/security");
    await page.getByTestId("create-invite-button").click();
    await expect(page.getByTestId("fresh-invite")).toBeVisible({ timeout: 10_000 });
    const link =
      (await page.getByTestId("fresh-invite").locator("code").textContent()) ?? "";
    invite = new URL(link.trim()).searchParams.get("invite") ?? "";
    await page.context().clearCookies();
    await page.goto("/login");
    await expect(page.getByTestId("signin-form")).toBeVisible({ timeout: 20_000 });
    await capture(page, "auth", "sign-in");
    await captureLight(page, "auth", "sign-in");
  });

  test("auth sign-in error", async () => {
    await page.getByTestId("username-input").fill("capture");
    await page.getByTestId("password-input").fill("not the password");
    await page.getByTestId("signin-button").click();
    await expect(page.getByTestId("auth-error")).toBeVisible({ timeout: 10_000 });
    await capture(page, "auth", "sign-in-error");
  });

  test("auth register invite", async () => {
    await page.goto(`/register?invite=${encodeURIComponent(invite)}`);
    await expect(page.getByTestId("invite-input")).toBeVisible({ timeout: 20_000 });
    await capture(page, "auth", "register-invite");
  });
});

test.describe("onboarding", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    await withPool(resetIdentity);
    page = await browser.newPage({
      viewport: { width: WIDTHS[0], height: HEIGHT[WIDTHS[0]] },
      timezoneId: "America/Chicago",
      extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.designCapture),
    });
    await register(page, "Capture");
    await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("onboarding step one", async () => {
    await expect(page.getByTestId("onboarding-form")).toBeVisible({ timeout: 20_000 });
    await capture(page, "onboarding", "about-you");
    await captureLight(page, "onboarding", "about-you");
  });

  test("onboarding step one errors", async () => {
    await page.getByTestId("onboarding-next").click();
    await expect(page.getByRole("alert").first()).toBeVisible();
    await capture(page, "onboarding", "about-you-errors");
  });

  test("onboarding your week", async () => {
    await page.getByTestId("pick-unit-system-imperial").click();
    await page.getByTestId("height-feet").fill("5");
    await page.getByTestId("height-inches").fill("10");
    await page.getByTestId("bodyweight-input").fill("176");
    await page.getByTestId("goal-input").fill("Squat 405");
    await page.getByTestId("experience-select-intermediate").click();
    await page.getByTestId("onboarding-next").click();
    await expect(page.getByTestId("onboarding-step")).toContainText("Step 2 of 4");
    await capture(page, "onboarding", "your-week-empty");
    for (const weekday of [1, 3, 5]) {
      await page.getByTestId(`pick-day-${String(weekday)}`).click();
    }
    // The longest session the field takes: the widest value the stepper holds.
    await page.getByTestId("max-minutes-input-value").fill("240");
    await capture(page, "onboarding", "your-week");
    await captureLight(page, "onboarding", "your-week");
    await page.getByTestId("onboarding-next").click();
  });

  test("onboarding equipment", async () => {
    await expect(page.getByTestId("onboarding-step")).toContainText("Step 3 of 4");
    await page.getByTestId("equipment-select-all").click();
    await page.getByTestId("add-restriction").click();
    await page
      .getByTestId("restriction-description-0")
      .fill("Left shoulder, no overhead pressing");
    await capture(page, "onboarding", "equipment");
    await page.getByTestId("onboarding-next").click();
  });

  test("onboarding answers", async () => {
    await expect(page.getByTestId("onboarding-answers")).toBeVisible();
    await capture(page, "onboarding", "start");
    await captureLight(page, "onboarding", "start");
    await page.getByTestId("onboarding-answers").scrollIntoViewIfNeeded();
    await capture(page, "onboarding", "answers");
    await captureLight(page, "onboarding", "answers");
  });

  test("onboarding save error", async () => {
    await page.route("**/api/onboarding", (route) =>
      route.request().method() === "PUT"
        ? route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ error: "Could not save your answers." }),
          })
        : route.fallback(),
    );
    await page.getByTestId("save-onboarding").click();
    await expect(page.getByTestId("submit-error")).toBeVisible({ timeout: 10_000 });
    await page.getByTestId("onboarding-answers").scrollIntoViewIfNeeded();
    await capture(page, "onboarding", "submit-error");
    await page.unroute("**/api/onboarding");
  });

  test("onboarding planning error", async () => {
    await page.route("**/api/cycles/generate", (route) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "The planner could not write a plan." }),
      }),
    );
    await page.getByTestId("save-onboarding").click();
    await expect(page.getByTestId("planning-error")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("onboarding-answers").scrollIntoViewIfNeeded();
    await capture(page, "onboarding", "planning-error");
    await page.unroute("**/api/cycles/generate");
  });

  test("onboarding plan waiting", async () => {
    // Held until the waiting screen is taken, then let through to the planner.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/cycles/generate", async (route) => {
      await held;
      await route.fallback();
    });
    await page.getByTestId("save-onboarding").click();
    await expect(page.getByTestId("plan-waiting")).toBeVisible({ timeout: 20_000 });
    await capture(page, "onboarding", "plan-waiting");
    await captureLight(page, "onboarding", "plan-waiting");
    release();
    await expect(page).toHaveURL(/\/plan\//, { timeout: 30_000 });
    await page.unroute("**/api/cycles/generate");
  });

  test("onboarding returning", async () => {
    await page.goto("/onboarding");
    await expect(
      page.getByRole("heading", { name: "Your training setup" }),
    ).toBeVisible({
      timeout: 20_000,
    });
    await capture(page, "onboarding", "returning");
  });
});
