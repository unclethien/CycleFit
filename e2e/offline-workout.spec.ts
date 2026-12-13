import { expect, test } from "@playwright/test";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { Pool } from "pg";

import { register } from "./support/auth";
import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import {
  fillAboutYou,
  fillEquipment,
  fillYourWeek,
  submitOnboarding,
} from "./support/onboarding";
import { openPlanChange } from "./support/plan-change";
import { E2E_DATABASE_URL, resetIdentity } from "./support/reset-database";
import { addVirtualAuthenticator } from "./support/virtual-authenticator";

/** Where a change that could not be saved shows: Review in a workout's header, a row elsewhere. */
const FAILED_CHANGES = /^failed-operations(-review)?$/;

/**
 * PRODUCT_SPEC.md §27 journeys 7, 8, 12, 13, 14 and 22 — a workout logged,
 * resumed, finished with no network, delivered, and read back.
 *
 * One test, because Playwright hands every test a fresh browser context: the
 * session, the IndexedDB queue and the service-worker cache all live in the
 * context, and a journey that spans them cannot be split across tests without
 * re-registering a user for each fragment.
 *
 * ---------------------------------------------------------------------------
 * DEVICE ASSUMPTIONS THIS TEST ENCODES — READ BEFORE TRUSTING IT
 * ---------------------------------------------------------------------------
 * At the time of writing, NO offline behaviour in this app has ever run on real
 * hardware. Every assertion below passed against headless Chromium, and the
 * target is an installed PWA on iOS Safari. These are the specific places the
 * two can differ, gathered here rather than scattered through the assertions so
 * that the first real phone session can revise them cheaply:
 *
 * 1. **IndexedDB survives a "force-quit".** Closing the page and opening a new
 *    one in the same context is the closest automation gets. It is NOT the same
 *    as iOS terminating an app: Safari may evict IndexedDB for a site under
 *    storage pressure, and the installed-PWA exemption plus
 *    `navigator.storage.persist()` are what this relies on instead.
 * 2. **The precached shell serves a cold navigation while offline.** Chromium's
 *    service worker is active immediately on the second navigation. iOS has
 *    historically been slower to hand a cold-started PWA to its worker, and a
 *    navigation that loses that race falls through to the network and fails.
 * 3. **The session cookie is still present after the force-quit.** iOS clears
 *    non-persistent cookies on app termination in some configurations, which is
 *    exactly why the logger falls back to the client-readable `cyclefit_user`
 *    cookie rather than trusting `/api/auth/session`.
 * 4. **`context.setOffline(true)` resembles airplane mode.** It fails requests
 *    at the network layer and fires `online`/`offline`. A real radio going away
 *    produces slow timeouts before it produces failures, and iOS Safari's
 *    `navigator.onLine` is documented as unreliable — the engine folds both
 *    signals into `reachable` for that reason.
 *
 * Expect the first device session to contradict at least one of these. That is
 * a re-scope, not a regression in this file.
 * ---------------------------------------------------------------------------
 */

test.describe.configure({ mode: "serial" });
test.use({ extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.offlineWorkout) });

/**
 * Before each test rather than once: registration is invite-only after the first
 * user, so every journey that registers needs the identity tables emptied first.
 */
test.beforeEach(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
  } finally {
    await pool.end();
  }
});

/**
 * Onboarding, filled with the minimum that lets a cycle be built.
 *
 * Saving now plans a first cycle and opens it, so the wait is for `/plan/`
 * rather than `/today`. This journey wants a cycle whose day 0 is a session on
 * a known exercise, so it leaves that draft alone and builds its own below.
 */
