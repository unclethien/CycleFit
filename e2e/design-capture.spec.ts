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
