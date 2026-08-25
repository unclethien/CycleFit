import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { Pool } from "pg";

import { E2E_DATABASE_URL, resetIdentity } from "./support/reset-database";
import { E2E_SEED_SUMMARY } from "./support/seed-catalog";
import { addVirtualAuthenticator } from "./support/virtual-authenticator";

/**
 * PRODUCT_SPEC.md §27 journeys 4 (exercise browsing) and 5 (exercise
 * filtering).
 *
 * Serial and order-dependent for the same reason as auth.spec.ts: Playwright
 * hands every test a fresh browser context, so the session the first test
 * establishes is invisible to the next one. The whole browse-and-filter journey
 * therefore lives in a single test rather than being split into readable
 * fragments that would each have to sign in again.
 *
 * The `beforeAll` reclaims first-user bootstrap so this file can register its
 * own user. Without it the file would only pass when `auth.spec.ts` had run
 * first and left registration invite-only — a dependency on alphabetical
 * filenames, which is not a dependency anyone should have to know about.
 */

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
  } finally {
    await pool.end();
  }
});

/**
 * Registers a fresh first user and puts them on the library.
 *
 * Registration lands on `/today`, which sends a user who has not onboarded on
 * to `/onboarding` — so this waits for wherever the app settles and then goes
 * to the library directly. These journeys are about the catalog and have
 * nothing to say about onboarding.
 */
async function signIn(page: Page): Promise<void> {
  await page.goto("/register");
  await page.getByTestId("display-name-input").fill("Library Browser");
  await page.getByTestId("register-button").click();
  await expect(page).toHaveURL(/\/(today|onboarding)/, { timeout: 20_000 });

  await page.goto("/library");
  await expect(page).toHaveURL(/\/library/);
}

