import { expect, test } from "@playwright/test";

import { forwardedFor } from "./support/client-address";
import {
  ageCycle,
  buildAndActivate,
  logAndFinishToday,
  onboard,
  register,
  withPool,
} from "./support/cycle-journey";
import { resetIdentity } from "./support/reset-database";
import { addVirtualAuthenticator } from "./support/virtual-authenticator";

/**
 * PRODUCT_SPEC.md §27 journey 38: an accessory the user does not enjoy is
 * rotated out of the next fortnight, and the plan says why.
 *
 * `ENABLE_AI` is pinned false for this instance (playwright.config.ts), which
 * is the point: the signals, the classifier, the ranking and the swap are all
 * the app's own work, so this is the deployment shape the feature has to work
 * in when nothing can be asked of a model.
 *
 * The plan is built on an arm variation rather than the seeded catalog's first
 * push: the review keeps the plan's compounds whatever the user says about
 * them, so a journey about rotation has to be about a row that may actually be
 * rotated. Its dislike is recorded from the library, which is the screen the
 * feature gives a person to say it on.
 *
 * Serial, and each test registers its own user: registration is invite-only
 * after the first, so the identity reset runs before EACH test and a journey
 * spanning several screens lives in one test.
 */

test.describe.configure({ mode: "serial", timeout: 180_000 });

/**
 * This file's own client address for the auth rate limiter, from the RFC 5737
 * documentation range. Distinct from every other spec's — a duplicate silently
 * shares one registration allowance.
 */
const REFRESH_CLIENT_ADDRESS = "192.0.2.21";

/** Cycles start on "today" in the profile's zone; pin the browser to it. */
test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(REFRESH_CLIENT_ADDRESS),
});

/** An accessory in the seeded catalog: an arm pattern, so never a main lift. */
const ACCESSORY = { name: "Bench Variation 02", slug: "bench-variation-02" };

/** A rule and a weight, so the review has something to say about the row. */
const TARGETS = {
  exerciseName: ACCESSORY.name,
  progression: "linear",
  reps: 8,
  targetLoadKg: 60,
} as const;

test.beforeEach(async () => {
  await withPool(resetIdentity);
});

test.describe("rotating an exercise the user does not enjoy", () => {
  test("a disliked accessory is swapped, and the plan names the swap", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Rotator");
      await onboard(page, { novelty: "fresh" });
      const cycleId = await buildAndActivate(page, TARGETS, { regularCycle: true });

      // --- the user says so on the library entry itself ---------------------
      await page.goto(`/library/${ACCESSORY.slug}`);
      await expect(page.getByTestId("exercise-name")).toHaveText(ACCESSORY.name);
      const disliked = page.getByTestId("exercise-disliked");
      await expect(disliked).toHaveAttribute("aria-pressed", "false");
      await disliked.click();
      await expect(disliked).toHaveAttribute("aria-pressed", "true");

      // It is stored rather than remembered by the screen.
      await page.reload();
      await expect(page.getByTestId("exercise-disliked")).toHaveAttribute(
        "aria-pressed",
        "true",
      );

      // --- the fortnight is trained and passes ------------------------------
      await page.goto("/today");
      await logAndFinishToday(page);
      await ageCycle(cycleId);

      // --- the review offers the rotation, with what would replace it -------
      await page.goto(`/review/${cycleId}`);
      await page.getByTestId("compute-review").click();
      await expect(page.getByTestId("review-tiles")).toBeVisible({ timeout: 30_000 });

      const offer = page.getByTestId(/^review-action-refresh_exercise-/).first();
      await expect(offer).toBeVisible();
      await expect(offer).toContainText("Refresh this exercise");
      await expect(offer).toHaveAttribute("data-state", "ready");
      // The review's own sentence about why, quoting what the user said.
      await expect(offer).toContainText("you would rather not do");

      const candidate = offer.getByTestId(/^refresh-candidate-/).first();
      await expect(candidate).toBeVisible();
      await expect(candidate).toContainText("From the library");
      // The card reads as a name, then its targets, then where it came from,
      // so the first line is the exercise the review would rotate in.
      const [replacement = ""] = (await candidate.innerText()).split("\n");
      expect(replacement.trim()).not.toBe(ACCESSORY.name);

      // --- the engine plans the next fortnight, and takes the offer ---------
      await page.getByTestId("use-deterministic-plan").click();
      await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 30_000 });
      const nextCycleId = page.url().split("/plan/")[1]!;
      expect(nextCycleId).not.toBe(cycleId);

      const diff = page.getByTestId("plan-diff");
      await expect(diff).toBeVisible();
      // The arriving row says why it is there, and the leaving one is named.
      await expect(page.getByTestId("plan-diff-refreshed").first()).toBeVisible();
      await expect(diff).toContainText(replacement.trim());
      await expect(diff).toContainText(ACCESSORY.name);

      // --- and it activates like any other draft ---------------------------
      await page.getByTestId("activate-cycle").click();
      await expect(page).toHaveURL(/\/today/, { timeout: 30_000 });
      await expect(page.getByTestId("cycle-progress")).toBeVisible({ timeout: 20_000 });
    } finally {
      await authenticator.dispose();
    }
  });

  test("a user who asked for the same lifts is told why nothing is swapped", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Creature of Habit");
      await onboard(page, { novelty: "consistent" });
      const cycleId = await buildAndActivate(page, TARGETS, { regularCycle: true });

      await page.goto(`/library/${ACCESSORY.slug}`);
      await page.getByTestId("exercise-disliked").click();
      await expect(page.getByTestId("exercise-disliked")).toHaveAttribute(
        "aria-pressed",
        "true",
      );

      await page.goto("/today");
      await logAndFinishToday(page);
      await ageCycle(cycleId);

      await page.goto(`/review/${cycleId}`);
      await page.getByTestId("compute-review").click();
      await expect(page.getByTestId("review-tiles")).toBeVisible({ timeout: 30_000 });

      // Folded rather than hidden: "why is my plan the same as last time?" is
      // a question the review exists to answer, behind the scope's one "why".
      const why = page.getByTestId("review-actions-exercise-blocked");
      await why.getByText("Why not other changes?").click();
      const offer = why.getByTestId(/^review-action-refresh_exercise-/).first();
      await expect(offer).toBeVisible();
      await expect(offer).toHaveAttribute("data-state", "blocked");
      await expect(offer).toContainText("You asked to keep the same exercises");
      await expect(offer.getByTestId(/^refresh-candidate-/)).toHaveCount(0);

      await page.getByTestId("use-deterministic-plan").click();
      await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 30_000 });

      await expect(page.getByTestId("plan-diff")).toBeVisible();
      await expect(page.getByTestId("plan-diff-refreshed")).toHaveCount(0);
      await expect(page.getByTestId("plan-diff")).toContainText(ACCESSORY.name);
    } finally {
      await authenticator.dispose();
    }
  });
});
