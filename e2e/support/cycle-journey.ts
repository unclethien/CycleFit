import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { Pool } from "pg";

import {
  fillAboutYou,
  fillEquipment,
  fillYourWeek,
  submitOnboarding,
} from "./onboarding";
import type { NoveltyChoice } from "./onboarding";
import { E2E_DATABASE_URL } from "./reset-database";

/**
 * The steps every review journey needs before there is anything to review:
 * a registered user, a profile, a cycle of plan with one workout logged
 * against it, and a way to move that cycle into the past.
 *
 * Shared between the deterministic review journey and the model-planned one
 * because they are the same setup — a second copy would drift on the fixture
 * exercise or the ageing rule, and then the two journeys would be measuring
 * two different cycles while claiming to compare deployments.
 *
 * Each helper drives the browser the way a person would; the only thing done
 * behind the app's back is ageing the cycle, which is weeks of calendar no
 * form can enter.
 */

export const ALL_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];

export async function withPool<T>(work: (pool: Pool) => Promise<T>): Promise<T> {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    return await work(pool);
  } finally {
    await pool.end();
  }
}

/**
 * How long a first cycle starting on `startsOn` runs: through the first
 * Sunday at least 13 days out, so the next one starts on a Monday.
 *
 * Written out as a table on purpose, so the browser journeys check the app's
 * rule against the product decision rather than against the app's own code.
 */
export function expectedFirstCycleDays(startsOn: string): number {
  // Sunday first, as getUTCDay counts.
  const DAYS_BY_START_WEEKDAY = [15, 14, 13, 19, 18, 17, 16];
  return DAYS_BY_START_WEEKDAY[new Date(`${startsOn}T00:00:00Z`).getUTCDay()]!;
}

/**
 * How many days the plan in the editor has.
 *
 * A first cycle ends on the first Sunday at least 13 days out, so its length
 * depends on the weekday the suite runs on (13 to 19 days). Journeys count the day cards the
 * editor rendered rather than assuming a fortnight.
 */
export async function editorDayCount(page: Page): Promise<number> {
  const cards = page.getByTestId(/^day-card-\d+$/);
  await expect(cards.first()).toBeVisible({ timeout: 20_000 });
  return cards.count();
}

/**
 * Moves a cycle and everything logged against it back by its own length plus
 * one day, so its window is closed and not merely over.
 *
 * The whole history moves together. Shifting only the window would leave
 * today's session outside it, and the review reads sessions by the local date
 * they started on — the cycle would come back measured as empty days,
 * which is a different journey from the ones these helpers serve.
 */
export async function ageCycle(cycleId: string): Promise<void> {
  await withPool(async (pool) => {
    const { rows } = await pool.query<{ shift: number }>(
      "select (ends_on - starts_on) + 2 as shift from training_cycles where id = $1",
      [cycleId],
    );
    const shift = rows[0]?.shift;
    if (shift === undefined) throw new Error(`No cycle ${cycleId} to age`);

    await pool.query(
      `update training_cycles
          set starts_on = starts_on - $2::int, ends_on = ends_on - $2::int
        where id = $1`,
      [cycleId, shift],
    );
    await pool.query(
      `update workout_sessions
          set started_at = started_at - make_interval(days => $2::int),
              completed_at = completed_at - make_interval(days => $2::int)
        where cycle_id = $1`,
      [cycleId, shift],
    );
    // Records are counted inside the window too, so they follow their sets.
    await pool.query(
      `update personal_records
          set achieved_at = achieved_at - make_interval(days => $1::int)`,
      [shift],
    );
  });
}

/**
 * Gives the signed-in user a finished cycle ten weeks back, so the next plan
 * they build is a regular fourteen-day cycle whatever weekday it starts on.
 *
 * For journeys about a control whose rules read plan weeks, such as "rest
 * today". A first cycle ends on a Sunday, so a Saturday or Sunday start has a
 * lead-in week of one or two days with no later day to take a rest day from,
 * and those journeys would pass or fail by the weekday the suite runs on.
 */
export async function seedEarlierCycle(): Promise<void> {
  await withPool(async (pool) => {
    const { rowCount } = await pool.query(
      `insert into training_cycles (id, user_id, status, starts_on, ends_on, goal, source)
       select gen_random_uuid(), id, 'completed', current_date - 70, current_date - 57,
              'Earlier cycle', 'manual'
         from users`,
    );
    if (rowCount !== 1) throw new Error("seedEarlierCycle expects exactly one user");
  });
}

export async function cycleStatuses(): Promise<Record<string, string>> {
  return withPool(async (pool) => {
    const { rows } = await pool.query<{ id: string; status: string }>(
      "select id, status from training_cycles",
    );
    return Object.fromEntries(rows.map((row) => [row.id, row.status]));
  });
}

// Re-exported for the journeys that take their whole setup from this file:
// creating an account is `support/auth.ts`'s business, and a second copy here
// would drift from the form it drives.
export { register } from "./auth";

