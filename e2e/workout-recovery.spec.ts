import { expect, test } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { Pool } from "pg";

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
import { addVirtualAuthenticator } from "./support/virtual-authenticator";

/**
 * A workout started on a disconnected device, against a plan that moved while
 * it was away (PRODUCT_SPEC.md §27 journey 28, and the acceptance matrix of
 * plans/260907-1605-ai-coach-and-plan-controls/phase-04).
 *
 * The plan control's own gate only knows about the device it runs on: a second
 * device with a drained queue may legitimately move the rest day while the
 * first is offline with a started workout the server has never seen. That
 * collision is not preventable, so the product's answer is that nothing is
 * discarded and the owner reconciles it explicitly. This journey drives both
 * devices through the interface rather than through the API, because the point
 * is that the person can get their workout back from the screen.
 *
 * The device assumptions in offline-workout.spec.ts apply here too: headless
 * Chromium is not iOS Safari, and none of this has run on real hardware.
 */

test.describe.configure({ mode: "serial", timeout: 180_000 });
test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.workoutRecovery),
});

test.beforeEach(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
  } finally {
    await pool.end();
  }
});

async function onboard(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  await fillAboutYou(page);
  await fillYourWeek(page, { weekdays: [0, 1, 2, 3, 4, 5, 6] });
  await fillEquipment(page);
  await submitOnboarding(page);
  await expect(page).toHaveURL(/\/plan\//, { timeout: 30_000 });
}

/**
 * Workouts on the first two days, rest after them, activated as of today.
 *
 * A finished cycle goes behind the user first, so this one is fourteen days
 * with weeks from today: device B takes a rest day from later in today's week,
 * and a first cycle starting on a Saturday or Sunday has none there.
 */
async function buildAndActivate(page: Page): Promise<string> {
  await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });
  await page.getByTestId("delete-cycle").click();
  await page.getByTestId("delete-cycle-confirmed").click();
  await expect(page).toHaveURL(/\/plan$/, { timeout: 20_000 });

  await seedEarlierCycle();

  await page.goto("/plan/new");
  await expect(page.getByTestId("cycle-form")).toBeVisible();
  await page.getByTestId("cycle-goal-input").fill("Base building");

  for (const [dayIndex, name] of ["Full body A", "Full body B"].entries()) {
    await page.getByTestId(`day-name-${String(dayIndex)}`).fill(name);
    await page.getByTestId(`add-exercise-${String(dayIndex)}`).click();
    await page.getByTestId("exercise-search-input").fill("Variation");
    const offered = page.getByTestId(/^pick-exercise-/).first();
    await expect(offered).toBeVisible({ timeout: 10_000 });
    await offered.click();
    await expect(page.getByTestId(`exercise-row-${String(dayIndex)}-0`)).toBeVisible();
  }

  const dayCount = await editorDayCount(page);
  for (let dayIndex = 2; dayIndex < dayCount; dayIndex += 1) {
    await page.getByTestId(`rest-toggle-${String(dayIndex)}`).click();
  }

  await page.getByTestId("save-cycle").click();
  await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });
  const cycleId = page.url().split("/plan/")[1]!;

  await page.getByTestId("activate-cycle").click();
  await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
  return cycleId;
}

/** The worker in control, before the network is taken away. */
async function waitForServiceWorker(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    if (registration.active === null) throw new Error("no active service worker");
  });
}

/** Device A: offline, with today's workout started and only queued locally. */
async function startTodayOffline(page: Page, context: BrowserContext): Promise<void> {
  await expect(page.getByTestId("today-workout")).toBeVisible({ timeout: 20_000 });
  await waitForServiceWorker(page);

  await context.setOffline(true);
  await page.getByTestId("start-workout").click();
  await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });
  await expect(page.getByTestId(/^set-row-/).first()).toBeVisible({ timeout: 20_000 });
}

/** Device B: still online, and it moves the rest day onto today. */
async function moveRestDayElsewhere(
  context: BrowserContext,
  browser: Browser,
): Promise<void> {
  const deviceB = await browser.newContext({
    storageState: await context.storageState(),
    timezoneId: "America/Chicago",
  });
  try {
    const second = await deviceB.newPage();
    await second.goto("/today");
    // The server has never heard of device A's session, so this control is
    // offered and its preview is honest about what it can see.
    await second.getByTestId("rest-today-preview").click();
    await expect(second.getByTestId("rest-today-review")).toBeVisible({
      timeout: 20_000,
    });
    await second.getByTestId("rest-today-confirm").click();
    await expect(second.getByTestId("today-workout-rest")).toBeVisible({
      timeout: 20_000,
    });
  } finally {
    await deviceB.close();
  }
}

