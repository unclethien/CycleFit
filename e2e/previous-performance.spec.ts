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
async function buildAndActivateCycle(page: Page, sets = 3): Promise<void> {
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
  await page.getByTestId("sets-0-0-value").fill(String(sets));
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

/** The workout a request to the server finishes, or null when it finishes none. */
function finishedIn(body: string | null): string | null {
  try {
    const parsed = JSON.parse(body ?? "") as {
      operations?: { kind?: string; entityId?: string }[];
      kind?: string;
      entityId?: string;
    };
    const operations = parsed.operations ?? [parsed];
    return operations.find((op) => op.kind === "finish_session")?.entityId ?? null;
  } catch {
    return null;
  }
}

/**
 * Saves the finish and resolves the id of the workout it finished, read from
 * the finish on its way to the server.
 */
async function saveFinish(page: Page): Promise<string> {
  const sent = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      request.url().includes("/api/workouts/ops") &&
      finishedIn(request.postData()) !== null,
    { timeout: 30_000 },
  );
  await page.getByTestId("finish-session").click();
  return finishedIn((await sent).postData())!;
}

/**
 * Waits on Today for what the lifter sees once the finish of `sessionId` has
 * reached the server: "View workout" linking that workout. Today's link
 * appears only from a snapshot that holds a finish, and on a second finish
 * the same day a copy from before it links the first workout, so the link is
 * waited for by where it goes. A start made before then could read a copy
 * without the workout just finished as "last time".
 */
async function todayOnceFinished(page: Page, sessionId: string): Promise<void> {
  await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
  await expect(page.getByTestId("today-done-view")).toHaveAttribute(
    "href",
    `/history/${sessionId}`,
    { timeout: 20_000 },
  );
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
      await expect(page.getByTestId("finish-set-count")).toContainText(
        "1 of 3 sets logged",
      );
      await page.getByTestId("finish-energy-2").click();
      const finished = await saveFinish(page);
      await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });

      // --- second session ------------------------------------------------
      // Previous performance rides in Today's snapshot, so the next start
      // waits for the one that holds the finish.
      await todayOnceFinished(page, finished);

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

/**
 * A ladder logged last time, and a substitute that starts clean.
 *
 * Last time's four sets were 60, 62.5, 67.5 and 67.5 kg, so this time each set
 * opens on its own rung. Ticking the first at 60 must leave the others on
 * theirs: a set's own target wins when it differs from the target of the set
 * just ticked.
 *
 * Then a later workout swaps the exercise for one never done before. The slot
 * keeps its four sets and its planned reps, and the card shows none of the
 * replaced lift's weights, reps, last time or verdict; a heavy first set on
 * the new exercise is not announced as a record against the old one.
 */
