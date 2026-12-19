import { expect, test } from "@playwright/test";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { Pool } from "pg";
import { uuidv7 } from "uuidv7";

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
 * What a set row asks before something is stored or dropped, on a phone:
 *
 * 1. A barbell lift ticked with reps and no weight asks first. "Add weight"
 *    opens the weight cell; "Log reps only" stores the set and is not asked
 *    again for that exercise. A bodyweight exercise never asks.
 * 2. Emptying a done set's weight and applying it clears the stored weight,
 *    which is still gone after a reload.
 * 3. A correction typed into a done set and not applied is asked about at
 *    Finish: once applied, once discarded.
 * 4. A cell the row cannot store is refused at the cell, marked with a ring
 *    that holds at 320 px and in forced colours, until the cell is right.
 * 5. A hold takes an added weight before its timer starts, and "Stop and
 *    complete set" saves the seconds with that weight, as History shows after
 *    Finish.
 *
 * Built on a workout the user assembles ("Log a workout"), so no plan target
 * or earlier session fills a cell the journey expects to read empty.
 */

test.describe.configure({ mode: "serial" });
// Its own documentation-range address, so its passkey ceremonies do not share
// the rate limiter's bucket with another spec (see `client-address.ts`).
test.use({
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.setRecording),
  viewport: { width: 375, height: 812 },
});

const BARBELL = "Bench Variation 00";
const SECOND_BARBELL = "Bench Variation 01";
const BODYWEIGHT = "Air Squat Variation 18";

/**
 * The browser catalog has no hold, so the hold test adds one as a catalog row
 * and removes it again; resetting the people leaves catalog rows in place.
 */
const HOLD = { name: "Loaded Plank Hold 00", slug: "loaded-plank-hold-00" } as const;

async function withPool<T>(work: (pool: Pool) => Promise<T>): Promise<T> {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    return await work(pool);
  } finally {
    await pool.end();
  }
}

async function removeHold(pool: Pool): Promise<void> {
  const owned = "select id from exercises where slug = $1";
  await pool.query(`delete from exercise_muscles where exercise_id in (${owned})`, [
    HOLD.slug,
  ]);
  await pool.query(`delete from exercise_equipment where exercise_id in (${owned})`, [
    HOLD.slug,
  ]);
  await pool.query("delete from exercises where slug = $1", [HOLD.slug]);
}

async function addHold(pool: Pool): Promise<void> {
  const id = uuidv7();
  await pool.query(
    `insert into exercises
       (id, name, slug, modality, difficulty, mechanics, laterality, category,
        body_region, active, source_id, external_source_id, source_version,
        license, attribution)
     select $1, $2, $3, 'isometric', 'beginner', 'compound', 'bilateral',
            'Bodybuilding', 'Core', true, id, $3, '1.0', 'Fixture licence',
            'Fixture attribution'
       from exercise_sources limit 1`,
    [id, HOLD.name, HOLD.slug],
  );
  await pool.query(
    `insert into exercise_muscles (exercise_id, muscle_id, role)
     select $1, id, 'primary' from muscles where slug = 'chest'`,
    [id],
  );
  await pool.query(
    `insert into exercise_equipment (exercise_id, equipment_id, role, quantity)
     select $1, id, 'primary', 1 from equipment where slug = 'bodyweight'`,
    [id],
  );
}

test.beforeEach(async () => {
  await withPool(resetIdentity);
});

async function onboard(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  await fillAboutYou(page);
  await fillYourWeek(page, { weekdays: [1, 3] });
  await fillEquipment(page);
  await submitOnboarding(page);
  await expect(page).toHaveURL(/\/plan\//, { timeout: 30_000 });
}

/** Picks the exercises in order from a search and opens the logger. */
async function startFreestyle(page: Page, names: string[]): Promise<void> {
  await page.goto("/today");
  await page.getByTestId("freestyle-start").click();
  await expect(page.getByTestId("freestyle-picker")).toBeVisible();
  for (const name of names) {
    await page.getByTestId("freestyle-search").fill(name);
    await page
      .getByTestId("freestyle-picker")
      .getByTestId(/^freestyle-pick-[0-9a-f-]{36}$/)
      .filter({ hasText: name })
      .click();
  }
  await page.getByTestId("freestyle-begin").click();
  await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });
  await expect(page.getByTestId(/^exercise-name-/).first()).toBeVisible({
    timeout: 30_000,
  });
}