test.describe("exercise library", () => {
  test("browses the catalog, opens an exercise, filters it, and shares the URL", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await signIn(page);

      // --- journey 4: browsing ------------------------------------------

      await expect(page.getByTestId("library-count")).toContainText(
        `${String(E2E_SEED_SUMMARY.total)} exercises`,
      );

      const desktop = page.getByTestId("library-desktop");
      // The seed is 30 rows against a default page of 25, so the first page is
      // a real page rather than the whole catalog.
      await expect(desktop.getByTestId("exercise-link")).toHaveCount(25);
      await expect(desktop.getByTestId("page-status")).toContainText("Page 1 of 2");

      // Default sort is name ascending, and the seed's names are zero-padded so
      // alphabetical order is also the numbered one.
      await expect(desktop.getByTestId("exercise-link").first()).toContainText(
        "Air Squat Variation 18",
      );

      // --- paging is a server round-trip, not a slice -------------------
      await desktop.getByTestId("next-page").click();
      await expect(page).toHaveURL(/pageIndex=1/);
      await expect(desktop.getByTestId("exercise-link")).toHaveCount(5);
      await expect(desktop.getByTestId("page-status")).toContainText("Page 2 of 2");

      // --- sorting is a server round-trip too ---------------------------
      await desktop.getByTestId("sort-name").click();
      await expect(page).toHaveURL(/sortDirection=desc/);
      // Sorting also returns to the first page, so the reversed order is
      // visible instead of the tail of the old one.
      await expect(desktop.getByTestId("exercise-link").first()).toContainText(
        "Bench Variation 17",
      );

      // --- journey 5: filtering -----------------------------------------
      // Muscle is a collapsed disclosure: 57 muscles in the real catalog would
      // bury the results under their own filter bar, so the journey opens it
      // the way a person would.
      await page.getByTestId("facet-muscle").locator("summary").click();
      await page.getByTestId("filter-muscle-quadriceps").click();
      await expect(page.getByTestId("library-count")).toContainText(
        `${String(E2E_SEED_SUMMARY.quadriceps)} exercises`,
      );
      // The filter reached the query: nothing chest-only survives it.
      await expect(desktop.getByTestId("exercise-link")).toHaveCount(
        E2E_SEED_SUMMARY.quadriceps,
      );

      // --- a filtered library URL is shareable --------------------------
      // This is why the backend filters on slugs rather than UUIDv7 ids.
      const shared = page.url();
      expect(shared).toContain("muscle=quadriceps");

      await page.goto(shared);
      await expect(page.getByTestId("library-count")).toContainText(
        `${String(E2E_SEED_SUMMARY.quadriceps)} exercises`,
      );

      // --- free-text search ---------------------------------------------
      await page.getByTestId("filter-muscle-quadriceps").click();
      await page.getByTestId("library-search").fill("Bench Variation 03");
      await expect(page.getByTestId("library-count")).toContainText("1 exercise");

      // --- the detail page ------------------------------------------------
      await desktop.getByTestId("exercise-link").first().click();
      await expect(page).toHaveURL(/\/library\/bench-variation-03/);
      await expect(page.getByTestId("exercise-name")).toContainText(
        "Bench Variation 03",
      );
      await expect(page.getByTestId("detail-muscles")).toContainText("Chest");
      await expect(page.getByTestId("detail-equipment")).toContainText("Barbell");
      // docs/DATA_SOURCES.md makes attribution a per-row obligation, so the
      // detail page showing it is a licence requirement, not a nicety.
      await expect(page.getByTestId("detail-source")).toContainText(
        "E2E Fixture Catalog",
      );
    } finally {
      await authenticator.dispose();
    }
  });

  test("creates a custom exercise with a modality the workbook cannot produce", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      // The previous test consumed the bootstrap, so reclaim it — this test
      // gets a fresh context and therefore no session.
      const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
      try {
        await resetIdentity(pool);
      } finally {
        await pool.end();
      }

      await signIn(page);

      await page.goto("/library");
      await page.getByTestId("new-exercise-link").click();
      await expect(page).toHaveURL(/\/library\/new/);

      // Submitting empty must not create anything.
      await page.getByTestId("create-exercise").click();
      await expect(page.getByTestId("name-error")).toBeVisible();
      await expect(page).toHaveURL(/\/library\/new/);

      await page.getByTestId("exercise-name-input").fill("Rowing Machine Intervals");
      // `cardio` cannot come from the workbook — the form exists so the logger
      // has a cardio exercise to log at all.
      await page.getByTestId("modality-select").selectOption("cardio");
      await page.getByTestId("pick-muscle-quadriceps").click();
      await page.getByTestId("create-exercise").click();

      await expect(page).toHaveURL(/\/library\/rowing-machine-intervals/);
      await expect(page.getByTestId("exercise-name")).toContainText(
        "Rowing Machine Intervals",
      );
      await expect(page.getByTestId("custom-badge")).toBeVisible();

      // And it is findable in the library it was created from.
      await page.goto("/library?q=Rowing");
      await expect(page.getByTestId("library-count")).toContainText("1 exercise");
    } finally {
      await authenticator.dispose();
    }
  });

  test("semantic search is absent when the deployment has embeddings switched off", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
      try {
        await resetIdentity(pool);
      } finally {
        await pool.end();
      }

      await signIn(page);
      await page.goto("/library");

      // ENABLE_EMBEDDINGS is pinned false for e2e (playwright.config.ts), so
      // the endpoint answers 503 `unavailable` and the affordance retires
      // itself rather than offering a search this deployment cannot run.
      await page.getByTestId("semantic-input").fill("core exercise, no equipment");
      await page.getByTestId("semantic-submit").click();

      await expect(page.getByTestId("semantic-search")).toHaveCount(0);
      await expect(page.getByTestId("semantic-error")).toHaveCount(0);
    } finally {
      await authenticator.dispose();
    }
  });

  test("an unknown slug is a 404, not an empty detail page", async ({ page }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
      try {
        await resetIdentity(pool);
      } finally {
        await pool.end();
      }

      await signIn(page);

      // A mistyped or stale library link must say the exercise is not there.
      // Rendering an empty detail page instead would read as "this exercise
      // exists and has nothing in it", and the repository returns null rather
      // than throwing precisely so the page can make that distinction.
      const response = await page.goto("/library/no-such-exercise");
      expect(response?.status()).toBe(404);
      await expect(page.getByTestId("exercise-name")).toHaveCount(0);
    } finally {
      await authenticator.dispose();
    }
  });
});

test.describe("library api surface", () => {
  test("the list endpoint rejects an anonymous caller with 401", async ({
    request,
  }) => {
    const response = await request.get("/api/exercises");

    expect(response.status()).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: "unauthorized" } });
  });

  test("the create endpoint rejects an anonymous caller with 401", async ({
    request,
  }) => {
    // The UI journey only ever posts while signed in, so without this the
    // handler's auth guard is exercised solely by the happy path — and removing
    // it would leave every test green while the endpoint accepted anyone.
    const response = await request.post("/api/exercises", {
      data: {
        name: "Anonymous Exercise",
        modality: "cardio",
        muscleSlugs: ["quadriceps"],
        equipmentSlugs: [],
      },
    });

    expect(response.status()).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: "unauthorized" } });
  });

  test("semantic search reports a switched-off capability, not a fault", async ({
    request,
  }) => {
    // Anonymous, so this is the auth boundary rather than the capability one —
    // the ordering matters: a 503 here would leak that the endpoint exists and
    // is off to a caller who is not allowed to know either way.
    const response = await request.get("/api/exercises/search?q=core");

    expect(response.status()).toBe(401);
  });
});
