import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import {
  ageCycle,
  buildAndActivate,
  logAndFinishToday,
  onboard,
  register,
  withPool,
} from "./support/cycle-journey";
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
    // The day's first two exercises run as one group.
    await page.getByTestId("add-group-0").click();
    // A new group opens its own settings first.
    await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    for (const row of ["0-0", "0-1"]) {
      await page.getByTestId(`exercise-row-${row}`).click();
      await expect(page.getByTestId("exercise-settings")).toBeVisible();
      await page.getByTestId(`group-${row}`).click();
      await page
        .getByTestId(new RegExp(`^pick-group-${row}-(?!none$)`))
        .first()
        .click();
      await page.getByTestId(`exercise-settings-done-${row}`).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }
    await expect(page.getByTestId("edit-group-0-0")).toBeVisible();
    await scrollTo("day-card-0");
    await capture(page, "plan-editor", "group");
    // And ungrouped again: this generated draft will not start with a group
    // added, which is the plan's business rather than the capture's.
    await page.getByTestId("edit-group-0-0").click();
    await page.getByTestId(/^remove-group-/).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByTestId("edit-group-0-0")).toHaveCount(0);
  });

  test("plan editor active", async () => {
    await ensureStarted();
    await page.evaluate(() => window.scrollTo(0, 0));
    await capture(page, "plan-editor", "active");
  });

  test("plan editor active controls", async () => {
    await ensureStarted();
    await scrollTo("reset-plan");
    await capture(page, "plan-editor", "active-controls");
  });
});

test.describe("review", () => {
  let page: Page;
  let computed = false;

  test.beforeAll(async ({ browser }) => {
    await withPool(resetIdentity);
    page = await browser.newPage({
      viewport: { width: WIDTHS[0], height: HEIGHT[WIDTHS[0]] },
      timezoneId: "America/Chicago",
      extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.designCapture),
    });
    await register(page, "Capture");
    await onboard(page);
    // A fortnight with one workout logged at its target, so the engine has a
    // move to offer, then moved into the past so its review is waiting.
    const cycleId = await buildAndActivate(page, {
      progression: "linear",
      reps: 8,
      targetLoadKg: 60,
    });
    await logAndFinishToday(page);
    await ageCycle(cycleId);
    await page.goto(`/review/${cycleId}`);
    await expect(page.getByTestId("review-not-computed")).toBeVisible({
      timeout: 20_000,
    });
  });

  test.afterAll(async () => {
    await page.close();
  });

  async function ensureComputed(): Promise<void> {
    if (computed) return;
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
    await page.getByTestId("cycle-ended-link").click();
    await expect(page.getByTestId("review-not-computed")).toBeVisible({
      timeout: 20_000,
    });
  });

  test("review ready", async () => {
    test.skip(computed, "needs the review before it is measured");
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
    for (const day of [1, ...Array.from({ length: 11 }, (_u, i) => i + 3)]) {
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
    await page.getByTestId("today-coach-entry").click();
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
