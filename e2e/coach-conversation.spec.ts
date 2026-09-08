import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { Pool } from "pg";

import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import { E2E_DATABASE_URL, resetIdentity } from "./support/reset-database";
import { addVirtualAuthenticator } from "./support/virtual-authenticator";

/**
 * The conversation itself, in a browser, against a model.
 *
 * plan-controls.spec.ts covers what the deterministic controls do with
 * `ENABLE_AI=false`; these are the acceptance rows that need a reply to exist
 * at all — a question answered against a manual plan, a plan with nothing logged
 * against it, a proposal reviewed and approved, one checked against the plan and
 * approved from another screen, one rejected, a proposal that names something the
 * server never offered, a provider that is down, and a conversation deleted.
 *
 * The model is the stub on MODEL_STUB_PORT (e2e/support/model-stub.mjs), and
 * this project's server is booted with `ENABLE_AI=true` pointed at it
 * (playwright.config.ts). So the gateway, its transport policy and its
 * `ai_runs` accounting are the real ones and nothing leaves the machine. What
 * these journeys cannot show is that a real provider answers in this shape;
 * that is what an authorized live smoke is for, and it has not been run.
 *
 * Serial, and each test registers its own user: registration is invite-only
 * after the first, so the identity reset runs before EACH test and a journey
 * spanning several screens lives in one test.
 */

test.describe.configure({ mode: "serial", timeout: 180_000 });

test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.coachConversation),
});

const STUB = `http://localhost:${String(process.env.MODEL_STUB_PORT ?? 3199)}`;
const CYCLE_DAYS = 14;

/** What the stub answers with for the rest of this test. */
async function useScenario(
  scenario: Record<string, unknown> & { kind: string },
): Promise<void> {
  const response = await fetch(`${STUB}/__scenario`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(scenario),
  });
  if (!response.ok) throw new Error(`the model stub refused the scenario`);
}

/**
 * The prompt the app actually sent, read back from the stub.
 *
 * Some acceptance rows are about what the server tells the model, not about
 * what the model says back — with a stub answering, the reply text proves
 * nothing, but the prompt is the app's own work and is worth asserting.
 */
async function lastPrompt(): Promise<string> {
  const response = await fetch(`${STUB}/__requests`);
  if (!response.ok) throw new Error("the model stub would not report its requests");
  const { requests } = (await response.json()) as { requests: { prompt: string }[] };
  const last = requests.at(-1);
  if (last === undefined) throw new Error("the app never called the model");
  return last.prompt;
}

test.beforeEach(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
  } finally {
    await pool.end();
  }
  await useScenario({ kind: "answer", reply: "Your plan has one workout today." });
});

async function withPool<T>(work: (pool: Pool) => Promise<T>): Promise<T> {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    return await work(pool);
  } finally {
    await pool.end();
  }
}

/**
 * The plan's revision and its open change requests, read from the database.
 *
 * Every journey compares against the revision the cycle had once it was
 * activated rather than a literal: activating a draft is itself a revision, so
 * a freshly built plan does not start at zero. What matters is that a question
 * leaves the number where it was and an approval moves it exactly once.
 */
async function planState(cycleId: string): Promise<{
  revision: number;
  requests: { status: string; kind: string }[];
}> {
  return withPool(async (pool) => {
    const cycle = await pool.query<{ revision: number }>(
      "select revision from training_cycles where id = $1",
      [cycleId],
    );
    const requests = await pool.query<{ status: string; kind: string }>(
      "select status, kind from plan_change_requests where cycle_id = $1",
      [cycleId],
    );
    return { revision: cycle.rows[0]!.revision, requests: requests.rows };
  });
}

async function register(page: Page, displayName: string): Promise<void> {
  await page.goto("/register");
  await page.getByTestId("display-name-input").fill(displayName);
  await page.getByTestId("register-button").click();
}

