import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { Pool } from "pg";

import { register } from "./support/auth";
import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import { editorDayCount } from "./support/cycle-journey";
import {
  fillAboutYou,
  fillEquipment,
  fillYourWeek,
  submitOnboarding,
} from "./support/onboarding";
import { openPlanChange, openPlanChangeMenu } from "./support/plan-change";
import { E2E_DATABASE_URL, resetIdentity } from "./support/reset-database";
import { addVirtualAuthenticator } from "./support/virtual-authenticator";

/**
 * Bringing a skipped workout to today, in a browser: PRODUCT_SPEC.md "Plan
 * controls", against the real standalone server with no model behind it.
 *
 * A plan is activated so that day 0 is today and then moved one day into the
 * past in the database, which is the one thing no form can do: it leaves the
 * first workout as yesterday's, untrained, and today as the day after it. Each
 * journey registers its own user (registration is invite-only after the first),
 * so the identity reset runs before every test.
 */

test.describe.configure({ timeout: 180_000 });

/** Cycles start on "today" in the profile's zone; pin the browser to it. */
test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.catchUp),
});

const ALL_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];
const WORKOUTS = ["Push", "Pull", "Legs"];

test.beforeEach(async () => {
  await withPool((pool) => resetIdentity(pool));
});

async function withPool<T>(work: (pool: Pool) => Promise<T>): Promise<T> {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    return await work(pool);
  } finally {
    await pool.end();
  }
}

async function onboard(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  await fillAboutYou(page);
  await fillYourWeek(page, { weekdays: ALL_WEEKDAYS });
  await fillEquipment(page);
  await submitOnboarding(page);
  await expect(page).toHaveURL(/\/plan\//, { timeout: 30_000 });
}

/** A day's first exercise, through the picker. */
async function addExercise(page: Page, dayIndex: number): Promise<void> {
  await page.getByTestId(`add-exercise-${String(dayIndex)}`).click();
  await page.getByTestId("exercise-search-input").fill("Variation");
  const offered = page.getByTestId(/^pick-exercise-/).first();
  await expect(offered).toBeVisible({ timeout: 10_000 });
  await offered.click();
  await expect(page.getByTestId(`exercise-row-${String(dayIndex)}-0`)).toBeVisible();
}

/**
 * A plan of three workouts followed by rest, activated so that day 0 is today,
 * and then moved a day back so day 0 is yesterday and today is day 1.
 */
async function planWithASkippedDay(page: Page): Promise<string> {
  await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });
  // Onboarding's own generated draft is discarded: these journeys build their own.
  await page.getByTestId("delete-cycle").click();
  await page.getByTestId("delete-cycle-confirmed").click();
  await expect(page).toHaveURL(/\/plan$/, { timeout: 20_000 });

  await page.goto("/plan/new");
  await expect(page.getByTestId("cycle-form")).toBeVisible();
  await page.getByTestId("cycle-goal-input").fill("Base building");
  for (const [dayIndex, name] of WORKOUTS.entries()) {
    await page.getByTestId(`day-name-${String(dayIndex)}`).fill(name);
    await addExercise(page, dayIndex);
  }
  // A blank plan's days are all workout days, so the rest days are asked for.
  const dayCount = await editorDayCount(page);
  for (let dayIndex = WORKOUTS.length; dayIndex < dayCount; dayIndex += 1) {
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

  await withPool((pool) =>
    pool.query(
      "update training_cycles set starts_on = starts_on - 1, ends_on = ends_on - 1 where id = $1",
      [cycleId],
    ),
  );
  await page.goto("/today");
  return cycleId;
}

type DayRow = { id: string; name: string | null; isRest: boolean };

/** The plan's first days in date order, from the database. */
async function firstDays(cycleId: string): Promise<DayRow[]> {
  return withPool(
    async (pool) =>
      (
        await pool.query<DayRow>(
          'select id, name, is_rest as "isRest" from workout_days where cycle_id = $1 and day_offset < 4 order by day_offset',
          [cycleId],
        )
      ).rows,
  );
}

async function planState(cycleId: string): Promise<{
  revision: number;
  requests: { status: string; kind: string }[];
}> {
  return withPool(async (pool) => {
    const cycle = await pool.query<{ revision: number }>(
      "select revision from training_cycles where id = $1",
      [cycleId],
    );
    const requests = await pool.query<{ status: string; kind: string }>(
      "select status, kind from plan_change_requests where cycle_id = $1",
      [cycleId],
    );
    return { revision: cycle.rows[0]!.revision, requests: requests.rows };
  });
}

