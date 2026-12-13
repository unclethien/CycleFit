import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import { onboard, register, withPool } from "./support/cycle-journey";
import { resetIdentity } from "./support/reset-database";
import { addVirtualAuthenticator } from "./support/virtual-authenticator";

/**
 * PRODUCT_SPEC.md §27 journeys 19 and 20 on a deployment with NO model.
 *
 * This is the path the inbox has to work on first. `ENABLE_AI=false` on this
 * instance (playwright.config.ts), so nothing analyses the media: the file is
 * stored, the drain leaves the entry needing review with no candidates, and the
 * user names the exercise. The matching ladder and all four review outcomes
 * then run exactly as they would after an analysis — which is the claim this
 * file exists to prove.
 *
 * An Instagram link is submitted first, on purpose. Platform pages cannot be
 * downloaded without a scraper this app refuses to depend on, so "Needs upload"
 * is the designed answer rather than a failure, and the upload that follows is
 * the spine every other path joins.
 *
 * Serial, and the test registers its own user: registration is invite-only
 * after the first, so identity is reset before each test.
 */

test.describe.configure({ mode: "serial", timeout: 240_000 });

test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.inspiration),
});

/**
 * A 1×1 red PNG, built here rather than committed as a fixture.
 *
 * The journey needs a real file the media pipeline will accept — a mime in the
 * allowlist, bytes ffprobe can read — and nothing more. 69 bytes of it is
 * cheaper to read in this file than to go and look at.
 */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64",
);

/** One exercise the seeded catalog really has, so the exact rung can hit. */
const CATALOG_EXERCISE = "Air Squat Variation 18";
const CATALOG_SLUG = "air-squat-variation-18";

/** A name nothing in the catalog resembles, so the create path is the honest one. */
const NEW_EXERCISE = "Wall Ball Scoop";

/**
 * The pattern the created exercise gets, and one the seeded catalog holds.
 *
 * `seed-catalog.ts` writes one representative slug per template role from
 * `TEMPLATE_PATTERN_SLUGS`, so this is a real row rather than a name typed
 * here; a knee-dominant move is also what the exercise looks like.
 */
const CREATED_PATTERN = "knee-dominant";

/** The newest entry in the inbox; the list is newest first. */
function newestEntry(page: Page): Locator {
  return page.getByTestId(/^inspiration-item-/).first();
}

function status(card: Locator): Locator {
  return card.getByTestId(/^inspiration-status-/);
}

/** A candidate card, told apart from the controls that share its prefix. */
function candidateCard(page: Page): Locator {
  return page.getByTestId(/^candidate-[0-9a-f]{8}-/).first();
}

function attach(name: string) {
  return { name, mimeType: "image/png", buffer: PNG };
}

test.beforeEach(async () => {
  await withPool(resetIdentity);
});

