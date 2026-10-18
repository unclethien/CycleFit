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
 * PRODUCT_SPEC.md §27 journey 30 — the §13 prefill, from last time.
 *
 * Journey 15 already proves the OTHER prefill: an exercise on linear
 * progression comes back with the engine's next target in the box, because
 * `set-entry.ts` ranks the prescription above what was performed. That leaves
 * "last time" untested in a browser, and the two are not the same path — one
 * is arithmetic on history, the other is history itself.
 *
 * So the exercise this journey builds is left on `manual`, where the engine
 * returns `kind: "off"` and names no numbers (`strategy-map.ts`). With nothing
 * prescribed and no target load in the plan, the only thing that can put a
 * load in the box on the second session is the set logged in the first — and
 * the reps prove it too: the plan asks for 5–8, so a 6 in the box is last
 * time's 6 rather than the plan's floor.
 *
 * One test, for the reason every logging journey is one test: Playwright hands
 * each test a fresh browser context, and a first session and a second session
 * of the same user cannot be split across two of them without registering
 * twice.
 */

test.describe.configure({ mode: "serial" });

/**
 * `user_profiles.timezone` defaults to America/Chicago and a cycle starts on
 * "today" there, so the browser is pinned to the same zone — otherwise the day
 * the cycle starts on and the day the browser thinks it is disagree for a few
 * hours each day and `/today` offers no workout.
 */
test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.previousPerformance),
});

test.beforeAll(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
  } finally {
    await pool.end();
  }
});

/** The load this journey lifts, and neither the plan nor the engine can name. */
const LOAD = "42.5";
/** Inside the planned 5–8, and not its floor, so a fallback cannot fake it. */
const REPS = "6";

/** Onboarding, filled with the minimum that lets a cycle be built. */
async function onboard(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  await fillAboutYou(page);
  await fillYourWeek(page, { weekdays: [1, 3] });
  await fillEquipment(page);
  await submitOnboarding(page);
  // Saving plans a first cycle and opens it. That draft is left alone: this
  // journey needs a day whose one exercise is on a known strategy.
  await expect(page).toHaveURL(/\/plan\//, { timeout: 30_000 });
}

/**
 * A cycle whose FIRST day is one strength exercise on MANUAL progression, so
 * `/today` has that workout the moment it is activated — a cycle starts on the
 * day it is activated, so day 0 is today.
 *
 * `manual` is the builder's default (`plan-input.ts`), but it is chosen
 * explicitly: this journey is only about prefill-from-history while the engine
 * stays silent, and a changed default would otherwise turn it into a second,
 * weaker copy of journey 15 rather than failing.
 */
async function buildAndActivateCycle(page: Page): Promise<void> {
  await page.goto("/plan/new");
  await expect(page.getByTestId("cycle-form")).toBeVisible();

  await page.getByTestId("cycle-goal-input").fill("Log it by hand");
  await page.getByTestId("day-name-0").fill("Bench day");

  await page.getByTestId("add-exercise-0").click();
  await page.getByTestId("exercise-search-input").fill("Bench Variation 00");

  const match = page.getByRole("button", { name: /Bench Variation 00/ });
  await expect(match).toBeVisible({ timeout: 10_000 });
  await match.click();

  await expect(page.getByTestId("exercise-row-0-0")).toBeVisible();
  await page.getByTestId("exercise-row-0-0").click();
  await page.getByTestId("sets-0-0-value").fill("3");
  await page.getByTestId("rep-min-0-0-value").fill("5");
  await page.getByTestId("rep-max-0-0-value").fill("8");
  await page.getByTestId("progression-0-0").click();
  await page.getByTestId("pick-progression-0-0-manual").click();
  await page.getByTestId("exercise-settings-done-0-0").click();

  await page.getByTestId("save-cycle").click();
  await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });

  await page.getByTestId("activate-cycle").click();
  await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
}

/**
 * One measurement input inside a set row.
 *
 * Anchored on the full testid, because a stepper puts `-up` and `-down` buttons
 * either side of every number and all three share the field's prefix — an
 * unanchored match resolves to three elements and Playwright refuses it.
 */
function field(row: Locator, name: "load" | "reps"): Locator {
  return row.getByTestId(new RegExp(`^set-${name}-[0-9a-f-]{36}$`));
}

/**
 * Waits until the row's boxes are denominated in the user's own unit.
 *
 * Not politeness — correctness. The logger falls back to imperial until the
 * Dexie snapshot carrying the profile arrives, and `unit` is part of the key
 * the row re-seeds its draft on, so anything typed before the real unit lands
 * is discarded when it does.
 */
