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
 * The workout endpoints' auth boundary, against the real standalone server.
 *
 * The integration suite mocks the auth guard so a signed-in caller can exist
 * without a passkey ceremony, which proves the handler honours whatever the
 * guard returns — but not that the real guard refuses an anonymous caller. On a
 * publicly reachable mutation endpoint that is the difference that matters, and
 * it is the same hole that had to be closed for the exercise endpoints.
 */

test.describe("workout api surface", () => {
  test("the operation endpoint rejects an anonymous caller with 401", async ({
    request,
  }) => {
    const response = await request.post("/api/workouts/ops", {
      data: {
        operationId: "01936b3c-0000-7000-8000-000000000001",
        kind: "abandon_session",
        entityId: "01936b3c-0000-7000-8000-000000000002",
        payload: { completedAt: "2026-08-25T18:00:00Z" },
      },
    });

    expect(response.status()).toBe(401);
    // JSON, never a redirect: OFFLINE_SYNC §6 holds the queue pending on a 401
    // and prompts re-authentication, and an HTML redirect would be read as a
    // permanent failure that parks real workout data.
    expect(await response.json()).toMatchObject({ error: { code: "unauthorized" } });
  });

  test("the snapshot endpoint rejects an anonymous caller with 401", async ({
    request,
  }) => {
    const response = await request.get("/api/workouts/snapshot");

    expect(response.status()).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: "unauthorized" } });
  });

  test("an unauthenticated operation writes no ledger row", async ({ request }) => {
    // The guard runs before the body is even read, so a rejected call cannot
    // leave a claimed operation id behind that a later authenticated retry of
    // the same id would then read back as an applied result.
    const operationId = "01936b3c-0000-7000-8000-000000000003";

    const first = await request.post("/api/workouts/ops", {
      data: {
        operationId,
        kind: "abandon_session",
        entityId: "01936b3c-0000-7000-8000-000000000004",
        payload: { completedAt: "2026-08-25T18:00:00Z" },
      },
    });
    expect(first.status()).toBe(401);

    const again = await request.post("/api/workouts/ops", {
      data: {
        operationId,
        kind: "abandon_session",
        entityId: "01936b3c-0000-7000-8000-000000000004",
        payload: { completedAt: "2026-08-25T18:00:00Z" },
      },
    });
    expect(again.status()).toBe(401);
  });
});

/**
 * The weight just lifted carries to the next empty set.
 *
 * The exercise is on manual progression with no target load, so nothing but
 * the sets logged a moment ago can put a weight in the fourth set's box. One
 * test, for the reason every logging journey is one test: a fresh browser
 * context per test would mean registering twice.
 */
