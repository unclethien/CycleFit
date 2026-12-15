import { expect, test } from "@playwright/test";
import type { Page, Response, Route } from "@playwright/test";
import { Pool } from "pg";

import { formatMoveDate } from "../src/features/cycles/move-date";
import { register } from "./support/auth";
import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import { editorDayCount, seedEarlierCycle } from "./support/cycle-journey";
import {
  fillAboutYou,
  fillEquipment,
  fillYourWeek,
  submitOnboarding,
} from "./support/onboarding";
import { E2E_DATABASE_URL, resetIdentity } from "./support/reset-database";
import { openPlanChange, openPlanChangeMenu } from "./support/plan-change";
import { addVirtualAuthenticator } from "./support/virtual-authenticator";

/**
 * The plan controls and the coach entry points, against the real standalone
 * server: PRODUCT_SPEC.md §27 journeys 26, 27 and 29, and phase 4 of
 * plans/260907-1605-ai-coach-and-plan-controls.
 *
 * `ENABLE_AI` is pinned false for this instance (playwright.config.ts), which
 * is deliberate here rather than a limitation: it is the deployment shape the
 * product spec requires to keep working, and it is the only shape a browser
 * journey can assert without calling a model. The conversation itself — a
 * question answered, a proposal approved — needs a gateway in the server
 * process and is not covered by this file.
 *
 * One at a time (`workers: 1`, not fully parallel), and each test registers its
 * own user: registration is invite-only after the first user, so the identity
 * reset has to run before EACH test and a journey spanning several screens has
 * to live in one test. Not serial mode: the journeys are independent, so one
 * failing must not stop the rest from running and reporting.
 */

test.describe.configure({ timeout: 180_000 });

/** Cycles start on "today" in the profile's zone; pin the browser to it. */
test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.planControls),
});

const WEEKDAY_COUNT = 7;
const ALL_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];

