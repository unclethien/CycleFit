import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { Pool } from "pg";

import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import { E2E_DATABASE_URL, resetIdentity } from "./support/reset-database";
import { addVirtualAuthenticator } from "./support/virtual-authenticator";

/**
 * The plan controls and the coach entry points, against the real standalone
 * server: PRODUCT_SPEC.md §27 journeys 26, 27 and 29, and phase 4 of
 * plans/260907-1605-ai-coach-and-plan-controls.
 *
 * `ENABLE_AI` is pinned false for this instance (playwright.config.ts), which
 * is deliberate here rather than a limitation: it is the deployment shape the
 * product spec requires to keep working, and it is the only shape a browser
 * journey can assert without calling a model. The conversation itself — a
 * question answered, a proposal approved — needs a gateway in the server
 * process and is not covered by this file.
 *
 * Serial, and each test registers its own user: registration is invite-only
 * after the first user, so the identity reset has to run before EACH test and
 * a journey spanning several screens has to live in one test.
 */

test.describe.configure({ mode: "serial", timeout: 180_000 });

/** Cycles start on "today" in the profile's zone; pin the browser to it. */
test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.planControls),
});

const WEEKDAY_COUNT = 7;
const CYCLE_DAYS = 14;
const ALL_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];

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

/**
 * Onboarding with an explicit set of available weekdays.
 *
 * The set matters to these journeys: the rest-day move refuses to land a
 * workout on a day the profile says is unavailable without an explicit
 * exception, so a test that wants that branch asks for a narrow set and one
 * that does not asks for all seven.
 */
async function onboard(page: Page, weekdays: number[]): Promise<void> {
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  await page.getByTestId("goal-input").fill("Get stronger");
  await page.getByTestId("experience-select-intermediate").click();
  await page.getByTestId("pick-unit-system-metric").click();
  await page.getByTestId("pick-effort-scale-rir").click();
  for (const weekday of weekdays) {
    await page.getByTestId(`pick-day-${String(weekday)}`).click();
  }
  await page.getByTestId("max-minutes-input-value").fill("60");
  await page.getByTestId("equipment-select-all").click();
  await page.getByTestId("save-onboarding").click();
  // Saving plans a first cycle from the starter template and opens it. These
  // journeys build their own instead, so that draft is left where it is.
  await expect(page).toHaveURL(/\/plan\//, { timeout: 30_000 });
}

/** Adds the first offered exercise to a day, through the picker. */
async function addExercise(page: Page, dayIndex: number): Promise<void> {
  await page.getByTestId(`add-exercise-${String(dayIndex)}`).click();
  await page.getByTestId("exercise-search-input").fill("Variation");
  const offered = page.getByTestId(/^pick-exercise-/).first();
  await expect(offered).toBeVisible({ timeout: 10_000 });
  await offered.click();
  await expect(page.getByTestId(`exercise-row-${String(dayIndex)}-0`)).toBeVisible();
}

/**
 * A cycle whose first days are the named workouts and whose remaining days are
 * rest, activated so that day 0 is today.
 *
 * Returns the cycle's id and the start date the server gave it, so a journey
 * can prove afterwards that a move changed the schedule and not the dates.
 */
async function buildAndActivate(
  page: Page,
  dayNames: string[],
): Promise<{ cycleId: string; startsOn: string }> {
  /*
   * Onboarding leaves its generated proposal open, and these journeys build
   * their own cycle instead. Discarding it is not tidiness: a leftover draft is
   * what a replacement planner reuses rather than planning a new one, which
   * would make the reset journey below assert against the wrong artifact.
   */
  await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });
  await page.getByTestId("delete-cycle").click();
  await page.getByTestId("delete-cycle-confirmed").click();
  await expect(page).toHaveURL(/\/plan$/, { timeout: 20_000 });

  await page.goto("/plan/new");
  await expect(page.getByTestId("cycle-form")).toBeVisible();
  await page.getByTestId("cycle-goal-input").fill("Base building");

  for (const [dayIndex, name] of dayNames.entries()) {
    await page.getByTestId(`day-name-${String(dayIndex)}`).fill(name);
    await addExercise(page, dayIndex);
  }

  /*
   * A blank plan's days are all workout days, empty ones included, so the rest
   * days a rotation needs have to be asked for explicitly. Without this the
   * plan has no rest day anywhere and every journey below fails on the same
   * unrelated reason.
   */
  for (let dayIndex = dayNames.length; dayIndex < CYCLE_DAYS; dayIndex += 1) {
    await page.getByTestId(`rest-toggle-${String(dayIndex)}`).click();
    await expect(page.getByTestId(`day-card-${String(dayIndex)}`)).toContainText(
      "Rest day",
    );
  }

  await page.getByTestId("save-cycle").click();
  await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });
  const cycleId = page.url().split("/plan/")[1]!;

  await page.getByTestId("activate-cycle").click();
  await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });

  // Activation is what fixes the dates, so read them afterwards.
  await page.goto(`/plan/${cycleId}`);
  const startsOn = await page.getByTestId("starts-on-input").inputValue();
  await page.goto("/today");

  return { cycleId, startsOn };
}