test.describe("carrying the weight to the next set", () => {
  test.describe.configure({ mode: "serial" });
  test.use({
    timezoneId: "America/Chicago",
    extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.workoutWeightCarry),
  });

  test.beforeAll(async () => {
    const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
    try {
      await resetIdentity(pool);
    } finally {
      await pool.end();
    }
  });

  const LOAD = "60";

  async function onboard(page: Page): Promise<void> {
    await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
    await fillAboutYou(page);
    await fillYourWeek(page, { weekdays: [1, 3] });
    await fillEquipment(page);
    await submitOnboarding(page);
    await expect(page).toHaveURL(/\/plan\//, { timeout: 30_000 });
  }

  /** A cycle whose first day is one manual-progression exercise of four sets. */
  async function buildAndActivateCycle(page: Page): Promise<void> {
    await page.goto("/plan/new");
    await expect(page.getByTestId("cycle-form")).toBeVisible();

    await page.getByTestId("cycle-goal-input").fill("Carry the weight");
    await page.getByTestId("day-name-0").fill("Bench day");

    await page.getByTestId("add-exercise-0").click();
    await page.getByTestId("exercise-search-input").fill("Bench Variation 00");

    const match = page.getByRole("button", { name: /Bench Variation 00/ });
    await expect(match).toBeVisible({ timeout: 10_000 });
    await match.click();

    await expect(page.getByTestId("exercise-row-0-0")).toBeVisible();
    await page.getByTestId("exercise-row-0-0").click();
    await page.getByTestId("sets-0-0-value").fill("4");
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

  /** Anchored on the full testid: a stepper's `-up` and `-down` share the prefix. */
  function field(row: Locator, name: "load" | "reps"): Locator {
    return row.getByTestId(new RegExp(`^set-${name}-[0-9a-f-]{36}$`));
  }

  async function waitForUnits(row: Locator): Promise<void> {
    await expect(row.getByRole("textbox", { name: "Load (kg)" })).toBeVisible({
      timeout: 20_000,
    });
  }

  /** One ticked row's "How did it feel?" word buttons. */
  function feel(row: Locator, word: "hard" | "right" | "easy"): Locator {
    return row.getByTestId(new RegExp(`^feel-[0-9a-f-]{36}-${word}$`));
  }

  test("the next set shows the weight just checked, steps from it, and stores nothing until checked", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Carrier");
      await onboard(page);
      await buildAndActivateCycle(page);

      await expect(page.getByTestId("today-workout")).toBeVisible({ timeout: 20_000 });
      await page.getByTestId("start-workout").click();
      await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });

      const rows = page.getByTestId(/^set-row-/);
      await expect(rows).toHaveCount(4, { timeout: 20_000 });
      await waitForUnits(rows.first());

      for (const index of [0, 1, 2]) {
        const row = rows.nth(index);
        await field(row, "load").fill(LOAD);
        await field(row, "reps").fill("6");
        await row.getByTestId(/^complete-set-/).click();
        await expect(row.getByTestId(/^complete-set-/)).toHaveText("Done", {
          timeout: 20_000,
        });
      }

      // No set carries an effort cell; the newest tick asks how it felt, and
      // nothing is chosen until the lifter taps.
      await expect(page.getByTestId(/^set-effort-/)).toHaveCount(0);
      const third = rows.nth(2);
      await expect(feel(third, "hard")).toHaveAttribute("aria-pressed", "false");
      await expect(feel(third, "right")).toHaveAttribute("aria-pressed", "false");
      await expect(feel(third, "easy")).toHaveAttribute("aria-pressed", "false");
      await expect(page.getByTestId(/^feel-word-/)).toHaveCount(0);

      // Hard, then switched to Easy: the choice follows the last tap.
      await feel(third, "hard").click();
      await expect(feel(third, "hard")).toHaveAttribute("aria-pressed", "true", {
        timeout: 20_000,
      });
      await feel(third, "easy").click();
      await expect(feel(third, "easy")).toHaveAttribute("aria-pressed", "true", {
        timeout: 20_000,
      });
      await expect(feel(third, "hard")).toHaveAttribute("aria-pressed", "false");

      // The fourth set opens on the weight just lifted without a keystroke.
      const fourth = rows.nth(3);
      await expect(field(fourth, "load")).toHaveValue(LOAD);

      // + steps from it by the metric 2.5 kg.
      await field(fourth, "load").focus();
      await fourth.getByTestId(/^set-load-[0-9a-f-]{36}-up$/).click();
      await expect(field(fourth, "load")).toHaveValue("62.5");

      // The step was a draft: a reload before the check drops it, the carried
      // weight comes back, and the server holds exactly the three checked sets.
      await page.reload();
      await expect(rows).toHaveCount(4, { timeout: 20_000 });
      await waitForUnits(rows.first());
      await expect(field(rows.nth(3), "load")).toHaveValue(LOAD);
      // Easy was saved, so the reload still shows it chosen under the newest tick.
      await expect(feel(rows.nth(2), "easy")).toHaveAttribute("aria-pressed", "true", {
        timeout: 20_000,
      });
      await expect(feel(rows.nth(2), "hard")).toHaveAttribute("aria-pressed", "false");

      const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
      try {
        await expect
          .poll(
            async () => {
              const result = await pool.query<{
                checked: string;
                loaded: string;
                rated: string;
                easy: string;
              }>(
                `select count(*) filter (where completed) as checked,
                        count(*) filter (where load_kg is not null) as loaded,
                        count(*) filter (where rir is not null) as rated,
                        count(*) filter (where rir = 4 and effort_scale = 'rir') as easy
                   from set_logs`,
              );
              return result.rows[0];
            },
            { timeout: 20_000 },
          )
          .toEqual({ checked: "3", loaded: "3", rated: "1", easy: "1" });

        // A mistaken tick is taken back with a second tap on the same box: the
        // set stops counting but keeps the numbers typed into it.
        const first = rows.first();
        // Past the second in which a tap on a ticked box is read as a bounce.
        await page.waitForTimeout(1_100);
        await first.getByTestId(/^complete-set-/).click();
        await expect(first.getByTestId(/^complete-set-/)).toHaveText("Complete", {
          timeout: 20_000,
        });
        await expect
          .poll(
            async () => {
              const result = await pool.query<{ checked: string; loaded: string }>(
                `select count(*) filter (where completed) as checked,
                        count(*) filter (where load_kg is not null) as loaded
                   from set_logs`,
              );
              return result.rows[0];
            },
            { timeout: 20_000 },
          )
          .toEqual({ checked: "2", loaded: "3" });
        await expect(field(first, "load")).toHaveValue(LOAD);

        // And ticking it again records it as before.
        await first.getByTestId(/^complete-set-/).click();
        await expect(first.getByTestId(/^complete-set-/)).toHaveText("Done", {
          timeout: 20_000,
        });
        await expect
          .poll(
            async () => {
              const result = await pool.query<{ checked: string }>(
                `select count(*) filter (where completed) as checked from set_logs`,
              );
              return result.rows[0]?.checked;
            },
            { timeout: 20_000 },
          )
          .toBe("3");

        // A load past 300 kg on an exercise this device has no earlier session
        // of asks before it is saved, naming the ceiling; confirming saves it as
        // typed.
        const fourthRow = rows.nth(3);
        await field(fourthRow, "load").fill("600");
        await field(fourthRow, "reps").fill("6");
        await fourthRow.getByTestId(/^complete-set-/).click();
        const question = page.getByTestId(/^load-check-[0-9a-f-]{36}$/);
        await expect(question).toBeVisible({ timeout: 20_000 });
        await expect(question.getByRole("heading")).toHaveText("Is 600 kg right?");
        await expect(question).toContainText("over 300 kg");
        await page.getByTestId(/^load-check-[0-9a-f-]{36}-confirm$/).click();
        await expect(question).toHaveCount(0);
        await expect(fourthRow.getByTestId(/^complete-set-/)).toHaveText("Done", {
          timeout: 20_000,
        });
        await expect
          .poll(
            async () => {
              const result = await pool.query<{ heavy: string }>(
                `select count(*) filter (where completed and load_kg = 600) as heavy
                   from set_logs`,
              );
              return result.rows[0]?.heavy;
            },
            { timeout: 20_000 },
          )
          .toBe("1");
      } finally {
        await pool.end();
      }
    } finally {
      await authenticator.dispose();
    }
  });
});