test.describe("a ladder from last time, and a substitute that starts clean", () => {
  // Its own user: the journey above already registered this file's first one.
  test.beforeAll(async () => {
    const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
    try {
      await resetIdentity(pool);
    } finally {
      await pool.end();
    }
  });

  const LADDER = ["60", "62.5", "67.5", "67.5"];
  const CAPTURE_DIR = process.env.CAPTURE_DIR;
  async function capture(page: Page, name: string): Promise<void> {
    if (!CAPTURE_DIR) return;
    // Taken at phone size, the width the logger is designed for.
    const size = page.viewportSize();
    await page.setViewportSize({ width: 375, height: 812 });
    await page.screenshot({ path: `${CAPTURE_DIR}/${name}.png` });
    if (size) await page.setViewportSize(size);
  }

  async function finish(page: Page, logged: string): Promise<void> {
    await expect(page.getByTestId("workout-sync-label")).toHaveCount(0, {
      timeout: 20_000,
    });
    await page.getByTestId("finish-workout").click();
    await expect(page.getByTestId("finish-set-count")).toContainText(logged);
    await page.getByTestId("finish-energy-2").click();
    await todayOnceFinished(page, await saveFinish(page));
  }

  test("ticking a ladder's first set keeps the later sets on their own weights, and a substitute borrows nothing", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Laddered");
      await onboard(page);
      await buildAndActivateCycle(page, LADDER.length);

      // --- first workout: log the ladder ---------------------------------
      await startWorkout(page);
      const rows = page.getByTestId(/^set-row-/);
      await expect(rows).toHaveCount(LADDER.length, { timeout: 20_000 });
      for (const [index, load] of LADDER.entries()) {
        const row = rows.nth(index);
        await field(row, "load").fill(load);
        await field(row, "reps").fill(REPS);
        await row.getByTestId(/^complete-set-/).click();
        await expect(row.getByTestId(/^complete-set-/)).toHaveText("Done", {
          timeout: 20_000,
        });
      }
      await finish(page, "4 sets logged");

      // --- second workout: each set opens on its own rung ----------------
      await startWorkout(page, true);
      await expect(rows).toHaveCount(LADDER.length, { timeout: 20_000 });
      for (const [index, load] of LADDER.entries()) {
        await expect(field(rows.nth(index), "load")).toHaveValue(load, {
          timeout: 20_000,
        });
      }

      const first = rows.first();
      await first.getByTestId(/^complete-set-/).click();
      await expect(first.getByTestId(/^complete-set-/)).toHaveText("Done", {
        timeout: 20_000,
      });
      await expect(field(first, "load")).toHaveValue("60");
      // The rest of the ladder is untouched by the tick.
      for (const [index, load] of LADDER.entries()) {
        if (index === 0) continue;
        await expect(field(rows.nth(index), "load")).toHaveValue(load);
      }
      await capture(page, "ladder-after-first-tick");
      await finish(page, "1 of 4 sets logged");

      // --- third workout: swap the exercise before lifting ---------------
      await startWorkout(page, true);
      await expect(rows).toHaveCount(LADDER.length, { timeout: 20_000 });
      // Last time was one set at 60, which every set now opens on.
      await expect(field(rows.first(), "load")).toHaveValue("60", { timeout: 20_000 });
      await expect(rows.first().getByTestId(/^set-last-/)).toHaveText(`60×${REPS}`);
      await expect(page.getByTestId(/^exercise-target-/)).toContainText("kg");

      const menu = page.getByTestId(/^menu-[0-9a-f-]{36}$/).first();
      await menu.click();
      await page.getByTestId(/^substitute-[0-9a-f-]{36}$/).click();
      await expect(page.getByTestId(/^substitute-picker-/)).toBeVisible({
        timeout: 20_000,
      });
      const candidate = page.getByTestId(/^substitute-with-/).first();
      const candidateName = (await candidate.textContent())?.trim() ?? "";
      await candidate.click();
      await expect(page.getByTestId(/^substituted-/)).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId(/^exercise-name-/)).not.toContainText(
        "Bench Variation 00",
      );
      expect(candidateName).not.toBe("");

      // The slot keeps its four sets and the plan's reps, the low end of 5–8;
      // the old lift's numbers, its 6 reps included, are gone.
      await expect(rows).toHaveCount(LADDER.length);
      for (let index = 0; index < LADDER.length; index += 1) {
        const row = rows.nth(index);
        await expect(field(row, "load")).toHaveValue("", { timeout: 20_000 });
        await expect(field(row, "reps")).toHaveValue("5");
        await expect(row.getByTestId(/^set-last-/)).toHaveText("—");
      }
      await expect(page.getByTestId(/^exercise-target-/)).not.toContainText("kg");
      await capture(page, "substitute-starts-clean");

      // Heavier than anything the old lift logged: no record against it.
      const firstRow = rows.first();
      await field(firstRow, "load").fill("70");
      await firstRow.getByTestId(/^complete-set-/).click();
      await expect(firstRow.getByTestId(/^complete-set-/)).toHaveText("Done", {
        timeout: 20_000,
      });
      await expect(page.getByTestId("toast")).not.toContainText("New PR");
      await expect(page.getByTestId("workout-sync-label")).toHaveCount(0, {
        timeout: 20_000,
      });
      await page.getByTestId("finish-workout").click();
      await expect(page.getByTestId("finish-pr-count")).toHaveText("—");
      await capture(page, "substitute-finish-no-record");
    } finally {
      await authenticator.dispose();
    }
  });
});

