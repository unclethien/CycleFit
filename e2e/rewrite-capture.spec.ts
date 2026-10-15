import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { register } from "./support/auth";
import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import { editorDayCount, seedEarlierCycle, withPool } from "./support/cycle-journey";
import {
  fillAboutYou,
  fillEquipment,
  fillYourWeek,
  submitOnboarding,
} from "./support/onboarding";
import { openPlanChange } from "./support/plan-change";
import { resetIdentity } from "./support/reset-database";
import { addVirtualAuthenticator } from "./support/virtual-authenticator";

/**
 * Screenshots of "Rewrite what's ahead" for review, not assertions.
 *
 * Skipped unless CAPTURE_DIR is set:
 *
 *   CAPTURE_DIR=out/captures-rewrite pnpm test:e2e e2e/rewrite-capture.spec.ts
 *
 * Runs against the instance with the model stub behind it, with the stub's
 * `week_plan` scenario, so the preview shows what a planner rewrite looks like:
 * the dates it covers, the exercises it takes out and puts in, and the diff.
 * Written at the two phone widths the screens are judged at, as
 * `rewrite-<state>-<width>.png`.
 */

const CAPTURE_DIR = process.env.CAPTURE_DIR;
const WIDTHS = [375, 430] as const;
const HEIGHT: Record<(typeof WIDTHS)[number], number> = { 375: 812, 430: 932 };
const ALL_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];

const AI_BASE_URL = `http://localhost:${String(process.env.E2E_AI_PORT ?? 3101)}`;
const STUB = `http://localhost:${String(process.env.MODEL_STUB_PORT ?? 3199)}`;

test.skip(!CAPTURE_DIR, "set CAPTURE_DIR to take rewrite captures");
test.describe.configure({ timeout: 180_000 });
test.use({
  baseURL: AI_BASE_URL,
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.designCapture),
});

async function useScenario(kind: string): Promise<void> {
  const response = await fetch(`${STUB}/__scenario`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind }),
  });
  if (!response.ok) throw new Error("the model stub refused the scenario");
}

/** The viewport at each width, and the named element on its own at that width. */
async function capture(page: Page, state: string, testId: string): Promise<void> {
  const dir = CAPTURE_DIR!;
  mkdirSync(dir, { recursive: true });
  const target = page.getByTestId(testId);
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: HEIGHT[width] });
    await target.scrollIntoViewIfNeeded();
    await page.evaluate(() => document.fonts.ready.then(() => null));
    await page.screenshot({
      path: join(dir, `rewrite-${state}-${width}.png`),
      animations: "disabled",
    });
    await target.screenshot({
      path: join(dir, `rewrite-${state}-element-${width}.png`),
      animations: "disabled",
    });
  }
  await page.setViewportSize({ width: WIDTHS[0], height: HEIGHT[WIDTHS[0]] });
}

async function addExercise(page: Page, dayIndex: number): Promise<void> {
  await page.getByTestId(`add-exercise-${String(dayIndex)}`).click();
  await page.getByTestId("exercise-search-input").fill("Variation");
  const offered = page.getByTestId(/^pick-exercise-/).first();
  await expect(offered).toBeVisible({ timeout: 10_000 });
  await offered.click();
  await expect(page.getByTestId(`exercise-row-${String(dayIndex)}-0`)).toBeVisible();
}

test("rewrite preview and diff", async ({ page }) => {
  const authenticator = await addVirtualAuthenticator(page);
  try {
    await withPool(resetIdentity);
    // Onboarding plans a first cycle through the model; a non-plan answer sends
    // it to the template, which the next step discards anyway.
    await useScenario("not_json");
    await page.setViewportSize({ width: WIDTHS[0], height: HEIGHT[WIDTHS[0]] });
    await register(page, "Rewrite capture");
    await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
    await fillAboutYou(page);
    await fillYourWeek(page, { weekdays: ALL_WEEKDAYS });
    await fillEquipment(page);
    await submitOnboarding(page);
    await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 30_000 });

    await page.getByTestId("delete-cycle").click();
    await page.getByTestId("delete-cycle-confirmed").click();
    await expect(page).toHaveURL(/\/plan$/, { timeout: 20_000 });
    await seedEarlierCycle();

    await page.goto("/plan/new");
    await expect(page.getByTestId("cycle-form")).toBeVisible();
    await page.getByTestId("cycle-goal-input").fill("Base building");
    const names = ["Push", "Pull", "Legs"];
    for (const [dayIndex, name] of names.entries()) {
      await page.getByTestId(`day-name-${String(dayIndex)}`).fill(name);
      await addExercise(page, dayIndex);
    }
    const dayCount = await editorDayCount(page);
    for (let dayIndex = names.length; dayIndex < dayCount; dayIndex += 1) {
      await page.getByTestId(`rest-toggle-${String(dayIndex)}`).click();
    }
    await page.getByTestId("save-cycle").click();
    await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });
    const cycleId = page.url().split("/plan/")[1]!;
    await page.getByTestId("activate-cycle").click();
    await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });

    // Nothing is logged: today is part of what a rewrite covers.
    await useScenario("week_plan");
    await page.goto(`/plan/${cycleId}`);
    await openPlanChange(page, "plan-change-rewrite");
    await expect(page.getByTestId("rewrite-remaining")).toBeVisible({
      timeout: 20_000,
    });
    await capture(page, "idle", "rewrite-remaining");

    await page.getByTestId("rewrite-remaining-begin").click();
    await expect(page.getByTestId("rewrite-remaining-confirm")).toBeVisible({
      timeout: 20_000,
    });
    await capture(page, "preview", "rewrite-remaining");

    await page.getByTestId("rewrite-remaining-prepare").click();
    await expect(page.getByTestId("rewrite-remaining-approve")).toBeVisible({
      timeout: 60_000,
    });
    await capture(page, "ready", "rewrite-remaining");
    await capture(page, "diff", "plan-diff");
  } finally {
    await useScenario("not_json");
    await authenticator.dispose();
  }
});