/**
 * Reconnects device A and walks the recovery the failed queue offers.
 *
 * The radio is checked explicitly rather than relying on a default: which
 * schedule the workout belongs to is the owner's answer to give, and a journey
 * that let the sheet answer it would not be testing the same thing.
 */
async function recoverThroughTheSheet(
  page: Page,
  context: BrowserContext,
): Promise<void> {
  await context.setOffline(false);
  await page.goto("/today");
  const badge = page.getByTestId("today-sync-badge");
  await expect(badge).toContainText("Sync failed", { timeout: 30_000 });

  await page.getByTestId("today-sync-review").click();
  const sheet = page.getByTestId("failed-operations-sheet");
  await expect(sheet).toBeVisible();
  const recovery = sheet.getByTestId(/^recovery-/).first();
  await expect(recovery).toBeVisible();

  await recovery.getByRole("button", { name: "Review original schedule" }).click();
  await expect(sheet).toContainText("Your pending sets will keep their original");

  const candidate = sheet.getByRole("radio").first();
  await expect(candidate).toBeVisible({ timeout: 20_000 });
  await candidate.check();
  await sheet.getByRole("button", { name: "Confirm recovery" }).click();

  // A saved queue is a silent status line: nothing on screen says so, and the
  // line carries the queue's state for exactly this.
  await expect(page.getByTestId("today-status")).toHaveAttribute("data-sync", "saved", {
    timeout: 30_000,
  });
}

/**
 * Exactly one session in the history.
 *
 * The recovery replays a queue the server rejected once already, so the failure
 * to rule out is the workout arriving twice — once against the schedule it was
 * written for and once against the moved one.
 */
async function expectOneSession(page: Page): Promise<void> {
  await page.goto("/history");
  const sessions = page.getByTestId(/^history-session-/);
  await expect(sessions.first()).toBeVisible({ timeout: 20_000 });
  await expect(sessions).toHaveCount(1);
}

/**
 * Rewrites the queued start into the shape a pre-upgrade client wrote.
 *
 * `planRevision` and `plannedFor` are optional in the operation contract
 * because a client from before the plan controls shipped did not send them, and
 * a queue written by that client can still be sitting in IndexedDB when the
 * upgrade lands. The server cannot infer what schedule such a start belongs to,
 * so it has to ask — and this is the only way to see that from a browser:
 * mutating the row the app itself queued, before it is ever delivered.
 */
async function stripQueuedProvenance(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const databases = await indexedDB.databases();
    const name = databases
      .map((entry) => entry.name)
      .find((entry) => entry?.startsWith("cyclefit-offline-"));
    if (name === undefined || name === null)
      throw new Error("no offline database for the signed-in user");

    return new Promise<number>((resolve, reject) => {
      const open = indexedDB.open(name);
      open.onerror = () => reject(new Error("could not open the offline database"));
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction("pendingOps", "readwrite");
        const store = tx.objectStore("pendingOps");
        const all = store.getAll();
        all.onsuccess = () => {
          let stripped = 0;
          for (const row of all.result as {
            seq: number;
            kind: string;
            payload: Record<string, unknown>;
          }[]) {
            if (row.kind !== "start_session") continue;
            delete row.payload["planRevision"];
            delete row.payload["plannedFor"];
            // Pre-upgrade clients also had no captured targets or frozen
            // context. Keeping today's context while deleting its matching
            // provenance creates a corrupt modern payload, not a legacy one.
            delete row.payload["startContext"];
            for (const log of row.payload["exerciseLogs"] as Record<
              string,
              unknown
            >[]) {
              delete log["targetSnapshot"];
            }
            store.put(row);
            stripped += 1;
          }
          tx.oncomplete = () => {
            db.close();
            resolve(stripped);
          };
        };
        all.onerror = () => reject(new Error("could not read the queue"));
      };
    });
  });
}

test.describe("a workout started offline against a plan that moved", () => {
  test("keeps the logged data and recovers it against the original schedule", async ({
    page,
    context,
    browser,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Stranded");
      await onboard(page);
      await buildAndActivate(page);

      await startTodayOffline(page, context);
      await moveRestDayElsewhere(context, browser);
      await recoverThroughTheSheet(page, context);
      await expectOneSession(page);
    } finally {
      await authenticator.dispose();
    }
  });

  test("recovers a start queued by a client that recorded no provenance", async ({
    page,
    context,
    browser,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Upgraded");
      await onboard(page);
      await buildAndActivate(page);

      await startTodayOffline(page, context);
      // The queue now looks like one written before the plan controls existed.
      expect(await stripQueuedProvenance(page)).toBe(1);

      await moveRestDayElsewhere(context, browser);
      await recoverThroughTheSheet(page, context);
      await expectOneSession(page);
    } finally {
      await authenticator.dispose();
    }
  });
});
