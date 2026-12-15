import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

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
 * PRODUCT_SPEC.md §27 journeys 17, 18 and 33: the next fortnight planned by a
 * model from the cycle review, read as a diff, and approved.
 *
 * This instance is booted with `ENABLE_AI=true` against the model stub
 * (playwright.config.ts), so the gateway, its transport policy, its `ai_runs`
 * accounting, the gates, the stored diff and the activation transaction are all
 * the real ones and nothing leaves the machine. The stub answers the
 * `next_cycle_plan` scenario by reading the previous cycle back out of the
 * prompt and citing the actions the app itself offered — so a prompt that stops
 * carrying them fails this file loudly, which is the intended coupling.
 *
 * The plan is built with a rule and a weight, unlike the deterministic
 * journey's: the engine is never consulted about a manual row, so without them
 * every action on offer would propose nothing and "what changed" would honestly
 * be "nothing". With three sets logged at target, the load moves — and the
 * number that moves it comes from the engine, never from the model.
 *
 * Serial, and each test registers its own user: registration is invite-only
 * after the first, so the identity reset runs before EACH test and a journey
 * spanning several screens lives in one test.
 */

test.describe.configure({ mode: "serial", timeout: 240_000 });

/** Cycles start on "today" in the profile's zone; pin the browser to it. */
test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.aiNextCycle),
});

const STUB = `http://localhost:${String(process.env.MODEL_STUB_PORT ?? 3199)}`;

/** The exercise targets that give the engine something to move. */
const TARGETS = { progression: "linear", reps: 8, targetLoadKg: 60 } as const;

/** What the stub answers with for the rest of this test. */
async function useScenario(
  scenario: Record<string, unknown> & { kind: string },
): Promise<void> {
  const response = await fetch(`${STUB}/__scenario`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(scenario),
  });
  if (!response.ok) throw new Error("the model stub refused the scenario");
}

test.beforeEach(async () => {
  await withPool(resetIdentity);
  /*
   * Onboarding asks this instance's model for a first cycle on the way in.
   * Answering with something that is not a plan sends it down the fallback
   * path to the engine's template, which is a known starting point — and it
   * keeps a first-cycle request from ever being answered as a next-cycle one.
   */
  await useScenario({ kind: "not_json" });
});

/**
 * Everything up to a computed review of a finished cycle: the point both
 * journeys start asking for a next fortnight from.
 */
async function reviewFinishedCycle(page: Page): Promise<{ cycleId: string }> {
  const cycleId = await buildAndActivate(page, TARGETS, { regularCycle: true });
  await logAndFinishToday(page);
  await ageCycle(cycleId);

  await page.goto(`/review/${cycleId}`);
  await page.getByTestId("compute-review").click();
  await expect(page.getByTestId("review-tiles")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("review-tile-workouts")).toHaveText("1 of 1");

  return { cycleId };
}

test.describe("planning the next cycle with a model", () => {
  test("the model's fortnight is read as a diff and approved", async ({ page }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Planner");
      await onboard(page);
      const { cycleId } = await reviewFinishedCycle(page);

      // --- the model plans it, from the actions the review offered ----------
      await useScenario({ kind: "next_cycle_plan" });
      await expect(page.getByTestId("use-ai-plan")).toBeEnabled();
      await page.getByTestId("use-ai-plan").click();

      await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 60_000 });
      const nextCycleId = page.url().split("/plan/")[1]!;
      expect(nextCycleId).not.toBe(cycleId);

      // --- a proposal that says who wrote it, and what it changed -----------
      await expect(page.getByTestId("draft-source")).toContainText("Suggested by AI");

      const panel = page.getByTestId("plan-diff");
      await expect(panel).toBeVisible();
      await expect(panel).toContainText("Changes from your last cycle");
      await expect(page.getByTestId("plan-diff-summary")).toBeVisible();

      // The weight moved, and it moved to the number the engine chose: the
      // model is never shown the field. Named by the change rather than taken
      // first: the session trained a week ago is folded onto its weekday, so
      // the diff also carries the day it arrived on, under the same rule.
      const change = page
        .getByTestId(/^plan-diff-change-/)
        .filter({ hasText: "60 kg →" })
        .first();
      await expect(change).toBeVisible();
      await expect(change).toContainText("60 kg →");
      await expect(change).toContainText("Add weight");
      // Its own sentence about the change, from the answer that proposed it.
      await expect(change).toContainText("the app allowed here");

      // --- approved, which finishes one cycle and starts the other ----------
      await page.getByTestId("activate-cycle").click();
      await expect(page).toHaveURL(/\/today/, { timeout: 30_000 });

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

  test("a model that is down leaves the engine's plan, with the reason said out loud", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Undeterred");
      await onboard(page);
      const { cycleId } = await reviewFinishedCycle(page);

      // --- the provider is unreachable, and the user still gets a plan ------
      await useScenario({ kind: "down" });
      await page.getByTestId("use-ai-plan").click();

      await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 60_000 });
      const nextCycleId = page.url().split("/plan/")[1]!;
      expect(nextCycleId).not.toBe(cycleId);

      // Not passed off as the model's work.
      await expect(page.getByTestId("draft-source")).toContainText("Starter template");
      await expect(page.getByTestId("plan-diff-fallback")).toContainText(
        "the engine's plan",
      );
      await expect(page.getByTestId("plan-diff")).toBeVisible();
      // Nothing to swap for: this already is the deterministic plan.
      await expect(page.getByTestId("use-deterministic-instead")).toHaveCount(0);

      // --- and it activates like any other draft ----------------------------
      await page.getByTestId("activate-cycle").click();
      await expect(page).toHaveURL(/\/today/, { timeout: 30_000 });

      expect(await cycleStatuses()).toMatchObject({
        [cycleId]: "completed",
        [nextCycleId]: "active",
      });
    } finally {
      await authenticator.dispose();
    }
  });
});