async function onboard(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  await fillAboutYou(page);
  await fillYourWeek(page, { weekdays: [1, 3] });
  await fillEquipment(page);
  await submitOnboarding(page);
  await expect(page).toHaveURL(/\/plan\//, { timeout: 30_000 });
}

/**
 * A cycle whose FIRST day is a real training day, so `/today` has a workout the
 * moment it is activated. A cycle starts on the day it is activated, so day 0 is
 * today.
 */
async function buildAndActivateCycle(page: Page): Promise<string> {
  await page.goto("/plan/new");
  await expect(page.getByTestId("cycle-form")).toBeVisible();

  await page.getByTestId("cycle-goal-input").fill("Base building");
  await page.getByTestId("day-name-0").fill("Full body A");

  await page.getByTestId("add-exercise-0").click();
  await page.getByTestId("exercise-search-input").fill("Bench Variation 00");

  const match = page.getByRole("button", { name: /Bench Variation 00/ });
  await expect(match).toBeVisible({ timeout: 10_000 });
  await match.click();

  await expect(page.getByTestId("exercise-row-0-0")).toBeVisible();
  await page.getByTestId("exercise-row-0-0").click();
  await page.getByTestId("sets-0-0-value").fill("3");
  await page.getByTestId("rep-min-0-0-value").fill("5");
  await page.getByTestId("rep-max-0-0-value").fill("8");
  // Linear, so that a clean first session earns the next one a heavier prefill.
  await page.getByTestId("progression-0-0").click();
  await page.getByTestId("pick-progression-0-0-linear").click();
  await page.getByTestId("exercise-settings-done-0-0").click();

  await page.getByTestId("save-cycle").click();
  await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });
  const cycleId = /\/plan\/([0-9a-f-]{36})/.exec(page.url())?.[1];
  if (cycleId === undefined) throw new Error("the saved cycle's id is not in the URL");

  await page.getByTestId("activate-cycle").click();
  await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
  return cycleId;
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
 * Dexie snapshot carrying the profile arrives, and `unit` is part of the key the
 * row re-seeds its draft on, so anything typed before the real unit lands is
 * discarded when it does. Typing into an `lb` box and asserting on `kg` is a
 * race this test would lose intermittently.
 */
async function waitForUnits(row: Locator): Promise<void> {
  await expect(row.getByRole("textbox", { name: "Load (kg)" })).toBeVisible({
    timeout: 20_000,
  });
}

/** The service worker, actually in control — assumption 2 above. */
async function waitForServiceWorker(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    if (registration.active === null) throw new Error("no active service worker");
  });
}

