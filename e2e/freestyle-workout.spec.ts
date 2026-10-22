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
 * A workout the user assembles instead of one the plan holds: "Log a workout".
 *
 * Two journeys, both on the default project, whose server runs with AI off:
 *
 * 1. Online. Pick a strength and a bodyweight exercise from a search, log a set
 *    of each, finish, and read the workout back in History as "Unplanned
 *    workout". No model is involved anywhere on the path.
 * 2. Cold launch, offline. The exercises come from the list the snapshot keeps
 *    on the phone (favourites first), so the picker, the start and a logged set
 *    all work from a cold start with the radio off, and the queue drains when
 *    the network returns.
 *
 * The device assumptions in `offline-workout.spec.ts` apply here unchanged:
 * a closed page and a new one in the same context stand in for a force-quit,
 * and `setOffline` stands in for airplane mode.
 */

test.describe.configure({ mode: "serial" });
test.use({ extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.freestyleWorkout) });

const STRENGTH = "Bench Variation 00";
const STRENGTH_SLUG = "bench-variation-00";
const BODYWEIGHT = "Air Squat Variation 18";
const BODYWEIGHT_SLUG = "air-squat-variation-18";

/** Before each test: registration is invite-only after the first user. */
test.beforeEach(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
  } finally {
    await pool.end();
  }
});

/**
 * Onboarding with the minimum that lets a cycle be drafted. Saving plans a first
 * cycle and opens it unstarted, which is the state these journeys leave Today
 * in: a draft, with nothing to start.
 */
async function onboard(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  await fillAboutYou(page);
  await fillYourWeek(page, { weekdays: [1, 3] });
  await fillEquipment(page);
  await submitOnboarding(page);
  await expect(page).toHaveURL(/\/plan\//, { timeout: 30_000 });
}

/** The service worker, actually in control, before the network goes away. */
async function waitForServiceWorker(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    if (registration.active === null) throw new Error("no active service worker");
  });
}

/** One measurement input inside a set row, anchored so a stepper's buttons do not match. */
function field(row: Locator, name: "load" | "reps"): Locator {
  return row.getByTestId(new RegExp(`^set-${name}-[0-9a-f-]{36}$`));
}

/** Waits until the row's boxes are in the user's own unit, or typing is discarded. */
async function waitForUnits(row: Locator): Promise<void> {
  await expect(row.getByRole("textbox", { name: "Load (kg)" })).toBeVisible({
    timeout: 20_000,
  });
}

/** A row of the list or the search results, by the exercise's name (not the Picked section's). */
function pickerRow(page: Page, name: string): Locator {
  return page
    .getByTestId("freestyle-picker")
    .getByTestId(/^freestyle-pick-[0-9a-f-]{36}$/)
    .filter({ hasText: name });
}

/** Marks an exercise a favourite from its library page and waits for it to save. */
async function favourite(page: Page, slug: string): Promise<void> {
  await page.goto(`/library/${slug}`);
  const toggle = page.getByTestId("exercise-favorite");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(toggle).toBeEnabled({ timeout: 20_000 });
}

/** Logs one set on the card at `index`: a strength card has a load, a bodyweight one does not. */
async function logFirstSet(
  page: Page,
  index: number,
  entry: { load?: string; reps: string },
): Promise<void> {
  const card = page.getByTestId(/^exercise-[0-9a-f-]{36}$/).nth(index);
  // A reopened workout lands on its first unfinished exercise, so the card may
  // already be on screen; otherwise step forward to it.
  const next = page.getByTestId("focus-next");
  for (let step = 0; step < 4 && !(await card.isVisible()); step += 1) {
    if (await next.isDisabled()) break;
    await next.click();
  }
  const row = card.getByTestId(/^set-row-/).first();
  if (entry.load !== undefined) {
    await waitForUnits(row);
    await field(row, "load").fill(entry.load);
  }
  await field(row, "reps").fill(entry.reps);
  await row.getByTestId(/^complete-set-/).click();
  await expect(row.getByTestId(/^complete-set-/)).toHaveText("Done");
}

