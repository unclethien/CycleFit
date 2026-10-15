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

/** Where a change that could not be saved shows: Review in a workout's header, a row elsewhere. */
const FAILED_CHANGES = /^failed-operations(-review)?$/;

/**
 * PRODUCT_SPEC.md §14 — "I only have twenty minutes", end to end.
 *
 * What these prove is that the two halves of the shorter-workout feature agree:
 * the device decides the split from a cached plan and the server, which has
 * never seen that decision, re-decides it from its own rows when the start
 * arrives. A disagreement anywhere between them parks the operation, so the
 * history assertion at the end of each is really an assertion that the server
 * accepted the variant this browser chose.
 *
 * Two journeys: the same choice made with a network and made without one. The
 * offline one is the reason the decision is on the device at all — the gym with
 * no signal is where "I only have twenty minutes" gets said — so it repeats the
 * whole round trip from a cold start with the radio off and only then lets the
 * queue drain.
 *
 * Each is a single test, because every step depends on the session the previous
 * one created.
 *
 * The day is built with three exercises of three sets each and a minute of
 * rest, and the budget is derived from the plan's own estimate rather than
 * hard-coded: removing a whole exercise saves over four minutes, so a budget
 * three minutes under the full estimate always defers exactly one of them,
 * whatever the estimator's constants become. Today's figure and the chooser's
 * "instead of N min" are the same number for the same day.
 */

test.describe.configure({ mode: "serial", timeout: 120_000 });
test.use({ extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.timeBudget) });

// Per journey, not per file: each one registers its own account, and only the
// first visitor to an empty instance may register without an invite.
test.beforeEach(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
  } finally {
    await pool.end();
  }
});

/** The three exercises, in the order the day lists them. */
const EXERCISES = [
  // A push pattern, and the day's first block: protected twice over.
  "Bench Variation 00",
  // Arms and core: the two the selector is allowed to set aside.
  "Bench Variation 02",
  "Bench Variation 03",
] as const;

async function onboard(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  await fillAboutYou(page);
  await fillYourWeek(page, { weekdays: [1, 3] });
  await fillEquipment(page);
  await submitOnboarding(page);
  await expect(page).toHaveURL(/\/plan\//, { timeout: 30_000 });
}

/** One exercise on day 0, with the targets the estimate is computed from. */
async function addExercise(page: Page, index: number, name: string): Promise<void> {
  await page.getByTestId("add-exercise-0").click();
  await page.getByTestId("exercise-search-input").fill(name);

  const match = page.getByRole("button", { name: new RegExp(name) });
  await expect(match.first()).toBeVisible({ timeout: 10_000 });
  await match.first().click();

  const row = page.getByTestId(`exercise-row-0-${String(index)}`);
  await expect(row).toBeVisible();
  await row.click();

  await page.getByTestId(`sets-0-${String(index)}-value`).fill("3");
  await page.getByTestId(`rep-min-0-${String(index)}-value`).fill("5");
  await page.getByTestId(`rep-max-0-${String(index)}-value`).fill("8");
  await page.getByTestId(`rest-0-${String(index)}-value`).fill("60");
  await page.getByTestId(`exercise-settings-done-0-${String(index)}`).click();
}

/**
 * A cycle whose first day is today and holds all three exercises.
 *
 * The order matters: the selector defers from the END, so the exercise this
 * journey expects to lose has to be the last one added.
 */
async function buildAndActivateCycle(page: Page): Promise<void> {
  await page.goto("/plan/new");
  await expect(page.getByTestId("cycle-form")).toBeVisible();

  await page.getByTestId("cycle-goal-input").fill("Base building");
  await page.getByTestId("day-name-0").fill("Full body A");

  for (const [index, name] of EXERCISES.entries()) {
    await addExercise(page, index, name);
  }

  await page.getByTestId("save-cycle").click();
  await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });

  await page.getByTestId("activate-cycle").click();
  await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
}

/** The plan's own estimate, as Today prints it. */
async function plannedMinutes(page: Page): Promise<number> {
  const heading = page.getByTestId("today-workout").getByRole("heading").first();
  await expect(heading).toContainText(/~\d+ min/, { timeout: 20_000 });
  const text = (await heading.textContent()) ?? "";
  const minutes = /~(\d+) min/.exec(text)?.[1];
  if (minutes === undefined) throw new Error(`No estimate in "${text}"`);
  return Number(minutes);
}

function field(row: Locator, name: "load" | "reps"): Locator {
  return row.getByTestId(new RegExp(`^set-${name}-[0-9a-f-]{36}$`));
}

/** The row's boxes, denominated in the user's own unit — see offline-workout. */
async function waitForUnits(row: Locator): Promise<void> {
  await expect(row.getByRole("textbox", { name: "Load (kg)" })).toBeVisible({
    timeout: 20_000,
  });
}

