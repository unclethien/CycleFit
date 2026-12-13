import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { register } from "./support/auth";
import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import {
  continueOnboarding,
  fillAboutYou,
  fillEquipment,
  submitOnboarding,
} from "./support/onboarding";
import { E2E_DATABASE_URL, resetIdentity } from "./support/reset-database";
import { addVirtualAuthenticator } from "./support/virtual-authenticator";

/**
 * How long the lifter rests between sets, asked in onboarding's "Your week"
 * step and changed later from Settings through "Open training setup".
 *
 * The choice is a profile answer with no model behind it: the journey proves
 * it is offered with the standard rest chosen, that another choice is stored,
 * and that reopening training setup shows the stored choice rather than the
 * default.
 */

test.describe.configure({ mode: "serial", timeout: 120_000 });

/** Every plan with its status, revision and planned days, to compare whole. */
async function readPlans(): Promise<unknown[]> {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    const { rows } = await pool.query(
      `select c.id, c.status, c.revision, c.starts_on, c.ends_on,
              (select count(*)::int from workout_days d where d.cycle_id = c.id) as days
         from training_cycles c
        order by c.id`,
    );
    return rows;
  } finally {
    await pool.end();
  }
}
test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.restPreference),
});

test.beforeEach(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
  } finally {
    await pool.end();
  }
});

test.describe("rest preference", () => {
  test("a non-default rest is chosen in Your week, saved, and read back from Settings", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Rester");
      await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
      await fillAboutYou(page);

      // --- the choice is on the step, and standard is what a profile has ----
      const rest = page.getByTestId("rest-preference");
      await expect(rest).toBeVisible();
      await expect(rest).toContainText("Rest between sets");
      for (const choice of ["short", "standard", "long"]) {
        await expect(page.getByTestId(`rest-preference-${choice}`)).toBeVisible();
      }
      await expect(page.getByTestId("rest-preference-standard")).toHaveAttribute(
        "aria-pressed",
        "true",
      );

      // --- a different one is picked and the week is finished ---------------
      for (const weekday of [1, 3]) {
        await page.getByTestId(`pick-day-${String(weekday)}`).click();
      }
      await page.getByTestId("max-minutes-input-value").fill("60");
      await page.getByTestId("rest-preference-long").click();
      await expect(page.getByTestId("rest-preference-long")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(page.getByTestId("rest-preference-standard")).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      await continueOnboarding(page);
      await fillEquipment(page);
      await submitOnboarding(page);
      await expect(page).toHaveURL(/\/plan\//, { timeout: 30_000 });

      // --- it is the stored answer, not only what the form showed -----------
      const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
      try {
        const { rows } = await pool.query<{ rest_preference: string }>(
          "select rest_preference from user_profiles",
        );
        expect(rows.map((row) => row.rest_preference)).toEqual(["long"]);
      } finally {
        await pool.end();
      }

      // The draft plan as it stands before setup is edited from Settings.
      const plansBefore = await readPlans();

      // --- and reopening training setup from Settings opens in edit mode -----
      await page.goto("/settings");
      await expect(page.getByTestId("training-setup-link")).toBeVisible({
        timeout: 20_000,
      });
      await page.getByTestId("training-setup-link").click();
      await expect(page).toHaveURL(/\/onboarding\?from=settings/, { timeout: 20_000 });
      await expect(page.getByTestId("setup-edit-notice")).toContainText(
        "Your current plan stays as it is. New plans use this setup.",
      );
      await continueOnboarding(page);
      await expect(page.getByTestId("rest-preference")).toBeVisible();
      await expect(page.getByTestId("rest-preference-long")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(page.getByTestId("rest-preference-standard")).toHaveAttribute(
        "aria-pressed",
        "false",
      );

      // Jump straight to Variety via the section list, confirm no start date,
      // save training setup, and confirm the existing cycle is untouched.
      await page.getByTestId("setup-section-3").click();
      await expect(page.getByTestId("onboarding-starts-on")).toHaveCount(0);
      await expect(page.getByTestId("save-onboarding")).toHaveText(
        "Save training setup",
      );
      await page.getByTestId("save-onboarding").click();
      await expect(page).toHaveURL(/\/settings/, { timeout: 20_000 });

      // Saving setup neither generated a plan nor touched the draft.
      expect(plansBefore).toHaveLength(1);
      expect(await readPlans()).toEqual(plansBefore);
    } finally {
      await authenticator.dispose();
    }
  });
});