test.describe("logging a workout offline and reading it back", () => {
  test("logs, resumes, finishes offline, drains and appears in history", async ({
    page,
    context,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      // --- a user with an active cycle -----------------------------------
      await register(page, "Logger");
      await onboard(page);
      await buildAndActivateCycle(page);

      // The worker has to be in control BEFORE the network is taken away, or
      // the offline navigation later has nothing to serve it.
      await waitForServiceWorker(page);

      // --- journey 7: start today's workout ------------------------------
      await expect(page.getByTestId("today-workout")).toBeVisible();

      // Before starting, a row opens its exercise, and nothing is started.
      await page
        .getByTestId(/^today-exercise-/)
        .first()
        .click();
      const preview = page.getByTestId("exercise-preview");
      await expect(preview).toBeVisible();
      await expect(
        preview.getByTestId("exercise-preview-youtube-search"),
      ).toHaveAttribute(
        "href",
        /^https:\/\/www\.youtube\.com\/results\?search_query=.+exercise$/,
      );
      await expect(preview.getByTestId("exercise-preview-library")).toHaveAttribute(
        "href",
        /^\/library\//,
      );
      await preview.getByRole("button", { name: "Done" }).click();
      await expect(preview).toHaveCount(0);
      await expect(page).toHaveURL(/\/today/);

      await page.getByTestId("start-workout").click();
      await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });

      const rows = page.getByTestId(/^set-row-/);
      await expect(rows.first()).toBeVisible({ timeout: 20_000 });
      // The same search, from the menu of the exercise being logged.
      await page
        .getByTestId(/^menu-[0-9a-f-]{36}$/)
        .filter({ visible: true })
        .first()
        .click();
      await page.getByTestId(/^videos-[0-9a-f-]{36}$/).click();
      await expect(page.getByTestId(/^youtube-/).first()).toHaveAttribute(
        "target",
        "_blank",
      );
      const videosSheet = page.getByTestId(/^videos-sheet-/);
      await videosSheet.getByRole("button", { name: "Done" }).click();
      await expect(videosSheet).toHaveCount(0);

      // --- journey 8: log a strength set, online -------------------------
      const firstRow = rows.first();
      await waitForUnits(firstRow);
      await field(firstRow, "load").fill("60");
      await field(firstRow, "reps").fill("8");
      await firstRow.getByTestId(/^complete-set-/).click();

      /*
       * The header's sync label exists only while a set is waiting in the
       * queue, so a clean drain REMOVES it rather than setting it to "Saved".
       * Its absence is therefore the assertion for delivered — and a stronger
       * one than any label, because the only thing the header can say comes
       * from the queue.
       */
      await expect(page.getByTestId("workout-sync-label")).toHaveCount(0, {
        timeout: 20_000,
      });
      await expect(firstRow.getByTestId(/^complete-set-/)).toHaveText("Done");

      // --- journey 12: resume a partial workout across a reload ----------
      await page.reload();
      await expect(page.getByTestId("workout-exercise-list")).toBeVisible({
        timeout: 20_000,
      });
      /*
       * The set is still completed, and it came back from server truth via the
       * snapshot rather than from component state, which the reload destroyed.
       * Asserted on the recorded load and the button's own state: the sync
       * label is gone by now, because the operation drained.
       */
      const resumedRow = page.getByTestId(/^set-row-/).first();
      await expect(field(resumedRow, "load")).toHaveValue("60");
      await expect(resumedRow.getByTestId(/^complete-set-/)).toHaveText("Done");

      // --- airplane mode --------------------------------------------------
      await context.setOffline(true);

      // --- journey 22a: log a set with no network ------------------------
      const secondRow = page.getByTestId(/^set-row-/).nth(1);
      await waitForUnits(secondRow);
      await field(secondRow, "load").fill("62.5");
      await field(secondRow, "reps").fill("6");
      await secondRow.getByTestId(/^complete-set-/).click();

      // Offline, never "Saved": the set exists on this device only, and saying
      // otherwise is the claim PRODUCT_SPEC §14 forbids.
      await expect(page.getByTestId("workout-sync-label")).toHaveText(
        "Offline · 1 change on this phone",
        { timeout: 20_000 },
      );

      // --- journey 22b: force-quit, then a cold start still offline ------
      // A new page in the same context: the queue and the precached shell
      // survive, every scrap of component state does not. See assumption 1.
      await page.close();
      const reopened = await context.newPage();
      await reopened.goto("/workout");

      // The shell came from the service-worker cache, and the workout came from
      // Dexie — no request in this navigation could have succeeded.
      await expect(reopened.getByTestId("workout-exercise-list")).toBeVisible({
        timeout: 30_000,
      });
      await expect(reopened.getByTestId(/^set-row-/).first()).toBeVisible();

      // Both sets survived the force-quit: the one delivered before the network
      // went away, and the one that never left the phone — the second of which
      // can only have come from the queue, since no request here could succeed.
      await expect(
        field(reopened.getByTestId(/^set-row-/).first(), "load"),
      ).toHaveValue("60");
      const survivor = reopened.getByTestId(/^set-row-/).nth(1);
      await expect(field(survivor, "load")).toHaveValue("62.5");
      await expect(reopened.getByTestId("workout-sync-label")).toHaveText(
        "Offline · 1 change on this phone",
      );

      // --- journey 22c: log a third set after the cold start -------------
      const thirdRow = reopened.getByTestId(/^set-row-/).nth(2);
      await waitForUnits(thirdRow);
      await field(thirdRow, "load").fill("65");
      await field(thirdRow, "reps").fill("5");
      await thirdRow.getByTestId(/^complete-set-/).click();
      await expect(reopened.getByTestId("workout-sync-label")).toHaveText(
        "Offline · 2 changes on this phone",
        { timeout: 20_000 },
      );

      // The exercise's details open from the saved copy with no network.
      await reopened
        .getByTestId(/^menu-[0-9a-f-]{36}$/)
        .filter({ visible: true })
        .first()
        .click();
      await reopened.getByTestId(/^details-[0-9a-f-]{36}$/).click();
      const detailsSheet = reopened.getByTestId("exercise-details-sheet");
      await expect(detailsSheet).toContainText("Main muscles");
      await expect(detailsSheet).toContainText("Equipment");
      await detailsSheet.getByRole("button", { name: "Done" }).click();
      await expect(detailsSheet).toHaveCount(0);

      // --- journey 13: finish the workout, still with no network ---------
      await reopened.getByTestId("finish-workout").click();
      await expect(reopened.getByTestId("finish-set-count")).toContainText(
        "3 sets logged",
      );

      await reopened.getByTestId("finish-energy-2").click();
      await reopened.getByTestId("finish-notes").fill("No signal in the basement");
      await reopened.getByTestId("finish-session").click();

      // It lands on Today rather than on a session the server has never heard
      // of, and Today agrees the workout is over.
      await expect(reopened).toHaveURL(/\/today/, { timeout: 20_000 });
      await expect(reopened.getByTestId("today-workout-active")).toHaveCount(0);

      // The tabs whose pages only load online say so, and stay links; Today
      // and the workout, which open offline, carry no mark.
      for (const tab of ["nav-plan", "nav-stats", "library-link"]) {
        await expect(reopened.getByTestId(tab)).toHaveAttribute(
          "data-needs-connection",
          "true",
        );
        await expect(reopened.getByTestId(tab)).toHaveAttribute("href", /^\//);
      }
      await expect(
        reopened.getByRole("link", { name: "Plan, needs connection" }),
      ).toBeVisible();
      await expect(reopened.getByTestId("nav-today")).not.toHaveAttribute(
        "data-needs-connection",
      );
      await expect(reopened.getByTestId("settings-link")).toHaveAttribute(
        "aria-label",
        "Settings, needs connection",
      );

      /*
       * NOT asserted here: the history screen opened while offline.
       *
       * History is explicitly outside the offline scope (§14), so the journey
       * has no requirement to open it without a network — and an earlier draft
       * of this test asserted that the service worker's navigation fallback
       * answered instead. It does not: `/workout` is served from the precache
       * offline, but `/stats` is the first route that is NOT precached, and
       * navigating to it offline fails outright rather than rendering
       * `/~offline`. That contradicts what PWA.md §2 says the fallback is for
       * ("served for document requests the service worker cannot fulfil"), and
       * it is a real gap — just not this slice's, and not a requirement any
       * journey states. Recorded rather than asserted, so that this test does
       * not pin behaviour nobody asked for and the gap does not get lost.
       */

      // --- back online: the queue drains --------------------------------
      // Two sets and the finish are waiting in one group, so they should travel
      // in one request rather than three.
      const deliveries: string[] = [];
      context.on("request", (request) => {
        const { pathname } = new URL(request.url());
        if (pathname.startsWith("/api/workouts/ops")) deliveries.push(pathname);
      });
      await context.setOffline(false);
      await reopened.goto("/workout");
      /*
       * The logger agreeing there is no workout does NOT mean the server has
       * heard about it: the resolver reads the end operation out of the queue, so
       * this is already true while the finish is merely queued. Asserted because
       * it is the right answer for the screen, not as a signal of delivery.
       */
      await expect(reopened.getByTestId("workout-none")).toBeVisible({
        timeout: 30_000,
      });
      // Nothing parked: every operation was accepted, so the recovery surface
      // must not be offering to discard anything.
      await expect(reopened.getByTestId(FAILED_CHANGES)).toHaveCount(0);

      // --- journey 14: the workout reads back from the server -----------
      await reopened.goto("/stats?tab=history");

      /*
       * Delivery is what this waits on, and the island is the honest signal for
       * it: an operation leaves the queue only once the server has accepted it,
       * so an absent notice means the finish landed. Waiting on the logger
       * instead is what made this test flaky — roughly one run in five rendered
       * history from a server that had the sets but not yet the finish, and read
       * "Still open · 3 sets".
       */
      await expect(reopened.getByTestId("history-unsynced")).toHaveCount(0, {
        timeout: 30_000,
      });
      // The queue left the phone in batches where it could.
      expect(deliveries).toContain("/api/workouts/ops/batch");

      // The unsynced island refreshes the server-rendered list when the final
      // queued end operation lands; no manual page reload should be needed.
      await expect(reopened.getByTestId("history-list")).toBeVisible({
        timeout: 30_000,
      });

      const entry = reopened.getByTestId(/^history-session-/).first();
      await expect(entry).toContainText("Full body A");
      await expect(entry).toContainText("Finished");
      // Three sets performed of three planned — and the count is of what was
      // performed, which is the only reason it can be trusted.
      await expect(entry).toContainText("3 sets");

      // --- and the detail carries what was recorded ---------------------
      await entry.click();
      await expect(reopened).toHaveURL(/\/history\/[0-9a-f-]{36}/, {
        timeout: 20_000,
      });

      await expect(reopened.getByTestId("detail-exercise-list")).toBeVisible();
      await expect(reopened.getByTestId(/^detail-name-/).first()).toContainText(
        "Bench Variation 00",
      );
      // The note and the energy answered at the finish, and the loads typed in
      // the user's own metric units.
      await expect(reopened.getByTestId("detail-notes")).toContainText(
        "No signal in the basement",
      );
      await expect(reopened.getByTestId("detail-scales")).toContainText("Energy 2/5");
      await expect(reopened.getByTestId("detail-exercise-list")).toContainText(
        "62.5 kg",
      );

      // --- journey 15: the next session is prescribed from this one -------
      /*
       * Every set reached at least the 5 the plan asked for, so linear
       * progression moves the heaviest set (65 kg) up one 2.5 kg step. The
       * prescription rides in the snapshot, which Today refreshes from the
       * server while online. Waited on as delivery — the response itself — and
       * not as a screen state, because "no active session" is something the
       * cached copy can show before the fresh one has landed.
       */
      await Promise.all([
        reopened.waitForResponse(
          (response) =>
            response.url().includes("/api/workouts/snapshot") && response.ok(),
        ),
        reopened.goto("/today"),
      ]);
      // The day is finished, so Today offers a deliberate second go instead of
      // Start; the prescription below is read from the session just finished.
      await expect(reopened.getByTestId("today-workout-done")).toBeVisible();
      await expect(reopened.getByTestId("start-workout")).toHaveCount(0);
      await reopened.getByTestId("start-another").click();
      await expect(reopened).toHaveURL(/\/workout/, { timeout: 20_000 });

      const prescribedRow = reopened.getByTestId(/^set-row-/).first();
      await waitForUnits(prescribedRow);
      await expect(reopened.getByTestId(/^prescription-/).first()).toHaveText("↑ Up");
      await expect(field(prescribedRow, "load")).toHaveValue("67.5");
    } finally {
      await authenticator.dispose();
    }
  });
});

