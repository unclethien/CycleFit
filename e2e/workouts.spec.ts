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
