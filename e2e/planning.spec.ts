import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { Pool } from "pg";

import { E2E_DATABASE_URL, resetIdentity } from "./support/reset-database";
import { addVirtualAuthenticator } from "./support/virtual-authenticator";

/**
 * PRODUCT_SPEC.md §27 journey 3 (onboarding) and the manual planning surface
 * that replaces the AI first cycle when AI is unavailable.
 *
 * Serial and order-dependent for the same reason as the other spec files:
 * Playwright hands every test a fresh browser context, so a session established
 * in one test is invisible to the next and a journey spanning several screens
 * has to live in one test.
 *
 * The `beforeAll` reclaims first-user bootstrap so this file can register its
 * own user rather than depending on alphabetical filename order.
 */

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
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

test.describe("onboarding and manual planning", () => {
  test("a new user is sent to onboarding, sets up, builds a cycle and starts it", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      // --- registration lands on /today, which bounces to onboarding -------
      await register(page, "Planner");
      // A registered user has a profile row but no answers in it, so there is
      // no cycle and nothing to log until this form is filled in.
      await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
      await expect(page.getByTestId("onboarding-form")).toBeVisible();

      // --- the form refuses an incomplete answer --------------------------
      await page.getByTestId("save-onboarding").click();
      await expect(page.getByTestId("goal-error")).toBeVisible();
      // Still here: nothing was written.
      await expect(page).toHaveURL(/\/onboarding/);

      // --- fill it in ------------------------------------------------------
      await page.getByTestId("goal-input").fill("Get stronger");
      await page.getByTestId("experience-select-intermediate").click();
      await page.getByTestId("pick-unit-system-metric").click();
      await page.getByTestId("pick-effort-scale-rir").click();
      await page.getByTestId("pick-day-1").click();
      await page.getByTestId("pick-day-3").click();
      await page.getByTestId("pick-day-5").click();
      await page.getByTestId("max-minutes-input-value").fill("60");

      await page.getByTestId("add-restriction").click();
      await page.getByTestId("restriction-description-0").fill("No overhead pressing");
      // The pattern picker is a sheet; opening it here proves the sheet host is
      // mounted on the real onboarding route, not only in the DOM harness.
      await page.getByTestId("restriction-pattern-0").click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.getByRole("dialog").getByText("No specific pattern").click();
      await expect(page.getByRole("dialog")).toHaveCount(0);

      await page.getByTestId("save-onboarding").click();

      // --- and now /today keeps us ----------------------------------------
      await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
      await expect(page.getByTestId("today-greeting")).toContainText("Planner");
      // The redirect must not fire again for someone who has answered.
      await page.waitForTimeout(500);
      await expect(page).toHaveURL(/\/today/);

      // --- the nav works from a Today that is not about to redirect -------
      // Nothing else clicks this any more: the library journey registers a user
      // who has not onboarded, and that user is sent off /today before the nav
      // renders at all.
      await page.getByTestId("library-link").click();
      await expect(page).toHaveURL(/\/library/);
      await page.goBack();
      await expect(page).toHaveURL(/\/today/);

      // --- the check-in is on Today now, as a row that opens a sheet -------
      await expect(page.getByTestId("checkin")).toBeVisible();
      await page.getByTestId("checkin").click();
      await page.getByTestId("checkin-energy-4").click();
      // The selected button must actually paint: the scale colours are theme
      // tokens that only exist in the CSS when a utility class uses them. The
      // browser serialises the colour space its own way, so assert only that
      // the fill is no longer transparent.
      await expect(page.getByTestId("checkin-energy-4")).not.toHaveCSS(
        "background-color",
        "rgba(0, 0, 0, 0)",
      );
      await page.getByTestId("checkin-bodyweight").fill("82.5");
      await page.getByTestId("save-checkin").click();
      // Saving closes the sheet; the row underneath carries the queue's own
      // state, and it never claims "Saved" for something that has not reached
      // the server.
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(page.getByTestId("checkin-sync-status")).not.toHaveText("");

      // --- build a cycle ---------------------------------------------------
      await page.goto("/plan");
      await expect(page.getByTestId("no-cycles")).toBeVisible();

      await page.getByTestId("new-cycle-link").click();
      await expect(page.getByTestId("cycle-form")).toBeVisible();
      await expect(page.getByTestId("day-card-13")).toBeVisible();

      await page.getByTestId("cycle-goal-input").fill("Base building");
      await page.getByTestId("day-name-0").fill("Full body A");

      await page.getByTestId("add-exercise-0").click();
      await expect(page.getByTestId("exercise-picker")).toBeVisible();

      // A single character searches nothing: below two, every query returns
      // most of the catalog, which is a slow way to show the user nothing they
      // were looking for.
      await page.getByTestId("exercise-search-input").fill("B");
      await expect(page.getByTestId("picker-empty")).toHaveCount(0);

      await page.getByTestId("exercise-search-input").fill("Bench Variation 00");

      const match = page.getByRole("button", { name: /Bench Variation 00/ });
      await expect(match).toBeVisible({ timeout: 10_000 });
      await match.click();

      await expect(page.getByTestId("exercise-row-0-0")).toBeVisible();

      // Targets live in the exercise's settings sheet, opened from its row.
      await page.getByTestId("exercise-row-0-0").click();
      await page.getByTestId("sets-0-0-value").fill("4");
      await page.getByTestId("rep-min-0-0-value").fill("5");
      await page.getByTestId("rep-max-0-0-value").fill("8");
      await page.getByTestId("progression-0-0").click();
      await page.getByTestId("pick-progression-0-0-double_progression").click();
      await page.getByTestId("exercise-settings-done-0-0").click();
      await expect(page.getByTestId("exercise-row-0-0")).toContainText("4 × 5–8");

      // Days the user does not train are marked rest, not left blank.
      await page.getByTestId("rest-toggle-1").click();

      await page.getByTestId("save-cycle").click();

      // --- saved, and now editable at its own URL --------------------------
      await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });
      await expect(page.getByTestId("activate-cycle")).toBeVisible();

      // --- start it ---------------------------------------------------------
      await page.getByTestId("activate-cycle").click();
      await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });

      // --- and it reads as active, and can no longer be edited -------------
      await page.goto("/plan");
      const card = page.getByTestId(/^cycle-card-/).first();
      await expect(card).toContainText("Active");
      await expect(card).toContainText("14 days");

      await card.click();
      await expect(page.getByTestId("cycle-locked-notice")).toBeVisible();
      // Sessions are logged against these rows; editing them would orphan real
      // training history.
      await expect(page.getByTestId("save-cycle")).toHaveCount(0);

      // --- a second cycle cannot quietly take over ------------------------
      await page.goto("/plan/new");
      await page.getByTestId("save-cycle").click();
      await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });

      await page.getByTestId("activate-cycle").click();

      // The partial unique index is the arbiter, and its violation reaches the
      // user as a conflict rather than a fault.
      await expect(page.getByTestId("activate-error")).toBeVisible();
      await expect(page.getByTestId("activate-error")).toContainText("active cycle");
    } finally {
      await authenticator.dispose();
    }
  });
});