test.describe("the inspiration inbox with no model", () => {
  test("a saved link becomes an exercise in the library", async ({ page }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Collector");
      await onboard(page);

      // --- the inbox is reached from the library ----------------------------
      await page.goto("/library");
      await page.getByTestId("inspiration-link").click();
      await expect(page).toHaveURL(/\/inspiration$/, { timeout: 20_000 });
      // With no model the screen says so, and says what it asks of the reader.
      await expect(page.getByTestId("inspiration-ai-off")).toContainText(
        "you name the exercise yourself",
      );
      await expect(page.getByTestId("inspiration-empty")).toBeVisible();

      // --- an Instagram link cannot be downloaded, so it asks for the file --
      await page
        .getByTestId("inspiration-url")
        .fill("https://www.instagram.com/reel/CyCleFitReel01/");
      // A title typed beside a link is kept with it.
      await page.getByTestId("inspiration-title").fill("Reel from the gym");
      await page.getByTestId("inspiration-submit").click();

      const first = newestEntry(page);
      await expect(first).toBeVisible({ timeout: 30_000 });
      await expect(first).toContainText("Reel from the gym");
      await expect(status(first)).toHaveText("Needs upload");

      await first.locator('input[type="file"]').setInputFiles(attach("reel-frame.png"));
      await first.getByRole("button", { name: "Attach file" }).click();

      // The screen drives the drain itself; with no model the entry lands in
      // review with nothing found.
      await expect(status(first)).toHaveText("Needs your review", { timeout: 60_000 });

      // --- named by hand, matched by the ladder, linked ---------------------
      await first.getByRole("link", { name: "Open" }).click();
      await expect(page).toHaveURL(/\/inspiration\/[0-9a-f-]{36}/, { timeout: 20_000 });
      await expect(page.getByTestId("inspiration-media")).toBeVisible();

      await page.getByTestId("candidate-name").fill(CATALOG_EXERCISE);
      await page.getByTestId("candidate-name-submit").click();

      const candidate = candidateCard(page);
      await expect(candidate).toBeVisible({ timeout: 30_000 });
      await expect(candidate).toContainText(CATALOG_EXERCISE);
      await expect(candidate.getByTestId(/^candidate-match-/).first()).toContainText(
        "Exact name match",
      );

      await candidate.getByTestId("candidate-link").click();
      await expect(candidate).toContainText("Linked to an exercise", {
        timeout: 30_000,
      });

      await candidate.getByTestId(/^candidate-exercise-/).click();
      await expect(page).toHaveURL(new RegExp(`/library/${CATALOG_SLUG}`), {
        timeout: 20_000,
      });
      await expect(page.getByTestId("exercise-name")).toContainText(CATALOG_EXERCISE);

      // --- a second clip, of something the catalog does not have ------------
      await page.goto("/inspiration");
      await page.getByTestId("inspiration-file").setInputFiles(attach("scoop.png"));
      await page.getByTestId("inspiration-title").fill(NEW_EXERCISE);
      await page.getByTestId("inspiration-submit").click();

      const second = newestEntry(page);
      await expect(second).toContainText(NEW_EXERCISE, { timeout: 30_000 });
      await expect(status(second)).toHaveText("Needs your review", { timeout: 60_000 });

      await second.getByRole("link", { name: "Open" }).click();
      await expect(page).toHaveURL(/\/inspiration\/[0-9a-f-]{36}/, { timeout: 20_000 });
      await page.getByTestId("candidate-name").fill(NEW_EXERCISE);
      await page.getByTestId("candidate-name-submit").click();

      const novel = candidateCard(page);
      await expect(novel).toBeVisible({ timeout: 30_000 });
      // Nothing in the library looks like it, so there is nothing to link to.
      await expect(novel.getByTestId("candidate-link")).toHaveCount(0);

      await novel.getByTestId("pick-muscle-quadriceps").click();
      // A created exercise needs a movement pattern or the planner cannot place
      // it, so the form will not submit without one.
      await novel.getByTestId("candidate-pattern").click();
      await page.getByTestId(`pick-candidate-pattern-${CREATED_PATTERN}`).click();
      await novel.getByTestId("candidate-create").click();
      await expect(novel).toContainText("Added as a new exercise", { timeout: 30_000 });

      // --- and it is in the library, with the inbox named as its source -----
      await novel.getByTestId(/^candidate-exercise-/).click();
      await expect(page).toHaveURL(/\/library\/wall-ball-scoop/, { timeout: 20_000 });
      await expect(page.getByTestId("exercise-name")).toContainText(NEW_EXERCISE);
      await expect(page.getByTestId("custom-badge")).toBeVisible();
      await expect(page.getByTestId("detail-source")).toContainText(
        "Approved from the inspiration inbox",
      );

      await page.goto("/library");
      await page.getByTestId("library-search").fill(NEW_EXERCISE);
      await expect(page.getByTestId("library-count")).toContainText("1 exercise", {
        timeout: 20_000,
      });
    } finally {
      await authenticator.dispose();
    }
  });

  test("deleting an entry takes its media and candidates with it", async ({ page }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Tidy");
      await onboard(page);

      await page.goto("/inspiration");
      await page.getByTestId("inspiration-file").setInputFiles(attach("one.png"));
      await page.getByTestId("inspiration-submit").click();

      const card = newestEntry(page);
      await expect(card).toBeVisible({ timeout: 30_000 });
      await expect(status(card)).toHaveText("Needs your review", { timeout: 60_000 });

      await card.getByRole("link", { name: "Open" }).click();
      await expect(page).toHaveURL(/\/inspiration\/[0-9a-f-]{36}/, { timeout: 20_000 });

      await page.getByTestId("inspiration-delete").click();
      await page.getByTestId("inspiration-delete-confirmed").click();

      await expect(page).toHaveURL(/\/inspiration$/, { timeout: 20_000 });
      await expect(page.getByTestId(/^inspiration-item-/)).toHaveCount(0, {
        timeout: 20_000,
      });
      await expect(page.getByTestId("inspiration-empty")).toBeVisible();
    } finally {
      await authenticator.dispose();
    }
  });
});