/**
 * A workout started online, then the network taken away.
 *
 * The session and its first rows exist on the server before the phone goes
 * offline, so everything the journey does next is queued work the drain has to
 * deliver in order.
 */
async function startWorkoutThenGoOffline(page: Page, context: BrowserContext) {
  await waitForServiceWorker(page);
  await expect(page.getByTestId("today-workout")).toBeVisible();
  await page.getByTestId("start-workout").click();
  await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });
  await expect(page.getByTestId(/^set-row-/).first()).toBeVisible({ timeout: 20_000 });
  // Today's status line reads the queue, so a saved queue means the start has
  // reached the server. Going offline before that leaves the start itself
  // queued, which is a different journey from discarding a workout the server
  // already has.
  await page.goto("/today");
  await expect(page.getByTestId("today-status")).toHaveAttribute("data-sync", "saved", {
    timeout: 30_000,
  });
  await page.goto("/workout");
  const firstRow = page.getByTestId(/^set-row-/).first();
  await expect(firstRow).toBeVisible({ timeout: 20_000 });
  await waitForUnits(firstRow);
  await context.setOffline(true);
  return firstRow;
}

/**
 * Back online and the queue empty, so the plan page reads what the server
 * holds, with its swap open from the header's "Change plan" menu.
 */
async function drainThenOpenPlan(
  page: Page,
  context: BrowserContext,
  cycleId: string,
): Promise<void> {
  await context.setOffline(false);
  await page.goto("/today");
  await expect(page.getByTestId("today-status")).toHaveAttribute("data-sync", "saved", {
    timeout: 30_000,
  });
  await page.goto(`/plan/${cycleId}`);
  await openPlanChange(page, "plan-change-swap");
  await expect(page.getByTestId("swap-days")).toBeVisible({ timeout: 20_000 });
}