async function finishWorkout(page: Page): Promise<void> {
  await page.getByTestId("finish-workout").click();
  await page.getByTestId("finish-session").click();
  await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
}

/** History's newest row is the unplanned workout, and its detail has both exercises. */
async function expectUnplannedInHistory(page: Page): Promise<void> {
  await page.goto("/stats?tab=history");
  await expect(page.getByTestId("history-unsynced")).toHaveCount(0, {
    timeout: 30_000,
  });
  const entry = page.getByTestId(/^history-session-/).first();
  await expect(entry).toContainText("Unplanned workout", { timeout: 30_000 });
  await expect(entry).toContainText("Finished");

  await entry.click();
  await expect(page).toHaveURL(/\/history\/[0-9a-f-]{36}/, { timeout: 20_000 });
  await expect(page.getByRole("heading", { name: "Unplanned workout" })).toBeVisible();
  const detail = page.getByTestId("detail-exercise-list");
  await expect(detail).toContainText(STRENGTH);
  await expect(detail).toContainText(BODYWEIGHT);
}

test.describe("logging a workout of your own", () => {
  test("picks from a search, logs, finishes and reads back, with AI off", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Freestyler");
      await onboard(page);

      // A plan that was drafted and never started: nothing to start today, so
      // the way to log something is offered under the card that says so.
      await page.goto("/today");
      await expect(page.getByTestId("today-workout-draft")).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByTestId("start-workout")).toHaveCount(0);
      await expect(page.getByTestId("freestyle-start")).toHaveText(/Log a workout/);

      // --- the picker: search the library, tap in the order to train -------
      await page.getByTestId("freestyle-start").click();
      await expect(page.getByTestId("freestyle-picker")).toBeVisible();
      // No live cycle and none waiting, so nothing about a plan being displaced.
      await expect(page.getByTestId("freestyle-trained-note")).toHaveCount(0);
      await expect(page.getByTestId("freestyle-begin")).toBeDisabled();

      await page.getByTestId("freestyle-search").fill(STRENGTH);
      await pickerRow(page, STRENGTH).click();
      await page.getByTestId("freestyle-search").fill(BODYWEIGHT);
      await pickerRow(page, BODYWEIGHT).click();
      await expect(page.getByTestId("freestyle-count")).toHaveText(
        "2 exercises picked",
      );

      await page.getByTestId("freestyle-begin").click();
      await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });

      // --- the logger: one empty card each, with no plan behind it ---------
      await expect(page.getByTestId("workout-title")).toHaveText("Workout", {
        timeout: 30_000,
      });
      const names = page.getByTestId(/^exercise-name-/);
      await expect(names).toHaveText([STRENGTH, BODYWEIGHT]);

      const strengthRow = page.getByTestId(/^set-row-/).first();
      await waitForUnits(strengthRow);
      await expect(field(strengthRow, "load")).toBeVisible();
      await expect(field(strengthRow, "reps")).toBeVisible();
      // Nothing was prescribed, so nothing claims to be a target.
      await expect(page.getByTestId(/^exercise-target-/)).toHaveCount(0);
      await expect(page.getByTestId(/^prescription-/)).toHaveCount(0);

      await logFirstSet(page, 0, { load: "50", reps: "8" });

      // Two exercises are walked one at a time: the second card is on screen
      // only after the next-exercise control.
      await page.getByTestId("focus-next").click();
      const bodyweightCard = page.getByTestId(/^exercise-[0-9a-f-]{36}$/).nth(1);
      const bodyweightRow = bodyweightCard.getByTestId(/^set-row-/).first();
      await expect(field(bodyweightRow, "reps")).toBeVisible();
      await expect(field(bodyweightRow, "load")).toHaveCount(0);
      await logFirstSet(page, 1, { reps: "12" });
      await finishWorkout(page);

      // --- read back from the server ---------------------------------------
      await expectUnplannedInHistory(page);

      // The day is still open for a workout of your own: logging one is not a
      // plan being trained, so it is offered again.
      await page.goto("/today");
      await expect(page.getByTestId("freestyle-start")).toBeVisible({
        timeout: 30_000,
      });
    } finally {
      await authenticator.dispose();
    }
  });

  test("starts, logs and delivers from a cold launch with no network", async ({
    page,
    context,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Cold Starter");
      await onboard(page);

      // The phone's own list is favourites first, so these two are what the
      // snapshot will carry.
      await favourite(page, STRENGTH_SLUG);
      await favourite(page, BODYWEIGHT_SLUG);

      // Online, the picker already lists them under the saved heading, which is
      // what proves the snapshot holds them before the radio goes.
      await page.goto("/today");
      await expect(page.getByTestId("freestyle-start")).toBeVisible({
        timeout: 30_000,
      });
      await page.getByTestId("freestyle-start").click();
      const saved = page.getByTestId("freestyle-picker");
      await expect(saved.getByText("Your exercises")).toBeVisible();
      await expect(pickerRow(page, STRENGTH)).toBeVisible();
      await expect(pickerRow(page, BODYWEIGHT)).toBeVisible();
      await page.getByTestId("freestyle-cancel").click();
      await expect(page.getByTestId("freestyle-picker")).toHaveCount(0);

      await waitForServiceWorker(page);

      // --- airplane mode, then a cold start --------------------------------
      await context.setOffline(true);
      await page.close();
      const cold = await context.newPage();
      await cold.goto("/today");

      await expect(cold.getByTestId("freestyle-start")).toBeVisible({
        timeout: 30_000,
      });
      await cold.getByTestId("freestyle-start").click();
      await expect(pickerRow(cold, STRENGTH)).toBeVisible();
      await expect(pickerRow(cold, BODYWEIGHT)).toBeVisible();

      // A search that cannot be asked filters the phone's list, and says so.
      await cold.getByTestId("freestyle-search").fill("bench");
      await expect(cold.getByTestId("freestyle-offline-note")).toBeVisible();
      await expect(pickerRow(cold, STRENGTH)).toBeVisible();
      await expect(pickerRow(cold, BODYWEIGHT)).toHaveCount(0);

      await pickerRow(cold, STRENGTH).click();
      await cold.getByTestId("freestyle-search").fill("");
      await pickerRow(cold, BODYWEIGHT).click();
      await cold.getByTestId("freestyle-begin").click();

      // --- the logger renders from the queue alone -------------------------
      await expect(cold).toHaveURL(/\/workout/, { timeout: 20_000 });
      await expect(cold.getByTestId(/^exercise-name-/)).toHaveText(
        [STRENGTH, BODYWEIGHT],
        { timeout: 30_000 },
      );

      await logFirstSet(cold, 0, { load: "50", reps: "8" });
      // Offline, never "Saved": the start and the set exist on this phone only.
      await expect(cold.getByTestId("workout-sync-label")).toHaveText(
        /^Offline · \d+ changes? on this phone$/,
        { timeout: 20_000 },
      );

      // --- force-quit again: the set survived ------------------------------
      await cold.close();
      const reopened = await context.newPage();
      await reopened.goto("/workout");
      await expect(reopened.getByTestId(/^exercise-name-/)).toHaveText(
        [STRENGTH, BODYWEIGHT],
        { timeout: 30_000 },
      );
      const survivor = reopened.getByTestId(/^set-row-/).first();
      await expect(field(survivor, "load")).toHaveValue("50");
      await expect(field(survivor, "reps")).toHaveValue("8");
      await expect(reopened.getByTestId("workout-sync-label")).toHaveText(
        /^Offline · \d+ changes? on this phone$/,
      );

      // --- back online: the queue drains with no reload --------------------
      await logFirstSet(reopened, 1, { reps: "12" });
      await context.setOffline(false);
      await expect(reopened.getByTestId("workout-sync-label")).toHaveCount(0, {
        timeout: 30_000,
      });
      await expect(reopened.getByTestId(/^failed-operations/)).toHaveCount(0);

      await finishWorkout(reopened);
      await expectUnplannedInHistory(reopened);
    } finally {
      await authenticator.dispose();
    }
  });
});
