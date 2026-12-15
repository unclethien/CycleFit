import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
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
import { addVirtualAuthenticator } from "./support/virtual-authenticator";

/**
 * Where the logger puts things on a real screen, which jsdom cannot draw.
 *
 * Phone held sideways (844 × 390 and 667 × 375): the open set's line and check
 * are in view the moment the workout opens, with the workout header scrolling
 * away rather than holding a third of the height, the exercise demo opening
 * at its compact size, and the "Exercise 1 of 2" bar a two-exercise day shows.
 * While resting, at those sizes and at 568 × 320, the next set's line sits
 * above the dock and the question about the set just ticked stays in view.
 * Upright: the "Tick again" toast sits on the rest dock and never over the set
 * being worked on.
 *
 * One journey, because every step needs the workout the one before started.
 */

test.describe.configure({ mode: "serial", timeout: 120_000 });
test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.loggerLayout),
});

/**
 * The media volume the e2e servers serve (`MEDIA_STORAGE_PATH` in
 * playwright.config.ts). The seeded catalog carries no media, so the demo is
 * written straight into it and recorded against the exercise.
 */
const MEDIA_ROOT = process.env.E2E_MEDIA_PATH ?? "/tmp/cyclefit-e2e-media";
const MEDIA_DIRECTORY = "exercises/e2e-logger-layout";
const GIF_PATH = `${MEDIA_DIRECTORY}/demo.gif`;
const GIF = Buffer.from(
  "R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==",
  "base64",
);
const EXERCISE = "Bench Variation 00";
const PARTNER = "Bench Variation 01";

/** The demo's row, which only this spec writes; deleting first makes a rerun clean. */
async function forgetDemo(pool: Pool): Promise<void> {
  await pool.query("delete from exercise_media where storage_path = $1", [GIF_PATH]);
}

test.beforeAll(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
    await forgetDemo(pool);
    await pool.query(
      `insert into exercise_media (id, exercise_id, kind, storage_path, mime)
       select gen_random_uuid(), id, 'gif', $1, 'image/gif' from exercises where name = $2`,
      [GIF_PATH, EXERCISE],
    );
  } finally {
    await pool.end();
  }
  await mkdir(join(MEDIA_ROOT, MEDIA_DIRECTORY), { recursive: true });
  await writeFile(join(MEDIA_ROOT, GIF_PATH), GIF);
});

// The row goes with the file, so no later spec in the run is handed a demo
// whose file is gone.
test.afterAll(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await forgetDemo(pool);
  } finally {
    await pool.end();
    await rm(join(MEDIA_ROOT, MEDIA_DIRECTORY), { recursive: true, force: true });
  }
});

async function onboard(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  await fillAboutYou(page);
  await fillYourWeek(page, { weekdays: [1, 3] });
  await fillEquipment(page);
  await submitOnboarding(page);
  await expect(page).toHaveURL(/\/plan\//, { timeout: 30_000 });
}

/**
 * A cycle whose first day is two exercises, so the logger shows one at a time
 * under its "Exercise 1 of 2" bar: five sets of the first, the one walked here.
 */
async function buildAndActivateCycle(page: Page): Promise<void> {
  await page.goto("/plan/new");
  await expect(page.getByTestId("cycle-form")).toBeVisible();

  await page.getByTestId("cycle-goal-input").fill("Logger layout");
  await page.getByTestId("day-name-0").fill("Bench day");

  for (const name of [EXERCISE, PARTNER]) {
    await page.getByTestId("add-exercise-0").click();
    await page.getByTestId("exercise-search-input").fill(name);
    const match = page.getByRole("button", { name: new RegExp(name) });
    await expect(match).toBeVisible({ timeout: 10_000 });
    await match.click();
  }

  await page.getByTestId("exercise-row-0-0").click();
  await page.getByTestId("sets-0-0-value").fill("5");
  await page.getByTestId("rep-min-0-0-value").fill("5");
  await page.getByTestId("rep-max-0-0-value").fill("8");
  await page.getByTestId("exercise-settings-done-0-0").click();

  await page.getByTestId("save-cycle").click();
  await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });
  await page.getByTestId("activate-cycle").click();
  await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
}