async function onboard(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  await page.getByTestId("goal-input").fill("Get stronger");
  await page.getByTestId("experience-select-intermediate").click();
  await page.getByTestId("pick-unit-system-metric").click();
  await page.getByTestId("pick-effort-scale-rir").click();
  for (const weekday of [0, 1, 2, 3, 4, 5, 6]) {
    await page.getByTestId(`pick-day-${String(weekday)}`).click();
  }
  await page.getByTestId("max-minutes-input-value").fill("60");
  await page.getByTestId("equipment-select-all").click();
  await page.getByTestId("save-onboarding").click();
  await expect(page).toHaveURL(/\/plan\//, { timeout: 30_000 });
}

/**
 * A manual plan whose day 0 and day 2 carry the same exercise, activated so
 * that day 0 is today.
 *
 * The repeated exercise is what makes an edit proposal possible: a target
 * option the engine computed needs a completed working set for the exercise
 * the option is about, and the day it lands on has to be in the future.
 */
async function buildAndActivate(page: Page): Promise<string> {
  await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });
  // Onboarding's own generated draft is discarded: a leftover draft is what a
  // replacement planner would reuse, which is not what these journeys assert.
  await page.getByTestId("delete-cycle").click();
  await page.getByTestId("delete-cycle-confirmed").click();
  await expect(page).toHaveURL(/\/plan$/, { timeout: 20_000 });

  await page.goto("/plan/new");
  await expect(page.getByTestId("cycle-form")).toBeVisible();
  await page.getByTestId("cycle-goal-input").fill("Base building");

  for (const dayIndex of [0, 2]) {
    await page.getByTestId(`day-name-${String(dayIndex)}`).fill(`Full body`);
    await page.getByTestId(`add-exercise-${String(dayIndex)}`).click();
    await page.getByTestId("exercise-search-input").fill("Bench Variation 00");
    const offered = page.getByTestId(/^pick-exercise-/).first();
    await expect(offered).toBeVisible({ timeout: 10_000 });
    await offered.click();
    await expect(page.getByTestId(`exercise-row-${String(dayIndex)}-0`)).toBeVisible();
  }

  for (const dayIndex of [
    1,
    ...Array.from({ length: CYCLE_DAYS - 3 }, (_u, i) => i + 3),
  ]) {
    await page.getByTestId(`rest-toggle-${String(dayIndex)}`).click();
  }

  await page.getByTestId("save-cycle").click();
  await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });
  const cycleId = page.url().split("/plan/")[1]!;

  await page.getByTestId("activate-cycle").click();
  await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
  return cycleId;
}

function field(row: Locator, name: "load" | "reps"): Locator {
  return row.getByTestId(new RegExp(`^set-${name}-[0-9a-f-]{36}$`));
}

/**
 * Today's workout, logged and finished, so the engine has evidence.
 *
 * Three completed working sets at the planned target is what a linear
 * progression needs to offer the next one; without them the only target option
 * on any day is "keep", and the proposal journey would be asserting nothing.
 */
async function logAndFinishToday(page: Page): Promise<void> {
  await expect(page.getByTestId("today-workout")).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("start-workout").click();
  await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });

  const rows = page.getByTestId(/^set-row-/);
  await expect(rows.first()).toBeVisible({ timeout: 20_000 });
  const count = await rows.count();

  for (let index = 0; index < count; index += 1) {
    const row = rows.nth(index);
    await expect(row.getByRole("textbox", { name: "Load (kg)" })).toBeVisible({
      timeout: 20_000,
    });
    await field(row, "load").fill("60");
    await field(row, "reps").fill("8");
    await row.getByTestId(/^complete-set-/).click();
    await expect(row.getByTestId(/^set-sync-/)).toHaveCount(0, { timeout: 20_000 });
  }

  await page.getByTestId("finish-workout").click();
  await page.getByTestId("finish-session").click();
  await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
}

/**
 * Opens the coach from the plan screen, the way the acceptance row names it.
 *
 * The entry opens the panel over the screen the user is on instead of
 * navigating, so there is no URL to wait for: the panel becoming visible is
 * what says the conversation is ready to take a question.
 */
async function askFromPlan(page: Page, question: string): Promise<void> {
  await page.goto("/plan");
  await page.getByTestId("plan-coach-entry").click();
  await expect(page.getByTestId("coach-panel")).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("coach-input").fill(question);
  await page.getByTestId("coach-send").click();
}