/** The service worker, actually in control before the network is taken away. */
async function waitForServiceWorker(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    if (registration.active === null) throw new Error("no active service worker");
  });
}

test.describe("accepting a one-off shorter workout", () => {
  test("previews a split, starts it, performs it and reads it back", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Timeboxer");
      await onboard(page);
      await buildAndActivateCycle(page);

      // --- the chooser, on Today ------------------------------------------
      await expect(page.getByTestId("today-workout")).toBeVisible();
      const full = await plannedMinutes(page);
      const budget = full - 3;

      await page.getByTestId("workout-duration-open").click();
      await page.getByTestId("workout-duration-minutes").fill(String(budget));
      await page.getByTestId("workout-duration-preview").click();

      // The preview is measured with the same ruler the plan was.
      const variant = page.getByTestId("workout-duration-variant");
      await expect(variant).toContainText(`instead of ${String(full)} min`);
      await expect(page.getByTestId("workout-duration-uncertainty")).toContainText(
        "setup",
      );

      // Two kept, one set aside — and the one set aside is the last block,
      // which is also the only one with neither protection.
      await expect(page.getByTestId("workout-duration-kept")).toContainText(
        EXERCISES[0],
      );
      await expect(page.getByTestId("workout-duration-kept")).toContainText(
        EXERCISES[1],
      );
      const deferred = page.getByTestId("workout-duration-deferred");
      await expect(deferred).toContainText(EXERCISES[2]);
      await expect(deferred).not.toContainText(EXERCISES[0]);

      // --- accepting it ---------------------------------------------------
      await page.getByTestId("workout-duration-accept").click();
      await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });

      await expect(page.getByTestId("workout-time-budget")).toHaveText(
        `Shortened to ${String(budget)} min · 1 exercise deferred`,
        { timeout: 20_000 },
      );

      /*
       * Two exercises exist in the logger, and the third does not exist at all
       * — deferred work is intent, so no log and no set rows were ever
       * materialized for it.
       */
      await expect(page.getByTestId(/^exercise-name-/)).toHaveCount(2, {
        timeout: 20_000,
      });
      await expect(page.getByTestId("workout-exercise-list")).not.toContainText(
        EXERCISES[2],
      );

      /*
       * Nothing parked. The server re-ran the selector over its own planned
       * rows and the signed proof, and agreed with the split this browser made
       * — which is the whole point of the round trip.
       */
      await expect(page.getByTestId(FAILED_CHANGES)).toHaveCount(0, {
        timeout: 30_000,
      });

      // --- one set, so the session has real work in it ---------------------
      const firstRow = page.getByTestId(/^set-row-/).first();
      await waitForUnits(firstRow);
      await field(firstRow, "load").fill("60");
      await field(firstRow, "reps").fill("8");
      await firstRow.getByTestId(/^complete-set-/).click();
      await expect(page.getByTestId("workout-sync-label")).toHaveCount(0, {
        timeout: 20_000,
      });

      // --- finishing ------------------------------------------------------
      await page.getByTestId("finish-workout").click();
      // Three of the nine sets the day prescribed, named rather than merely
      // counted: the set count above this line is of the accepted plan.
      await expect(page.getByTestId("finish-deferred")).toContainText(
        "3 of 9 planned sets deferred",
      );
      await expect(page.getByTestId("finish-deferred")).toContainText(EXERCISES[2]);

      await page.getByTestId("finish-session").click();
      await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });

      // --- and it reads back from the server -------------------------------
      await page.goto("/stats?tab=history");
      // Delivery, on the same signal the offline journey waits for: the island
      // is gone only once the queue has emptied against a server that accepted
      // every operation in it.
      await expect(page.getByTestId("history-unsynced")).toHaveCount(0, {
        timeout: 30_000,
      });

      const entry = page.getByTestId(/^history-session-/).first();
      await expect(entry).toContainText("Full body A");
      await entry.click();
      await expect(page).toHaveURL(/\/history\/[0-9a-f-]{36}/, { timeout: 20_000 });

      const marker = page.getByTestId("detail-time-budget");
      await expect(marker).toContainText(`Shortened to ${String(budget)} min`);
      await expect(page.getByTestId("detail-deferred")).toContainText(EXERCISES[2]);
      // The kept work is in the exercise list, not in the deferred one.
      await expect(page.getByTestId("detail-deferred")).not.toContainText(EXERCISES[0]);
    } finally {
      await authenticator.dispose();
    }
  });

  test("chooses and performs the shorter version with no network at all", async ({
    page,
    context,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Offline Timeboxer");
      await onboard(page);
      await buildAndActivateCycle(page);

      // The worker has to be in control BEFORE the network is taken away, or
      // the cold start below has no document to serve.
      await waitForServiceWorker(page);

      // --- one online read of Today, which is what caches the facts -------
      await expect(page.getByTestId("today-workout")).toBeVisible();
      const full = await plannedMinutes(page);
      const budget = full - 3;
      await expect(page.getByTestId("workout-duration-open")).toBeVisible();

      // --- airplane mode, and a force-quit on top of it -------------------
      // A new page in the same context: the snapshot and its signed proof
      // survive in Dexie, every scrap of component state does not.
      await context.setOffline(true);
      await page.close();
      const gym = await context.newPage();
      await gym.goto("/today");
      await expect(gym.getByTestId("today-workout")).toBeVisible({ timeout: 30_000 });

      // --- the chooser, from the cache alone ------------------------------
      await gym.getByTestId("workout-duration-open").click();
      /*
       * The panel offers the choice rather than either refusal it has for a
       * device that cannot make one: no proof at all, or a proof describing a
       * plan this one is no longer. Their absence is the assertion that the
       * signed facts came back off the disk intact.
       */
      await expect(gym.getByTestId("workout-duration-unavailable")).toHaveCount(0);
      await expect(gym.getByTestId("workout-duration-mismatch")).toHaveCount(0);

      await gym.getByTestId("workout-duration-minutes").fill(String(budget));
      await gym.getByTestId("workout-duration-preview").click();

      // Decided here, with no request in flight: same ruler, same split.
      await expect(gym.getByTestId("workout-duration-variant")).toContainText(
        `instead of ${String(full)} min`,
      );
      await expect(gym.getByTestId("workout-duration-kept")).toContainText(
        EXERCISES[0],
      );
      await expect(gym.getByTestId("workout-duration-deferred")).toContainText(
        EXERCISES[2],
      );

      // --- accepting it, still offline ------------------------------------
      await gym.getByTestId("workout-duration-accept").click();
      await expect(gym).toHaveURL(/\/workout/, { timeout: 20_000 });
      await expect(gym.getByTestId("workout-time-budget")).toHaveText(
        `Shortened to ${String(budget)} min · 1 exercise deferred`,
        { timeout: 20_000 },
      );
      await expect(gym.getByTestId(/^exercise-name-/)).toHaveCount(2, {
        timeout: 20_000,
      });
      await expect(gym.getByTestId("workout-exercise-list")).not.toContainText(
        EXERCISES[2],
      );

      // --- a set, which cannot have been anywhere but this phone -----------
      const firstRow = gym.getByTestId(/^set-row-/).first();
      await waitForUnits(firstRow);
      await field(firstRow, "load").fill("60");
      await field(firstRow, "reps").fill("8");
      await firstRow.getByTestId(/^complete-set-/).click();
      await expect(gym.getByTestId("workout-sync-label")).toHaveText(
        "Offline · 1 change on this phone",
        { timeout: 20_000 },
      );

      // --- finishing, also offline -----------------------------------------
      await gym.getByTestId("finish-workout").click();
      await expect(gym.getByTestId("finish-deferred")).toContainText(
        "3 of 9 planned sets deferred",
      );
      await expect(gym.getByTestId("finish-deferred")).toContainText(EXERCISES[2]);

      await gym.getByTestId("finish-session").click();
      await expect(gym).toHaveURL(/\/today/, { timeout: 20_000 });

      // --- back online: the queue drains ------------------------------------
      await context.setOffline(false);
      await gym.goto("/workout");
      await expect(gym.getByTestId("workout-none")).toBeVisible({ timeout: 30_000 });
      /*
       * Nothing parked, and this is the claim the whole journey exists for: a
       * split decided on a phone with no signal was re-derived by a server that
       * had never seen it, from its own rows and the proof it had signed, and
       * accepted.
       */
      await expect(gym.getByTestId(FAILED_CHANGES)).toHaveCount(0, {
        timeout: 30_000,
      });

      // --- and it reads back from the server --------------------------------
      await gym.goto("/stats?tab=history");
      await expect(gym.getByTestId("history-unsynced")).toHaveCount(0, {
        timeout: 30_000,
      });

      const entry = gym.getByTestId(/^history-session-/).first();
      await expect(entry).toContainText("Full body A");
      await entry.click();
      await expect(gym).toHaveURL(/\/history\/[0-9a-f-]{36}/, { timeout: 20_000 });

      await expect(gym.getByTestId("detail-time-budget")).toContainText(
        `Shortened to ${String(budget)} min`,
      );
      await expect(gym.getByTestId("detail-deferred")).toContainText(EXERCISES[2]);
    } finally {
      await authenticator.dispose();
    }
  });
});