/** The civil date `offset` days after a plan's start, as the swap picker names it. */
function planDate(startsOn: string, offset: number): string {
  const date = new Date(`${startsOn}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

test.beforeEach(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
  } finally {
    await pool.end();
  }
});

/**
 * Onboarding with an explicit set of available weekdays.
 *
 * The set matters to these journeys: the rest-day move refuses to land a
 * workout on a day the profile says is unavailable without an explicit
 * exception, so a test that wants that branch asks for a narrow set and one
 * that does not asks for all seven.
 */
async function onboard(page: Page, weekdays: number[]): Promise<void> {
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  await fillAboutYou(page);
  await fillYourWeek(page, { weekdays });
  await fillEquipment(page);
  await submitOnboarding(page);
  // Saving plans a first cycle from the starter template and opens it. These
  // journeys build their own instead, so that draft is left where it is.
  await expect(page).toHaveURL(/\/plan\//, { timeout: 30_000 });
}

/** Adds the first offered exercise to a day, through the picker. */
async function addExercise(page: Page, dayIndex: number): Promise<void> {
  await page.getByTestId(`add-exercise-${String(dayIndex)}`).click();
  await page.getByTestId("exercise-search-input").fill("Variation");
  const offered = page.getByTestId(/^pick-exercise-/).first();
  await expect(offered).toBeVisible({ timeout: 10_000 });
  await offered.click();
  await expect(page.getByTestId(`exercise-row-${String(dayIndex)}-0`)).toBeVisible();
}

/**
 * A cycle whose first days are the named workouts and whose remaining days are
 * rest, activated so that day 0 is today.
 *
 * Returns the cycle's id and the start date the server gave it, so a journey
 * can prove afterwards that a move changed the schedule and not the dates.
 *
 * A first cycle runs to the first Sunday at least 13 days out, so its length and its plan weeks
 * follow the weekday the suite runs on. `regularCycle` puts a finished cycle
 * behind the user first, which makes this one fourteen days with weeks from
 * today, for the journeys that take a rest day from later in today's week.
 */
async function buildAndActivate(
  page: Page,
  dayNames: string[],
  options: { regularCycle?: boolean } = {},
): Promise<{ cycleId: string; startsOn: string }> {
  /*
   * Onboarding leaves its generated proposal open, and these journeys build
   * their own cycle instead. Discarding it is not tidiness: a leftover draft is
   * what a replacement planner reuses rather than planning a new one, which
   * would make the reset journey below assert against the wrong artifact.
   */
  await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });
  await page.getByTestId("delete-cycle").click();
  await page.getByTestId("delete-cycle-confirmed").click();
  await expect(page).toHaveURL(/\/plan$/, { timeout: 20_000 });

  if (options.regularCycle === true) await seedEarlierCycle();

  await page.goto("/plan/new");
  await expect(page.getByTestId("cycle-form")).toBeVisible();
  await page.getByTestId("cycle-goal-input").fill("Base building");

  for (const [dayIndex, name] of dayNames.entries()) {
    await page.getByTestId(`day-name-${String(dayIndex)}`).fill(name);
    await addExercise(page, dayIndex);
  }

  /*
   * A blank plan's days are all workout days, empty ones included, so the rest
   * days a rotation needs have to be asked for explicitly. Without this the
   * plan has no rest day anywhere and every journey below fails on the same
   * unrelated reason.
   */
  const dayCount = await editorDayCount(page);
  for (let dayIndex = dayNames.length; dayIndex < dayCount; dayIndex += 1) {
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

  // Activation is what fixes the dates, so read them afterwards.
  await page.goto(`/plan/${cycleId}`);
  const startsOn = (await page
    .getByTestId("starts-on-value")
    .getAttribute("datetime"))!;
  await page.goto("/today");

  return { cycleId, startsOn };
}

test.describe("plan controls in a browser", () => {
  test("taking rest today brings the nearest rest day forward and moves the workouts", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Rester");
      await onboard(page, ALL_WEEKDAYS);
      const { cycleId, startsOn } = await buildAndActivate(
        page,
        ["Full body A", "Full body B"],
        { regularCycle: true },
      );

      // --- today has a session, and offers the control ---------------------
      await expect(page.getByTestId("today-workout")).toBeVisible({
        timeout: 20_000,
      });
      await page.getByTestId("rest-today-preview").click();

      // --- which previews the exact moves before anything is applied -------
      await expect(page.getByTestId("rest-today-review")).toBeVisible({
        timeout: 20_000,
      });
      const moves = page.getByTestId("rest-today-moves");
      await expect(moves).toContainText("Full body A");
      await expect(moves).toContainText("Full body B");
      // Day 2 is the nearest rest day and every weekday is available, so there
      // is no exception to confirm.
      await expect(page.getByTestId("rest-today-acknowledge")).toHaveCount(0);

      await page.getByTestId("rest-today-confirm").click();

      /*
       * Today becomes the rest day without a reload — and that is the only
       * confirmation to assert on: the control's own "Rest day taken" line
       * lives inside the workout card, which the refreshed snapshot replaces
       * with the rest card. The message the user keeps is the toast.
       */
      await expect(page.getByTestId("today-workout-rest")).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByTestId("rest-today-preview")).toHaveCount(0);

      // --- and the plan kept its order, its identity and its dates ---------
      await page.goto(`/plan/${cycleId}`);
      await expect(page.getByTestId("day-card-0")).toContainText("Rest day");
      await expect(page.getByTestId("day-name-1")).toHaveText("Full body A");
      await expect(page.getByTestId("day-name-2")).toHaveText("Full body B");
      await expect(page.getByTestId("day-card-3")).toContainText("Rest day");
      expect(await page.getByTestId("starts-on-value").getAttribute("datetime")).toBe(
        startsOn,
      );
    } finally {
      await authenticator.dispose();
    }
  });

  test("a move onto a day the user does not train needs an explicit exception", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Guarded");

      /*
       * Two workouts on days 0 and 1 move onto days 1 and 2, so the weekday two
       * days from now is the one the move needs. Leaving it out of the profile
       * makes the exception branch deterministic whichever day the suite runs.
       */
      const today = await page.evaluate(() => new Date().getDay());
      const available = [today, (today + 1) % WEEKDAY_COUNT];
      const unavailable = (today + 2) % WEEKDAY_COUNT;
      await onboard(page, available);
      await buildAndActivate(page, ["Full body A", "Full body B"], {
        regularCycle: true,
      });

      await expect(page.getByTestId("today-workout")).toBeVisible({
        timeout: 20_000,
      });
      await page.getByTestId("rest-today-preview").click();
      await expect(page.getByTestId("rest-today-review")).toBeVisible({
        timeout: 20_000,
      });

      // --- the day is named, and confirming is refused until it is accepted -
      const review = page.getByTestId("rest-today-review");
      await expect(review).toContainText("a day you usually do not train");
      const confirm = page.getByTestId("rest-today-confirm");
      await expect(confirm).toBeDisabled();

      await page.getByTestId("rest-today-acknowledge").click();
      await expect(confirm).toBeEnabled();
      await confirm.click();

      await expect(page.getByTestId("today-workout-rest")).toBeVisible({
        timeout: 20_000,
      });
      // The exception was the user's, not the app's: the weekday it needed is
      // still absent from the profile.
      expect(available).not.toContain(unavailable);
    } finally {
      await authenticator.dispose();
    }
  });

  test("a plan week with no later rest day says so instead of moving anything", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Booked");
      await onboard(page, ALL_WEEKDAYS);
      // Seven workouts from today fill the rest of today's plan week, whether
      // that is a whole week or a first cycle's shorter lead-in, so there is
      // nothing to bring forward without crossing into the next one.
      const { cycleId } = await buildAndActivate(page, [
        "Day one",
        "Day two",
        "Day three",
        "Day four",
        "Day five",
        "Day six",
        "Day seven",
      ]);

      await expect(page.getByTestId("today-workout")).toBeVisible({
        timeout: 20_000,
      });
      await page.getByTestId("rest-today-preview").click();

      await expect(page.getByTestId("rest-today-error")).toContainText(
        "There is no later rest day in this plan week to bring forward.",
      );
      // Nothing was reviewed, so nothing could be applied.
      await expect(page.getByTestId("rest-today-review")).toHaveCount(0);

      await page.goto(`/plan/${cycleId}`);
      await expect(page.getByTestId("day-name-0")).toHaveText("Day one");
      await expect(page.getByTestId("day-name-6")).toHaveText("Day seven");
    } finally {
      await authenticator.dispose();
    }
  });

  test("the current plan stays live until a replacement is approved", async ({
    page,
    context,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Restarter");
      await onboard(page, ALL_WEEKDAYS);
      const { cycleId } = await buildAndActivate(page, ["Full body A"]);

      await page.goto(`/plan/${cycleId}`);
      await openPlanChange(page, "plan-change-reset");
      await page.getByTestId("reset-plan-begin").click();

      // --- the first step promises the plan is still the live one ----------
      const confirm = page.getByTestId("reset-plan-confirm");
      await expect(confirm).toBeVisible({ timeout: 20_000 });
      await expect(confirm).toContainText("stays in place until you approve");

      // --- and backing out leaves it exactly there -------------------------
      await page.getByTestId("reset-plan-keep").click();
      await expect(page.getByTestId("reset-plan-begin")).toBeVisible({
        timeout: 20_000,
      });

      // --- second time through, a replacement is drafted for review --------
      await page.getByTestId("reset-plan-begin").click();
      await expect(page.getByTestId("reset-plan-confirm")).toBeVisible({
        timeout: 20_000,
      });
      await page.getByTestId("reset-plan-draft").click();

      const approve = page.getByTestId("reset-plan-approve");
      await expect(approve).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("reset-plan-summary")).toBeVisible();
      await expect(approve).toContainText("Starter template");
      // No model behind this deployment, so there is no second opinion to ask.
      await expect(page.getByTestId("reset-plan-redraft")).toHaveCount(0);

      // --- while the drafted replacement is still only a draft -------------
      const reviewHref = await page
        .getByTestId("reset-plan-review")
        .getAttribute("href");
      const replacementId = reviewHref!.split("/plan/")[1]!;
      expect(replacementId).not.toBe(cycleId);

      const list = await context.newPage();
      try {
        await list.goto("/plan");
        await expect(list.getByTestId(`cycle-status-${cycleId}`)).toHaveText("Active");
        await expect(list.getByTestId(`cycle-status-${replacementId}`)).toHaveText(
          "Draft",
        );
      } finally {
        await list.close();
      }

      // --- approving is what swaps them, in one step -----------------------
      await page.getByTestId("reset-plan-approve-button").click();
      await expect(page).toHaveURL(new RegExp(`/plan/${replacementId}`), {
        timeout: 30_000,
      });

      await page.goto("/plan");
      await expect(page.getByTestId(`cycle-status-${replacementId}`)).toHaveText(
        "Active",
      );
      await expect(page.getByTestId(`cycle-status-${cycleId}`)).not.toHaveText(
        "Active",
      );
    } finally {
      await authenticator.dispose();
    }
  });

  test("a started workout closes both controls and says why", async ({ page }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Started");
      await onboard(page, ALL_WEEKDAYS);
      const { cycleId } = await buildAndActivate(page, ["Full body A", "Full body B"]);

      await expect(page.getByTestId("today-workout")).toBeVisible({
        timeout: 20_000,
      });
      await page.getByTestId("start-workout").click();
      await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });

      // --- the reset explains the block rather than hiding ------------------
      await page.goto(`/plan/${cycleId}`);
      await openPlanChange(page, "plan-change-reset");
      await page.getByTestId("reset-plan-begin").click();
      await expect(page.getByTestId("reset-plan-error")).toContainText(
        "Finish or abandon the workout in progress",
      );
      await expect(page.getByTestId("reset-plan-confirm")).toHaveCount(0);

      // --- and today offers no move for a workout that is under way ---------
      await page.goto("/today");
      await expect(page.getByTestId("today-workout-active")).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByTestId("rest-today-preview")).toHaveCount(0);
      // The workout itself is untouched and still resumable.
      await expect(page.getByTestId("resume-workout")).toBeVisible();

      /*
       * The interface is not the guard. This is the same signed-in session
       * calling the endpoint directly with a request id nobody recorded — the
       * shape a hand-rolled approval would take — and it has to be refused on
       * its own, without the screen's help.
       */
      const forged = await page.request.post(`/api/cycles/${cycleId}/changes/apply`, {
        data: {
          requestId: "01936b3c-0000-7000-8000-0000000000ff",
          expectedRevision: 1,
          contextHash: "0".repeat(64),
          acknowledgeAvailabilityException: false,
        },
      });
      expect(forged.ok()).toBe(false);
      expect(forged.status()).toBeLessThan(500);
    } finally {
      await authenticator.dispose();
    }
  });

  test("two tabs reviewing the same move apply it once", async ({ page, context }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Doubled");
      await onboard(page, ALL_WEEKDAYS);
      const { cycleId } = await buildAndActivate(page, ["Full body A", "Full body B"], {
        regularCycle: true,
      });

      await expect(page.getByTestId("today-workout")).toBeVisible({
        timeout: 20_000,
      });

      // --- both tabs review the same move, before either applies it --------
      const second = await context.newPage();
      try {
        await second.goto("/today");
        await expect(second.getByTestId("today-workout")).toBeVisible({
          timeout: 20_000,
        });

        await page.getByTestId("rest-today-preview").click();
        await expect(page.getByTestId("rest-today-review")).toBeVisible({
          timeout: 20_000,
        });
        await second.getByTestId("rest-today-preview").click();
        await expect(second.getByTestId("rest-today-review")).toBeVisible({
          timeout: 20_000,
        });

        /*
         * The stale window, held open. The first tab's approval refreshes the
         * snapshot, and that commit is broadcast to every tab sharing the
         * device's IndexedDB — so the second tab learns today is now a rest
         * day and takes its review down before it can be confirmed. That is
         * the app converging, not a bug, but it closes the window this journey
         * is about: a tab that approves before the broadcast lands.
         *
         * The snapshot read is answered through the service worker, which
         * `page.route` never sees, and the worker's request belongs to no tab;
         * so the hold is on the context, covers only that GET, and lasts only
         * until the second tab has been refused. Both approvals still go to
         * the real server.
         */
        const heldSnapshots: Promise<void>[] = [];
        let releaseSnapshots!: () => void;
        const snapshotGate = new Promise<void>((resolve) => {
          releaseSnapshots = resolve;
        });
        let firstHeld!: () => void;
        const snapshotHeld = new Promise<void>((resolve) => {
          firstHeld = resolve;
        });
        const isSnapshotRead = (url: URL): boolean =>
          url.pathname === "/api/workouts/snapshot";
        const holdSnapshotRead = (route: Route): Promise<void> => {
          if (route.request().method() !== "GET") return route.fallback();
          const continued = snapshotGate.then(() => route.continue());
          heldSnapshots.push(continued);
          firstHeld();
          return continued;
        };
        const isApply = (response: Response): boolean =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === `/api/cycles/${cycleId}/changes/apply`;
        const isRefusedPlanChange = (response: Response): boolean =>
          response.request().method() === "POST" &&
          new RegExp(`^/api/cycles/${cycleId}/changes(/apply)?$`).test(
            new URL(response.url()).pathname,
          ) &&
          !response.ok();

        await context.route(isSnapshotRead, holdSnapshotRead);
        try {
          // --- the first one wins -------------------------------------------
          const firstApplied = page.waitForResponse(isApply, { timeout: 20_000 });
          await page.getByTestId("rest-today-confirm").click();
          expect((await firstApplied).status()).toBe(200);
          // A snapshot read has been held, and every later one is too, so no
          // refresh can commit and broadcast the move to the second tab;
          // without a held read the window was never proven open. The second
          // tab's confirm reads only its local queue before posting, so nothing
          // it needs waits behind this hold.
          let noneHeld: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([
            snapshotHeld,
            new Promise<never>((_, reject) => {
              noneHeld = setTimeout(() => {
                reject(new Error("the first tab's snapshot refresh was never held"));
              }, 20_000);
            }),
          ]).finally(() => {
            clearTimeout(noneHeld);
          });

          // --- and the second is refused rather than applied again ----------
          const secondRefused = second.waitForResponse(isRefusedPlanChange, {
            timeout: 20_000,
          });
          await second.getByTestId("rest-today-confirm").click();
          // Refused as stale, not rate-limited or malformed.
          expect((await secondRefused).status()).toBe(409);
          await expect(second.getByTestId("rest-today-error")).toBeVisible({
            timeout: 20_000,
          });
        } finally {
          releaseSnapshots();
          await Promise.allSettled(heldSnapshots);
          await context.unroute(isSnapshotRead, holdSnapshotRead);
        }

        // Released, the first tab's refresh lands and shows the move.
        await expect(page.getByTestId("today-workout-rest")).toBeVisible({
          timeout: 20_000,
        });
      } finally {
        await second.close();
      }

      // --- the plan moved exactly once -------------------------------------
      await page.goto(`/plan/${cycleId}`);
      await expect(page.getByTestId("day-card-0")).toContainText("Rest day");
      await expect(page.getByTestId("day-name-1")).toHaveText("Full body A");
      await expect(page.getByTestId("day-name-2")).toHaveText("Full body B");
      await expect(page.getByTestId("day-card-3")).toContainText("Rest day");
    } finally {
      await authenticator.dispose();
    }
  });

  test("swapping two exact dates exchanges those two days and no others", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Swapper");
      await onboard(page, ALL_WEEKDAYS);
      const { cycleId, startsOn } = await buildAndActivate(page, [
        "Full body A",
        "Full body B",
      ]);

      // Day 1's workout and day 8's rest day: a cross-week pair, which is the
      // case the rest-day rotation cannot express at all.
      const first = planDate(startsOn, 1);
      const second = planDate(startsOn, 8);

      await page.goto(`/plan/${cycleId}`);
      await openPlanChange(page, "plan-change-swap");
      await expect(page.getByTestId("swap-days")).toBeVisible({ timeout: 20_000 });

      // --- nothing to preview until both dates are named -------------------
      await expect(page.getByTestId("swap-days-preview")).toBeDisabled();

      await page.getByTestId("swap-first").click();
      await page.getByTestId(`pick-swap-first-${first}`).click();
      await page.getByTestId("swap-second").click();
      await page.getByTestId(`pick-swap-second-${second}`).click();

      await page.getByTestId("swap-days-preview").click();

      // --- the preview states both directions, not just the one asked for --
      await expect(page.getByTestId("swap-days-review")).toBeVisible({
        timeout: 20_000,
      });
      // Said from the plan's today, which onboarding set to this browser's zone.
      const today = await page.evaluate(() => {
        const now = new Date();
        return new Date(now.getTime() - now.getTimezoneOffset() * 60_000)
          .toISOString()
          .slice(0, 10);
      });
      const [from, to] = [formatMoveDate(first, today), formatMoveDate(second, today)];
      const moves = page.getByTestId("swap-days-moves");
      await expect(moves).toContainText(`Full body B: ${from} → ${to}`);
      await expect(moves).toContainText(`Rest day: ${to} → ${from}`);
      // Every weekday is available and neither date has passed, so there is no
      // exception to confirm and no workout sent backwards.
      await expect(page.getByTestId("swap-days-acknowledge")).toHaveCount(0);
      await expect(page.getByTestId("swap-lands-in-past")).toHaveCount(0);

      await page.getByTestId("swap-days-confirm").click();
      await expect(page.getByTestId("swap-days-done")).toContainText(
        "Nothing else moved.",
        { timeout: 20_000 },
      );

      // --- the two days traded dates and the other twelve did not ----------
      await page.goto(`/plan/${cycleId}`);
      await expect(page.getByTestId("day-name-0")).toHaveText("Full body A");
      await expect(page.getByTestId("day-card-1")).toContainText("Rest day");
      await expect(page.getByTestId("day-name-8")).toHaveText("Full body B");
      await expect(page.getByTestId("day-card-7")).toContainText("Rest day");
      // The plan's own dates are untouched: a swap moves days, not the cycle.
      expect(await page.getByTestId("starts-on-value").getAttribute("datetime")).toBe(
        startsOn,
      );
    } finally {
      await authenticator.dispose();
    }
  });

  /**
   * The whole point of the offline persistence work, end to end.
   *
   * The Plan screen mounts no snapshot query — that lives on Today and Workout
   * — so an approval here used to invalidate a query nobody had mounted, fetch
   * nothing and write nothing. The device then kept its pre-swap copy, and the
   * only way to see that is to take the network away and open Today.
   *
   * Today is swapped into a rest day deliberately: the two cards are different
   * elements, so "the offline copy did not update" fails visibly instead of
   * hiding behind a plan that looks similar either way.
   */
  test("a swap approved from the plan screen is on the device when it goes offline", async ({
    page,
    context,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Swapoffline");
      await onboard(page, ALL_WEEKDAYS);
      const { cycleId, startsOn } = await buildAndActivate(page, [
        "Full body A",
        "Full body B",
      ]);

      // The worker has to be in control BEFORE the network goes away, or the
      // offline navigation later has no shell to render at all.
      await page.evaluate(async () => {
        const registration = await navigator.serviceWorker.ready;
        if (registration.active === null) throw new Error("no active service worker");
      });

      // Today is a workout, and the device is caught up.
      await expect(page.getByTestId("today-workout")).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByTestId("today-status")).toHaveAttribute(
        "data-sync",
        "saved",
        { timeout: 30_000 },
      );

      // --- swap today with a later rest day, from the plan screen ----------
      const today = planDate(startsOn, 0);
      const restDay = planDate(startsOn, 8);

      await page.goto(`/plan/${cycleId}`);
      await openPlanChange(page, "plan-change-swap");
      await expect(page.getByTestId("swap-days")).toBeVisible({ timeout: 20_000 });
      await page.getByTestId("swap-first").click();
      await page.getByTestId(`pick-swap-first-${today}`).click();
      await page.getByTestId("swap-second").click();
      await page.getByTestId(`pick-swap-second-${restDay}`).click();
      await page.getByTestId("swap-days-preview").click();
      await expect(page.getByTestId("swap-days-review")).toBeVisible({
        timeout: 20_000,
      });
      await page.getByTestId("swap-days-confirm").click();
      await expect(page.getByTestId("swap-days-done")).toContainText(
        "Nothing else moved.",
        { timeout: 20_000 },
      );

      /*
       * "Done" is not "downloaded".
       *
       * The control says it is done as soon as the server has applied the swap,
       * and only then awaits the download — so asserting on that text, or on a
       * warning that has not been written yet, would both pass while the plan
       * was still on the wire. The picker is the honest signal: it is disabled
       * for as long as the guard is running, and the guard does not finish
       * until the device either holds the swapped plan or has said it does not.
       */
      await expect(page.getByTestId("swap-days-picker")).toBeEnabled({
        timeout: 30_000,
      });
      // Now the absence of a warning means something: the attempt is over.
      await expect(page.getByTestId("swap-days-offline-stale")).toHaveCount(0);

      // --- airplane mode, then a cold start on Today -----------------------
      await context.setOffline(true);
      await page.close();
      const reopened = await context.newPage();
      await reopened.goto("/today");

      /*
       * Rendered from IndexedDB through the precached shell: no request in this
       * navigation could have succeeded. Before the swap was persisted this was
       * the workout card, because the device still held the plan from before
       * the approval.
       */
      await expect(reopened.getByTestId("today-workout-rest")).toBeVisible({
        timeout: 30_000,
      });
      await expect(reopened.getByTestId("today-workout")).toHaveCount(0);
    } finally {
      await authenticator.dispose();
    }
  });

  test("a started day is never offered for a swap, and the screen says why", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Swapstarted");
      await onboard(page, ALL_WEEKDAYS);
      const { cycleId, startsOn } = await buildAndActivate(page, [
        "Full body A",
        "Full body B",
      ]);

      // Today's workout is started, so day 0 can never be exchanged again.
      await expect(page.getByTestId("today-workout")).toBeVisible({
        timeout: 20_000,
      });
      await page.getByTestId("start-workout").click();
      await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });

      /*
       * The start is queued on the device before it is sent, and the plan page
       * is rendered on the server. Waiting for the queue to drain is what makes
       * the two agree: without it this asserts on whichever of the two won a
       * race, and the swap control would be read before the session it is
       * supposed to have seen ever reached the database.
       */
      await page.goto("/today");
      await expect(page.getByTestId("today-status")).toHaveAttribute(
        "data-sync",
        "saved",
        { timeout: 30_000 },
      );

      await page.goto(`/plan/${cycleId}`);
      await openPlanChange(page, "plan-change-swap");
      await expect(page.getByTestId("swap-days")).toBeVisible({ timeout: 20_000 });
      // Explained rather than silently missing from the list.
      await expect(page.getByTestId("swap-days-started")).toContainText(
        "already been started",
      );

      await page.getByTestId("swap-first").click();
      await expect(
        page.getByTestId(`pick-swap-first-${planDate(startsOn, 0)}`),
      ).toHaveCount(0);
      // The rest of the cycle is still on offer.
      await expect(
        page.getByTestId(`pick-swap-first-${planDate(startsOn, 1)}`),
      ).toBeVisible();
    } finally {
      await authenticator.dispose();
    }
  });

  test("a trained plan can be ended and a new one started in its place", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Ender");
      await onboard(page, ALL_WEEKDAYS);
      const { cycleId } = await buildAndActivate(page, ["Full body A"]);

      await expect(page.getByTestId("today-workout")).toBeVisible({
        timeout: 20_000,
      });
      await page.getByTestId("start-workout").click();
      await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });

      // --- a workout under way holds the plan, and the screen says why ------
      await page.goto(`/plan/${cycleId}`);
      await openPlanChange(page, "plan-end-begin");
      await page.getByTestId("plan-end-confirmed").click();
      await expect(page.getByTestId("plan-exit-error")).toContainText(
        "workout in progress",
      );

      // --- once it is finished the plan can be ended, but not deleted -------
      await page.goto("/today");
      await page.getByTestId("resume-workout").click();
      await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });
      await page.getByTestId("finish-workout").click();
      await page.getByTestId("finish-session").click();
      await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });

      await page.goto(`/plan/${cycleId}`);
      await openPlanChangeMenu(page);
      await expect(page.getByTestId("plan-end-begin")).toBeVisible();
      await expect(page.getByTestId("plan-delete-begin")).toHaveCount(0);
      await page.getByTestId("plan-end-begin").click();
      await expect(page.getByTestId("plan-end-confirm")).toContainText(
        "won't get a review",
      );
      await page.getByTestId("plan-end-confirmed").click();
      await expect(page).toHaveURL(/\/plan$/, { timeout: 20_000 });
      await expect(page.getByTestId(`cycle-status-${cycleId}`)).toHaveText("Archived");

      // --- nothing is planned today until a new plan starts -----------------
      await page.goto("/today");
      await expect(page.getByTestId("today-workout-none")).toBeVisible({
        timeout: 20_000,
      });

      await page.goto("/plan/new");
      await expect(page.getByTestId("cycle-form")).toBeVisible();
      await page.getByTestId("cycle-goal-input").fill("Fresh start");
      await page.getByTestId("day-name-0").fill("Full body B");
      await addExercise(page, 0);
      await page.getByTestId("save-cycle").click();
      await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });
      const nextId = page.url().split("/plan/")[1]!;
      expect(nextId).not.toBe(cycleId);
      await page.getByTestId("activate-cycle").click();
      await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });

      await page.goto("/plan");
      await expect(page.getByTestId(`cycle-status-${nextId}`)).toHaveText("Active");
      await expect(page.getByTestId(`cycle-status-${cycleId}`)).toHaveText("Archived");
    } finally {
      await authenticator.dispose();
    }
  });

  test("a plan nobody trained on can be deleted outright", async ({ page }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Deleter");
      await onboard(page, ALL_WEEKDAYS);
      const { cycleId } = await buildAndActivate(page, ["Full body A"]);

      await page.goto(`/plan/${cycleId}`);
      await openPlanChange(page, "plan-delete-begin");
      await expect(page.getByTestId("plan-delete-confirm")).toContainText(
        "can't be undone",
      );
      await page.getByTestId("plan-delete-confirmed").click();
      await expect(page).toHaveURL(/\/plan$/, { timeout: 20_000 });
      await expect(page.getByTestId(`cycle-status-${cycleId}`)).toHaveCount(0);

      await page.goto("/today");
      await expect(page.getByTestId("today-workout-none")).toBeVisible({
        timeout: 20_000,
      });
    } finally {
      await authenticator.dispose();
    }
  });

  test("with no model behind the deployment the coach says so and the rest still works", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Deterministic");
      await onboard(page, ALL_WEEKDAYS);
      const { cycleId } = await buildAndActivate(page, ["Full body A"]);

      // --- no entry point anywhere: it would only open a closed screen -----
      await expect(page.getByTestId("today-workout")).toBeVisible({
        timeout: 20_000,
      });
      // Not even the floating one, which is on every screen where a model exists.
      await expect(page.getByTestId("coach-bubble")).toHaveCount(0);

      await page.goto("/plan");
      await expect(page.getByTestId(/^cycle-card-/).first()).toBeVisible();
      await expect(page.getByTestId("plan-coach-entry")).toHaveCount(0);
      await expect(page.getByTestId("coach-bubble")).toHaveCount(0);

      await page.goto(`/plan/${cycleId}`);
      await expect(page.getByTestId("cycle-coach-entry")).toHaveCount(0);

      // --- the route itself is honest rather than broken -------------------
      await page.goto("/coach");
      await expect(page.getByTestId("coach-disclosure")).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByTestId("coach-unavailable")).toContainText(
        "is switched off on this server",
      );
      /*
       * The composer stays on screen but refuses input, and the live status
       * says why. An absent box would leave the screen looking broken; a
       * working one would take a question nobody can answer.
       */
      await expect(page.getByTestId("coach-input")).toBeDisabled();
      await expect(page.getByTestId("coach-send")).toBeDisabled();
      await expect(page.getByTestId("coach-status")).toContainText(
        "Questions are closed while",
      );

      // --- and the deterministic half of the product is unaffected ---------
      await page.goto("/today");
      await expect(page.getByTestId("rest-today-preview")).toBeVisible({
        timeout: 20_000,
      });
      await page.getByTestId("start-workout").click();
      await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });
      await expect(page.getByTestId(/^set-row-/).first()).toBeVisible({
        timeout: 20_000,
      });
    } finally {
      await authenticator.dispose();
    }
  });
});

/**
 * The instance with the model stub behind it (playwright.config.ts). Both
 * servers are always up; this file is run by the project whose base URL is the
 * one with no model, so the journey below points its browser at the other.
 */
const AI_BASE_URL = `http://localhost:${String(process.env.E2E_AI_PORT ?? 3101)}`;
const STUB = `http://localhost:${String(process.env.MODEL_STUB_PORT ?? 3199)}`;

/** What the model stub answers with from now on. */
async function useScenario(kind: string): Promise<void> {
  const response = await fetch(`${STUB}/__scenario`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind }),
  });
  if (!response.ok) throw new Error("the model stub refused the scenario");
}