/** What the slide must leave: the rest day on the skipped date, the days after it one later. */
function expectSlid(before: DayRow[], after: DayRow[]): void {
  expect(before.map((day) => day.name ?? "Rest")).toEqual([...WORKOUTS, "Rest"]);
  expect(after.map((day) => day.id)).toEqual([
    before[3]!.id,
    before[0]!.id,
    before[1]!.id,
    before[2]!.id,
  ]);
}

test.describe("catching up a skipped day in a browser", () => {
  test("the Today card previews the slide and applies it, so the skipped workout is today's", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "Catcher");
      await onboard(page);
      const cycleId = await planWithASkippedDay(page);
      const before = await firstDays(cycleId);
      const activated = (await planState(cycleId)).revision;

      // --- yesterday's workout is offered above today's own, which stays startable
      const card = page.getByTestId("today-catch-up");
      await expect(card).toBeVisible({ timeout: 20_000 });
      await expect(card).toContainText("Missed");
      await expect(card).toContainText("Push");
      await expect(page.getByTestId("today-workout")).toContainText("Pull");
      await expect(page.getByTestId("start-workout")).toBeEnabled();

      // --- the preview lists every day that moves; nothing has moved yet -----
      await page.getByTestId("catch-up-open").click();
      await expect(page.getByTestId("catch-up-review")).toBeVisible({
        timeout: 20_000,
      });
      const moves = page.getByTestId("catch-up-moves");
      await expect(moves).toContainText("Push");
      await expect(moves).toContainText("Pull");
      await expect(moves).toContainText("Legs");
      await expect(moves).toContainText("Rest");
      await expect(page.getByTestId("catch-up-dropped")).toHaveCount(0);
      expect((await firstDays(cycleId)).map((day) => day.id)).toEqual(
        before.map((day) => day.id),
      );
      expect((await planState(cycleId)).revision).toBe(activated);

      // --- approving moves the days, and keeps every day's identity ----------
      await page.getByTestId("catch-up-confirm").click();
      await expect(page.getByTestId("today-catch-up")).toHaveCount(0, {
        timeout: 30_000,
      });
      await expect(page.getByTestId("today-workout")).toContainText("Push", {
        timeout: 20_000,
      });
      await expect(page.getByTestId("today-workout")).not.toContainText("Pull");

      expectSlid(before, await firstDays(cycleId));
      const applied = await planState(cycleId);
      expect(applied.revision).toBe(activated + 1);
      expect(applied.requests).toEqual([{ status: "applied", kind: "reschedule" }]);

      // --- the plan no longer has a skipped workout to offer -----------------
      await page.goto(`/plan/${cycleId}`);
      await openPlanChangeMenu(page);
      await expect(page.getByTestId("plan-change-swap")).toBeVisible();
      await expect(page.getByTestId("plan-change-catch-up")).toHaveCount(0);
    } finally {
      await authenticator.dispose();
    }
  });

  test("the Plan menu offers the same catch-up and makes the same move", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "Planner");
      await onboard(page);
      const cycleId = await planWithASkippedDay(page);
      const before = await firstDays(cycleId);
      await expect(page.getByTestId("today-catch-up")).toBeVisible({ timeout: 20_000 });

      await page.goto(`/plan/${cycleId}`);
      await openPlanChange(page, "plan-change-catch-up");

      await expect(page.getByTestId("catch-up-review")).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByTestId("catch-up-moves")).toContainText("Push");
      await page.getByTestId("catch-up-confirm").click();
      // The plan no longer has a skipped workout to offer, so the page closes the
      // sheet once it refreshes; the toast is what stays to say it happened, and
      // no spent picker is left behind.
      await expect(page.getByText("Missed day caught up")).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByTestId("catch-up")).toHaveCount(0, { timeout: 30_000 });
      await expect(page.getByTestId("catch-up-preview")).toHaveCount(0);

      expectSlid(before, await firstDays(cycleId));
      await page.goto("/today");
      await expect(page.getByTestId("today-workout")).toContainText("Push", {
        timeout: 20_000,
      });
      await expect(page.getByTestId("today-catch-up")).toHaveCount(0);
    } finally {
      await authenticator.dispose();
    }
  });

  test("a workout under way holds the catch-up back, on Today and in the Plan menu", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "Busy");
      await onboard(page);
      const cycleId = await planWithASkippedDay(page);
      await expect(page.getByTestId("today-catch-up")).toBeVisible({ timeout: 20_000 });

      await page.getByTestId("start-workout").click();
      await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });

      await page.goto("/today");
      await expect(page.getByTestId("today-workout-active")).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByTestId("today-catch-up")).toHaveCount(0);

      await page.goto(`/plan/${cycleId}`);
      await openPlanChangeMenu(page);
      await expect(page.getByTestId("plan-change-swap")).toBeVisible();
      await expect(page.getByTestId("plan-change-catch-up")).toHaveCount(0);
    } finally {
      await authenticator.dispose();
    }
  });
});
