import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { Pool } from "pg";

import { usernameFor } from "./support/auth";
import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import { onboard, register, withPool } from "./support/cycle-journey";
import { E2E_DATABASE_URL, resetIdentity } from "./support/reset-database";

/**
 * The Today check-in as an editor over the day, not a blank form.
 *
 * One test, because the claim is about one day's row surviving a sequence of
 * writers — the check-in sheet, a Stats weigh-in, then the sheet again with no
 * network — and Playwright hands each test a fresh context, so splitting it
 * would mean a new person and a new day for every fragment.
 *
 * What the server holds is read straight out of Postgres after each drain.
 * The screen agreeing with itself proves nothing about a field a partial save
 * might have erased; the row is the only witness that cannot be fooled by the
 * device's own queue.
 *
 * Not driven here: the logger's weigh-in. It asks only when today has no
 * measurement yet, so it cannot follow the Stats one on the same day, and it
 * queues the same date-and-weight payload through the same sheet; the
 * integration suite (`checkin-editor-drain.test.ts`) delivers that payload
 * after a full check-in and proves the recovery answers survive it.
 *
 * Offline here is `context.setOffline(true)` on a page that was loaded online,
 * which is what reopening the sheet in a basement looks like. A cold start
 * offline does not show the check-in at all — Today waits for the profile read
 * before offering it — so there is no offline reload step to take.
 */

const DISPLAY_NAME = "Checkin Editor";

test.describe.configure({ mode: "serial", timeout: 180_000 });
test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.checkinEditor),
});

test.beforeAll(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
  } finally {
    await pool.end();
  }
});

type StoredDay = {
  energy: number | null;
  soreness: number | null;
  sleepQuality: number | null;
  notes: string | null;
  weightKg: number | null;
};

/** The one check-in row this person has, and the weigh-in for its day. */
async function storedDay(): Promise<StoredDay | null> {
  return withPool(async (pool) => {
    const { rows } = await pool.query<{
      energy: number | null;
      soreness: number | null;
      sleep_quality: number | null;
      notes: string | null;
      weight_kg: string | null;
    }>(
      `select c.energy, c.soreness, c.sleep_quality, c.notes, b.weight_kg
         from users u
         join daily_checkins c on c.user_id = u.id
         left join bodyweight_entries b
           on b.user_id = u.id and b.measured_on = c.date
        where u.username = $1`,
      [usernameFor(DISPLAY_NAME)],
    );
    const [row] = rows;
    if (!row) return null;
    return {
      energy: row.energy,
      soreness: row.soreness,
      sleepQuality: row.sleep_quality,
      notes: row.notes,
      weightKg: row.weight_kg === null ? null : Number(row.weight_kg),
    };
  });
}

async function openFromRow(page: Page): Promise<void> {
  await page.getByTestId("checkin").click();
  await expect(page.getByTestId("checkin-form")).toBeVisible();
}

async function save(page: Page): Promise<void> {
  await page.getByTestId("save-checkin").click();
  await expect(page.getByTestId("checkin-form")).toHaveCount(0);
}

function pressed(page: Page, testId: string) {
  return expect(page.getByTestId(testId)).toHaveAttribute("aria-pressed", "true");
}