/**
 * A swap mid-exercise: Bench Press set 1 ticked at 60 kg, then the exercise is
 * swapped. The set ticked before the swap lends the substitute nothing, so
 * sets 2 and 3 open empty; a weight ticked on the substitute carries as it
 * always does. A reload reads the same from the server's copy, which stores
 * when the swap was made.
 */
test.describe("a swap carries nothing ticked before it", () => {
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
    const size = page.viewportSize();
    await page.setViewportSize({ width: 375, height: 812 });
    await page.screenshot({ path: `${CAPTURE_DIR}/${name}.png` });
    if (size) await page.setViewportSize(size);
  }

  async function swapTimes(): Promise<(string | null)[]> {
    const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
    try {
      const result = await pool.query<{ at: string | null }>(
        `select substituted_at::text as at from exercise_logs where substituted`,
      );
      return result.rows.map((row) => row.at);
    } finally {
      await pool.end();
    }
  }

  test("sets after the swap open empty, and a weight ticked on the substitute carries, before and after a reload", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Swapper");
      await onboard(page);
      await buildAndActivateCycle(page, 3);
      await startWorkout(page);

      const rows = page.getByTestId(/^set-row-/);
      await expect(rows).toHaveCount(3, { timeout: 20_000 });
      const [first, second, third] = [rows.nth(0), rows.nth(1), rows.nth(2)];

      // Set 1 at 60 kg: the next set opens on it, as it does without a swap.
      await field(first, "load").fill("60");
      await field(first, "reps").fill(REPS);
      await first.getByTestId(/^complete-set-/).click();
      await expect(first.getByTestId(/^complete-set-/)).toHaveText("Done", {
        timeout: 20_000,
      });
      await expect(field(second, "load")).toHaveValue("60");

      await page
        .getByTestId(/^menu-[0-9a-f-]{36}$/)
        .first()
        .click();
      await page.getByTestId(/^substitute-[0-9a-f-]{36}$/).click();
      await expect(page.getByTestId(/^substitute-picker-/)).toBeVisible({
        timeout: 20_000,
      });
      await page
        .getByTestId(/^substitute-with-/)
        .first()
        .click();
      await expect(page.getByTestId(/^substituted-/)).toBeVisible({ timeout: 20_000 });

      // The card states the plan's rep range for the new exercise.
      await expect(page.getByTestId(/^exercise-target-/)).toContainText("3 × 5–8");

      // Set 1 keeps what it recorded; the sets still to do borrow none of it.
      await expect(field(first, "load")).toHaveValue("60");
      await expect(field(second, "load")).toHaveValue("", { timeout: 20_000 });
      await expect(field(third, "load")).toHaveValue("");
      await capture(page, "swap-sets-open-empty");

      // A weight ticked on the substitute carries to the set after it.
      await field(second, "load").fill("24");
      await second.getByTestId(/^complete-set-/).click();
      await expect(second.getByTestId(/^complete-set-/)).toHaveText("Done", {
        timeout: 20_000,
      });
      await expect(field(third, "load")).toHaveValue("24");

      // The server holds the moment of the swap once the queue drains.
      await expect(page.getByTestId("workout-sync-label")).toHaveCount(0, {
        timeout: 20_000,
      });
      await expect.poll(swapTimes, { timeout: 20_000 }).toHaveLength(1);
      expect((await swapTimes())[0]).not.toBeNull();

      // A reload reads the same rule back from the server's copy.
      await page.reload();
      await expect(rows).toHaveCount(3, { timeout: 20_000 });
      await waitForUnits(first);
      await expect(page.getByTestId(/^substituted-/)).toBeVisible({ timeout: 20_000 });
      await expect(field(first, "load")).toHaveValue("60");
      await expect(field(second, "load")).toHaveValue("24");
      await expect(field(third, "load")).toHaveValue("24");
      await capture(page, "swap-after-reload");
    } finally {
      await authenticator.dispose();
    }
  });
});
