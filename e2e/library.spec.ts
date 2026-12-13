import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { Pool } from "pg";

import { register } from "./support/auth";
import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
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
test.use({ extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.library) });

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
 * Registration ends on `/today`, which sends a user who has not onboarded on
 * to `/onboarding` — so this waits for wherever the app settles and then goes
 * to the library directly. These journeys are about the catalog and have
 * nothing to say about onboarding.
 */
async function signIn(page: Page): Promise<void> {
  await register(page, "Library Browser");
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

      const links = page.getByTestId("exercise-link");
      // The seed is 30 rows against a default page of 25, so the first page is
      // a real page rather than the whole catalog.
      await expect(links).toHaveCount(25);

      // Default sort is name ascending, and the seed's names are zero-padded so
      // alphabetical order is also the numbered one.
      await expect(links.first()).toContainText("Air Squat Variation 18");

      // --- paging is a server round-trip, not a slice -------------------
      await page.getByTestId("load-more").click();
      await expect(links).toHaveCount(E2E_SEED_SUMMARY.total);
      // The catalog is exhausted, so there is nothing more to show.
      await expect(page.getByTestId("load-more")).toHaveCount(0);

      // --- sorting is a server round-trip too ---------------------------
      await page.getByTestId("facet-more").click();
      await page.getByTestId("pick-sort-direction-desc").click();
      await page.getByTestId("more-done").click();
      await expect(page).toHaveURL(/sortDirection=desc/);
      // Sorting also returns to the first page, so the reversed order is
      // visible instead of the tail of the old one.
      await expect(links.first()).toContainText("Bench Variation 17");
      await expect(links).toHaveCount(25);

      // --- journey 5: filtering -----------------------------------------
      // Each chip names a facet and opens its values in a sheet: 57 muscles in
      // the real catalog would bury the results under their own chips.
      await page.getByTestId("facet-muscle").click();
      await page.getByTestId("filter-muscle-quadriceps").click();
      await page.getByTestId("facet-done").click();
      await expect(page.getByTestId("facet-muscle")).toContainText("Muscle · 1");
      await expect(page.getByTestId("library-count")).toContainText(
        `${String(E2E_SEED_SUMMARY.quadriceps)} exercises`,
      );
      // The filter reached the query: nothing chest-only survives it.
      await expect(links).toHaveCount(E2E_SEED_SUMMARY.quadriceps);

      // --- a filtered library URL is shareable --------------------------
      // This is why the backend filters on slugs rather than UUIDv7 ids.
      const shared = page.url();
      expect(shared).toContain("muscle=quadriceps");

      await page.goto(shared);
      await expect(page.getByTestId("library-count")).toContainText(
        `${String(E2E_SEED_SUMMARY.quadriceps)} exercises`,
      );

      // --- free-text search ---------------------------------------------
      await page.getByTestId("facet-all").click();
      await expect(page.getByTestId("facet-muscle")).toHaveText("Muscle");
      await page.getByTestId("library-search").fill("Bench Variation 03");
      await expect(page.getByTestId("library-count")).toContainText("1 exercise");

      // --- the detail page ------------------------------------------------
      await links.first().click();
      await expect(page).toHaveURL(/\/library\/bench-variation-03/);
      await expect(page.getByTestId("exercise-name")).toContainText(
        "Bench Variation 03",
      );
      await expect(page.getByTestId("detail-muscles")).toContainText("Chest");
      await expect(page.getByTestId("detail-equipment")).toContainText("Barbell");
      // A seeded row has no workbook demo link, and the search is offered anyway.
      await expect(page.getByTestId("detail-youtube-search")).toHaveAttribute(
        "href",
        /^https:\/\/www\.youtube\.com\/results\?search_query=/,
      );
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
      await page.getByTestId("modality").click();
      await page.getByTestId("pick-modality-cardio").click();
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
      // the Meaning mode is never offered: no switch, no search box for it.
      await expect(page.getByTestId("library-search")).toBeVisible();
      await expect(page.getByTestId("pick-search-mode-meaning")).toHaveCount(0);
      await expect(page.getByTestId("search-mode")).toHaveCount(0);
      await expect(page.getByTestId("semantic-search")).toHaveCount(0);
    } finally {
      await authenticator.dispose();
    }
  });

  test("the list spreads into columns from 600px and keeps one on a phone", async ({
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
      const list = page.getByTestId("exercise-list");
      await expect(list).toBeVisible();
      const columns = () =>
        list.evaluate(
          (element) =>
            getComputedStyle(element)
              .gridTemplateColumns.split(" ")
              .filter((part) => part !== "none" && part !== "").length,
        );

      await page.setViewportSize({ width: 375, height: 812 });
      await expect.poll(columns).toBeLessThanOrEqual(1);
      await expect(page.getByTestId("inspiration-link")).toHaveText("Inbox");

      // The filter row wraps on a phone: Region and More filters, with its
      // count, are on the screen without a sideways scroll.
      for (const width of [375, 320]) {
        await page.setViewportSize({ width, height: 812 });
        for (const testId of ["facet-bodyRegion", "facet-more"]) {
          const facet = page.getByTestId(testId);
          await expect(facet).toBeInViewport({ ratio: 1 });
          const box = await facet.boundingBox();
          expect(box, `${testId} at ${String(width)}px`).not.toBeNull();
          expect(box!.x).toBeGreaterThanOrEqual(0);
          expect(box!.x + box!.width).toBeLessThanOrEqual(width);
        }
      }

      await page.setViewportSize({ width: 1280, height: 900 });
      await expect.poll(columns).toBeGreaterThanOrEqual(3);

      // The chest exercises fill three whole lines, so the last line holds
      // rows with a line of their own to hide, not only the list's final row.
      await page.goto(`/library?muscle=chest`);
      const chestRows = list.locator(":scope > .nx-row");
      await expect(chestRows).toHaveCount(E2E_SEED_SUMMARY.chest);
      expect(E2E_SEED_SUMMARY.chest % 3).toBe(0);
      await expect.poll(columns).toBe(3);

      // Between lines each row draws one; at the box's bottom only the box's
      // own border shows: what a last-line row draws there the box clips.
      const lines = await list.evaluate((element) => {
        const boxStyle = getComputedStyle(element);
        const inner =
          element.getBoundingClientRect().bottom -
          Number.parseFloat(boxStyle.borderBottomWidth);
        const drawn = Array.from(element.children).map((row) => {
          const rect = row.getBoundingClientRect();
          const own = Number.parseFloat(getComputedStyle(row).borderBottomWidth);
          const hung = getComputedStyle(row, "::after");
          const hungWidth =
            hung.content === "none" ? 0 : Number.parseFloat(hung.borderTopWidth);
          // Where the row's line starts, and how thick it is, whichever way
          // it is drawn: its own border, or one hung below it.
          return own > 0
            ? { top: rect.bottom - own, width: own, rowTop: rect.top }
            : { top: rect.bottom, width: hungWidth, rowTop: rect.top };
        });
        const lastTop = Math.max(...drawn.map((line) => line.rowTop));
        return {
          clips: boxStyle.overflow === "hidden",
          inner,
          lastLine: drawn.filter((line) => Math.abs(line.rowTop - lastTop) < 0.5),
          earlier: drawn.filter((line) => Math.abs(line.rowTop - lastTop) >= 0.5),
        };
      });
      expect(lines.clips).toBe(true);
      expect(lines.lastLine).toHaveLength(3);
      for (const line of lines.lastLine) {
        expect(line.width === 0 || line.top >= lines.inner - 0.5).toBe(true);
      }
      for (const line of lines.earlier) {
        expect(line.width).toBeGreaterThan(0);
        expect(line.top).toBeLessThan(lines.inner - 0.5);
      }

      // A keyboard ring on the last line's first row shows whole, on all four
      // sides: nothing of the row reaches past the box that clips.
      const lastLineFirst = chestRows.nth(E2E_SEED_SUMMARY.chest - 3);
      await page.keyboard.press("Shift");
      await lastLineFirst.focus();
      const ring = await lastLineFirst.evaluate((row) => {
        const box = row.parentElement!;
        const style = getComputedStyle(row);
        const rect = row.getBoundingClientRect();
        const boxRect = box.getBoundingClientRect();
        const boxStyle = getComputedStyle(box);
        const offset = Number.parseFloat(style.outlineOffset);
        const width = Number.parseFloat(style.outlineWidth);
        // An outline is drawn outward from the border edge moved by the offset.
        const reach = offset + width;
        return {
          focusVisible: row.matches(":focus-visible"),
          outline: style.outlineStyle,
          width,
          // How far the ring's outer edge passes the box's clip, per side.
          bottom:
            rect.bottom +
            reach -
            (boxRect.bottom - Number.parseFloat(boxStyle.borderBottomWidth)),
          top:
            boxRect.top +
            Number.parseFloat(boxStyle.borderTopWidth) -
            (rect.top - reach),
          left:
            boxRect.left +
            Number.parseFloat(boxStyle.borderLeftWidth) -
            (rect.left - reach),
          right:
            rect.right +
            reach -
            (boxRect.right - Number.parseFloat(boxStyle.borderRightWidth)),
        };
      });
      expect(ring.focusVisible).toBe(true);
      expect(ring.outline).toBe("solid");
      expect(ring.width).toBeGreaterThanOrEqual(2);
      for (const side of [ring.bottom, ring.top, ring.left, ring.right]) {
        expect(side).toBeLessThanOrEqual(0.5);
      }

      // Nothing on the page reaches past the screen at either width.
      for (const width of [375, 1280]) {
        await page.setViewportSize({ width, height: 812 });
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);
      }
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

  test("the media route refuses an anonymous caller before it reads the path", async ({
    request,
  }) => {
    // The media volume holds a person's own uploads next to the exercise
    // animations, and the session is the whole of the authorization — there is
    // no per-file ACL behind it.
    const anonymous = await request.get("/media/exercises/whatever/a.gif");
    expect(anonymous.status()).toBe(401);

    // A traversal never reaches this route at all: the server decodes the
    // segments and normalizes the dot-segments away, so the request is for
    // `/etc/passwd`, which is not a route — 404, before any handler and so
    // before the session check. Worth pinning because it is the reason an
    // e2e test cannot prove the confinement rules: they are unreachable from
    // a URL. `tests/unit/media-path-confinement.test.ts` proves them directly
    // against the resolver, and against a real filesystem for the symlinks.
    const traversal = await request.get("/media/%2e%2e/%2e%2e/etc/passwd");
    expect(traversal.status()).toBe(404);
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
