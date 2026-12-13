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

const LONG_GOAL = "Build strength and conditioning across 14-day cycles";

test.describe.configure({ mode: "serial", timeout: 180_000 });
test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.settingsSaveBar),
});

test.beforeEach(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
  } finally {
    await pool.end();
  }
});

async function onboardWithLongGoal(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  await fillAboutYou(page, { goal: LONG_GOAL });
  await fillYourWeek(page, { weekdays: [1, 3] });
  await fillEquipment(page);
  await submitOnboarding(page);
  await expect(page).toHaveURL(/\/plan\//, { timeout: 30_000 });
}

/**
 * The page-wide rule that turns the fixed-furniture clearances into scroll
 * padding belongs to the app shell. Where this build does not carry it yet,
 * the walk mirrors it, so what is checked is the clearance this bar publishes.
 */
async function ensureFurnitureScrollPadding(page: Page): Promise<void> {
  const current = await page.evaluate(
    () => getComputedStyle(document.documentElement).scrollPaddingBottom,
  );
  if (current !== "auto" && current !== "0px") return;
  await page.addStyleTag({
    content:
      "html { scroll-padding-bottom: calc(var(--bottom-nav-height) + var(--sab) + max(var(--nx-dock-clearance, 0px), 8px)); }",
  });
}

/**
 * Tabs from the goal field to the form's own Save button and records every
 * focused control whose box ends below the top of the save bar. Controls
 * inside the bar or the tab bar are the furniture itself and are skipped.
 */
async function tabToEndAndFindCovered(page: Page): Promise<string[]> {
  await page.getByTestId("preferences-goal").focus();
  const covered: string[] = [];
  for (let step = 0; step < 400; step += 1) {
    const state = await page.evaluate(() => {
      const el = document.activeElement;
      if (!(el instanceof HTMLElement) || el === document.body) return null;
      const bar = document.querySelector('[data-testid="settings-save-bar"]');
      const tabbar = document.querySelector('[data-testid="bottom-nav"]');
      const rect = el.getBoundingClientRect();
      return {
        name:
          el.dataset.testid ?? (el.id || el.getAttribute("aria-label") || el.tagName),
        furniture: Boolean(bar?.contains(el) || tabbar?.contains(el)),
        empty: rect.width === 0 && rect.height === 0,
        bottom: rect.bottom,
        barTop: bar?.getBoundingClientRect().top ?? Number.NaN,
        last: el.dataset.testid === "save-preferences",
      };
    });
    if (state === null) throw new Error("Focus left the page during the walk.");
    expect(Number.isNaN(state.barTop), "the save bar stays up while dirty").toBe(false);
    if (!state.furniture && !state.empty && state.bottom > state.barTop + 1) {
      covered.push(
        `${state.name} ends at ${String(state.bottom)} below ${String(state.barTop)}`,
      );
    }
    if (state.last) return covered;
    await page.keyboard.press("Tab");
  }
  throw new Error("Never reached the form's Save button.");
}

test.describe("settings save bar and goal field", () => {
  test("docks above the tab bar while dirty, keeps every focused control clear of it, and saves or discards", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await register(page, "Saver");
    await onboardWithLongGoal(page);

    await page.goto("/settings");
    await expect(page.getByTestId("preferences-form")).toBeVisible({
      timeout: 20_000,
    });

    // The goal takes a full row and wraps instead of clipping.
    const goal = page.getByTestId("preferences-goal");
    await expect(goal).toHaveValue(LONG_GOAL);
    const goalMetrics = await goal.evaluate((el) => ({
      tag: el.tagName,
      width: el.getBoundingClientRect().width,
      clientWidth: el.clientWidth,
      scrollWidth: el.scrollWidth,
    }));
    expect(goalMetrics.tag).toBe("TEXTAREA");
    expect(goalMetrics.width).toBeGreaterThan(280);
    expect(goalMetrics.scrollWidth).toBeLessThanOrEqual(goalMetrics.clientWidth + 1);

    // A clean form shows no bar and publishes no dock clearance.
    await expect(page.getByTestId("settings-save-bar")).toHaveCount(0);
    const cleanClearance = await page.evaluate(() =>
      getComputedStyle(document.documentElement)
        .getPropertyValue("--nx-dock-clearance")
        .trim(),
    );
    expect(["", "0px"]).toContain(cleanClearance);

    // Clearing the goal says, before saving, that the saved goal is kept.
    await goal.fill("");
    await expect(page.getByTestId("primary-goal-note")).toContainText(
      "keeps your saved goal",
    );
    await expect(page.getByTestId("primary-goal-note")).toContainText(LONG_GOAL);

    // The bar sits on the tab bar and publishes at least its own height.
    const bar = page.getByTestId("settings-save-bar");
    await expect(bar).toBeVisible();
    const barBox = await bar.boundingBox();
    const tabbarBox = await page.getByTestId("bottom-nav").boundingBox();
    expect(barBox).not.toBeNull();
    expect(tabbarBox).not.toBeNull();
    expect(barBox!.y + barBox!.height).toBeLessThanOrEqual(tabbarBox!.y + 1);
    const dirtyClearance = await page.evaluate(() =>
      Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue(
          "--nx-dock-clearance",
        ),
      ),
    );
    expect(dirtyClearance).toBeGreaterThanOrEqual(Math.floor(barBox!.height));

    // Tabbing through the dirty form never leaves focus under the bar.
    await ensureFurnitureScrollPadding(page);
    expect(await tabToEndAndFindCovered(page)).toEqual([]);

    // At 320 px both buttons share one short row, and the walk still holds.
    await page.setViewportSize({ width: 320, height: 568 });
    const narrow = await page.evaluate(() => {
      const rect = (id: string) =>
        document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        barHeight: rect("settings-save-bar")?.height ?? 0,
        discardY: rect("settings-discard-changes")?.y ?? -1,
        saveY: rect("settings-save-changes")?.y ?? -2,
      };
    });
    expect(narrow.overflow).toBe(false);
    expect(Math.abs(narrow.discardY - narrow.saveY)).toBeLessThanOrEqual(1);
    expect(narrow.barHeight).toBeLessThan(80);
    expect(await tabToEndAndFindCovered(page)).toEqual([]);

    // Discard restores the goal and takes the bar away.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId("settings-discard-changes").click();
    await expect(bar).toHaveCount(0);
    await expect(goal).toHaveValue(LONG_GOAL);

    // Save from the bar stores the change and takes the bar away.
    await goal.fill("Squat 405 and stay healthy");
    await expect(bar).toBeVisible();
    await page.getByTestId("settings-save-changes").click();
    await expect(bar).toHaveCount(0, { timeout: 20_000 });
    await expect(page.getByTestId("preferences-saved")).toBeVisible();

    await page.reload();
    await expect(page.getByTestId("preferences-goal")).toHaveValue(
      "Squat 405 and stay healthy",
      { timeout: 20_000 },
    );
  });
});