test.describe("ending a workout with no network, and what that does to its day", () => {
  test("a workout abandoned after a set was logged keeps its day out of the swap picker", async ({
    page,
    context,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Abandoner");
      await onboard(page);
      const cycleId = await buildAndActivateCycle(page);
      const firstRow = await startWorkoutThenGoOffline(page, context);

      // Nothing logged yet, so the Finish sheet offers to discard.
      await page.getByTestId("finish-workout").click();
      await expect(page.getByTestId("abandon-workout")).toHaveText("Discard workout");
      await page.getByTestId("finish-cancel").click();
      await expect(page.getByTestId("finish-form")).toHaveCount(0);

      await field(firstRow, "load").fill("60");
      await field(firstRow, "reps").fill("8");
      await firstRow.getByTestId(/^complete-set-/).click();

      // One set on the phone: the header counts it and the sheet now says Abandon.
      await expect(page.getByTestId("workout-sync-label")).toHaveText(
        "Offline · 1 change on this phone",
        { timeout: 20_000 },
      );
      await page.getByTestId("finish-workout").click();
      await expect(page.getByTestId("abandon-workout")).toHaveText("Abandon workout");
      await page.getByTestId("abandon-workout").click();
      await expect(page.getByTestId("abandon-confirm")).toContainText(
        "Everything you logged is kept",
      );
      await page.getByTestId("abandon-session").click();
      await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });

      await drainThenOpenPlan(page, context, cycleId);

      // The set made the day trained: it is explained, not offered.
      await expect(page.getByTestId("swap-days-started")).toContainText(
        "already been started",
      );
    } finally {
      await authenticator.dispose();
    }
  });

  test("a workout discarded with nothing logged leaves its day open to swap", async ({
    page,
    context,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Discarder");
      await onboard(page);
      const cycleId = await buildAndActivateCycle(page);
      await startWorkoutThenGoOffline(page, context);

      await page.getByTestId("finish-workout").click();
      await expect(page.getByTestId("abandon-workout")).toHaveText("Discard workout");
      await page.getByTestId("abandon-workout").click();
      await expect(page.getByTestId("abandon-confirm")).toContainText(
        "Nothing was logged. This day stays open to swap or train.",
      );
      await page.getByTestId("abandon-session").click();
      await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });

      await drainThenOpenPlan(page, context, cycleId);

      // No trained day, so nothing is held back from the picker.
      await expect(page.getByTestId("swap-days-started")).toHaveCount(0);

      // The row is still in history, labelled for what it was.
      await page.goto("/stats?tab=history");
      await expect(page.getByTestId(/^history-session-/).first()).toContainText(
        "Discarded",
        { timeout: 30_000 },
      );
    } finally {
      await authenticator.dispose();
    }
  });
});