test.describe("rewriting the days ahead with a model", () => {
  test.use({ baseURL: AI_BASE_URL });

  test("the planner redraws the workouts after today and the day already trained stays as it was", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      // Onboarding asks the model for a first cycle; an answer that is not a
      // plan sends it to the template, and nothing here depends on that plan.
      await useScenario("not_json");
      await register(page, "Rewriter");
      await onboard(page, ALL_WEEKDAYS);
      const { cycleId } = await buildAndActivate(page, ["Push", "Pull", "Legs"], {
        regularCycle: true,
      });

      // --- today's workout is opened and finished, so it is history ---------
      await expect(page.getByTestId("today-workout")).toBeVisible({
        timeout: 20_000,
      });
      await page.getByTestId("start-workout").click();
      await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });
      await page.getByTestId("finish-workout").click();
      await page.getByTestId("finish-session").click();
      await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
      await page.goto(`/plan/${cycleId}`);
      const exercisesOn = (day: number) =>
        page.getByTestId(new RegExp(`^exercise-name-${String(day)}-`)).allInnerTexts();
      await expect(page.getByTestId("day-card-0")).toBeVisible({ timeout: 20_000 });
      const trained = await exercisesOn(0);
      const before = await exercisesOn(1);
      expect(trained.length).toBeGreaterThan(0);
      expect(before.length).toBeGreaterThan(0);

      // --- the planner redraws what is left, and the page says what changes -
      await useScenario("week_plan");
      await openPlanChange(page, "plan-change-rewrite");
      await page.getByTestId("rewrite-remaining-begin").click();
      await expect(page.getByTestId("rewrite-remaining-confirm")).toContainText(
        "Rewrite 2 workouts",
        { timeout: 20_000 },
      );
      await expect(page.getByTestId("rewrite-remaining-confirm")).not.toContainText(
        "That includes today's",
      );
      await page.getByTestId("rewrite-remaining-prepare").click();
      await expect(page.getByTestId("rewrite-remaining-approve")).toBeVisible({
        timeout: 60_000,
      });
      await expect(page.getByTestId("rewrite-remaining-changed")).toContainText("In:");
      await expect(page.getByTestId("plan-diff")).toContainText(
        "Changes to the days ahead",
      );
      await expect(page.getByTestId("plan-diff-fallback")).toHaveCount(0);
      // Nothing is written until the user approves.
      expect(await exercisesOn(1)).toEqual(before);

      await page.getByTestId("rewrite-remaining-approve-button").click();
      await expect(page.getByTestId("rewrite-remaining-done")).toContainText(
        "Rewrote 2 workouts",
        { timeout: 20_000 },
      );

      // --- the trained day is as it was; the next one is the planner's ------
      await page.goto(`/plan/${cycleId}`);
      await expect(page.getByTestId("day-card-1")).toBeVisible({ timeout: 20_000 });
      expect(await exercisesOn(0)).toEqual(trained);
      const after = await exercisesOn(1);
      // The three lifts the planner wrote, and whatever the server topped the day up with.
      expect(after.length).toBeGreaterThanOrEqual(3);
      expect(after).not.toEqual(before);
      await expect(page.getByTestId("day-name-1")).toHaveText("Planned day 2");
      // The stub trains every weekday; the plan's rest days stay rest days.
      await expect(page.getByTestId("day-card-3")).toContainText("Rest day");
    } finally {
      await useScenario("not_json");
      await authenticator.dispose();
    }
  });
});