/** The card for an exercise, brought on screen with the focus bar. */
async function cardFor(page: Page, name: string): Promise<Locator> {
  const card = page
    .getByTestId(/^exercise-[0-9a-f-]{36}$/)
    .filter({ has: page.getByTestId(/^exercise-name-/).filter({ hasText: name }) });
  // The logger first, so a page still loading is not read as the card being
  // on another step of the walk.
  await expect(page.getByTestId(/^exercise-name-/).first()).toBeVisible({
    timeout: 30_000,
  });
  // A one-exercise workout has no focus bar at all.
  const next = page.getByTestId("focus-next");
  const previous = page.getByTestId("focus-previous");
  for (let step = 0; step < 6 && !(await card.isVisible()); step += 1) {
    if ((await next.count()) > 0 && (await next.isEnabled())) await next.click();
    else if ((await previous.count()) > 0 && (await previous.isEnabled())) {
      await previous.click();
    }
  }
  await expect(card).toBeVisible();
  return card;
}

function rows(card: Locator): Locator {
  return card.getByTestId(/^set-row-[0-9a-f-]{36}$/);
}

/** One measurement input inside a set row, anchored so a stepper's buttons do not match. */
function field(row: Locator, name: "load" | "reps"): Locator {
  return row.getByTestId(new RegExp(`^set-${name}-[0-9a-f-]{36}$`));
}

function check(row: Locator): Locator {
  return row.getByTestId(/^complete-set-/);
}

/** The second row of a card, adding one when the card opened with a single set. */
async function secondRow(card: Locator): Promise<Locator> {
  if ((await rows(card).count()) < 2) {
    await card.getByTestId(/^add-set-/).click();
  }
  await expect(rows(card).nth(1)).toBeVisible();
  return rows(card).nth(1);
}

async function shoot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => null));
  await page.screenshot({
    path: testInfo.outputPath(`${name}.png`),
    animations: "disabled",
  });
}