/** Anchored on the full test id: a stepper's `-up` and `-down` share the prefix. */
function field(row: Locator, name: "load" | "reps"): Locator {
  return row.getByTestId(new RegExp(`^set-${name}-[0-9a-f-]{36}$`));
}

function check(row: Locator): Locator {
  return row.getByTestId(/^complete-set-/);
}

/** The row's main line: its number, its fields and its check. */
function line(row: Locator): Locator {
  return row.locator(".nx-set-line");
}

/** The "How did it feel?" question under a ticked row. */
async function feel(page: Page, row: Locator): Promise<Locator> {
  const id = (await row.getAttribute("data-testid"))!.replace("set-row-", "");
  return page.getByTestId(`feel-${id}`);
}

/** Once a smooth scroll has come to rest. */
async function settled(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const before = window.scrollY;
        await new Promise((resolve) => setTimeout(resolve, 250));
        return window.scrollY === before;
      }),
    )
    .toBe(true);
}

type Box = { x: number; y: number; width: number; height: number };

async function box(locator: Locator): Promise<Box> {
  const found = await locator.boundingBox();
  expect(found).not.toBeNull();
  return found!;
}

/** Wholly inside the viewport's height. */
async function expectInView(page: Page, locator: Locator): Promise<void> {
  const { y, height } = await box(locator);
  const viewport = page.viewportSize()!;
  expect(y).toBeGreaterThanOrEqual(0);
  expect(y + height).toBeLessThanOrEqual(viewport.height);
}

function overlaps(a: Box, b: Box): boolean {
  return a.y < b.y + b.height && b.y < a.y + a.height;
}

