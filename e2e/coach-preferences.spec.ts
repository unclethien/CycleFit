import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { Pool } from "pg";

import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import { E2E_DATABASE_URL, resetIdentity } from "./support/reset-database";
import { addVirtualAuthenticator } from "./support/virtual-authenticator";

/**
 * The coach's name, personality and answer length, saved in Settings
 * (PRODUCT_SPEC.md §27 journey 25).
 *
 * These are ordinary preferences with no model behind them, so this is the one
 * part of the coach a browser journey can prove end to end on an instance with
 * `ENABLE_AI` off. What it cannot show is the name on a visible coach entry
 * point: those are offered only where there is a model to answer. The journey
 * therefore ends at the read every screen takes the name from.
 */

test.describe.configure({ mode: "serial", timeout: 120_000 });
test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.coachPreferences),
});

test.beforeEach(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
  } finally {
    await pool.end();
  }
});

async function register(page: Page, displayName: string): Promise<void> {
  await page.goto("/register");
  await page.getByTestId("display-name-input").fill(displayName);
  await page.getByTestId("register-button").click();
}

/** The minimum onboarding that leaves a profile behind to edit. */
async function onboard(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  await page.getByTestId("goal-input").fill("Get stronger");
  await page.getByTestId("experience-select-intermediate").click();
  await page.getByTestId("pick-unit-system-metric").click();
  await page.getByTestId("pick-effort-scale-rir").click();
  await page.getByTestId("pick-day-1").click();
  await page.getByTestId("pick-day-3").click();
  await page.getByTestId("max-minutes-input-value").fill("60");
  await page.getByTestId("equipment-select-all").click();
  await page.getByTestId("save-onboarding").click();
  await expect(page).toHaveURL(/\/plan\//, { timeout: 30_000 });
}

test.describe("coach preferences", () => {
  test("the coach is renamed and re-toned, and the choice survives a reload", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Namer");
      await onboard(page);

      await page.goto("/settings");
      await expect(page.getByTestId("preferences-form")).toBeVisible({
        timeout: 20_000,
      });

      // --- the defaults an existing profile starts from --------------------
      await expect(page.locator("#coach-name")).toHaveValue("Kai");
      await expect(page.getByTestId("coach-personality")).toContainText("Supportive");
      await expect(
        page.getByTestId("pick-coach-response-length-concise"),
      ).toHaveAttribute("aria-pressed", "true");

      // --- changed, through the controls a user actually has ---------------
      await page.locator("#coach-name").fill("Coach Mai");
      await page.getByTestId("coach-personality").click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.getByTestId("pick-coach-personality-direct").click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await page.getByTestId("pick-coach-response-length-detailed").click();

      await page.getByTestId("save-preferences").click();
      await expect(page.getByTestId("preferences-saved")).toBeVisible({
        timeout: 20_000,
      });

      // --- tone is a preference, not a safety setting ----------------------
      await expect(page.getByTestId("preferences-form")).toContainText(
        "the same training safety rules always apply",
      );

      // --- and the choice is the profile's, not the page's ------------------
      await page.reload();
      await expect(page.locator("#coach-name")).toHaveValue("Coach Mai", {
        timeout: 20_000,
      });
      await expect(page.getByTestId("coach-personality")).toContainText("Direct");
      await expect(
        page.getByTestId("pick-coach-response-length-detailed"),
      ).toHaveAttribute("aria-pressed", "true");

      /*
       * The read every screen takes the coach's name from. Asserting it here
       * rather than on a visible entry point is deliberate: with no model
       * behind this instance the entry points are not offered at all, and this
       * is the same response Today reads to decide both questions.
       */
      const status = await page.request.get("/api/onboarding/status");
      expect(status.status()).toBe(200);
      expect(await status.json()).toMatchObject({
        onboarded: true,
        coachName: "Coach Mai",
        aiEnabled: false,
      });
    } finally {
      await authenticator.dispose();
    }
  });

  test("a coach name the profile will not accept is refused before it is saved", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Blanker");
      await onboard(page);

      await page.goto("/settings");
      await expect(page.getByTestId("preferences-form")).toBeVisible({
        timeout: 20_000,
      });

      await page.locator("#coach-name").fill("   ");
      await page.getByTestId("save-preferences").click();

      // The field says what is wrong and nothing is written: the name is still
      // the saved one on the next load.
      await expect(page.locator("#coach-name-error")).toBeVisible({
        timeout: 20_000,
      });
      await page.reload();
      await expect(page.locator("#coach-name")).toHaveValue("Kai", {
        timeout: 20_000,
      });
    } finally {
      await authenticator.dispose();
    }
  });
});
