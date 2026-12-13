import { expect, test } from "@playwright/test";

import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import {
  ageCycle,
  buildAndActivate,
  cycleStatuses,
  logAndFinishToday,
  onboard,
  register,
  withPool,
} from "./support/cycle-journey";
import { resetIdentity } from "./support/reset-database";
import { addVirtualAuthenticator } from "./support/virtual-authenticator";

/**
 * PRODUCT_SPEC.md §27 journeys 16 and 32: a finished cycle reviewed, and the
 * next one approved with no model behind the app.
 *
 * `ENABLE_AI` is pinned false for this instance (playwright.config.ts), which
 * is the point rather than a limitation: the review, the allowed actions and
 * the next cycle are deterministic, and this is the deployment shape that has
 * to keep working when nothing can be asked of a model.
 *
 * The cycle is aged by moving its window into the past through the database,
 * not through the editor. The editor's start date is a plan the user is about
 * to train on, and a fortnight of history is not something a form can enter;
 * the sessions move with the window so the review measures the same days it
 * always would have. That setup lives in `support/cycle-journey.ts`, shared
 * with the model-planned journey so both measure the same fortnight.
 *
 * Serial, and each test registers its own user: registration is invite-only
 * after the first, so the identity reset runs before EACH test and a journey
 * spanning several screens lives in one test.
 */

test.describe.configure({ mode: "serial", timeout: 180_000 });

/** Cycles start on "today" in the profile's zone; pin the browser to it. */
test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.cycleReview),
});

test.beforeEach(async () => {
  await withPool(resetIdentity);
});