test.describe("asking the coach in a browser", () => {
  test("answers a question about an existing manual plan and changes nothing", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "Curious");
      await onboard(page);
      const cycleId = await buildAndActivate(page);
      const activated = (await planState(cycleId)).revision;

      await askFromPlan(page, "What does my plan say for today?");

      await expect(page.getByTestId("coach-reply")).toContainText(
        "Your plan has one workout today.",
        { timeout: 60_000 },
      );
      // A question is a read: no proposal card, and the plan is untouched.
      await expect(page.getByTestId("coach-proposal")).toHaveCount(0);
      expect(await planState(cycleId)).toMatchObject({
        revision: activated,
        requests: [],
      });
    } finally {
      await authenticator.dispose();
    }
  });

  test("fails the turn when the reply names an option the server never offered", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "Forged");
      await onboard(page);
      const cycleId = await buildAndActivate(page);
      const activated = (await planState(cycleId)).revision;
      await useScenario({
        kind: "propose_unoffered_option",
        reply: "I have raised Thursday for you.",
      });

      await askFromPlan(page, "Add weight to my next session");

      // The turn fails outright rather than showing a reply with a proposal
      // nobody can approve: the id resolves to nothing the server computed.
      await expect(page.getByTestId("coach-failure")).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId("coach-proposal")).toHaveCount(0);
      expect(await planState(cycleId)).toMatchObject({
        revision: activated,
        requests: [],
      });
    } finally {
      await authenticator.dispose();
    }
  });

  test("with nothing logged, the server tells the model why nothing can go up", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "Fresh");
      await onboard(page);
      const cycleId = await buildAndActivate(page);
      const activated = (await planState(cycleId)).revision;

      await askFromPlan(page, "Can I add weight on Thursday?");
      await expect(page.getByTestId("coach-reply")).toBeVisible({ timeout: 60_000 });

      /*
       * A brand-new plan has no completed set anywhere, so the engine can offer
       * no increase. The reason for that is the server's to write: a model left
       * to explain an empty option list invents a progression rule. What the
       * browser can show is that the reason was sent and that no numeric option
       * was offered alongside it.
       */
      const prompt = await lastPrompt();
      expect(prompt).toContain("Why some exercises have no target option");
      expect(prompt).toContain("No completed working set");
      expect(prompt).not.toMatch(/- target option [^:]+: raise/);
      expect(await planState(cycleId)).toMatchObject({
        revision: activated,
        requests: [],
      });
    } finally {
      await authenticator.dispose();
    }
  });

  test("records a proposal the user reviews, and applies it only on approval", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "Progressing");
      await onboard(page);
      const cycleId = await buildAndActivate(page);
      await logAndFinishToday(page);
      const activated = (await planState(cycleId)).revision;
      await useScenario({
        kind: "propose_option",
        reply: "Your logged sets support a small step up on the next session.",
      });

      await askFromPlan(page, "Can I go up next time?");

      const proposal = page.getByTestId("coach-proposal");
      await expect(proposal).toBeVisible({ timeout: 60_000 });
      // Recorded as intent, and nothing has moved yet.
      const reviewed = await planState(cycleId);
      expect(reviewed.revision).toBe(activated);
      expect(reviewed.requests).toEqual([{ status: "pending", kind: "edit" }]);

      await page.getByTestId("coach-proposal-approve").click();

      // The approval is confirmed to the user, and the review controls go: an
      // applied change must not be sitting there approvable a second time.
      await expect(page.getByText("Plan updated")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("coach-proposal-review")).toHaveCount(0);

      const applied = await planState(cycleId);
      expect(applied.revision).toBe(activated + 1);
      expect(applied.requests).toEqual([{ status: "applied", kind: "edit" }]);
    } finally {
      await authenticator.dispose();
    }
  });

  test("a proposal stays reviewable while the user checks the plan and moves screens", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "Comparing");
      await onboard(page);
      const cycleId = await buildAndActivate(page);
      await logAndFinishToday(page);
      const activated = (await planState(cycleId)).revision;
      await useScenario({
        kind: "propose_option",
        reply: "Your logged sets support a small step up on the next session.",
      });

      // --- asked from the cycle page, answered over it ----------------------
      await page.goto(`/plan/${cycleId}`);
      await page.getByTestId("cycle-coach-entry").click();
      const panel = page.getByTestId("coach-panel");
      await expect(panel).toBeVisible({ timeout: 20_000 });
      await page.getByTestId("coach-input").fill("Can I go up next time?");
      await page.getByTestId("coach-send").click();

      await expect(panel.getByTestId("coach-proposal")).toBeVisible({
        timeout: 60_000,
      });
      const reviewed = await planState(cycleId);
      expect(reviewed.revision).toBe(activated);
      expect(reviewed.requests).toEqual([{ status: "pending", kind: "edit" }]);

      /*
       * The point of the panel: reading the plan the suggestion is about costs
       * the user nothing. Minimizing leaves the route alone, so the day the
       * change lands on is right there and the proposal is not abandoned — the
       * bubble says a review is still waiting.
       */
      await page.getByTestId("coach-panel-minimize").click();
      await expect(panel).toBeHidden();
      await expect(page).toHaveURL(new RegExp(`/plan/${cycleId}$`));
      await expect(page.getByTestId("day-card-2")).toBeVisible();
      await expect(page.getByTestId("coach-bubble")).toHaveAttribute(
        "aria-label",
        /1 change waiting/,
      );

      // --- and it survives leaving the screen entirely ----------------------
      await page.getByTestId("nav-today").click();
      await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
      await expect(page.getByTestId("today-greeting")).toBeVisible({
        timeout: 20_000,
      });

      await page.getByTestId("coach-bubble").click();
      await expect(panel).toBeVisible();
      // The same pending review, not a re-asked question: one request, still open.
      await expect(panel.getByTestId("coach-proposal")).toBeVisible();
      expect((await planState(cycleId)).requests).toEqual([
        { status: "pending", kind: "edit" },
      ]);

      await page.getByTestId("coach-proposal-approve").click();

      // Approved from wherever the user happened to be, with the same
      // confirmation and the same withdrawal of the review controls.
      await expect(page.getByText("Plan updated")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("coach-proposal-review")).toHaveCount(0);
      await expect(page).toHaveURL(/\/today/);

      const applied = await planState(cycleId);
      expect(applied.revision).toBe(activated + 1);
      expect(applied.requests).toEqual([{ status: "applied", kind: "edit" }]);
    } finally {
      await authenticator.dispose();
    }
  });

  test("rejecting the proposal leaves the plan exactly as it was", async ({ page }) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "Declining");
      await onboard(page);
      const cycleId = await buildAndActivate(page);
      await logAndFinishToday(page);
      const activated = (await planState(cycleId)).revision;
      await useScenario({
        kind: "propose_option",
        reply: "Your logged sets support a small step up on the next session.",
      });

      await askFromPlan(page, "Can I go up next time?");
      await expect(page.getByTestId("coach-proposal")).toBeVisible({ timeout: 60_000 });

      await page.getByTestId("coach-proposal-reject").click();

      // Declining is a decision the app has to record, not a no-op it can
      // forget: the request is closed so the same suggestion cannot be
      // approved later, and the plan itself never moved.
      await expect(page.getByTestId("coach-proposal-review")).toHaveCount(0, {
        timeout: 30_000,
      });
      const after = await planState(cycleId);
      expect(after.revision).toBe(activated);
      expect(after.requests).toEqual([{ status: "cancelled", kind: "edit" }]);
    } finally {
      await authenticator.dispose();
    }
  });

  test("says so when the model is down, and the plan still works without it", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "Stranded");
      await onboard(page);
      const cycleId = await buildAndActivate(page);
      const activated = (await planState(cycleId)).revision;
      await useScenario({ kind: "down" });

      await askFromPlan(page, "How is my week looking?");

      await expect(page.getByTestId("coach-failure")).toBeVisible({ timeout: 60_000 });
      expect(await planState(cycleId)).toMatchObject({
        revision: activated,
        requests: [],
      });

      // The deterministic control beside it is unaffected: a plan can still be
      // changed and a workout can still be started with no model answering.
      await page.goto("/today");
      await page.getByTestId("rest-today-preview").click();
      await expect(page.getByTestId("rest-today-review")).toBeVisible({
        timeout: 20_000,
      });
      await page.getByTestId("rest-today-confirm").click();
      await expect(page.getByTestId("today-workout-rest")).toBeVisible({
        timeout: 20_000,
      });
      expect((await planState(cycleId)).revision).toBe(activated + 1);
    } finally {
      await authenticator.dispose();
    }
  });

  test("deleting the conversation removes it and withdraws what it proposed", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "Deleting");
      await onboard(page);
      const cycleId = await buildAndActivate(page);
      await logAndFinishToday(page);
      const activated = (await planState(cycleId)).revision;
      await useScenario({
        kind: "propose_option",
        reply: "Here is a step up for the next session.",
      });

      await askFromPlan(page, "Can I go up next time?");
      await expect(page.getByTestId("coach-proposal")).toBeVisible({ timeout: 60_000 });

      await page.getByTestId("coach-delete").click();
      await page.getByTestId("coach-delete-confirm-button").click();

      // The content is gone from the screen…
      await expect(page.getByTestId("coach-empty")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("coach-reply")).toHaveCount(0);

      // …and so is the authority the conversation left behind: the proposal is
      // withdrawn rather than sitting there approvable, and the plan is intact.
      const after = await planState(cycleId);
      expect(after.revision).toBe(activated);
      expect(after.requests).toEqual([{ status: "cancelled", kind: "edit" }]);
    } finally {
      await authenticator.dispose();
    }
  });
});