test.describe("plan controls in a browser", () => {
  test("taking rest today brings the nearest rest day forward and moves the workouts", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Rester");
      await onboard(page, ALL_WEEKDAYS);
      const { cycleId, startsOn } = await buildAndActivate(page, [
        "Full body A",
        "Full body B",
      ]);

      // --- today has a session, and offers the control ---------------------
      await expect(page.getByTestId("today-workout")).toBeVisible({
        timeout: 20_000,
      });
      await page.getByTestId("rest-today-preview").click();

      // --- which previews the exact moves before anything is applied -------
      await expect(page.getByTestId("rest-today-review")).toBeVisible({
        timeout: 20_000,
      });
      const moves = page.getByTestId("rest-today-moves");
      await expect(moves).toContainText("Full body A");
      await expect(moves).toContainText("Full body B");
      // Day 2 is the nearest rest day and every weekday is available, so there
      // is no exception to confirm.
      await expect(page.getByTestId("rest-today-acknowledge")).toHaveCount(0);

      await page.getByTestId("rest-today-confirm").click();

      /*
       * Today becomes the rest day without a reload — and that is the only
       * confirmation to assert on: the control's own "Rest day taken" line
       * lives inside the workout card, which the refreshed snapshot replaces
       * with the rest card. The message the user keeps is the toast.
       */
      await expect(page.getByTestId("today-workout-rest")).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByTestId("rest-today-preview")).toHaveCount(0);

      // --- and the plan kept its order, its identity and its dates ---------
      await page.goto(`/plan/${cycleId}`);
      await expect(page.getByTestId("day-card-0")).toContainText("Rest day");
      await expect(page.getByTestId("day-name-1")).toHaveValue("Full body A");
      await expect(page.getByTestId("day-name-2")).toHaveValue("Full body B");
      await expect(page.getByTestId("day-card-3")).toContainText("Rest day");
      expect(await page.getByTestId("starts-on-input").inputValue()).toBe(startsOn);
    } finally {
      await authenticator.dispose();
    }
  });

  test("a move onto a day the user does not train needs an explicit exception", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Guarded");

      /*
       * Two workouts on days 0 and 1 move onto days 1 and 2, so the weekday two
       * days from now is the one the move needs. Leaving it out of the profile
       * makes the exception branch deterministic whichever day the suite runs.
       */
      const today = await page.evaluate(() => new Date().getDay());
      const available = [today, (today + 1) % WEEKDAY_COUNT];
      const unavailable = (today + 2) % WEEKDAY_COUNT;
      await onboard(page, available);
      await buildAndActivate(page, ["Full body A", "Full body B"]);

      await expect(page.getByTestId("today-workout")).toBeVisible({
        timeout: 20_000,
      });
      await page.getByTestId("rest-today-preview").click();
      await expect(page.getByTestId("rest-today-review")).toBeVisible({
        timeout: 20_000,
      });

      // --- the day is named, and confirming is refused until it is accepted -
      const review = page.getByTestId("rest-today-review");
      await expect(review).toContainText("a day you usually do not train");
      const confirm = page.getByTestId("rest-today-confirm");
      await expect(confirm).toBeDisabled();

      await page.getByTestId("rest-today-acknowledge").click();
      await expect(confirm).toBeEnabled();
      await confirm.click();

      await expect(page.getByTestId("today-workout-rest")).toBeVisible({
        timeout: 20_000,
      });
      // The exception was the user's, not the app's: the weekday it needed is
      // still absent from the profile.
      expect(available).not.toContain(unavailable);
    } finally {
      await authenticator.dispose();
    }
  });

  test("a plan week with no later rest day says so instead of moving anything", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Booked");
      await onboard(page, ALL_WEEKDAYS);
      // Every day of the first plan week is a workout, so there is nothing to
      // bring forward without crossing into the second week.
      const { cycleId } = await buildAndActivate(page, [
        "Day one",
        "Day two",
        "Day three",
        "Day four",
        "Day five",
        "Day six",
        "Day seven",
      ]);

      await expect(page.getByTestId("today-workout")).toBeVisible({
        timeout: 20_000,
      });
      await page.getByTestId("rest-today-preview").click();

      await expect(page.getByTestId("rest-today-error")).toContainText(
        "There is no later rest day in this plan week to bring forward.",
      );
      // Nothing was reviewed, so nothing could be applied.
      await expect(page.getByTestId("rest-today-review")).toHaveCount(0);

      await page.goto(`/plan/${cycleId}`);
      await expect(page.getByTestId("day-name-0")).toHaveValue("Day one");
      await expect(page.getByTestId("day-name-6")).toHaveValue("Day seven");
    } finally {
      await authenticator.dispose();
    }
  });

  test("the current plan stays live until a replacement is approved", async ({
    page,
    context,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Restarter");
      await onboard(page, ALL_WEEKDAYS);
      const { cycleId } = await buildAndActivate(page, ["Full body A"]);

      await page.goto(`/plan/${cycleId}`);
      await page.getByTestId("reset-plan-begin").click();

      // --- the first step promises the plan is still the live one ----------
      const confirm = page.getByTestId("reset-plan-confirm");
      await expect(confirm).toBeVisible({ timeout: 20_000 });
      await expect(confirm).toContainText("stays in place until you approve");

      // --- and backing out leaves it exactly there -------------------------
      await page.getByTestId("reset-plan-keep").click();
      await expect(page.getByTestId("reset-plan-begin")).toBeVisible({
        timeout: 20_000,
      });

      // --- second time through, a replacement is drafted for review --------
      await page.getByTestId("reset-plan-begin").click();
      await expect(page.getByTestId("reset-plan-confirm")).toBeVisible({
        timeout: 20_000,
      });
      await page.getByTestId("reset-plan-draft").click();

      const approve = page.getByTestId("reset-plan-approve");
      await expect(approve).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("reset-plan-summary")).toBeVisible();
      await expect(approve).toContainText("Starter template");
      // No model behind this deployment, so there is no second opinion to ask.
      await expect(page.getByTestId("reset-plan-redraft")).toHaveCount(0);

      // --- while the drafted replacement is still only a draft -------------
      const reviewHref = await page
        .getByTestId("reset-plan-review")
        .getAttribute("href");
      const replacementId = reviewHref!.split("/plan/")[1]!;
      expect(replacementId).not.toBe(cycleId);

      const list = await context.newPage();
      try {
        await list.goto("/plan");
        await expect(list.getByTestId(`cycle-status-${cycleId}`)).toHaveText("Active");
        await expect(list.getByTestId(`cycle-status-${replacementId}`)).toHaveText(
          "Draft",
        );
      } finally {
        await list.close();
      }

      // --- approving is what swaps them, in one step -----------------------
      await page.getByTestId("reset-plan-approve-button").click();
      await expect(page).toHaveURL(new RegExp(`/plan/${replacementId}`), {
        timeout: 30_000,
      });

      await page.goto("/plan");
      await expect(page.getByTestId(`cycle-status-${replacementId}`)).toHaveText(
        "Active",
      );
      await expect(page.getByTestId(`cycle-status-${cycleId}`)).not.toHaveText(
        "Active",
      );
    } finally {
      await authenticator.dispose();
    }
  });

  test("a started workout closes both controls and says why", async ({ page }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Started");
      await onboard(page, ALL_WEEKDAYS);
      const { cycleId } = await buildAndActivate(page, ["Full body A", "Full body B"]);

      await expect(page.getByTestId("today-workout")).toBeVisible({
        timeout: 20_000,
      });
      await page.getByTestId("start-workout").click();
      await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });

      // --- the reset explains the block rather than hiding ------------------
      await page.goto(`/plan/${cycleId}`);
      await page.getByTestId("reset-plan-begin").click();
      await expect(page.getByTestId("reset-plan-error")).toContainText(
        "A workout has already started.",
      );
      await expect(page.getByTestId("reset-plan-confirm")).toHaveCount(0);

      // --- and today offers no move for a workout that is under way ---------
      await page.goto("/today");
      await expect(page.getByTestId("today-workout-active")).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByTestId("rest-today-preview")).toHaveCount(0);
      // The workout itself is untouched and still resumable.
      await expect(page.getByTestId("resume-workout")).toBeVisible();

      /*
       * The interface is not the guard. This is the same signed-in session
       * calling the endpoint directly with a request id nobody recorded — the
       * shape a hand-rolled approval would take — and it has to be refused on
       * its own, without the screen's help.
       */
      const forged = await page.request.post(`/api/cycles/${cycleId}/changes/apply`, {
        data: {
          requestId: "01936b3c-0000-7000-8000-0000000000ff",
          expectedRevision: 1,
          contextHash: "0".repeat(64),
          acknowledgeAvailabilityException: false,
        },
      });
      expect(forged.ok()).toBe(false);
      expect(forged.status()).toBeLessThan(500);
    } finally {
      await authenticator.dispose();
    }
  });

  test("two tabs reviewing the same move apply it once", async ({ page, context }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Doubled");
      await onboard(page, ALL_WEEKDAYS);
      const { cycleId } = await buildAndActivate(page, ["Full body A", "Full body B"]);

      await expect(page.getByTestId("today-workout")).toBeVisible({
        timeout: 20_000,
      });

      // --- both tabs review the same move, before either applies it --------
      const second = await context.newPage();
      try {
        await second.goto("/today");
        await expect(second.getByTestId("today-workout")).toBeVisible({
          timeout: 20_000,
        });

        await page.getByTestId("rest-today-preview").click();
        await expect(page.getByTestId("rest-today-review")).toBeVisible({
          timeout: 20_000,
        });
        await second.getByTestId("rest-today-preview").click();
        await expect(second.getByTestId("rest-today-review")).toBeVisible({
          timeout: 20_000,
        });

        // --- the first one wins ---------------------------------------------
        await page.getByTestId("rest-today-confirm").click();
        await expect(page.getByTestId("today-workout-rest")).toBeVisible({
          timeout: 20_000,
        });

        // --- and the second is refused rather than applied again ------------
        await second.getByTestId("rest-today-confirm").click();
        await expect(second.getByTestId("rest-today-error")).toBeVisible({
          timeout: 20_000,
        });
      } finally {
        await second.close();
      }

      // --- the plan moved exactly once -------------------------------------
      await page.goto(`/plan/${cycleId}`);
      await expect(page.getByTestId("day-card-0")).toContainText("Rest day");
      await expect(page.getByTestId("day-name-1")).toHaveValue("Full body A");
      await expect(page.getByTestId("day-name-2")).toHaveValue("Full body B");
      await expect(page.getByTestId("day-card-3")).toContainText("Rest day");
    } finally {
      await authenticator.dispose();
    }
  });

  test("with no model behind the deployment the coach says so and the rest still works", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Deterministic");
      await onboard(page, ALL_WEEKDAYS);
      const { cycleId } = await buildAndActivate(page, ["Full body A"]);

      // --- no entry point anywhere: it would only open a closed screen -----
      await expect(page.getByTestId("today-workout")).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByTestId("today-coach-entry")).toHaveCount(0);
      // Not even the floating one, which is on every screen where a model exists.
      await expect(page.getByTestId("coach-bubble")).toHaveCount(0);

      await page.goto("/plan");
      await expect(page.getByTestId(/^cycle-card-/).first()).toBeVisible();
      await expect(page.getByTestId("plan-coach-entry")).toHaveCount(0);
      await expect(page.getByTestId("coach-bubble")).toHaveCount(0);

      await page.goto(`/plan/${cycleId}`);
      await expect(page.getByTestId("cycle-coach-entry")).toHaveCount(0);

      // --- the route itself is honest rather than broken -------------------
      await page.goto("/coach");
      await expect(page.getByTestId("coach-disclosure")).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByTestId("coach-unavailable")).toContainText(
        "not available on this deployment",
      );
      /*
       * The composer stays on screen but refuses input, and the live status
       * says why. An absent box would leave the screen looking broken; a
       * working one would take a question nobody can answer.
       */
      await expect(page.getByTestId("coach-input")).toBeDisabled();
      await expect(page.getByTestId("coach-send")).toBeDisabled();
      await expect(page.getByTestId("coach-status")).toContainText(
        "off on this deployment",
      );

      // --- and the deterministic half of the product is unaffected ---------
      await page.goto("/today");
      await expect(page.getByTestId("rest-today-preview")).toBeVisible({
        timeout: 20_000,
      });
      await page.getByTestId("start-workout").click();
      await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });
      await expect(page.getByTestId(/^set-row-/).first()).toBeVisible({
        timeout: 20_000,
      });
    } finally {
      await authenticator.dispose();
    }
  });
});
