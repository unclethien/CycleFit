import { readFileSync } from "node:fs";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { forwardedFor } from "./support/client-address";
import { onboard, register, withPool } from "./support/cycle-journey";
import { resetIdentity } from "./support/reset-database";
import { addVirtualAuthenticator } from "./support/virtual-authenticator";

/**
 * PRODUCT_SPEC.md §27 journey 36: a history from another app becomes this one's.
 *
 * The whole point of the feature is that nothing is dropped, so the journey
 * reads the counts off the screen rather than only checking that workouts
 * appeared: thirteen rows in, ten sets, three rows reported, and one exercise
 * name the library has never heard of held back until the person answers it.
 * Answering it releases the workout that was waiting, which is the second half
 * of the promise.
 *
 * The fixture is the same file the unit and integration suites read, so the
 * three layers cannot disagree about what a Strong export says. Two of its
 * exercise names are in the seeded catalog exactly and the third is in nothing,
 * which is what makes exactly one question appear.
 *
 * Serial, and the test registers its own user: registration is invite-only
 * after the first, so identity is reset before each test.
 */

test.describe.configure({ mode: "serial", timeout: 240_000 });

/**
 * Its own client address, from the RFC 5737 documentation range.
 *
 * Declared here rather than in `client-address.ts` so this file adds no edit to
 * a module every other spec shares. Keep it distinct from the ones registered
 * there — a duplicate silently re-shares a rate-limit bucket.
 */
const IMPORT_CLIENT_ADDRESS = "192.0.2.20";

test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(IMPORT_CLIENT_ADDRESS),
});

const EXPORT_CSV = readFileSync("tests/fixtures/strong-comma.csv");

/** The name the seeded catalog has never heard of, so one question appears. */
const UNKNOWN_NAME = "Cable Woodchopper Pro";
const UNKNOWN_SLUG = "cable-woodchopper-pro";

/** A catalog row the person can answer that question with. */
const ANSWER_EXERCISE = "Bench Variation 01";

function attachExport() {
  return { name: "strong.csv", mimeType: "text/csv", buffer: EXPORT_CSV };
}

test.beforeEach(async () => {
  await withPool(resetIdentity);
});

/**
 * Registers, onboards, and runs the journey with the credential disposed
 * afterwards, so the next test starts with no passkey of its own.
 */
async function journey(page: Page, work: () => Promise<void>): Promise<void> {
  const authenticator = await addVirtualAuthenticator(page);

  try {
    await register(page, "Import Lifter");
    await onboard(page);
    await work();
  } finally {
    await authenticator.dispose();
  }
}

/** Uploads the fixture and waits for the summary. */
async function uploadExport(page: Page): Promise<void> {
  await page.goto("/history/import");
  await expect(page.getByTestId("import-file")).toBeVisible();

  await page.getByTestId("import-file").setInputFiles(attachExport());
  // The file states no unit, so the screen's choice is what its numbers mean.
  await page.getByTestId("pick-import-unit-lb").click();
  await page.getByTestId("import-submit").click();

  await expect(page.getByTestId("import-summary")).toBeVisible({ timeout: 30_000 });
}

test.describe("importing a workout history", () => {
  test("a Strong export becomes this history, row for row", async ({ page }) => {
    await journey(page, async () => {
      await uploadExport(page);

      // --- what the import made of the file -------------------------------
      const counts = page.getByTestId("import-counts");
      await expect(counts).toContainText("13 rows read");
      await expect(counts).toContainText("5 imported");
      await expect(counts).toContainText("3 reported");

      // The two workouts whose every name the catalog answered, each labelled:
      // a workout the app never watched happen carries only what the exporting
      // app recorded.
      const written = page
        .getByTestId("import-written")
        .getByTestId(/^import-session-/);
      await expect(written).toHaveCount(2);
      await expect(written.first()).toContainText("Leg Day");
      await expect(page.getByTestId(/^history-imported-/).first()).toBeVisible();

      // The rows that produced no set, by row number and with the reason.
      await expect(page.getByTestId("import-problem-5")).toBeVisible();
      await expect(page.getByTestId("import-problem-11")).toBeVisible();
      await expect(page.getByTestId("import-problem-14")).toBeVisible();

      // --- one question, for the one name nothing resembles ----------------
      const question = page.getByTestId(`import-mapping-${UNKNOWN_SLUG}`);
      await expect(question).toBeVisible();
      await expect(question).toContainText(UNKNOWN_NAME);
      await expect(page.getByTestId(/^import-mapping-/)).toHaveCount(1);

      // Nothing suggested is confident enough to apply, so the person searches
      // the library — the same picker the plan builder uses.
      await page.getByTestId(`import-search-${UNKNOWN_SLUG}`).click();
      await expect(page.getByTestId("exercise-picker")).toBeVisible();
      await page.getByTestId("exercise-search-input").fill(ANSWER_EXERCISE);
      await page
        .getByTestId(/^pick-exercise-/)
        .first()
        .click();

      // --- answering it releases the workout that was waiting --------------
      await expect(page.getByTestId("import-nothing-pending")).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByTestId("import-counts")).toContainText("10 imported");
      // The workout that was waiting is now written, so three are listed.
      await expect(written).toHaveCount(3);

      // --- and they are ordinary history -----------------------------------
      await page.goto("/stats?tab=history");

      const rows = page.getByTestId(/^history-session-/);
      await expect(rows).toHaveCount(3);
      // Newest first, and the label is the file's own workout name.
      await expect(rows.first()).toContainText("Conditioning");

      await rows.first().click();
      await expect(page).toHaveURL(/\/history\/[0-9a-f-]+$/);
      await expect(page.getByTestId("detail-exercise-list")).toBeVisible();
      // Its two sets: the bench single, and the sixty-second hold.
      await expect(page.getByTestId(/^detail-set-/)).toHaveCount(2);

      // --- the same file is not imported a second time ---------------------
      await page.goto("/history/import");
      await page.getByTestId("import-file").setInputFiles(attachExport());
      await page.getByTestId("import-submit").click();

      await expect(page.getByTestId("import-error")).toContainText("already imported", {
        timeout: 30_000,
      });
    });
  });

  test("discarding an import takes its workouts out of history", async ({ page }) => {
    await journey(page, async () => {
      await uploadExport(page);

      await page.getByTestId("import-discard").click();
      await expect(page.getByTestId("import-summary")).toBeHidden({
        timeout: 30_000,
      });

      await page.goto("/stats?tab=history");
      await expect(page.getByTestId("history-empty")).toBeVisible();
    });
  });
});
