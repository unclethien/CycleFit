import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { Pool } from "pg";

import { register } from "./support/auth";
import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import {
  buildAndActivate,
  editorDayCount,
  expectedFirstCycleDays,
  withPool,
} from "./support/cycle-journey";
import {
  continueOnboarding,
  fillAboutYou,
  fillEquipment,
  fillYourWeek,
  submitOnboarding,
} from "./support/onboarding";
import { E2E_DATABASE_URL, resetIdentity } from "./support/reset-database";
import { addVirtualAuthenticator } from "./support/virtual-authenticator";

/**
 * PRODUCT_SPEC.md §27 journey 3: onboarding, the first cycle it produces, and
 * the manual builder behind it.
 *
 * Serial and order-dependent for the same reason as the other spec files:
 * Playwright hands every test a fresh browser context, so a session established
 * in one test is invisible to the next and a journey spanning several screens
 * has to live in one test. Each test therefore registers its own user.
 *
 * The identity reset runs before EACH test, not once: registration is
 * invite-only after the first user, so a test that needs to register one has to
 * be the first. Wiping between tests is safe because `workers: 1` and
 * `fullyParallel: false` mean no other journey is mid-flight.
 */

test.describe.configure({ mode: "serial", timeout: 120_000 });

/**
 * `user_profiles.timezone` defaults to America/Chicago and the generated cycle
 * starts on "today" there, so the browser is pinned to the same zone. Without
 * it the weekday the test picks and the weekday the server plans on disagree
 * for a few hours a day, wherever the suite happens to run.
 */
test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.planning),
});

const WEEKDAY_COUNT = 7;

test.beforeEach(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
  } finally {
    await pool.end();
  }
});

/**
 * Fills in and submits onboarding, returning the weekdays it asked to train on.
 *
 * Today is always among them so the cycle's first day is a session rather than
 * a rest day — otherwise "the plan starts today" would be untestable four days
 * a week.
 */
async function onboard(page: Page): Promise<Set<number>> {
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  await expect(page.getByTestId("onboarding-form")).toBeVisible();

  // The first step refuses an incomplete answer: nothing is written yet, and
  // the wizard does not move on.
  await page.getByTestId("onboarding-next").click();
  await expect(page.getByTestId("goal-error")).toBeVisible();
  await expect(page).toHaveURL(/\/onboarding/);

  await fillAboutYou(page);

  // The wizard's footer has to fit the narrowest phone still in use. Both
  // buttons are on screen from step two on, and both have to stay inside it.
  const wide = page.viewportSize() ?? { width: 1280, height: 720 };
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(page.getByTestId("onboarding-step")).toBeVisible();
  for (const id of ["onboarding-back", "onboarding-next"]) {
    const box = await page.getByTestId(id).boundingBox();
    expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(320);
  }
  await page.setViewportSize(wide);

  const today = await page.evaluate(() => new Date().getDay());
  const days = new Set([1, 3, 5, today]);
  // Ninety minutes so the estimator has no reason to trim a day to nothing;
  // what this journey is about is the schedule, not the budget.
  await fillYourWeek(page, { weekdays: days, minutes: "90" });

  // Continuing with no equipment asks before planning bodyweight only; this
  // also proves the sheet host is mounted on the real onboarding route.
  await page.getByTestId("onboarding-next").click();
  await expect(
    page.getByRole("dialog", { name: "Plan with bodyweight exercises only?" }),
  ).toBeVisible();
  await page.getByTestId("bodyweight-confirm-choose").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // The restrictions live on the equipment step, so this journey presses
  // Continue itself once it has added them.
  await fillEquipment(page, { move: false });

  await page.getByTestId("restriction-example-no-overhead-pressing").click();
  await expect(page.getByTestId("selected-restriction-patterns")).toContainText(
    "Overhead pressing",
  );
  await page.getByTestId("add-restriction").click();
  await expect(page.getByTestId("restriction-note-hint-0")).toContainText(
    "Recorded only, does not filter.",
  );
  await page.getByTestId("restriction-description-0").fill("Left wrist feels tight");

  await continueOnboarding(page);
  await expect(page.getByTestId("answers-kept-out")).toContainText("Overhead pressing");
  await expect(page.getByTestId("answers-notes")).toContainText(
    "Left wrist feels tight",
  );
  await submitOnboarding(page);

  return days;
}