test("the open set stays in view sideways, and the undo toast sits on the rest dock", async ({
  page,
}) => {
  const authenticator = await addVirtualAuthenticator(page);

  try {
    await register(page, "Sideways");
    await onboard(page);
    await buildAndActivateCycle(page);
    await expect(page.getByTestId("today-workout")).toBeVisible({ timeout: 20_000 });

    // A phone held sideways, from the moment the workout opens.
    await page.setViewportSize({ width: 844, height: 390 });
    await page.getByTestId("start-workout").click();
    await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });

    // The first exercise's rows; the second card is in the page but hidden.
    const card = page.getByTestId(/^exercise-[0-9a-f-]{36}$/).first();
    const rows = card.getByTestId(/^set-row-/);
    await expect(rows).toHaveCount(5, { timeout: 20_000 });
    await expect(rows.first().getByRole("textbox", { name: "Load (kg)" })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId("focus-position")).toContainText("1 of 2");

    // The demo opens compact in the logger, and sideways it is one small
    // picture with no size control: there is no height for a larger one.
    const demo = page.getByTestId(/^exercise-media-[0-9a-f-]{36}$/);
    await expect(demo).toHaveAttribute("data-size", "mini");
    await expect(demo.getByRole("button", { name: /^(Pause|Play) / })).toBeVisible();
    await expect(demo.getByRole("button", { name: "Expand" })).toBeHidden();

    // The header scrolls away with the page instead of holding the top.
    await expect(page.locator(".nx-workhdr")).toHaveCSS("position", "static");

    await expectInView(page, line(rows.first()));
    await expectInView(page, check(rows.first()));
    // And at this size the whole open set, its steppers included.
    await expectInView(page, rows.first());

    // A smaller phone, opened afresh.
    await page.setViewportSize({ width: 667, height: 375 });
    await page.reload();
    await expect(rows.first().getByRole("textbox", { name: "Load (kg)" })).toBeVisible({
      timeout: 20_000,
    });
    await expectInView(page, line(rows.first()));
    await expectInView(page, check(rows.first()));

    // Resting, at three sideways sizes: the next set's line is clear of the
    // dock, and the question about the set just ticked is still on screen.
    const dock = page.getByTestId("timer-bar");
    const sizes = [
      { width: 667, height: 375 },
      { width: 844, height: 390 },
      { width: 568, height: 320 },
    ];
    for (const [index, size] of sizes.entries()) {
      await page.setViewportSize(size);
      const ticked = rows.nth(index);
      await field(ticked, "load").fill("60");
      await field(ticked, "reps").fill("6");
      await check(ticked).click();
      await expect(check(ticked)).toHaveText("Done", { timeout: 20_000 });
      await expect(dock).toBeVisible();
      await settled(page);

      const next = rows.nth(index + 1);
      await expectInView(page, line(next));
      expect(
        (await box(line(next))).y + (await box(line(next))).height,
      ).toBeLessThanOrEqual((await box(dock)).y);
      await expectInView(page, await feel(page, ticked));
    }

    // Upright again, the way back to the full size is there.
    await page.setViewportSize({ width: 375, height: 812 });
    await expect(demo.getByRole("button", { name: "Expand" })).toBeVisible();

    // Take the fourth set back while the third one's rest runs.
    const next = rows.nth(3);
    await field(next, "load").fill("60");
    await field(next, "reps").fill("6");
    await check(next).click();
    await expect(check(next)).toHaveText("Done", { timeout: 20_000 });
    await page.waitForTimeout(1_100); // past the double-tap guard
    await check(next).click();

    const toast = page.getByTestId("toast");
    await expect(toast).toHaveAttribute("data-shown", "true");
    await expect(toast.getByTestId("toast-action")).toHaveText("Tick again");
    await expect(dock).toBeVisible();

    const toastBox = await box(toast);
    const dockBox = await box(dock);
    // On the dock, not floating over the sets above it.
    expect(toastBox.y + toastBox.height).toBeLessThanOrEqual(dockBox.y);
    expect(dockBox.y - (toastBox.y + toastBox.height)).toBeLessThanOrEqual(16);
    // And never over the set it gave back, which is the one open now.
    expect(overlaps(toastBox, await box(next))).toBe(false);

    // Sideways again, with the exercise finished and folded by hand: its one-line
    // head keeps both buttons whole, 44px tall and drawn to their edges.
    await page.setViewportSize({ width: 844, height: 390 });
    for (const index of [3, 4]) {
      const row = rows.nth(index);
      await field(row, "load").fill("60");
      await field(row, "reps").fill("6");
      await check(row).click();
      await expect(check(row)).toHaveText("Done", { timeout: 20_000 });
    }
    await card.locator(".nx-ex-fold").click();
    await expect(card).toHaveAttribute("data-folded", "true");
    for (const button of [
      card.locator(".nx-ex-head > .nx-ex-fold"),
      card.locator(".nx-ex-head > .nx-iconbtn"),
    ]) {
      await button.scrollIntoViewIfNeeded();
      expect((await box(button)).height).toBeGreaterThanOrEqual(44);
      const drawn = await button.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        return [rect.top + 1, rect.bottom - 1].map((y) => {
          const hit = document.elementFromPoint(x, y);
          return hit !== null && element.contains(hit);
        });
      });
      expect(drawn).toEqual([true, true]);
    }

    // The way on below the folded card keeps room for its whole focus ring:
    // 2px of outline 2px out from the button, inside the card that clips it.
    const onward = card.getByTestId(/^next-exercise-[0-9a-f-]{36}$/);
    await onward.scrollIntoViewIfNeeded();
    const onwardBox = await box(onward);
    const cardBox = await box(card.locator(".nx-box").first());
    expect(onwardBox.y + onwardBox.height + 4).toBeLessThanOrEqual(
      cardBox.y + cardBox.height,
    );
    expect(onwardBox.x + onwardBox.width + 4).toBeLessThanOrEqual(
      cardBox.x + cardBox.width,
    );
  } finally {
    await authenticator.dispose();
  }
});