test.describe("recording a set", () => {
  test("asks for a weight on a loaded lift, remembers reps only, and never asks for bodyweight", async ({
    page,
  }, testInfo) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "Set Recorder");
      await onboard(page);
      await startFreestyle(page, [BARBELL, BODYWEIGHT]);

      // --- a barbell lift, still to do: the empty weight says what it wants
      const barbell = await cardFor(page, BARBELL);
      const first = rows(barbell).first();
      await expect(field(first, "load")).toHaveAttribute("placeholder", "Add kg", {
        timeout: 20_000,
      });
      await shoot(page, testInfo, "add-kg-hint");

      // --- ticked with reps and no weight: asked first, nothing stored
      await field(first, "reps").fill("8");
      await check(first).click();
      const question = page.getByTestId(/^no-weight-[0-9a-f-]{36}$/);
      await expect(question).toBeVisible();
      await expect(question.getByRole("heading")).toHaveText(
        "Log this set with no weight?",
      );
      await shoot(page, testInfo, "no-weight-question");

      await question.getByTestId(/-add$/).click();
      await expect(question).toHaveCount(0);
      await expect(field(first, "load")).toBeFocused();
      await expect(check(first)).not.toHaveText("Done");
      await shoot(page, testInfo, "add-weight-opens-cell");

      // --- logged reps only, and not asked again for this exercise
      await check(first).click();
      await page.getByTestId(/^no-weight-[0-9a-f-]{36}-reps-only$/).click();
      await expect(check(first)).toHaveText("Done");
      await expect(field(first, "load")).toHaveAttribute("placeholder", "No kg");
      await shoot(page, testInfo, "no-weight-done");

      const second = await secondRow(barbell);
      await field(second, "reps").fill("8");
      await check(second).click();
      await expect(check(second)).toHaveText("Done");
      await expect(page.getByTestId(/^no-weight-[0-9a-f-]{36}$/)).toHaveCount(0);

      // --- a bodyweight exercise has no weight to ask about
      const bodyweight = await cardFor(page, BODYWEIGHT);
      const squat = rows(bodyweight).first();
      await field(squat, "reps").fill("12");
      await check(squat).click();
      await expect(check(squat)).toHaveText("Done");
      await expect(page.getByTestId(/^no-weight-[0-9a-f-]{36}$/)).toHaveCount(0);
    } finally {
      await authenticator.dispose();
    }
  });

  test("clears a done set's weight for good, and settles a correction left at Finish", async ({
    page,
  }, testInfo) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "Set Corrector");
      await onboard(page);
      await startFreestyle(page, [SECOND_BARBELL]);

      const card = await cardFor(page, SECOND_BARBELL);
      const row = rows(card).first();
      await expect(field(row, "load")).toBeVisible({ timeout: 20_000 });
      await field(row, "load").fill("60");
      await field(row, "reps").fill("5");
      await check(row).click();
      await expect(check(row)).toHaveText("Done");

      // --- emptied and applied: the weight is gone, also after a reload
      await field(row, "load").fill("");
      await check(row).click();
      await expect(check(row)).toHaveText("Done");
      await expect(field(row, "load")).toHaveValue("");

      await page.reload();
      const reloaded = rows(await cardFor(page, SECOND_BARBELL)).first();
      await expect(check(reloaded)).toHaveText("Done", { timeout: 30_000 });
      await expect(field(reloaded, "load")).toHaveValue("");
      await expect(field(reloaded, "load")).toHaveAttribute("placeholder", "No kg");
      await expect(field(reloaded, "reps")).toHaveValue("5");
      await shoot(page, testInfo, "cleared-weight-after-reload");

      // --- a correction left unapplied is asked about at Finish, and applied
      await field(reloaded, "reps").fill("7");
      await page.getByTestId("finish-workout").click();
      const pending = page.getByTestId("pending-edits");
      await expect(pending.getByRole("heading")).toHaveText(
        `Apply your change to set 1 of ${SECOND_BARBELL}?`,
      );
      await shoot(page, testInfo, "pending-edit-question");
      await page.getByTestId("pending-edits-apply").click();
      await expect(page.getByTestId("finish-form")).toBeVisible();
      await page.getByTestId("finish-cancel").click();
      await expect(field(reloaded, "reps")).toHaveValue("7");

      // --- and once more, discarded: the stored reps come back
      await field(reloaded, "reps").fill("9");
      await page.getByTestId("finish-workout").click();
      await page.getByTestId("pending-edits-discard").click();
      await expect(page.getByTestId("finish-form")).toBeVisible();
      await page.getByTestId("finish-cancel").click();
      await expect(field(reloaded, "reps")).toHaveValue("7");

      await page.reload();
      const after = rows(await cardFor(page, SECOND_BARBELL)).first();
      await expect(field(after, "reps")).toHaveValue("7", { timeout: 30_000 });
    } finally {
      await authenticator.dispose();
    }
  });
  test("says at the cell what it cannot store, on a narrow phone and in forced colours", async ({
    page,
  }, testInfo) => {
    const authenticator = await addVirtualAuthenticator(page);
    const capture = async (name: string): Promise<void> => {
      await shoot(page, testInfo, name);
      const dir = process.env.CAPTURE_DIR;
      if (dir)
        await page.screenshot({ path: `${dir}/${name}.png`, animations: "disabled" });
    };
    try {
      await register(page, "Set Refuser");
      await onboard(page);
      await startFreestyle(page, [BARBELL]);
      await page.setViewportSize({ width: 320, height: 720 });

      const row = rows(await cardFor(page, BARBELL)).first();
      const load = field(row, "load");
      await expect(load).toBeVisible({ timeout: 20_000 });
      await load.fill("1.000");
      await field(row, "reps").fill("5");
      await check(row).click();

      const said = row.getByTestId(/^set-error-/);
      await expect(said).toHaveText(
        "Load (kg) holds “1.000”, which could mean 1000 or 1. Type the one you mean, with no thousands mark, to save this set.",
      );
      await expect(load).toHaveAttribute("aria-invalid", "true");
      await expect(check(row)).not.toHaveText("Done");
      // A dashed ring, not colour alone; nothing runs past a 320 px screen.
      expect(await load.evaluate((node) => getComputedStyle(node).outlineStyle)).toBe(
        "dashed",
      );
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(320);
      await capture("refused-cell-320");

      await page.emulateMedia({ forcedColors: "active" });
      expect(await load.evaluate((node) => getComputedStyle(node).outlineStyle)).toBe(
        "dashed",
      );
      await capture("refused-cell-forced-colours");
      await page.emulateMedia({ forcedColors: "none" });

      // Still said while the cell is still wrong; gone once it is right.
      await load.focus();
      await load.press("End");
      await load.pressSequentially("x");
      await expect(said).toContainText("“1.000x”, which is not a number");
      await load.fill("100");
      await expect(said).toHaveCount(0);
      await expect(load).not.toHaveAttribute("aria-invalid", "true");
      await check(row).click();
      await expect(check(row)).toHaveText("Done", { timeout: 20_000 });
    } finally {
      await authenticator.dispose();
    }
  });

  test("times a hold with added weight, saves both on Stop and complete set, and shows them in History", async ({
    page,
  }, testInfo) => {
    await withPool(async (pool) => {
      await removeHold(pool);
      await addHold(pool);
    });
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "Hold Logger");
      await onboard(page);
      await startFreestyle(page, [HOLD.name]);

      // --- seconds first, then the added weight; no LOAD box and no reps
      const row = rows(await cardFor(page, HOLD.name)).first();
      const seconds = row.getByTestId(/^set-duration-[0-9a-f-]{36}$/);
      const added = row.getByTestId(/^set-added-load-[0-9a-f-]{36}$/);
      await expect(seconds).toBeVisible({ timeout: 20_000 });
      await expect(row.locator("input.nx-set-input")).toHaveCount(2);
      await expect(row.locator("input.nx-set-input").first()).toHaveAttribute(
        "data-testid",
        /^set-duration-/,
      );
      await expect(added).toHaveAttribute("aria-label", "Added (kg)");
      await expect(field(row, "load")).toHaveCount(0);
      await expect(field(row, "reps")).toHaveCount(0);

      // --- the weight goes in before the timer, which locks the screen
      await added.fill("10");
      await row.getByTestId(/^work-toggle-/).click();
      const timer = page.getByTestId("work-timer");
      await expect(timer).toBeVisible({ timeout: 20_000 });
      // An unplanned hold has no target, so the clock counts up.
      await expect(page.getByTestId("work-elapsed")).toHaveText(/^0:0[2-9]$/, {
        timeout: 15_000,
      });
      await shoot(page, testInfo, "hold-timer-running");
      await page.getByTestId("work-stop-complete").click();
      await expect(timer).toHaveCount(0);

      // --- one save with the stopped time and the weight typed before it
      await expect(check(row)).toHaveText("Done", { timeout: 20_000 });
      await expect(page.getByTestId(/^load-check-/)).toHaveCount(0);
      await expect(added).toHaveValue("10");
      const held = Number(await seconds.inputValue());
      expect(held).toBeGreaterThanOrEqual(2);
      expect(held).toBeLessThan(60);
      await shoot(page, testInfo, "hold-done");
      const setId = ((await row.getAttribute("data-testid")) ?? "").replace(
        /^set-row-/,
        "",
      );

      await page.getByTestId("finish-workout").click();
      await page.getByTestId("finish-session").click();
      await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });

      // History reads the server, so the finish has to have reached it.
      let sessionId = "";
      await withPool(async (pool) => {
        await expect
          .poll(
            async () => {
              const result = await pool.query<{ id: string; status: string }>(
                `select id, status from workout_sessions order by started_at desc limit 1`,
              );
              sessionId = result.rows[0]?.id ?? "";
              return result.rows[0]?.status;
            },
            { timeout: 20_000 },
          )
          .toBe("completed");
        const stored = await pool.query<{
          duration_seconds: number | null;
          added_load_kg: string | null;
          load_kg: string | null;
          reps: number | null;
          completed: boolean;
        }>(
          `select duration_seconds, added_load_kg, load_kg, reps, completed
             from set_logs where id = $1`,
          [setId],
        );
        expect(stored.rows).toEqual([
          {
            duration_seconds: held,
            added_load_kg: "10.00",
            load_kg: null,
            reps: null,
            completed: true,
          },
        ]);
      });

      await page.goto(`/history/${sessionId}`);
      await expect(page.getByTestId(`detail-set-${setId}`)).toContainText(
        `+10 kg · ${String(held)}s`,
        { timeout: 20_000 },
      );
      await shoot(page, testInfo, "hold-in-history");
    } finally {
      await authenticator.dispose();
      // The people first: their workout points at the hold.
      await withPool(async (pool) => {
        await resetIdentity(pool);
        await removeHold(pool);
      });
    }
  });
});
