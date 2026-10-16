import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { Pool } from "pg";

import { register } from "./support/auth";
import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import { editorDayCount, expectedFirstCycleDays } from "./support/cycle-journey";
import {
  fillAboutYou,
  fillEquipment,
  fillStartsOn,
  fillYourWeek,
  submitOnboarding,
} from "./support/onboarding";
import { E2E_DATABASE_URL, resetIdentity } from "./support/reset-database";
import { addVirtualAuthenticator } from "./support/virtual-authenticator";

/**
 * A first cycle runs to the first Sunday at least 13 days out, so the second
 * one starts on a Monday: a Monday start is fourteen days, a Wednesday nineteen
 * and a Friday seventeen.
 *
 * Each journey picks a future start on purpose. Onboarding starts today by
 * default, so the rest of the suite sees whatever length the day it runs on
 * gives; here the weekday is chosen, and the same three lengths are proved on
 * any day the suite runs. The plan screen is what is checked, not Today, which
 * has nothing to show before a cycle's start.
 *
 * No model behind this deployment, so the plan is the starter template, laid
 * out by weekday the same way a model's week is.
 */

test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.firstCycleLength),
});

const WEEKDAY_COUNT = 7;
/** Monday, Wednesday and Friday, as getDay counts. */
const TRAINING_DAYS = [1, 3, 5];

test.beforeEach(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
  } finally {
    await pool.end();
  }
});

function addDays(date: string, days: number): string {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** The next `weekday` after the browser's own today, never today itself. */
async function nextWeekday(page: Page, weekday: number): Promise<string> {
  const today = await page.evaluate(() => {
    const now = new Date();
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${String(now.getFullYear())}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  });
  const ahead = (weekday - weekdayOf(today) + WEEKDAY_COUNT) % WEEKDAY_COUNT;
  return addDays(today, ahead === 0 ? WEEKDAY_COUNT : ahead);
}

for (const { weekday, name, days } of [
  { weekday: 1, name: "Monday", days: 14 },
  { weekday: 3, name: "Wednesday", days: 19 },
  { weekday: 5, name: "Friday", days: 17 },
]) {
  test(`a first cycle starting on a ${name} runs ${String(days)} days, to a Sunday`, async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Starter");
      await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
      await fillAboutYou(page);
      await fillYourWeek(page, { weekdays: TRAINING_DAYS, minutes: "90" });
      await fillEquipment(page);

      // --- the start step says how long the first cycle runs, and why ------
      const startsOn = await nextWeekday(page, weekday);
      expect(expectedFirstCycleDays(startsOn)).toBe(days);
      await fillStartsOn(page, startsOn);
      const note = page.getByTestId("onboarding-cycle-length");
      await expect(note).toContainText(
        `Your first cycle runs ${String(days)} days, through Sun`,
      );
      if (weekday === 1) {
        await expect(note).not.toContainText("next one starts on a Monday");
      } else {
        await expect(note).toContainText("so the next one starts on a Monday.");
      }

      await submitOnboarding(page);
      await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 30_000 });

      // --- the plan it made has that many days, from that date -------------
      await expect(page.getByTestId("starts-on-input")).toHaveValue(startsOn);
      expect(await editorDayCount(page)).toBe(days);
      expect(weekdayOf(addDays(startsOn, days - 1))).toBe(0);

      // --- with sessions only on the weekdays that were offered ------------
      for (let dayOffset = 0; dayOffset < days; dayOffset += 1) {
        const card = page.getByTestId(`day-card-${String(dayOffset)}`);
        if (TRAINING_DAYS.includes(weekdayOf(addDays(startsOn, dayOffset)))) {
          await expect(card).not.toContainText("Rest day");
          await expect(
            card.getByTestId(`exercise-row-${String(dayOffset)}-0`),
          ).toBeVisible();
        } else {
          await expect(card).toContainText("Rest day");
        }
      }
    } finally {
      await authenticator.dispose();
    }
  });
}
