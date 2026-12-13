import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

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
 * PRODUCT_SPEC.md §27 journey 21: an exercise travels from a saved clip to a
 * live cycle.
 *
 * This instance is booted with `ENABLE_AI=true` against the model stub
 * (playwright.config.ts), so the vision call, its `ai_runs` accounting, the
 * matching ladder, the approval transaction, the review's allowed actions, the
 * planner's gates and the activation are all the real ones and nothing leaves
 * the machine. The stub names the exercise from the title the user typed, which
 * is how the journey decides what the clip shows — and which fails loudly if
 * the caption block ever stops reaching the model.
 *
 * The plan the model then writes has to carry that exercise as
 * `sourceType: "inspiration"` against the offer the review made, or gate 13
 * refuses it and the engine's plan lands instead. That is the coupling this
 * file is for.
 */

test.describe.configure({ mode: "serial", timeout: 300_000 });

test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.inspirationAi),
});

const STUB = `http://localhost:${String(process.env.MODEL_STUB_PORT ?? 3199)}`;

/** The exercise targets that give the engine something to move. */
const TARGETS = { progression: "linear", reps: 8, targetLoadKg: 60 } as const;

/** A 1×1 red PNG — a real file in the mime allowlist, and nothing more. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64",
);

/** Nothing in the seeded catalog is called this, so it has to be created. */
const APPROVED_EXERCISE = "Sandbag Shoulder Carry";

/** The carry role's seeded pattern slug — see the create step below. */
const CARRY_PATTERN = "loaded-carry";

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

/** A candidate card, told apart from the controls that share its prefix. */
function candidateCard(page: Page): Locator {
  return page.getByTestId(/^candidate-[0-9a-f]{8}-/).first();
}

test.beforeEach(async () => {
  await withPool(resetIdentity);
  // Onboarding asks this instance's model for a first cycle on the way in;
  // answering with prose sends it down the fallback to the engine's template,
  // which is a known starting point.
  await useScenario({ kind: "not_json" });
});

test.describe("an approved inspiration exercise reaches the next cycle", () => {
  test("the model names the clip and the next fortnight adds it", async ({ page }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Curator");
      await onboard(page);
      const cycleId = await buildAndActivate(page, TARGETS, { regularCycle: true });

      // --- the clip is analysed, and the analysis is a proposal --------------
      await useScenario({ kind: "media_analysis" });

      await page.goto("/inspiration");
      await page.getByTestId("inspiration-ai-note").waitFor();
      await page
        .getByTestId("inspiration-file")
        .setInputFiles({ name: "carry.png", mimeType: "image/png", buffer: PNG });
      await page.getByTestId("inspiration-title").fill(APPROVED_EXERCISE);
      await page.getByTestId("inspiration-submit").click();

      const entry = page.getByTestId(/^inspiration-item-/).first();
      await expect(entry).toBeVisible({ timeout: 30_000 });
      // The screen drives the drain; the stub answers the vision role.
      await expect(entry.getByTestId(/^inspiration-status-/)).toHaveText(
        "Needs your review",
        { timeout: 90_000 },
      );
      await expect(entry).toContainText("1 to review");

      await entry.getByRole("link", { name: "Open" }).click();
      await expect(page).toHaveURL(/\/inspiration\/[0-9a-f-]{36}/, { timeout: 20_000 });

      const candidate = candidateCard(page);
      await expect(candidate).toBeVisible({ timeout: 20_000 });
      // Named from the caption the app sent, read back out of the prompt.
      await expect(candidate).toContainText(APPROVED_EXERCISE);
      await expect(candidate).toContainText("Read from the media by the model");

      // --- approved into the library as a new exercise ----------------------
      /*
       * The pattern is required and the analysis proposed none, so the reader
       * picks it. It has to be a pattern the template plans around and an
       * exercise the profile can train — `loaded-carry` is the carry role, the
       * seed writes it, and the analysis reports bodyweight equipment, which
       * onboarding's "select all" owns. Without those the created exercise
       * would be invisible to planning and the offer below would stay blocked.
       */
      await candidate.getByTestId("candidate-pattern").click();
      await page.getByTestId(`pick-candidate-pattern-${CARRY_PATTERN}`).click();
      await candidate.getByTestId("candidate-create").click();
      await expect(candidate).toContainText("Added as a new exercise", {
        timeout: 30_000,
      });

      await page.goto("/inspiration");
      await expect(page.getByTestId(/^inspiration-status-/).first()).toHaveText(
        "Approved",
        { timeout: 20_000 },
      );

      // --- a finished cycle, measured --------------------------------------
      await page.goto("/today");
      await logAndFinishToday(page);
      await ageCycle(cycleId);

      await page.goto(`/review/${cycleId}`);
      await page.getByTestId("compute-review").click();
      await expect(page.getByTestId("review-tiles")).toBeVisible({ timeout: 30_000 });

      // The approval is what unblocks the offer; nothing else feeds it.
      const offer = page.getByTestId("review-action-introduce_inspiration_exercise");
      await expect(offer).toBeVisible();
      await expect(offer).toHaveAttribute("data-state", "ready");

      // --- the model plans the fortnight and adds it ------------------------
      await useScenario({ kind: "next_cycle_plan" });
      await expect(page.getByTestId("use-ai-plan")).toBeEnabled();
      await page.getByTestId("use-ai-plan").click();

      await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 90_000 });
      const nextCycleId = page.url().split("/plan/")[1]!;
      expect(nextCycleId).not.toBe(cycleId);

      await expect(page.getByTestId("draft-source")).toContainText("Suggested by AI");
      await expect(page.getByTestId("plan-diff")).toBeVisible();

      // The first of the two: the model writes one week and the app repeats it,
      // so the exercise it added shows up on both weeks of the diff.
      const added = page
        .locator('[data-testid^="plan-diff-change-"]', { hasText: APPROVED_EXERCISE })
        .first();
      await expect(added).toContainText("Added");
      // The diff says where it came from, which is the whole point of the
      // source type surviving the gates.
      await expect(added).toContainText("From your inbox");

      // --- and activating it finishes one cycle and starts the other --------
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