/** An iPhone status bar with a Dynamic Island, and a phone short enough to scroll. */
const NOTCH = 59;
const NOTCHED_PHONE = { width: 393, height: 620 };

/** What `var(--sat)` resolves to on the page. */
async function topInset(page: Page): Promise<number> {
  return page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.paddingTop = "var(--sat)";
    document.body.append(probe);
    const value = Number.parseFloat(getComputedStyle(probe).paddingTop);
    probe.remove();
    return value;
  });
}

/**
 * Gives the page a top inset, as e2e/safe-area.spec.ts does: Chromium's
 * override feeds `env(safe-area-inset-top)` itself, and where a build ignores
 * it `--sat`, which every top-inset rule reads, is declared instead.
 */
async function notchTheTop(page: Page): Promise<void> {
  try {
    const client = await page.context().newCDPSession(page);
    await client.send("Emulation.setSafeAreaInsetsOverride", {
      insets: { top: NOTCH, bottom: 34 },
    });
  } catch {
    // Declared below instead.
  }
  if ((await topInset(page)) !== NOTCH) {
    await page.addStyleTag({ content: `:root{--sat:${String(NOTCH)}px}` });
  }
}

/** The weekday each of the cycle's offsets falls on. */
function weekdayOf(startsOn: string, dayOffset: number): number {
  const start = new Date(`${startsOn}T00:00:00Z`);
  return (start.getUTCDay() + dayOffset) % WEEKDAY_COUNT;
}