test.describe("reviewing a cycle and planning the next one", () => {
  test("a finished cycle is measured, and its deterministic next cycle takes over", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Reviewer");
      await onboard(page);
      // A regular fortnight, whatever weekday the suite runs on. A first cycle
      // that starts after Monday has a short lead-in week, and the next cycle
      // carries only the last fourteen days over, so the one trained day would
      // be left behind and the drafted plan would have nothing to start.
      const cycleId = await buildAndActivate(page, {}, { regularCycle: true });
      await logAndFinishToday(page);

      // --- the fortnight passes -------------------------------------------
      await ageCycle(cycleId);

      // --- Today says so, and says what to do about it ---------------------
      await page.goto("/today");
      const ended = page.getByTestId("cycle-ended");
      await expect(ended).toBeVisible({ timeout: 20_000 });
      await expect(ended).toContainText("Your cycle finished");
      await expect(page.getByTestId("cycle-ended-link")).toHaveAttribute(
        "href",
        `/review/${cycleId}?measure=1`,
      );

      // --- the plan list offers the same way in, as its one primary --------
      await page.goto("/plan");
      await expect(page.getByTestId(`cycle-status-${cycleId}`)).toHaveText("Finished");
      const review = page.getByTestId(`cycle-review-${cycleId}`);
      await expect(review).toBeVisible();
      await expect(review).toHaveAttribute("data-variant", "primary");
      await expect(page.getByTestId("new-cycle-link")).toHaveAttribute(
        "data-variant",
        "plain",
      );

      // --- nothing is measured until the user asks --------------------------
      await page.goto(`/review/${cycleId}`);
      await expect(page.getByTestId("review-not-computed")).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByTestId("review-tiles")).toHaveCount(0);

      await page.getByTestId("compute-review").click();

      // --- one workout done of one scheduled -------------------------------
      await expect(page.getByTestId("review-tiles")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("review-tile-adherence")).toHaveText("100%");
      await expect(page.getByTestId("review-tile-workouts")).toHaveText("1 of 1");
      await expect(page.getByTestId("review-tile-set-completion")).toBeVisible();
      await expect(page.getByTestId("review-tile-records")).toBeVisible();

      // --- the exercise that was trained has a card, with a verdict --------
      const card = page.getByTestId(/^review-exercise-/).first();
      await expect(card).toBeVisible();
      await expect(card).toContainText("Bench Variation 00");

      // --- and the engine's moves, the ready ones and the refused ones ------
      await expect(page.getByTestId("review-actions-exercise")).toBeVisible();
      await expect(
        page.locator('[data-testid^="review-action-"][data-state="ready"]').first(),
      ).toBeVisible();
      // The inspiration pipeline does not exist yet, so its action is offered
      // blocked with the reason rather than quietly dropped (§16). Blocked
      // moves wait behind the scope's one "why" disclosure, closed until asked.
      const why = page.getByTestId("review-actions-cycle-blocked");
      const inspiration = why.getByTestId(
        /^review-action-introduce_inspiration_exercise/,
      );
      await expect(inspiration.first()).toBeHidden();
      await why.getByText("Why not other changes?").click();
      await expect(inspiration.first()).toBeVisible();
      await expect(inspiration.first()).toHaveAttribute("data-state", "blocked");

      // --- the next fortnight, drafted from those moves ---------------------
      // With no model bound there is nothing to ask, so the offer is absent
      // rather than present and refusing.
      await expect(page.getByTestId("use-ai-plan")).toHaveCount(0);
      await page.getByTestId("use-deterministic-plan").click();
      await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 30_000 });
      const nextCycleId = page.url().split("/plan/")[1]!;
      expect(nextCycleId).not.toBe(cycleId);

      // A proposal, not a schedule: it says where it came from and is not live.
      await expect(page.getByTestId("draft-source")).toContainText("Starter template");
      // No model behind this deployment, so there is nothing else to ask.
      await expect(page.getByTestId("regenerate-cycle")).toHaveCount(0);

      await page.getByTestId("activate-cycle").click();
      await expect(page).toHaveURL(/\/today/, { timeout: 30_000 });

      // --- one cycle finished, one live, in the same transaction ------------
      expect(await cycleStatuses()).toMatchObject({
        [cycleId]: "completed",
        [nextCycleId]: "active",
      });

      await page.goto("/plan");
      await expect(page.getByTestId(`cycle-status-${cycleId}`)).toHaveText("Completed");
      await expect(page.getByTestId(`cycle-status-${nextCycleId}`)).toHaveText(
        "Active",
      );

      // --- and Today is about the new one -----------------------------------
      await page.goto("/today");
      await expect(page.getByTestId("cycle-progress")).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId("cycle-ended")).toHaveCount(0);
    } finally {
      await authenticator.dispose();
    }
  });

  test("the tap on a finished cycle measures it with no second question", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Tapper");
      await onboard(page);
      const cycleId = await buildAndActivate(page);
      await logAndFinishToday(page);
      await ageCycle(cycleId);

      // --- the entry tap is the request ---------------------------------------
      await page.goto("/plan");
      await page.getByTestId(`cycle-review-${cycleId}`).click();
      await expect(page.getByTestId("review-tiles")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("compute-review")).toHaveCount(0);
      // The request leaves the address, so a reload or Back cannot repeat it.
      await expect(page).toHaveURL(new RegExp(`/review/${cycleId}$`));
      expect(await cycleStatuses()).toMatchObject({ [cycleId]: "completed" });
    } finally {
      await authenticator.dispose();
    }
  });

  test("a cycle still running says when its review opens and offers nothing to compute", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Midway");
      await onboard(page);
      const cycleId = await buildAndActivate(page);

      // Nothing on Today or the plan list points at a review yet.
      await expect(page.getByTestId("cycle-ended")).toHaveCount(0);
      await page.goto("/plan");
      await expect(page.getByTestId(`cycle-review-${cycleId}`)).toHaveCount(0);

      // The route is still reachable by hand, and answers honestly.
      await page.goto(`/review/${cycleId}`);
      const open = page.getByTestId("review-window-open");
      await expect(open).toBeVisible({ timeout: 20_000 });
      await expect(open).toContainText("window closes");
      await expect(page.getByTestId("compute-review")).toHaveCount(0);
      await expect(page.getByTestId("use-deterministic-plan")).toHaveCount(0);
    } finally {
      await authenticator.dispose();
    }
  });
});