test.describe("the check-in editor", () => {
  test("keeps every answer through a weigh-in and through partial edits offline", async ({
    page,
    context,
  }) => {
    await register(page, DISPLAY_NAME);
    await onboard(page);
    await page.goto("/today");

    // --- a native answer, online ----------------------------------------
    await page.getByTestId("checkin-prompt-open").click({ timeout: 20_000 });
    await expect(page.getByTestId("checkin-form")).toBeVisible();
    await page.getByTestId("checkin-energy-4").click();
    await page.getByTestId("checkin-soreness-2").click();
    await page.getByTestId("checkin-sleepQuality-5").click();
    await page.getByTestId("checkin-notes").fill("Slept well");
    await save(page);
    await expect(page.getByTestId("checkin-sync-status")).toHaveText("Saved", {
      timeout: 20_000,
    });

    // --- a weigh-in from Stats ------------------------------------------
    await page.goto("/stats");
    await page.getByTestId("pick-stats-tab-body").click();
    await page.getByTestId("bodyweight-log").click({ timeout: 20_000 });
    await expect(page.getByTestId("bodyweight-sheet")).toBeVisible();
    const before = Number(
      (await page.getByTestId("bodyweight-value").innerText()).replace(/[^0-9.]/g, ""),
    );
    await page.getByTestId("bodyweight-plus").click();
    await page.getByTestId("bodyweight-plus").click();
    await page.getByTestId("bodyweight-save").click();
    const weighed = Math.round((before + 0.2) * 10) / 10;

    // The weigh-in wrote a date and a weight and nothing else.
    await expect.poll(storedDay, { timeout: 20_000 }).toEqual({
      energy: 4,
      soreness: 2,
      sleepQuality: 5,
      notes: "Slept well",
      weightKg: weighed,
    });

    // --- reopened online: the editor shows the day, not a blank form ------
    await page.goto("/today");
    await page.getByTestId("checkin").click({ timeout: 20_000 });
    await expect(page.getByTestId("checkin-form")).toBeVisible();
    await pressed(page, "checkin-energy-4");
    await pressed(page, "checkin-soreness-2");
    await pressed(page, "checkin-sleepQuality-5");
    await expect(page.getByTestId("checkin-notes")).toHaveValue("Slept well");
    await expect(page.getByTestId("checkin-bodyweight")).toHaveValue(String(weighed));
    await expect(page.getByTestId("checkin-partial")).toHaveCount(0);
    // Nothing changed, so nothing to save.
    await expect(page.getByTestId("save-checkin")).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("checkin-form")).toHaveCount(0);

    // --- offline: three partial saves over answers it cannot load --------
    await context.setOffline(true);

    await openFromRow(page);
    await expect(page.getByTestId("checkin-partial")).toBeVisible();
    await expect(page.getByTestId("checkin-soreness-state")).toHaveText("Unchanged");
    await expect(page.getByTestId("checkin-notes")).toHaveAttribute(
      "placeholder",
      "Unchanged",
    );
    await page.getByTestId("checkin-energy-1").click();
    await save(page);
    await expect(page.getByTestId("checkin-sync-status")).toHaveText(
      /^(Offline|Pending sync)$/,
      { timeout: 20_000 },
    );

    // The queued answer is known now, and says it is not on the server yet.
    await openFromRow(page);
    await pressed(page, "checkin-energy-1");
    await expect(page.getByTestId("checkin-energy-state")).toHaveText(
      /^(Offline|Pending sync)$/,
    );
    await expect(page.getByTestId("checkin-sleepQuality-state")).toHaveText(
      "Unchanged",
    );
    await page.getByTestId("checkin-bodyweight").fill("81");
    await save(page);

    await openFromRow(page);
    await page.getByTestId("checkin-sleepQuality-3").click();
    await save(page);

    // --- back online: the queue drains, and nothing unknown was lost -----
    await context.setOffline(false);
    await expect(page.getByTestId("checkin-sync-status")).toHaveText("Saved", {
      timeout: 30_000,
    });
    await expect.poll(storedDay, { timeout: 20_000 }).toEqual({
      energy: 1,
      soreness: 2,
      sleepQuality: 3,
      notes: "Slept well",
      weightKg: 81,
    });

    // --- a deliberate clear touches the note alone -----------------------
    await openFromRow(page);
    await expect(page.getByTestId("checkin-notes")).toHaveValue("Slept well", {
      timeout: 20_000,
    });
    await page.getByTestId("checkin-notes").fill("");
    await save(page);
    await expect.poll(storedDay, { timeout: 20_000 }).toEqual({
      energy: 1,
      soreness: 2,
      sleepQuality: 3,
      notes: null,
      weightKg: 81,
    });
  });
});