export async function onboard(
  page: Page,
  options: { novelty?: NoveltyChoice } = {},
): Promise<void> {
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  await fillAboutYou(page);
  await fillYourWeek(page, { weekdays: ALL_WEEKDAYS });
  await fillEquipment(page);
  await submitOnboarding(page, options);
  await expect(page).toHaveURL(/\/plan\//, { timeout: 30_000 });
}

/** What the one exercise on the plan is prescribed, when a journey cares. */
export type ExerciseTargets = {
  /** Left off the plan entirely by default, as the picker leaves it. */
  progression?: "linear" | "double_progression" | "training_max";
  reps?: number;
  targetLoadKg?: number;
  /**
   * The reference a training-max rule takes its percentages of, in kilograms.
   * Only the rules that read one show the field, so it goes with `progression`.
   */
  trainingMaxKg?: number;
  /**
   * Which library entry the day is built on, by name.
   *
   * The default is the seeded catalog's first push variation, which the review
   * reads as one of the plan's compounds. A journey about rotation has to name
   * an accessory instead, since a compound is never offered for one.
   */
  exerciseName?: string;
};

/**
 * A manual cycle with one workout on day 0 and rest for the rest of it,
 * however many days the first cycle runs for the weekday it starts on,
 * activated so that day 0 is today.
 *
 * Onboarding's own generated proposal is discarded first. That is not
 * tidiness: a leftover draft is what a planner would find instead of planning
 * a new one, and these journeys are about the plan built from the review.
 *
 * `targets` opens the exercise's settings and states its rule, its reps and
 * its weight. A journey that needs the review to *move* something has to: the
 * picker leaves a new exercise on manual progression with no weight, and the
 * engine is never consulted about a manual row, so the fortnight it plans next
 * is the same fortnight again.
 *
 * `regularCycle` puts a finished cycle behind the user first (`seedEarlierCycle`),
 * so this one is fourteen days from today. A journey about the next cycle needs
 * that: the next cycle reads the fourteen days ending on this one's last date,
 * and on a first cycle of any other length day 0 — the only workout here —
 * falls outside them.
 */
export async function buildAndActivate(
  page: Page,
  targets: ExerciseTargets = {},
  options: { regularCycle?: boolean } = {},
): Promise<string> {
  await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });
  await page.getByTestId("delete-cycle").click();
  await page.getByTestId("delete-cycle-confirmed").click();
  await expect(page).toHaveURL(/\/plan$/, { timeout: 20_000 });

  if (options.regularCycle === true) await seedEarlierCycle();

  await page.goto("/plan/new");
  await expect(page.getByTestId("cycle-form")).toBeVisible();
  await page.getByTestId("cycle-goal-input").fill("Base building");

  await page.getByTestId("day-name-0").fill("Full body");
  await page.getByTestId("add-exercise-0").click();
  await page
    .getByTestId("exercise-search-input")
    .fill(targets.exerciseName ?? "Bench Variation 00");
  const offered = page.getByTestId(/^pick-exercise-/).first();
  await expect(offered).toBeVisible({ timeout: 10_000 });
  await offered.click();
  await expect(page.getByTestId("exercise-row-0-0")).toBeVisible();

  const prescribed =
    targets.reps !== undefined ||
    targets.targetLoadKg !== undefined ||
    targets.progression !== undefined ||
    targets.trainingMaxKg !== undefined;

  if (prescribed) {
    await page.getByTestId("exercise-row-0-0").click();
    await expect(page.getByTestId("exercise-settings")).toBeVisible();
    if (targets.reps !== undefined) {
      // A single rep figure rather than a range: "every set hit its reps" is
      // then the same question whichever rule reads it.
      await page.getByTestId("rep-min-0-0-value").fill(String(targets.reps));
      await page.getByTestId("rep-max-0-0-value").fill(String(targets.reps));
    }
    if (targets.targetLoadKg !== undefined) {
      await page.getByTestId("load-0-0-value").fill(String(targets.targetLoadKg));
    }
    if (targets.progression !== undefined) {
      await page.getByTestId("progression-0-0").click();
      await page.getByTestId(`pick-progression-0-0-${targets.progression}`).click();
    }
    if (targets.trainingMaxKg !== undefined) {
      await page
        .getByTestId("training-max-0-0-value")
        .fill(String(targets.trainingMaxKg));
    }
    await page.getByTestId("exercise-settings-done-0-0").click();
  }

  const dayCount = await editorDayCount(page);
  for (let dayIndex = 1; dayIndex < dayCount; dayIndex += 1) {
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
export async function logAndFinishToday(page: Page): Promise<void> {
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
    await expect(page.getByTestId("workout-sync-label")).toHaveCount(0, {
      timeout: 20_000,
    });
  }

  await page.getByTestId("finish-workout").click();
  await page.getByTestId("finish-session").click();
  await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
}
