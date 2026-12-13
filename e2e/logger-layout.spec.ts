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
 * Phone held sideways (844 × 390): the open set's check is in view the moment
 * the workout opens and while the rest dock is up, with the workout header
 * scrolling away rather than holding a third of the height, and the exercise
 * demo opening at its compact size. Upright: the "Tick again" toast sits on
 * the rest dock and never over the set being worked on.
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

/** A cycle whose first day is one exercise of four sets. */
async function buildAndActivateCycle(page: Page): Promise<void> {
  await page.goto("/plan/new");
  await expect(page.getByTestId("cycle-form")).toBeVisible();

  await page.getByTestId("cycle-goal-input").fill("Logger layout");
  await page.getByTestId("day-name-0").fill("Bench day");

  await page.getByTestId("add-exercise-0").click();
  await page.getByTestId("exercise-search-input").fill(EXERCISE);
  const match = page.getByRole("button", { name: new RegExp(EXERCISE) });
  await expect(match).toBeVisible({ timeout: 10_000 });
  await match.click();

  await page.getByTestId("exercise-row-0-0").click();
  await page.getByTestId("sets-0-0-value").fill("4");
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

    const rows = page.getByTestId(/^set-row-/);
    await expect(rows).toHaveCount(4, { timeout: 20_000 });
    await expect(rows.first().getByRole("textbox", { name: "Load (kg)" })).toBeVisible({
      timeout: 20_000,
    });

    // The demo opens compact in the logger, and sideways it is one small
    // picture with no size control: there is no height for a larger one.
    const demo = page.getByTestId(/^exercise-media-[0-9a-f-]{36}$/);
    await expect(demo).toHaveAttribute("data-size", "mini");
    await expect(demo.getByRole("button", { name: /^(Pause|Play) / })).toBeVisible();
    await expect(demo.getByRole("button", { name: "Expand" })).toBeHidden();

    // The header scrolls away with the page instead of holding the top.
    await expect(page.locator(".nx-workhdr")).toHaveCSS("position", "static");

    await expectInView(page, check(rows.first()));

    // Resting: the next open set's check is still in view and clear of the dock.
    await field(rows.first(), "load").fill("60");
    await field(rows.first(), "reps").fill("6");
    await check(rows.first()).click();
    await expect(check(rows.first())).toHaveText("Done", { timeout: 20_000 });
    const dock = page.getByTestId("timer-bar");
    await expect(dock).toBeVisible();

    // The page glides the open set clear of the dock as the rest starts.
    const next = rows.nth(1);
    await expect
      .poll(async () => {
        const { y, height } = await box(check(next));
        return y >= 0 && y + height <= (await box(dock)).y;
      })
      .toBe(true);
    await expectInView(page, check(next));

    // Upright again, the way back to the full size is there.
    await page.setViewportSize({ width: 375, height: 812 });
    await expect(demo.getByRole("button", { name: "Expand" })).toBeVisible();

    // Take the second set back while the first one's rest runs.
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
  } finally {
    await authenticator.dispose();
  }
});