async function waitForUnits(row: Locator): Promise<void> {
  await expect(row.getByRole("textbox", { name: "Load (kg)" })).toBeVisible({
    timeout: 20_000,
  });
}

/**
 * Today's workout, opened on the logger. `again` is the second go at a day
 * already finished, which Today offers as "Start another" instead of Start.
 */
async function startWorkout(page: Page, again = false): Promise<Locator> {
  if (again) {
    await expect(page.getByTestId("today-workout-done")).toBeVisible({
      timeout: 20_000,
    });
    await page.getByTestId("start-another").click();
  } else {
    await expect(page.getByTestId("today-workout")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("start-workout").click();
  }
  await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });

  const row = page.getByTestId(/^set-row-/).first();
  await expect(row).toBeVisible({ timeout: 20_000 });
  await waitForUnits(row);
  return row;
}

test.describe("prefilling a set from the previous session", () => {
  test("a manual exercise's second session opens on what was lifted in the first", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      // --- a user with an active cycle whose exercise is on manual --------
      await register(page, "Prefiller");
      await onboard(page);
      await buildAndActivateCycle(page);

      // --- first session: nothing to prefill from ------------------------
      const firstRow = await startWorkout(page);

      // No history and no prescription, so the card claims neither. Asserted
      // BEFORE anything is logged, because it is what makes the second
      // session's numbers evidence: an empty load box now cannot be the same
      // box that reads 42.5 later for some ambient reason.
      await expect(firstRow.getByTestId(/^set-last-/)).toHaveText("—");
      await expect(page.getByTestId(/^prescription-/)).toHaveCount(0);
      await expect(field(firstRow, "load")).toHaveValue("");
      // The plan's floor is what an unprescribed, unperformed rep box falls
      // back to — and it is deliberately NOT the 6 logged below.
      await expect(field(firstRow, "reps")).toHaveValue("5");

      await field(firstRow, "load").fill(LOAD);
      await field(firstRow, "reps").fill(REPS);
      await firstRow.getByTestId(/^complete-set-/).click();

      // The header's sync label exists only while a set is in the queue, so
      // its absence is the assertion for delivered — and previous
      // performance is read from the server, which has to have the set.
      await expect(page.getByTestId("workout-sync-label")).toHaveCount(0, {
        timeout: 20_000,
      });
      /*
       * Then the row itself, which is NOT the same wait. An operation that has
       * drained is in neither the queue nor — for a moment — the refreshed
       * snapshot, and in that window the resolved session has no completed set
       * at all. `Done` reads `set.completed` off that same resolved session, so
       * it is the gate: the finish sheet below is rendered once from whatever
       * the session says at the instant it opens, and opening it inside the
       * window freezes a summary that says nothing was logged.
       */
      await expect(firstRow.getByTestId(/^complete-set-/)).toHaveText("Done", {
        timeout: 20_000,
      });

      // --- finish it, because only a completed session is history --------
      await page.getByTestId("finish-workout").click();
      await expect(page.getByTestId("finish-set-count")).toContainText("1 set logged");
      await page.getByTestId("finish-energy-2").click();
      await page.getByTestId("finish-session").click();
      await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });

      // --- second session ------------------------------------------------
      /*
       * Waited on as delivery — the snapshot response itself — rather than as a
       * screen state, for the reason journey 15 spells out: previous
       * performance rides in the snapshot, and the cached copy still describes
       * the world before the first session was finished.
       */
      await Promise.all([
        page.waitForResponse(
          (response) =>
            response.url().includes("/api/workouts/snapshot") && response.ok(),
        ),
        page.goto("/today"),
      ]);

      const secondRow = await startWorkout(page, true);

      // The row says what happened last time in its Last column, in the
      // user's own unit.
      await expect(secondRow.getByTestId(/^set-last-/)).toHaveText(`${LOAD}×${REPS}`, {
        timeout: 20_000,
      });

      // And the row opens on it, without a keystroke. Progression is off, so
      // the engine has named nothing — `KIND_CHIP.off` is null and the card
      // renders no chip at all, which is what leaves the field to history.
      await expect(page.getByTestId(/^prescription-/)).toHaveCount(0);
      await expect(field(secondRow, "load")).toHaveValue(LOAD);
      await expect(field(secondRow, "reps")).toHaveValue(REPS);
    } finally {
      await authenticator.dispose();
    }
  });
});