test.describe("onboarding and planning", () => {
  test("a new user is onboarded onto a generated cycle, reviews it and starts it", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      // --- registration lands on /today, which bounces to onboarding -------
      await register(page, "Planner");
      const days = await onboard(page);

      // --- saving the answers plans the first cycle and opens it -----------
      await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 30_000 });
      await expect(page.getByTestId("cycle-form")).toBeVisible();

      // --- which presents itself as a proposal, not a schedule -------------
      await expect(page.getByTestId("draft-restrictions-note")).toContainText(
        "No overhead pressing keeps",
      );
      await expect(page.getByTestId("draft-source")).toContainText("Standard plan");
      await expect(page.getByTestId("draft-summary")).toBeVisible();
      // No model behind this deployment, so there is nothing else to ask.
      await expect(page.getByTestId("regenerate-cycle")).toHaveCount(0);

      // --- through the first Sunday 13 days out, with sessions only on offered days --
      const startsOn = await page.getByTestId("starts-on-input").inputValue();
      const dayCount = await editorDayCount(page);
      expect(dayCount).toBe(expectedFirstCycleDays(startsOn));
      expect(weekdayOf(startsOn, dayCount - 1)).toBe(0);

      for (let dayOffset = 0; dayOffset < dayCount; dayOffset += 1) {
        const card = page.getByTestId(`day-card-${String(dayOffset)}`);
        if (days.has(weekdayOf(startsOn, dayOffset))) {
          await expect(card).not.toContainText("Rest day");
          await expect(
            card.getByTestId(`exercise-row-${String(dayOffset)}-0`),
          ).toBeVisible();
        } else {
          await expect(card).toContainText("Rest day");
        }
      }

      // --- each session opens on a main lift written set by set ------------
      // A 15, 12, 10, 10 pyramid, which the row spells out rather than
      // folding into one sets-by-reps figure. Filling the day toward its
      // minutes may add more sets of ten after it, never change these.
      await expect(page.getByTestId("exercise-row-0-0")).toContainText(
        "15 / 12 / 10 / 10 reps",
      );

      // --- the plan is the user's to change before they agree to it --------
      // The third row is the day's first accessory: one set count, edited
      // with the stepper. Two sets is fewer than the template ever writes, so
      // the row can only read "2 ×" because of this edit, and a shorter day
      // cannot run past the session's minutes when the plan is saved.
      await page.getByTestId("exercise-row-0-2").click();
      await page.getByTestId("sets-0-2-value").fill("2");
      await page.getByTestId("exercise-settings-done-0-2").click();
      await expect(page.getByTestId("exercise-row-0-2")).toContainText("2 ×");

      // --- and starting it is one action, not two --------------------------
      // Started straight from the edit, with no save first: the draft says
      // "Not started yet" and offers one primary action, which saves what is
      // on screen and then activates what it saved. Every other spec here
      // saves explicitly before activating, so this is the one place the
      // combined path is exercised against a real server and a real database.
      await expect(page.getByTestId("draft-status")).toContainText("Not started yet");
      await page.getByTestId("activate-cycle").click();
      await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
      await expect(page.getByTestId("today-greeting")).toContainText("Planner");
      // Today is one of the days that were offered, so there is a session on it.
      await expect(page.getByTestId("start-workout")).toBeVisible({ timeout: 20_000 });

      // --- the list says where the cycle came from -------------------------
      await page.goto("/plan");
      const card = page.getByTestId(/^cycle-card-/).first();
      await expect(card).toContainText("Active");
      await expect(card).toContainText("Standard plan");

      // --- and the edit made just before starting is what went live --------
      // The whole point of saving before activating: two sets is what the
      // user last asked for, so two sets is what the cycle begins on.
      await card.click();
      await expect(page.getByTestId("cycle-locked-notice")).toBeVisible();
      await expect(page.getByTestId("exercise-row-0-2")).toContainText("2 ×");

      // --- the name Today greets by is the user's to change ----------------
      await page.goto("/settings");
      await page.getByTestId("account-name").click();
      const nameField = page.getByTestId("account-name-input");
      await expect(nameField).toHaveValue("Planner");
      await nameField.fill("Planner Prime");
      await page.getByTestId("save-account-name").click();
      await expect(page.getByTestId("account-name-input")).toHaveCount(0);
      await expect(page.getByTestId("account-name")).toContainText("Planner Prime", {
        timeout: 20_000,
      });

      await page.goto("/today");
      await expect(page.getByTestId("today-greeting")).toContainText("Planner Prime", {
        timeout: 20_000,
      });
    } finally {
      await authenticator.dispose();
    }
  });

  test("a training max entered in the builder becomes today's opening weight", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Percenter");
      await onboard(page);
      await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 30_000 });
      await expect(page.getByTestId("cycle-form")).toBeVisible();

      // --- a rule is offered only where the exercise can carry it ----------
      // The opening lift's targets change set by set, so no rule can grow it
      // from one repeated target: manual is the only rule on offer.
      await page.getByTestId("exercise-row-0-0").click();
      await page.getByTestId("progression-0-0").click();
      await expect(page.getByTestId("pick-progression-0-0-manual")).toBeVisible();
      await expect(
        page.getByTestId("pick-progression-0-0-double_progression"),
      ).toHaveCount(0);
      // Escape closes the top sheet, so twice returns to the plan itself.
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("exercise-settings")).toHaveCount(0);

      // A bodyweight accessory logs reps and an added load, so there is no
      // weight for a percentage to be taken of. Found by name, not position:
      // each day opens on its best-equipped lift, so where the bodyweight work
      // lands depends on the day.
      const rowIds = await page
        .locator('[data-testid^="exercise-row-"]')
        .filter({ hasText: "Air Squat Variation" })
        .evaluateAll((rows) =>
          rows.map((row) => row.getAttribute("data-testid") ?? ""),
        );
      const accessory = rowIds
        .map((id) => /^exercise-row-(\d+)-(\d+)$/.exec(id))
        .find((match) => match !== null && match[2] !== "0");
      expect(accessory, "a bodyweight accessory in the plan").toBeDefined();
      const at = `${accessory![1]}-${accessory![2]}`;
      await page.getByTestId(`exercise-row-${at}`).click();
      await page.getByTestId(`progression-${at}`).click();
      await expect(page.getByTestId(`pick-progression-${at}-training_max`)).toHaveCount(
        0,
      );
      await expect(
        page.getByTestId(`pick-progression-${at}-double_progression`),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("exercise-settings")).toHaveCount(0);

      // --- so the journey builds its own day around a barbell lift ---------
      // Which is where the rule belongs: a bench press logs a weight, so a
      // share of a maximum has something to be a share of.
      await buildAndActivate(page, {
        reps: 5,
        progression: "training_max",
        trainingMaxKg: 100,
      });

      // --- and the first session opens on 90 % of it, not on nothing -------
      await expect(page.getByTestId("start-workout")).toBeVisible({ timeout: 20_000 });
      await page.getByTestId("start-workout").click();
      await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });

      const row = page.getByTestId(/^set-row-/).first();
      await expect(row).toBeVisible({ timeout: 20_000 });
      const load = row.getByRole("textbox", { name: "Load (kg)" });
      await expect(load).toBeVisible({ timeout: 20_000 });

      // Nothing has been lifted yet, so this weight can only have come from
      // the training max — the engine invents no first load without one.
      await expect(load).toHaveValue("90");
      await expect(page.getByTestId(/^prescription-/).first()).toContainText("First");
    } finally {
      await authenticator.dispose();
    }
  });

  test("leaving a draft with unsaved edits asks first, whichever way out is taken", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Guarded");
      await onboard(page);
      await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 30_000 });
      await expect(page.getByTestId("cycle-form")).toBeVisible();
      const editorUrl = page.url();

      const goal = page.getByTestId("cycle-goal-input");
      await goal.fill("Base building");

      const guard = page.getByTestId("unsaved-guard");
      const keepEditing = page.getByTestId("unsaved-guard-cancel");

      // --- the tab bar ------------------------------------------------------
      await page.getByTestId("nav-stats").click();
      await expect(guard).toBeVisible();
      // Keeping the edits is the focused answer, and nothing has moved.
      await expect(keepEditing).toBeFocused();
      await keepEditing.click();
      await expect(guard).toHaveCount(0);
      await expect(page).toHaveURL(editorUrl);
      await expect(goal).toHaveValue("Base building");

      // --- the header's back link -------------------------------------------
      await page.getByRole("link", { name: "Back to plan" }).click();
      await expect(guard).toBeVisible();
      await keepEditing.click();
      await expect(page).toHaveURL(editorUrl);

      // --- the browser's Back button, which cannot be cancelled -------------
      await page.goBack();
      await expect(guard).toBeVisible();
      await expect(page).toHaveURL(editorUrl);
      await keepEditing.click();
      await expect(goal).toHaveValue("Base building");

      // Asked again every time, not once: the entry Back used is put back.
      await page.goBack();
      await expect(guard).toBeVisible();
      await expect(page).toHaveURL(editorUrl);

      // --- and discarding goes where Back was headed -------------------------
      await page.getByTestId("unsaved-guard-confirm").click();
      await expect(page).not.toHaveURL(editorUrl, { timeout: 20_000 });
    } finally {
      await authenticator.dispose();
    }
  });

  test("a plan saved from the new-plan screen leaves one Back to the screen before it, with nothing asked", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Backtrack");
      await onboard(page);
      await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 30_000 });

      // Clear the generated draft so the list offers the manual builder.
      await page.getByTestId("delete-cycle").click();
      await page.getByTestId("delete-cycle-confirmed").click();
      await expect(page).toHaveURL(/\/plan$/, { timeout: 20_000 });

      await page.getByTestId("new-cycle-link").click();
      await expect(page).toHaveURL(/\/plan\/new$/);
      await expect(page.getByTestId("cycle-form")).toBeVisible();
      await editorDayCount(page);

      await page.getByTestId("cycle-goal-input").fill("Base building");
      await page.getByTestId("day-name-0").fill("Full body A");
      await page.getByTestId("add-exercise-0").click();
      await page.getByTestId("exercise-search-input").fill("Bench Variation 00");
      await page.getByRole("button", { name: /Bench Variation 00/ }).click();
      await expect(page.getByTestId("exercise-row-0-0")).toBeVisible();
      await page.getByTestId("rest-toggle-1").click();

      // Typing put the guard's own entry in front of the page; the save then
      // moves on to the new plan's address and leaves that entry behind it.
      await page.getByTestId("save-cycle").click();
      await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });
      await expect(page.getByTestId("activate-cycle")).toBeVisible();

      // Back lands on the leftover entry, which is stepped over without asking,
      // so the new-plan screen is reached once and not twice.
      await page.goBack();
      await expect(page).toHaveURL(/\/plan\/new$/);
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              typeof (window.history.state as { cyclefitGuardEntry?: unknown } | null)
                ?.cyclefitGuardEntry === "string",
          ),
        )
        .toBe(false);
      await expect(page.getByTestId("unsaved-guard")).toHaveCount(0);

      await page.goBack();
      await expect(page).toHaveURL(/\/plan$/, { timeout: 20_000 });
      await expect(page.getByTestId("unsaved-guard")).toHaveCount(0);
    } finally {
      await authenticator.dispose();
    }
  });

  test("a draft that already existed and was saved again leaves one Back to the screen before it", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Resaved");
      await onboard(page);
      await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 30_000 });
      await expect(page.getByTestId("cycle-form")).toBeVisible();
      const editorUrl = page.url();

      // An edit puts the guard's own entry in front of the page. The save then
      // pushes the address the page is already on, which may drop that entry's
      // tag, and a later Back would meet an untagged leftover and need two taps.
      await page.getByTestId("cycle-goal-input").fill("Base building");
      const [saved] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.request().method() === "PUT" &&
            response.url().includes("/api/cycles/"),
        ),
        page.getByTestId("save-cycle").click(),
      ]);
      expect(saved.ok()).toBe(true);
      await expect(page.getByTestId("unsaved-guard")).toHaveCount(0);

      // Away by a tab, with nothing left to lose, and back again.
      await page.getByTestId("nav-stats").click();
      await expect(page).toHaveURL(/\/stats/, { timeout: 20_000 });
      await expect(page.getByTestId("unsaved-guard")).toHaveCount(0);

      await page.goBack();
      await expect(page).toHaveURL(editorUrl, { timeout: 20_000 });
      await expect(page.getByTestId("cycle-form")).toBeVisible();
      await expect(page.getByTestId("unsaved-guard")).toHaveCount(0);

      // The leftover entry was stepped over, so this Back leaves the editor
      // instead of landing on the same address a second time.
      await page.goBack();
      await expect(page).not.toHaveURL(editorUrl, { timeout: 20_000 });
      await expect(page.getByTestId("unsaved-guard")).toHaveCount(0);
    } finally {
      await authenticator.dispose();
    }
  });

  test("discarding edits on a draft opened cold still leaves the screen", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Coldopen");
      await onboard(page);
      await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 30_000 });
      const editorUrl = page.url();

      // A new tab, as a push notification or a pasted link would open it: the
      // draft is the only entry in its history. (`newPage` + `goto` would leave
      // the blank first page behind it, which is a different situation.)
      const [cold] = await Promise.all([
        page.context().waitForEvent("page"),
        page.evaluate((url) => window.open(url, "_blank"), editorUrl),
      ]);
      try {
        await cold.waitForLoadState();
        await expect(cold.getByTestId("cycle-form")).toBeVisible();
        await cold.getByTestId("cycle-goal-input").fill("Base building");

        const guard = cold.getByTestId("unsaved-guard");
        await cold.goBack();
        await expect(guard).toBeVisible();
        await expect(cold).toHaveURL(editorUrl);

        // There is nowhere behind it to go, so Discard takes the person to
        // Today rather than doing nothing.
        await cold.getByTestId("unsaved-guard-confirm").click();
        await expect(cold).toHaveURL(/\/today/, { timeout: 20_000 });
        await expect(guard).toHaveCount(0);
      } finally {
        await cold.close();
      }
    } finally {
      await authenticator.dispose();
    }
  });

  test("a discarded proposal leaves the manual builder as the way through", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Builder");
      await onboard(page);

      await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 30_000 });

      // --- the proposal can be turned down ---------------------------------
      await page.getByTestId("delete-cycle").click();
      await page.getByTestId("delete-cycle-confirmed").click();
      await expect(page).toHaveURL(/\/plan$/, { timeout: 20_000 });

      // --- which leaves an empty plan offering both routes ------------------
      await expect(page.getByTestId("no-cycles")).toBeVisible();
      await expect(page.getByTestId("generate-cycle")).toBeVisible();
      await expect(page.getByTestId("new-cycle-link")).toContainText("Plan manually");

      await page.getByTestId("new-cycle-link").click();
      await expect(page.getByTestId("cycle-form")).toBeVisible();
      // A manual first plan runs to the same Sunday.
      const manualDayCount = await editorDayCount(page);
      expect(manualDayCount).toBe(
        expectedFirstCycleDays(await page.getByTestId("starts-on-input").inputValue()),
      );
      // Nothing to review: this one is the user's own from the first keystroke.
      await expect(page.getByTestId("draft-banner")).toHaveCount(0);

      await page.getByTestId("cycle-goal-input").fill("Base building");
      await page.getByTestId("day-name-0").fill("Full body A");

      await page.getByTestId("add-exercise-0").click();
      await expect(page.getByTestId("exercise-picker")).toBeVisible();

      // A single character searches nothing: below two, every query returns
      // most of the catalog, which is a slow way to show the user nothing they
      // were looking for.
      await page.getByTestId("exercise-search-input").fill("B");
      await expect(page.getByTestId("picker-empty")).toHaveCount(0);

      await page.getByTestId("exercise-search-input").fill("Bench Variation 00");

      const match = page.getByRole("button", { name: /Bench Variation 00/ });
      await expect(match).toBeVisible({ timeout: 10_000 });
      await match.click();

      await expect(page.getByTestId("exercise-row-0-0")).toBeVisible();

      // Targets live in the exercise's settings sheet, opened from its row.
      await page.getByTestId("exercise-row-0-0").click();
      await page.getByTestId("sets-0-0-value").fill("4");
      await page.getByTestId("rep-min-0-0-value").fill("5");
      await page.getByTestId("rep-max-0-0-value").fill("8");
      await page.getByTestId("progression-0-0").click();
      await page.getByTestId("pick-progression-0-0-double_progression").click();
      await page.getByTestId("exercise-settings-done-0-0").click();
      await expect(page.getByTestId("exercise-row-0-0")).toContainText("4 × 5–8");

      // Days the user does not train are marked rest, not left blank.
      await page.getByTestId("rest-toggle-1").click();

      await page.getByTestId("save-cycle").click();

      // --- saved, and now editable at its own URL --------------------------
      await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });
      await expect(page.getByTestId("activate-cycle")).toBeVisible();

      // --- start it ---------------------------------------------------------
      await page.getByTestId("activate-cycle").click();
      await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });

      // --- and it reads as active, as a record rather than a form ---------
      await page.goto("/plan");
      const card = page.getByTestId(/^cycle-card-/).first();
      await expect(card).toContainText("Active");
      await expect(card).toContainText(`${String(manualDayCount)} days`);

      await card.click();
      await expect(page.getByTestId("cycle-locked-notice")).toBeVisible();
      const runningUrl = page.url();
      // Sessions are logged against these rows; editing them would orphan real
      // training history.
      await expect(page.getByTestId("save-cycle")).toHaveCount(0);

      // --- a second cycle cannot quietly take over ------------------------
      await page.goto("/plan/new");
      await page.getByTestId("save-cycle").click();
      await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });

      // Start is not offered at all: the screen says which plan is running,
      // until when, and goes to it. (The partial unique index still refuses a
      // start that reaches the server anyway.)
      await expect(page.getByTestId("activate-cycle")).toHaveCount(0);
      await expect(page.getByTestId("activate-cycle-top")).toHaveCount(0);
      await expect(page.getByTestId("start-blocked")).toContainText("runs until");
      await page.getByTestId("start-blocked-link").click();
      await expect(page).toHaveURL(runningUrl, { timeout: 20_000 });
    } finally {
      await authenticator.dispose();
    }
  });

  test("a draft holding a hold on a bodyweight move says so at the row and will not start", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Holdcheck");
      await onboard(page);
      await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 30_000 });
      await expect(page.getByTestId("cycle-form")).toBeVisible();
      const cycleId = /\/plan\/([0-9a-f-]{36})/.exec(page.url())?.[1];
      expect(cycleId).toBeDefined();

      // A draft written before the editor held this rule: a bodyweight move
      // planned as a 45-second hold, which no set row of it can record.
      const planted = await withPool(async (pool) => {
        const { rows } = await pool.query<{
          id: string;
          day_offset: number;
          row_index: number;
          name: string;
        }>(
          `select pe.id, wd.day_offset, e.name,
                  (select count(*)::int from planned_exercises earlier
                    where earlier.workout_day_id = pe.workout_day_id
                      and earlier.position < pe.position) as row_index
             from planned_exercises pe
             join workout_days wd on wd.id = pe.workout_day_id
             join exercises e on e.id = pe.exercise_id
            where wd.cycle_id = $1 and e.modality = 'bodyweight'
            order by wd.day_offset, pe.position
            limit 1`,
          [cycleId],
        );
        const row = rows[0];
        if (row === undefined)
          throw new Error("the generated draft has no bodyweight row");
        await pool.query(
          `update planned_exercises
              set rep_min = null, rep_max = null, planned_sets = null,
                  target_load_kg = null, target_duration_seconds = 45,
                  progression_strategy = 'manual', progression_config = null
            where id = $1`,
          [row.id],
        );
        return row;
      });

      await page.reload();
      await expect(page.getByTestId("cycle-form")).toBeVisible();
      const at = `${String(planted.day_offset)}-${String(planted.row_index)}`;
      const message = `Day ${String(planted.day_offset + 1)}, ${planted.name}: this exercise is planned by reps, not time.`;

      // It opens as it was stored, with the reason beside the row.
      await expect(page.getByTestId(`exercise-error-${at}`)).toHaveText(message);
      await expect(page.getByTestId(`exercise-row-${at}`)).toContainText("45 s");

      // Start lists it and takes the person to it; nothing is sent.
      await page.getByTestId("activate-cycle").click();
      await expect(page.getByTestId("plan-problem-0")).toHaveText(message);
      await expect(page.getByTestId(`exercise-row-${at}`)).toBeFocused();
      const status = await withPool(async (pool) => {
        const { rows } = await pool.query<{ status: string }>(
          "select status from training_cycles where id = $1",
          [cycleId],
        );
        return rows[0]?.status;
      });
      expect(status).toBe("draft");

      // Switching the row to the kind it records clears the reason.
      await page.getByTestId(`exercise-row-${at}`).click();
      await page.getByTestId(`pick-target-mode-${at}-reps`).click();
      await page.getByTestId(`exercise-settings-done-${at}`).click();
      await expect(page.getByTestId(`exercise-error-${at}`)).toHaveCount(0);
    } finally {
      await authenticator.dispose();
    }
  });

  test("on a notched phone the day bar sits under the header, then sticks under the status bar", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Notched");
      await onboard(page);
      await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 30_000 });
      await page.setViewportSize(NOTCHED_PHONE);
      await notchTheTop(page);
      expect(await topInset(page)).toBe(NOTCH);

      const bar = page.getByTestId("day-jump");
      const back = page.getByRole("link", { name: "Back to plan" });
      await expect(bar).toBeVisible();
      await expect(back).toBeVisible();

      // At rest the bar starts below the header's Back control, never over it.
      const backBox = await back.boundingBox();
      const restingBar = await bar.boundingBox();
      if (backBox === null || restingBar === null)
        throw new Error("the header and the bar have to be laid out");
      expect(restingBar.y).toBeGreaterThanOrEqual(backBox.y + backBox.height);
      // Nothing else sits on top of the Back control either.
      const atBack = await page.evaluate(
        ({ x, y }) =>
          document.elementFromPoint(x, y)?.closest("a")?.getAttribute("aria-label"),
        { x: backBox.x + backBox.width / 2, y: backBox.y + backBox.height / 2 },
      );
      expect(atBack).toBe("Back to plan");

      // Scrolled, it sticks just under the status bar, clear of the notch.
      await page.evaluate(() => window.scrollTo(0, 1200));
      await expect
        .poll(async () => Math.round((await bar.boundingBox())?.y ?? -1))
        .toBe(NOTCH);
    } finally {
      await authenticator.dispose();
    }
  });
});
