import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { Pool } from "pg";

import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import { E2E_DATABASE_URL, resetIdentity } from "./support/reset-database";
import { addVirtualAuthenticator } from "./support/virtual-authenticator";

/**
 * PRODUCT_SPEC.md §27 journeys 16 and 32: a finished cycle reviewed, and the
 * next one approved with no model behind the app.
 *
 * `ENABLE_AI` is pinned false for this instance (playwright.config.ts), which
 * is the point rather than a limitation: the review, the allowed actions and
 * the next cycle are deterministic, and this is the deployment shape that has
 * to keep working when nothing can be asked of a model.
 *
 * The cycle is aged by moving its window into the past through the database,
 * not through the editor. The editor's start date is a plan the user is about
 * to train on, and a fortnight of history is not something a form can enter;
 * the sessions move with the window so the review measures the same days it
 * always would have.
 *
 * Serial, and each test registers its own user: registration is invite-only
 * after the first, so the identity reset runs before EACH test and a journey
 * spanning several screens lives in one test.
 */

test.describe.configure({ mode: "serial", timeout: 180_000 });

/** Cycles start on "today" in the profile's zone; pin the browser to it. */
test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.cycleReview),
});

const CYCLE_DAYS = 14;
const ALL_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];
/** One day past the cycle's last, so its window is closed and not merely over. */
const AGE_DAYS = 15;

test.beforeEach(async () => {
  await withPool(resetIdentity);
});

async function withPool<T>(work: (pool: Pool) => Promise<T>): Promise<T> {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    return await work(pool);
  } finally {
    await pool.end();
  }
}

/**
 * Moves a cycle and everything logged against it `AGE_DAYS` back.
 *
 * The whole history moves together. Shifting only the window would leave
 * today's session outside it, and the review reads sessions by the local date
 * they started on — the cycle would come back measured as fourteen empty days,
 * which is a different journey from the one this file is about.
 */
async function ageCycle(cycleId: string): Promise<void> {
  await withPool(async (pool) => {
    await pool.query(
      `update training_cycles
          set starts_on = starts_on - $2::int, ends_on = ends_on - $2::int
        where id = $1`,
      [cycleId, AGE_DAYS],
    );
    await pool.query(
      `update workout_sessions
          set started_at = started_at - make_interval(days => $2::int),
              completed_at = completed_at - make_interval(days => $2::int)
        where cycle_id = $1`,
      [cycleId, AGE_DAYS],
    );
    // Records are counted inside the window too, so they follow their sets.
    await pool.query(
      `update personal_records
          set achieved_at = achieved_at - make_interval(days => $1::int)`,
      [AGE_DAYS],
    );
  });
}

async function cycleStatuses(): Promise<Record<string, string>> {
  return withPool(async (pool) => {
    const { rows } = await pool.query<{ id: string; status: string }>(
      "select id, status from training_cycles",
    );
    return Object.fromEntries(rows.map((row) => [row.id, row.status]));
  });
}

async function register(page: Page, displayName: string): Promise<void> {
  await page.goto("/register");
  await page.getByTestId("display-name-input").fill(displayName);
  await page.getByTestId("register-button").click();
}

async function onboard(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  await page.getByTestId("goal-input").fill("Get stronger");
  await page.getByTestId("experience-select-intermediate").click();
  await page.getByTestId("pick-unit-system-metric").click();
  await page.getByTestId("pick-effort-scale-rir").click();
  for (const weekday of ALL_WEEKDAYS) {
    await page.getByTestId(`pick-day-${String(weekday)}`).click();
  }
  await page.getByTestId("max-minutes-input-value").fill("60");
  await page.getByTestId("equipment-select-all").click();
  await page.getByTestId("save-onboarding").click();
  await expect(page).toHaveURL(/\/plan\//, { timeout: 30_000 });
}

/**
 * A manual cycle with one workout on day 0 and rest for the rest of it,
 * activated so that day 0 is today.
 *
 * Onboarding's own generated proposal is discarded first. That is not
 * tidiness: a leftover draft is what the deterministic planner would find
 * instead of planning a new one, and this journey is about the plan it builds
 * from the review.
 */
async function buildAndActivate(page: Page): Promise<string> {
  await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });
  await page.getByTestId("delete-cycle").click();
  await page.getByTestId("delete-cycle-confirmed").click();
  await expect(page).toHaveURL(/\/plan$/, { timeout: 20_000 });

  await page.goto("/plan/new");
  await expect(page.getByTestId("cycle-form")).toBeVisible();
  await page.getByTestId("cycle-goal-input").fill("Base building");

  await page.getByTestId("day-name-0").fill("Full body");
  await page.getByTestId("add-exercise-0").click();
  await page.getByTestId("exercise-search-input").fill("Bench Variation 00");
  const offered = page.getByTestId(/^pick-exercise-/).first();
  await expect(offered).toBeVisible({ timeout: 10_000 });
  await offered.click();
  await expect(page.getByTestId("exercise-row-0-0")).toBeVisible();

  for (let dayIndex = 1; dayIndex < CYCLE_DAYS; dayIndex += 1) {
    await page.getByTestId(`rest-toggle-${String(dayIndex)}`).click();
  }

  await page.getByTestId("save-cycle").click();
  await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });
  const cycleId = page.url().split("/plan/")[1]!;

  await page.getByTestId("activate-cycle").click();
  await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
  return cycleId;
}

function field(row: Locator, name: "load" | "reps"): Locator {
  return row.getByTestId(new RegExp(`^set-${name}-[0-9a-f-]{36}$`));
}