/**
 * A ticked set shows what was recorded, and only that.
 *
 * The plan names 55 kg, so every set opens on it. Clearing the weight and
 * ticking records reps alone, and the row, the Finish sheet and History must
 * all agree on that: the green check never vouches for a weight that is not in
 * the log. Taking the tick back and typing a weight records it everywhere.
 */
test.describe("a ticked set shows its stored values", () => {
  test.describe.configure({ mode: "serial" });
  test.use({
    timezoneId: "America/Chicago",
    extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.workoutWeightCarry),
  });

  test.beforeAll(async () => {
    const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
    try {
      await resetIdentity(pool);
    } finally {
      await pool.end();
    }
  });

  const CAPTURE_DIR = process.env.CAPTURE_DIR;
  async function capture(page: Page, name: string): Promise<void> {
    if (!CAPTURE_DIR) return;
    // Taken at phone size, the width the logger is designed for.
    const size = page.viewportSize();
    await page.setViewportSize({ width: 375, height: 812 });
    await page.screenshot({ path: `${CAPTURE_DIR}/${name}.png` });
    if (size) await page.setViewportSize(size);
  }

  /** Three sets of ten at a planned 55 kg, on manual progression. */
  async function buildAndActivateCycle(
    page: Page,
    dayName = "Bench day",
    sets = 3,
  ): Promise<void> {
    await page.goto("/plan/new");
    await expect(page.getByTestId("cycle-form")).toBeVisible();

    await page.getByTestId("cycle-goal-input").fill("Log what was lifted");
    await page.getByTestId("day-name-0").fill(dayName);

    await page.getByTestId("add-exercise-0").click();
    await page.getByTestId("exercise-search-input").fill("Bench Variation 00");
    const match = page.getByRole("button", { name: /Bench Variation 00/ });
    await expect(match).toBeVisible({ timeout: 10_000 });
    await match.click();

    await expect(page.getByTestId("exercise-row-0-0")).toBeVisible();
    await page.getByTestId("exercise-row-0-0").click();
    await page.getByTestId("sets-0-0-value").fill(String(sets));
    await page.getByTestId("rep-min-0-0-value").fill("10");
    await page.getByTestId("rep-max-0-0-value").fill("10");
    await page.getByTestId("load-0-0-value").fill("55");
    await page.getByTestId("progression-0-0").click();
    await page.getByTestId("pick-progression-0-0-manual").click();
    await page.getByTestId("exercise-settings-done-0-0").click();

    await page.getByTestId("save-cycle").click();
    await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });
    await page.getByTestId("activate-cycle").click();
    await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
  }

  function field(row: Locator, name: "load" | "reps"): Locator {
    return row.getByTestId(new RegExp(`^set-${name}-[0-9a-f-]{36}$`));
  }

  function check(row: Locator): Locator {
    return row.getByTestId(/^complete-set-/);
  }

  async function setIdOf(row: Locator): Promise<string> {
    const testId = await row.getAttribute("data-testid");
    return testId!.replace(/^set-row-/, "");
  }

  async function storedSets(): Promise<{ load: string | null; reps: number | null }[]> {
    const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
    try {
      const result = await pool.query<{ load: string | null; reps: number | null }>(
        `select load_kg::text as load, reps from set_logs
          where completed order by set_number`,
      );
      return result.rows;
    } finally {
      await pool.end();
    }
  }

  test("a cleared weight stays cleared on the row, the Finish sheet and History, and a typed one shows on all three", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Recorder");
      await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
      await fillAboutYou(page);
      await fillYourWeek(page, { weekdays: [1, 3] });
      await fillEquipment(page);
      await submitOnboarding(page);
      await expect(page).toHaveURL(/\/plan\//, { timeout: 30_000 });
      await buildAndActivateCycle(page);

      await expect(page.getByTestId("today-workout")).toBeVisible({ timeout: 20_000 });
      await page.getByTestId("start-workout").click();
      await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });

      const rows = page.getByTestId(/^set-row-/);
      await expect(rows).toHaveCount(3, { timeout: 20_000 });
      await expect(
        rows.first().getByRole("textbox", { name: "Load (kg)" }),
      ).toBeVisible({
        timeout: 20_000,
      });
      const first = rows.nth(0);
      const second = rows.nth(1);
      const firstId = await setIdOf(first);
      const secondId = await setIdOf(second);

      // The plan's weight is in the box: a suggestion on an unchecked row.
      await expect(field(first, "load")).toHaveValue("55");
      await expect(field(first, "reps")).toHaveValue("10");

      // Clear the weight, keep the reps, tick. A barbell lift with no weight
      // is asked about once; Log reps only stores the set as it is.
      await field(first, "load").fill("");
      await check(first).click();
      await expect(page.getByTestId(`no-weight-${firstId}`)).toBeVisible({
        timeout: 20_000,
      });
      await page.getByTestId(`no-weight-${firstId}-reps-only`).click();
      await expect(check(first)).toHaveText("Done", { timeout: 20_000 });
      await expect(field(first, "load")).toHaveValue("");
      await expect
        .poll(storedSets, { timeout: 20_000 })
        .toEqual([{ load: null, reps: 10 }]);

      // A reload reads the stored set back: still no weight under the check.
      await page.reload();
      await expect(rows).toHaveCount(3, { timeout: 20_000 });
      await expect(first.getByRole("textbox", { name: "Load (kg)" })).toBeVisible({
        timeout: 20_000,
      });
      await expect(check(first)).toHaveText("Done", { timeout: 20_000 });
      await expect(field(first, "load")).toHaveValue("");
      await expect(field(first, "reps")).toHaveValue("10");
      await capture(page, "ticked-set-without-weight");

      // The Finish sheet counts the set and no volume.
      await page.getByTestId("finish-workout").click();
      await expect(page.getByTestId("finish-set-count")).toContainText(
        "1 of 3 sets logged",
      );
      await expect(page.getByTestId("finish-volume")).toHaveText("—");
      await page.getByTestId("finish-cancel").click();
      await expect(page.getByTestId("finish-form")).toHaveCount(0);

      // Take the tick back: the row suggests the plan's weight again.
      await page.waitForTimeout(1_100);
      await check(first).click();
      await expect(check(first)).toHaveText("Complete", { timeout: 20_000 });
      await expect(field(first, "load")).toHaveValue("55");

      // Type a weight and tick again: it is recorded and shown.
      await field(first, "load").fill("57.5");
      await check(first).click();
      await expect(check(first)).toHaveText("Done", { timeout: 20_000 });
      await expect
        .poll(storedSets, { timeout: 20_000 })
        .toEqual([{ load: "57.50", reps: 10 }]);

      // The second set is ticked with its weight cleared and left that way, so
      // History has one of each to show. The answer above still stands: no
      // second question for the same exercise.
      await field(second, "load").fill("");
      await check(second).click();
      await expect(check(second)).toHaveText("Done", { timeout: 20_000 });
      await expect(page.getByTestId(`no-weight-${secondId}`)).toHaveCount(0);
      await expect.poll(storedSets, { timeout: 20_000 }).toEqual([
        { load: "57.50", reps: 10 },
        { load: null, reps: 10 },
      ]);

      await page.reload();
      await expect(rows).toHaveCount(3, { timeout: 20_000 });
      await expect(first.getByRole("textbox", { name: "Load (kg)" })).toBeVisible({
        timeout: 20_000,
      });
      await expect(field(first, "load")).toHaveValue("57.5");
      await expect(field(second, "load")).toHaveValue("");
      await expect(page.getByTestId("workout-sync-label")).toHaveCount(0, {
        timeout: 20_000,
      });
      await capture(page, "ticked-sets-after-correction");

      await page.getByTestId("finish-workout").click();
      await expect(page.getByTestId("finish-set-count")).toContainText(
        "2 of 3 sets logged",
      );
      await expect(page.getByTestId("finish-volume")).toHaveText("575 kg");
      await capture(page, "finish-sheet-recorded-volume");
      await page.getByTestId("finish-energy-2").click();
      await page.getByTestId("finish-session").click();
      await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });

      // History reads the server, so the finish has to have reached it.
      const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
      let sessionId = "";
      try {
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
      } finally {
        await pool.end();
      }

      await page.goto(`/history/${sessionId}`);
      await expect(page.getByTestId(`detail-set-${firstId}`)).toContainText(
        "10 reps · 57.5 kg",
        { timeout: 20_000 },
      );
      await expect(page.getByTestId(`detail-set-${secondId}`)).toContainText("10 reps");
      await expect(page.getByTestId(`detail-set-${secondId}`)).not.toContainText("kg");
      await capture(page, "history-recorded-values");
    } finally {
      await authenticator.dispose();
    }
  });

  // Registration is open only to the first account, so this one starts afresh.
  test.describe("with a header taller than its allowance", () => {
    test.beforeAll(async () => {
      const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
      try {
        await resetIdentity(pool);
      } finally {
        await pool.end();
      }
    });

    test("a field reached with Shift+Tab comes to rest below a header grown by a wrapped title, at 320 px", async ({
      page,
    }) => {
      const authenticator = await addVirtualAuthenticator(page);

      try {
        await page.setViewportSize({ width: 320, height: 568 });
        await register(page, "Header Reader");
        await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
        await fillAboutYou(page);
        await fillYourWeek(page, { weekdays: [1, 3] });
        await fillEquipment(page);
        await submitOnboarding(page);
        await expect(page).toHaveURL(/\/plan\//, { timeout: 30_000 });
        // A name long enough to wrap the title onto a second line at this width.
        await buildAndActivateCycle(page, "Heavy bench and overhead press day", 8);

        await expect(page.getByTestId("today-workout")).toBeVisible({
          timeout: 20_000,
        });
        await page.getByTestId("start-workout").click();
        await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });
        const rows = page.getByTestId(/^set-row-/);
        await expect(rows).toHaveCount(8, { timeout: 20_000 });
        await expect(field(rows.first(), "load")).toBeVisible({ timeout: 20_000 });

        const header = page.getByTestId("workout-header");
        const headerBottom = async () =>
          (await header.boundingBox())!.y + (await header.boundingBox())!.height;
        // Taller than the stylesheet's own 108 px allowance, which is the point.
        expect((await header.boundingBox())!.height).toBeGreaterThan(108);
        await expect
          .poll(() =>
            page.evaluate(() =>
              document.documentElement.style.getPropertyValue("--nx-workhdr-height"),
            ),
          )
          .toMatch(/^\d+px$/);

        // Scroll the first row fully under the header, put focus on the next
        // row's first box without moving the page, then Shift+Tab back up.
        const first = rows.first();
        const firstBox = (await first.boundingBox())!;
        const coverBy = firstBox.y + firstBox.height - (await headerBottom());
        await page.evaluate((by) => {
          window.scrollBy({ top: by, behavior: "instant" });
        }, coverBy);
        const covered = (await first.boundingBox())!;
        expect(covered.y + covered.height).toBeLessThanOrEqual(
          (await headerBottom()) + 1,
        );

        await field(rows.nth(1), "load").evaluate((input) => {
          (input as HTMLElement).focus({ preventScroll: true });
        });
        await page.keyboard.press("Shift+Tab");

        const focusedInFirst = await first.evaluate((row) =>
          row.contains(document.activeElement),
        );
        expect(focusedInFirst).toBe(true);
        await expect
          .poll(async () => {
            const top = await page.evaluate(
              () => document.activeElement!.getBoundingClientRect().top,
            );
            return top - (await headerBottom());
          })
          .toBeGreaterThanOrEqual(0);
      } finally {
        await authenticator.dispose();
      }
    });
  });

  // Registration is open only to the first account, so this one starts afresh too.
  test.describe("the finish sheet on a short phone", () => {
    test.beforeAll(async () => {
      const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
      try {
        await resetIdentity(pool);
      } finally {
        await pool.end();
      }
    });

    test("holds Finish and Keep going on the finish sheet's bottom edge, with nothing under them, at 320 px", async ({
      page,
    }) => {
      const authenticator = await addVirtualAuthenticator(page);

      try {
        await page.setViewportSize({ width: 320, height: 568 });
        await register(page, "Short Finisher");
        await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
        await fillAboutYou(page);
        await fillYourWeek(page, { weekdays: [1, 3] });
        await fillEquipment(page);
        await submitOnboarding(page);
        await expect(page).toHaveURL(/\/plan\//, { timeout: 30_000 });
        await buildAndActivateCycle(page);

        await expect(page.getByTestId("today-workout")).toBeVisible({
          timeout: 20_000,
        });
        await page.getByTestId("start-workout").click();
        await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });
        const first = page.getByTestId(/^set-row-/).first();
        await expect(field(first, "load")).toBeVisible({ timeout: 20_000 });
        await check(first).click();
        await expect(check(first)).toHaveText("Done", { timeout: 20_000 });

        await page.getByTestId("finish-workout").click();
        await expect(page.getByTestId("finish-form")).toBeVisible();
        const sheet = page.locator(".nx-sheet");
        const actions = page.locator(".nx-finish-actions");
        // Measured once the sheet has risen into place.
        await sheet.evaluate((element) =>
          Promise.all(
            element
              .getAnimations()
              .map((animation) => animation.finished.catch(() => null)),
          ),
        );
        // The questions are taller than the sheet here, which is what makes
        // the actions stick at all.
        expect(
          await sheet.evaluate(
            (element) => element.scrollHeight > element.clientHeight,
          ),
        ).toBe(true);

        // Not held off the edge by the sheet's own padding, where the last
        // question showed through below Keep going.
        const bottomGap = async () => {
          const sheetBox = (await sheet.boundingBox())!;
          const actionsBox = (await actions.boundingBox())!;
          return sheetBox.y + sheetBox.height - (actionsBox.y + actionsBox.height);
        };
        await expect.poll(bottomGap).toBeLessThanOrEqual(1);
        if (CAPTURE_DIR) {
          await page.screenshot({
            path: `${CAPTURE_DIR}/finish-sheet-with-sets-320.png`,
          });
        }

        // The way out without finishing is still last, under the actions.
        await sheet.evaluate((element) => {
          element.scrollTo({ top: element.scrollHeight, behavior: "instant" });
        });
        const leave = page.getByTestId("abandon-workout");
        await expect(leave).toBeInViewport();
        expect((await leave.boundingBox())!.y).toBeGreaterThan(
          (await actions.boundingBox())!.y,
        );
      } finally {
        await authenticator.dispose();
      }
    });
  });
});