/** Today's workout, logged at its target and finished, so the engine has evidence. */
async function logAndFinishToday(page: Page): Promise<void> {
  await expect(page.getByTestId("today-workout")).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("start-workout").click();
  await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });

  const rows = page.getByTestId(/^set-row-/);
  await expect(rows.first()).toBeVisible({ timeout: 20_000 });
  const count = await rows.count();

  for (let index = 0; index < count; index += 1) {
    const row = rows.nth(index);
    await expect(row.getByRole("textbox", { name: "Load (kg)" })).toBeVisible({
      timeout: 20_000,
    });
    await field(row, "load").fill("60");
    await field(row, "reps").fill("8");
    await row.getByTestId(/^complete-set-/).click();
    await expect(row.getByTestId(/^set-sync-/)).toHaveCount(0, { timeout: 20_000 });
  }

  await page.getByTestId("finish-workout").click();
  await page.getByTestId("finish-session").click();
  await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
}

test.describe("reviewing a cycle and planning the next one", () => {
  test("a finished cycle is measured, and its deterministic next cycle takes over", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Reviewer");
      await onboard(page);
      const cycleId = await buildAndActivate(page);
      await logAndFinishToday(page);

      // --- the fortnight passes -------------------------------------------
      await ageCycle(cycleId);

      // --- Today says so, and says what to do about it ---------------------
      await page.goto("/today");
      const ended = page.getByTestId("cycle-ended");
      await expect(ended).toBeVisible({ timeout: 20_000 });
      await expect(ended).toContainText("Your cycle finished");
      await expect(page.getByTestId("cycle-ended-link")).toHaveAttribute(
        "href",
        `/review/${cycleId}`,
      );

      // --- the plan list offers the same way in ----------------------------
      await page.goto("/plan");
      await expect(page.getByTestId(`cycle-review-${cycleId}`)).toBeVisible();

      // --- nothing is measured until the user asks --------------------------
      await page.goto(`/review/${cycleId}`);
      await expect(page.getByTestId("review-not-computed")).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByTestId("review-tiles")).toHaveCount(0);

      await page.getByTestId("compute-review").click();

      // --- one workout done of one scheduled -------------------------------
      await expect(page.getByTestId("review-tiles")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("review-tile-adherence")).toHaveText("100%");
      await expect(page.getByTestId("review-tile-workouts")).toHaveText("1 of 1");
      await expect(page.getByTestId("review-tile-set-completion")).toBeVisible();
      await expect(page.getByTestId("review-tile-records")).toBeVisible();

      // --- the exercise that was trained has a card, with a verdict --------
      const card = page.getByTestId(/^review-exercise-/).first();
      await expect(card).toBeVisible();
      await expect(card).toContainText("Bench Variation 00");

      // --- and the engine's moves, the ready ones and the refused ones ------
      await expect(page.getByTestId("review-actions-exercise")).toBeVisible();
      await expect(page.getByTestId(/^review-action-/).first()).toBeVisible();
      // The inspiration pipeline does not exist yet, so its action is offered
      // blocked with the reason rather than quietly dropped (§16).
      const inspiration = page.getByTestId(
        /^review-action-introduce_inspiration_exercise/,
      );
      await expect(inspiration.first()).toBeVisible();
      await expect(inspiration.first()).toContainText("Blocked");

      // --- the next fortnight, drafted from those moves ---------------------
      await page.getByTestId("use-deterministic-plan").click();
      await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 30_000 });
      const nextCycleId = page.url().split("/plan/")[1]!;
      expect(nextCycleId).not.toBe(cycleId);

      // A proposal, not a schedule: it says where it came from and is not live.
      await expect(page.getByTestId("draft-source")).toContainText("Starter template");
      // No model behind this deployment, so there is nothing else to ask.
      await expect(page.getByTestId("regenerate-cycle")).toHaveCount(0);

      await page.getByTestId("activate-cycle").click();
      await expect(page).toHaveURL(/\/today/, { timeout: 30_000 });

      // --- one cycle finished, one live, in the same transaction ------------
      expect(await cycleStatuses()).toMatchObject({
        [cycleId]: "completed",
        [nextCycleId]: "active",
      });

      await page.goto("/plan");
      await expect(page.getByTestId(`cycle-status-${cycleId}`)).toHaveText("Completed");
      await expect(page.getByTestId(`cycle-status-${nextCycleId}`)).toHaveText(
        "Active",
      );

      // --- and Today is about the new one -----------------------------------
      await page.goto("/today");
      await expect(page.getByTestId("cycle-progress")).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId("cycle-ended")).toHaveCount(0);
    } finally {
      await authenticator.dispose();
    }
  });

  test("a cycle still running says when its review opens and offers nothing to compute", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Midway");
      await onboard(page);
      const cycleId = await buildAndActivate(page);

      // Nothing on Today or the plan list points at a review yet.
      await expect(page.getByTestId("cycle-ended")).toHaveCount(0);
      await page.goto("/plan");
      await expect(page.getByTestId(`cycle-review-${cycleId}`)).toHaveCount(0);

      // The route is still reachable by hand, and answers honestly.
      await page.goto(`/review/${cycleId}`);
      const open = page.getByTestId("review-window-open");
      await expect(open).toBeVisible({ timeout: 20_000 });
      await expect(open).toContainText("window closes");
      await expect(page.getByTestId("compute-review")).toHaveCount(0);
      await expect(page.getByTestId("use-deterministic-plan")).toHaveCount(0);
    } finally {
      await authenticator.dispose();
    }
  });
});
