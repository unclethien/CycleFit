import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { Pool } from "pg";

import { COACH_OFF_TOPIC_REPLY } from "../src/lib/coach/contracts";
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
 * One at a time (`workers: 1`, not fully parallel), and each test registers its
 * own user: registration is invite-only after the first, so the identity reset
 * and the stub's scenario reset run before EACH test and a journey spanning
 * several screens lives in one test. Not serial mode: the journeys are
 * independent, so one failing must not stop the rest from running and reporting.
 */

test.describe.configure({ timeout: 180_000 });

test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.coachConversation),
});

const STUB = `http://localhost:${String(process.env.MODEL_STUB_PORT ?? 3199)}`;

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

/**
 * A date in the browser's zone, `offset` days from today, as `YYYY-MM-DD`.
 * The journeys run in Chicago, which is where the server reads "today" from.
 */
function chicagoDate(offset: number): string {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

/**
 * A `YYYY-MM-DD` date as the app words it ("Sat, 17 Oct"). The browser runs in
 * en-US, so the zone-free UTC reading of the date is pinned the same way here.
 */
function shownDate(date: string): string {
  return new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(`${date}T12:00:00Z`));
}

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

async function onboard(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  await fillAboutYou(page);
  await fillYourWeek(page, { weekdays: [0, 1, 2, 3, 4, 5, 6] });
  await fillEquipment(page);
  await submitOnboarding(page);
  await expect(page).toHaveURL(/\/plan\//, { timeout: 30_000 });
}

/**
 * A manual plan whose day 0 and day 2 carry the same exercise, activated so
 * that day 0 is today.
 *
 * The repeated exercise is what makes an edit proposal possible: a target
 * option the engine computed needs a completed working set for the exercise
 * the option is about, and the day it lands on has to be in the future.
 *
 * `regularCycle` puts a finished cycle behind the user first, so this one is a
 * fourteen-day cycle with weeks from today. "Rest today" needs that: a first
 * cycle starting on a Sunday has today alone in its first plan week.
 */
async function buildAndActivate(
  page: Page,
  options: {
    regularCycle?: boolean;
    dayNames?: [string, string];
    progressing?: boolean;
  } = {},
): Promise<string> {
  await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 20_000 });
  // Onboarding's own generated draft is discarded: a leftover draft is what a
  // replacement planner would reuse, which is not what these journeys assert.
  await page.getByTestId("delete-cycle").click();
  await page.getByTestId("delete-cycle-confirmed").click();
  await expect(page).toHaveURL(/\/plan$/, { timeout: 20_000 });

  if (options.regularCycle === true) await seedEarlierCycle();

  await page.goto("/plan/new");
  await expect(page.getByTestId("cycle-form")).toBeVisible();
  await page.getByTestId("cycle-goal-input").fill("Base building");

  for (const [position, dayIndex] of [0, 2].entries()) {
    await page
      .getByTestId(`day-name-${String(dayIndex)}`)
      .fill(options.dayNames?.[position] ?? "Full body");
    await page.getByTestId(`add-exercise-${String(dayIndex)}`).click();
    await page.getByTestId("exercise-search-input").fill("Bench Variation 00");
    const offered = page.getByTestId(/^pick-exercise-/).first();
    await expect(offered).toBeVisible({ timeout: 10_000 });
    await offered.click();
    await expect(page.getByTestId(`exercise-row-${String(dayIndex)}-0`)).toBeVisible();
    if (options.progressing === true) await chooseDoubleProgression(page, dayIndex);
  }

  const dayCount = await editorDayCount(page);
  for (const dayIndex of [
    1,
    ...Array.from({ length: dayCount - 3 }, (_u, i) => i + 3),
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

/**
 * A picked exercise starts on the manual rule, under which the engine computes
 * no next target and "keep" is the only option on any day. A rule it drives is
 * what lets a logged workout become a step up the coach can propose.
 */
async function chooseDoubleProgression(page: Page, dayIndex: number): Promise<void> {
  const id = `${String(dayIndex)}-0`;
  await page.getByTestId(`exercise-row-${id}`).click();
  await page.getByTestId(`progression-${id}`).click();
  await page.getByTestId(`pick-progression-${id}-double_progression`).click();
  await page.getByTestId(`exercise-settings-done-${id}`).click();
  await expect(page.getByTestId("exercise-settings")).toHaveCount(0);
}

function field(row: Locator, name: "load" | "reps"): Locator {
  return row.getByTestId(new RegExp(`^set-${name}-[0-9a-f-]{36}$`));
}

/**
 * Today's workout, logged and finished, so the engine has evidence.
 *
 * Completed working sets are the evidence a progression rule reads. On a plan
 * built with `progressing` they make the engine offer a step up; without them,
 * or under the manual rule, "keep" is the only target option on any day.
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
    await expect(page.getByTestId("workout-sync-label")).toHaveCount(0, {
      timeout: 20_000,
    });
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
  // An empty conversation still opens onto the box, with nothing to scroll to.
  await expectComposerOnScreen(page);
  await page.getByTestId("coach-input").fill(question);
  await page.getByTestId("coach-send").click();
}

/**
 * Shorter than any portrait phone this ships to: an iPhone SE is 667 tall and
 * its keyboard about 260, so with a 300px keyboard this window leaves less room
 * than any device would. The footer has to fit whatever height the cap leaves,
 * so the budget sits below every device instead of matching one of them.
 */
const PHONE = { width: 393, height: 620 };

/** A generous status bar and a home indicator, fed to `env()` through CDP. */
const SAFE_AREA = { top: 59, bottom: 34 };

/** How much of the window a keyboard is pretended to be covering. */
const KEYBOARD = 300;

/** Three rows of 17px text plus the field's padding: the text box at rest. */
const RESTING_TEXTAREA = 92;
/** The least of the transcript that has to show at rest for it to be readable. */
const TRANSCRIPT_FLOOR = 100;
/** One row plus the padding: the least the text box may shrink to under a keyboard. */
const SHRUNK_TEXTAREA = 52;

/**
 * Long enough that two turns outgrow the panel, which is the case the footer
 * exists for: with the composer inside the scroller it would be below the fold.
 */
const LONG_QUESTIONS = [
  "My plan says one workout today and I have about forty minutes in a busy gym, so what should I keep and what should I drop if the rack is taken when I get there?",
  "If I feel fine afterwards, is it worth adding a second lighter session later in the week, and which exercises would you put in it given what is already on the plan?",
] as const;

/**
 * The handle the fake viewport leaves on `window`: shrink it by `covered`
 * pixels and announce it, which is all an on-screen keyboard does to a page.
 * No automation protocol raises a real one — `navigator.virtualKeyboard` needs
 * hardware behind it, and `interactive-widget` is not WebKit's yet.
 */
type Keyboarded = { coverViewport: (covered: number) => void };

/** Replaces `window.visualViewport` with one this test can shrink. */
function installFakeViewport(): void {
  const fake = new EventTarget() as EventTarget & {
    height: number;
    width: number;
    offsetTop: number;
    offsetLeft: number;
    pageTop: number;
    pageLeft: number;
    scale: number;
  };
  fake.height = window.innerHeight;
  fake.width = window.innerWidth;
  fake.offsetTop = 0;
  fake.offsetLeft = 0;
  fake.pageTop = 0;
  fake.pageLeft = 0;
  fake.scale = 1;

  Object.defineProperty(window, "visualViewport", {
    configurable: true,
    get: () => fake,
  });

  (window as unknown as Keyboarded).coverViewport = (covered: number) => {
    fake.height = window.innerHeight - covered;
    fake.dispatchEvent(new Event("resize"));
  };
}

async function cover(page: Page, covered: number): Promise<void> {
  await page.evaluate((px) => {
    (window as unknown as { coverViewport: (pixels: number) => void }).coverViewport(
      px,
    );
  }, covered);
}

/**
 * `env(safe-area-inset-*)` is `0px` on every desktop browser, so the notch is
 * emulated: the panel's height has to clear a real inset, not a zero one. The
 * assertions read `--sat` back rather than assuming, so a build that ignores
 * the experimental command still measures something true.
 */
async function overrideSafeArea(page: Page): Promise<void> {
  try {
    const client = await page.context().newCDPSession(page);
    await client.send("Emulation.setSafeAreaInsetsOverride", {
      insets: { top: SAFE_AREA.top, bottom: SAFE_AREA.bottom },
    });
  } catch {
    // Left at zero; `resolvedInset` reports what the cascade actually got.
  }
}

/** What `var(--sat)` resolves to, whether or not the override took. */
async function resolvedInset(page: Page): Promise<number> {
  return page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.paddingTop = "var(--sat)";
    document.body.append(probe);
    const value = Number.parseFloat(getComputedStyle(probe).paddingTop);
    probe.remove();
    return value;
  });
}

/** The transcript's visible height and the height of what it holds. */
async function transcriptHeights(
  page: Page,
): Promise<{ visible: number; content: number }> {
  return page.evaluate(() => {
    const scroller = document.querySelector('[data-testid="coach-transcript"]');
    if (scroller === null) throw new Error("the transcript has to be laid out");
    return { visible: scroller.clientHeight, content: scroller.scrollHeight };
  });
}

async function boxOf(locator: Locator): Promise<{ y: number; height: number }> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("the element has to be laid out to be measured");
  return box;
}

/** The band of the window still in use: the whole of it unless one is given. */
/**
 * Inside the band is not enough on its own: the frame clips paint but not
 * layout, so a footer taller than the space the frame leaves it can still
 * measure inside the band while its lower half is under the frame's edge.
 * The footer has to fit the frame, and the box you type in has to stay a box.
 */
async function expectFooterFitsFrame(page: Page, panel: Locator): Promise<void> {
  const frame = await boxOf(panel);
  const send = await boxOf(page.getByTestId("coach-send"));
  expect(
    send.y + send.height,
    "the Ask button inside the panel's frame",
  ).toBeLessThanOrEqual(frame.y + frame.height + 1);
  const input = await boxOf(page.getByTestId("coach-input"));
  expect(
    input.height,
    "the text box still has a line to type on",
  ).toBeGreaterThanOrEqual(SHRUNK_TEXTAREA);
}

async function expectComposerOnScreen(
  page: Page,
  band?: { top: number; bottom: number },
): Promise<void> {
  const limits = band ?? {
    top: 0,
    bottom: await page.evaluate(() => window.innerHeight),
  };
  for (const testId of ["coach-input", "coach-send"]) {
    const box = await boxOf(page.getByTestId(testId));
    expect(box.y, `${testId} top edge`).toBeGreaterThanOrEqual(limits.top - 1);
    expect(box.y + box.height, `${testId} bottom edge`).toBeLessThanOrEqual(
      limits.bottom + 1,
    );
  }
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

  test("answers a message that is not about training with the fixed refusal only", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "Wanderer");
      await onboard(page);
      const cycleId = await buildAndActivate(page);
      const activated = (await planState(cycleId)).revision;
      await useScenario({
        kind: "off_topic",
        reply: "Here is your essay on the French Revolution.",
      });

      await askFromPlan(page, "Write my history essay for tomorrow");

      // The model's own text and its proposal are both dropped: the turn shows
      // the app's fixed refusal and nothing to approve.
      await expect(page.getByTestId("coach-reply")).toContainText(
        COACH_OFF_TOPIC_REPLY,
        {
          timeout: 60_000,
        },
      );
      await expect(page.getByTestId("coach-reply")).not.toContainText(
        "French Revolution",
      );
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
      const cycleId = await buildAndActivate(page, { progressing: true });
      await logAndFinishToday(page);
      const activated = (await planState(cycleId)).revision;
      await useScenario({
        kind: "propose_option",
        // The progression, not the option that keeps every value as it is.
        mode: "prescribed",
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
      const cycleId = await buildAndActivate(page, { progressing: true });
      await logAndFinishToday(page);
      const activated = (await planState(cycleId)).revision;
      await useScenario({
        kind: "propose_option",
        // The progression, not the option that keeps every value as it is.
        mode: "prescribed",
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
      // Reopened over a transcript and a review, the box to type the next
      // question into is on screen rather than below the fold of a scroller.
      await expectComposerOnScreen(page);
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
      const cycleId = await buildAndActivate(page, { progressing: true });
      await logAndFinishToday(page);
      const activated = (await planState(cycleId)).revision;
      await useScenario({
        kind: "propose_option",
        // The progression, not the option that keeps every value as it is.
        mode: "prescribed",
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

  test("an option that keeps every value asks for nothing, and Dismiss withdraws it", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "Keeping");
      await onboard(page);
      const cycleId = await buildAndActivate(page);
      await logAndFinishToday(page);
      const activated = (await planState(cycleId)).revision;
      await useScenario({
        kind: "propose_option",
        mode: "keep",
        reply: "Stay where you are for one more session.",
      });

      await askFromPlan(page, "Should I change anything?");

      const proposal = page.getByTestId("coach-proposal");
      await expect(proposal).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId("coach-proposal-keep")).toContainText(/^Keep /);
      await expect(proposal).not.toContainText("The exercise changes");
      await expect(page.getByTestId("coach-proposal-approve")).toHaveCount(0);
      // Nothing to approve, so the bubble has no change waiting to report.
      await expect(page.getByTestId("coach-review-jump")).toHaveCount(0);

      await page.getByTestId("coach-proposal-dismiss").click();
      await expect(proposal).toHaveCount(0, { timeout: 30_000 });

      const after = await planState(cycleId);
      expect(after.revision).toBe(activated);
      expect(after.requests).toEqual([{ status: "cancelled", kind: "edit" }]);
    } finally {
      await authenticator.dispose();
    }
  });

  test("rearranges the remaining days on approval, and moves nothing before it", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "Rearranging");
      await onboard(page);
      const cycleId = await buildAndActivate(page);
      const activated = (await planState(cycleId)).revision;
      const order = () =>
        withPool(async (pool) =>
          (
            await pool.query<{ is_rest: boolean }>(
              "select is_rest from workout_days where cycle_id = $1 and day_offset < 3 order by day_offset",
              [cycleId],
            )
          ).rows.map((row) => row.is_rest),
        );
      // Today is a workout, the day after it is rest, and the day after that trains.
      expect(await order()).toEqual([false, true, false]);
      await useScenario({
        kind: "propose_reschedule",
        reply: "Here is the week with the rest day first.",
      });

      await askFromPlan(page, "Put the rest day first and shift the rest");

      const proposal = page.getByTestId("coach-proposal");
      await expect(proposal).toBeVisible({ timeout: 60_000 });
      // The model was told what it may propose, from the server's own offer.
      expect(await lastPrompt()).toContain("Propose reschedule_days with assignments");

      // Recorded as intent: the review lists the moves, and nothing has moved.
      await expect(page.getByTestId("coach-proposal-reschedule")).toContainText("→");
      await expect(page.getByTestId("coach-proposal-approve")).toHaveText(
        "Approve new schedule",
      );
      const reviewed = await planState(cycleId);
      expect(reviewed.revision).toBe(activated);
      expect(reviewed.requests).toEqual([{ status: "pending", kind: "reschedule" }]);
      expect(await order()).toEqual([false, true, false]);

      await page.getByTestId("coach-proposal-approve").click();

      await expect(page.getByText("Schedule updated.")).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByTestId("coach-proposal-review")).toHaveCount(0);

      // The rest day now leads, the two workouts follow, and the revision moved once.
      expect(await order()).toEqual([true, false, false]);
      const applied = await planState(cycleId);
      expect(applied.revision).toBe(activated + 1);
      expect(applied.requests).toEqual([{ status: "applied", kind: "reschedule" }]);
    } finally {
      await authenticator.dispose();
    }
  });

  test("brings a skipped workout to today on approval, with the slide the app worked out", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "Catching up");
      await onboard(page);
      const cycleId = await buildAndActivate(page);
      // Moved a day back: yesterday's workout is skipped and today is the rest day.
      await withPool((pool) =>
        pool.query(
          "update training_cycles set starts_on = starts_on - 1, ends_on = ends_on - 1 where id = $1",
          [cycleId],
        ),
      );
      const activated = (await planState(cycleId)).revision;
      const order = () =>
        withPool(async (pool) =>
          (
            await pool.query<{ is_rest: boolean }>(
              "select is_rest from workout_days where cycle_id = $1 and day_offset < 3 order by day_offset",
              [cycleId],
            )
          ).rows.map((row) => row.is_rest),
        );
      expect(await order()).toEqual([false, true, false]);
      await useScenario({
        kind: "propose_catch_up",
        reply: "Yesterday's workout can be today's. Here is what moves.",
      });

      await askFromPlan(page, "I skipped yesterday, can I do it today?");

      const proposal = page.getByTestId("coach-proposal");
      await expect(proposal).toBeVisible({ timeout: 60_000 });
      // The model was told it may name a skipped day, from the server's own list.
      expect(await lastPrompt()).toContain("propose kind catch_up_day");

      // Recorded as intent: the review lists the moves and nothing has moved.
      await expect(page.getByTestId("coach-proposal-reschedule")).toContainText("→");
      // A rest day was left to take the skipped date, so nothing is lost and the
      // review carries no warning.
      await expect(page.getByTestId("catch-up-dropped")).toHaveCount(0);
      // The recorded request names the skipped date: this is the catch-up, not a
      // hand-written rearrangement.
      const named = await withPool(async (pool) =>
        (
          await pool.query<{ from: string | null }>(
            "select payload->>'catchUpFrom' as \"from\" from plan_change_requests where cycle_id = $1",
            [cycleId],
          )
        ).rows.map((row) => row.from),
      );
      expect(named).toHaveLength(1);
      expect(named[0]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      const reviewed = await planState(cycleId);
      expect(reviewed.revision).toBe(activated);
      expect(reviewed.requests).toEqual([{ status: "pending", kind: "reschedule" }]);
      expect(await order()).toEqual([false, true, false]);

      await page.getByTestId("coach-proposal-approve").click();
      await expect(page.getByText("Schedule updated.")).toBeVisible({
        timeout: 30_000,
      });

      // The rest day took the skipped date and the workout is on today.
      expect(await order()).toEqual([true, false, false]);
      const applied = await planState(cycleId);
      expect(applied.revision).toBe(activated + 1);
      expect(applied.requests).toEqual([{ status: "applied", kind: "reschedule" }]);
    } finally {
      await authenticator.dispose();
    }
  });

  test("says so in the review when no rest day is left to take the skipped date", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "Nothing left");
      await onboard(page);
      const cycleId = await buildAndActivate(page);
      // Yesterday's workout is skipped, and every day after it is a workout too.
      await withPool(async (pool) => {
        await pool.query(
          "update training_cycles set starts_on = starts_on - 1, ends_on = ends_on - 1 where id = $1",
          [cycleId],
        );
        await pool.query(
          "update workout_days set is_rest = false where cycle_id = $1",
          [cycleId],
        );
      });
      const activated = (await planState(cycleId)).revision;
      await useScenario({
        kind: "propose_catch_up",
        reply: "Yesterday's workout can be today's, at a cost.",
      });

      await askFromPlan(page, "I skipped yesterday, can I do it today?");

      await expect(page.getByTestId("coach-proposal")).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId("coach-proposal-reschedule")).toContainText("→");
      // The one thing a catch-up can cost is said in the review, before approval.
      await expect(page.getByTestId("catch-up-dropped")).toContainText(
        "will not happen this cycle",
      );
      const reviewed = await planState(cycleId);
      expect(reviewed.revision).toBe(activated);
      expect(reviewed.requests).toEqual([{ status: "pending", kind: "reschedule" }]);
    } finally {
      await authenticator.dispose();
    }
  });

  test("a reset carries the schedule wish to the planner, and the review says what was asked", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "Starting over");
      await onboard(page);
      const cycleId = await buildAndActivate(page);
      const activated = (await planState(cycleId)).revision;
      await useScenario({
        kind: "propose_reset",
        reply: "I can plan a fresh cycle that opens on Pull.",
        wish: "start with Pull",
      });

      await askFromPlan(page, "Plan me a fresh cycle that starts with Pull");

      const proposal = page.getByTestId("coach-proposal");
      await expect(proposal).toBeVisible({ timeout: 60_000 });
      // The coach was told it may pass the wish on, and what the wish can do.
      expect(await lastPrompt()).toContain("put that in the proposal's wish");
      // Recorded as intent with the wish on it, and nothing has moved yet.
      await expect(page.getByTestId("reset-asked-for")).toHaveText(
        "Asked for: start with Pull",
      );
      const recorded = await withPool(async (pool) =>
        (
          await pool.query<{ wish: string | null }>(
            "select payload->>'wish' as wish from plan_change_requests where cycle_id = $1 and kind = 'reset'",
            [cycleId],
          )
        ).rows.map((row) => row.wish),
      );
      expect(recorded).toEqual(["start with Pull"]);
      expect((await planState(cycleId)).revision).toBe(activated);

      // The planner is a different request to the same model: it must be sent
      // the wish as its own fenced block, and it answers with Pull first.
      await useScenario({ kind: "week_plan" });
      await page.getByTestId("coach-proposal-draft").click();

      const replacement = page.getByTestId("coach-proposal-review-replacement");
      await expect(replacement).toBeVisible({ timeout: 60_000 });
      const prompt = await lastPrompt();
      expect(prompt).toContain('<user-data label="schedule-request">');
      expect(prompt).toContain("start with Pull");
      // The line stays up beside the replacement so the two can be read together.
      await expect(page.getByTestId("reset-asked-for")).toHaveText(
        "Asked for: start with Pull",
      );

      const replacementId = (await replacement.getAttribute("href"))!.split(
        "/plan/",
      )[1]!;
      const firstTrainingDay = await withPool(
        async (pool) =>
          (
            await pool.query<{ name: string }>(
              "select name from workout_days where cycle_id = $1 and is_rest = false order by day_offset limit 1",
              [replacementId],
            )
          ).rows[0]?.name,
      );
      expect(firstTrainingDay).toBe("Pull");
      // Still only a draft: the current plan is untouched until approval.
      expect((await planState(cycleId)).revision).toBe(activated);
    } finally {
      await useScenario({ kind: "not_json" });
      await authenticator.dispose();
    }
  });

  test("Kai plans a fresh start for tomorrow after training today", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "Fresh start");
      await onboard(page);
      // The days the plan trains are the names Kai may offer to open with.
      const cycleId = await buildAndActivate(page, { dayNames: ["Push", "Legs"] });
      await logAndFinishToday(page);
      const activated = (await planState(cycleId)).revision;
      const tomorrow = chicagoDate(1);
      await useScenario({
        kind: "propose_reset",
        reply: "A fresh plan from tomorrow, with Legs first.",
        wish: "start with Legs",
        startsOn: tomorrow,
        startWith: "Legs",
      });

      await askFromPlan(page, "A fresh plan from tomorrow, Legs first");

      await expect(page.getByTestId("coach-proposal")).toBeVisible({ timeout: 60_000 });
      // The coach was offered the days, and may name one of them.
      const asked = await lastPrompt();
      expect(asked).toContain("proposal's startsOn");
      expect(asked).toContain(tomorrow);
      expect(asked).toContain("resetStartWith lists name keys");
      // Today is closed to a start by the workout just logged, so the card
      // leads with the day the plan will actually open and what that costs.
      await expect(page.getByTestId("reset-starts")).toHaveText(
        `Starts ${shownDate(tomorrow)} with Legs`,
      );
      await expect(page.getByTestId("reset-consequence")).toContainText(
        "stays in history",
      );
      await expect(page.getByTestId("reset-asked-for")).toHaveText(
        "Asked for: start with Legs",
      );
      const recorded = await withPool(async (pool) =>
        (
          await pool.query<{ startsOn: string | null }>(
            "select payload->>'startsOn' as \"startsOn\" from plan_change_requests where cycle_id = $1 and kind = 'reset'",
            [cycleId],
          )
        ).rows.map((row) => row.startsOn),
      );
      expect(recorded).toEqual([tomorrow]);
      expect((await planState(cycleId)).revision).toBe(activated);

      // The planner writes Push first; opening with Legs is the app's doing.
      await useScenario({ kind: "week_plan", names: ["Push", "Legs"] });
      await page.getByTestId("coach-proposal-draft").click();
      const replacement = page.getByTestId("coach-proposal-review-replacement");
      await expect(replacement).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId("start-with-unmet")).toHaveCount(0);
      const replacementId = (await replacement.getAttribute("href"))!.split(
        "/plan/",
      )[1]!;

      await page.getByTestId("coach-proposal-approve").click();
      await expect(page.getByTestId("coach-proposal-review")).toHaveCount(0, {
        timeout: 30_000,
      });

      const state = await withPool(async (pool) => {
        const cycles = await pool.query<{
          id: string;
          status: string;
          startsOn: string;
        }>(
          'select id, status, starts_on::text as "startsOn" from training_cycles where user_id = (select user_id from training_cycles where id = $1)',
          [cycleId],
        );
        const sessions = await pool.query<{ n: number }>(
          "select count(*)::int as n from workout_sessions where cycle_id = $1",
          [cycleId],
        );
        const days = await pool.query<{ name: string }>(
          "select name from workout_days where cycle_id = $1 and is_rest = false order by day_offset limit 2",
          [replacementId],
        );
        return {
          cycles: cycles.rows,
          sessions: sessions.rows[0]!.n,
          openingDays: days.rows.map((day) => day.name),
        };
      });
      expect(state.cycles.find((cycle) => cycle.id === cycleId)?.status).toBe(
        "archived",
      );
      expect(state.cycles.find((cycle) => cycle.id === replacementId)).toMatchObject({
        status: "active",
        startsOn: tomorrow,
      });
      // Archived, not erased: the workout stays with the old plan.
      expect(state.sessions).toBe(1);
      // Day 0 is the named session, and the one the planner wrote first follows.
      expect(state.openingDays).toEqual(["Legs", "Push"]);

      await page.goto("/today");
      const upcoming = page.getByTestId("today-workout-upcoming");
      await expect(upcoming).toBeVisible({ timeout: 20_000 });
      // Today's title says when the plan starts, so the card under it does
      // not say it a second time.
      await expect(page.getByTestId("today-title")).toHaveText(
        `Your new plan starts ${shownDate(tomorrow)}`,
      );
      await expect(upcoming).toContainText("No planned workout until then");
    } finally {
      await useScenario({ kind: "not_json" });
      await authenticator.dispose();
    }
  });

  test("Kai ends the plan on request", async ({ page }) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "Wrapping up");
      await onboard(page);
      const cycleId = await buildAndActivate(page);
      const activated = (await planState(cycleId)).revision;
      await useScenario({
        kind: "propose_end",
        reply: "I can end this plan for you.",
      });

      await askFromPlan(page, "End my plan");

      const proposal = page.getByTestId("coach-proposal");
      await expect(proposal).toBeVisible({ timeout: 60_000 });
      // The coach was told it may offer the control, and when not to use it.
      expect(await lastPrompt()).toContain("end_plan");
      // The consequence is the server's own line, not the model's reply.
      await expect(page.getByTestId("end-consequence")).toContainText(
        "won't get a review",
      );
      await expect(page.getByTestId("coach-proposal-approve")).toHaveText("End plan");
      // Intent only: the plan is still live and the revision has not moved.
      expect(await planState(cycleId)).toEqual({
        revision: activated,
        requests: [{ status: "pending", kind: "end" }],
      });

      await page.getByTestId("coach-proposal-approve").click();

      await expect(page.getByText("Plan ended")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("coach-proposal-review")).toHaveCount(0);
      // Ended, not withdrawn: the request that did it is the one marked applied.
      const ended = await planState(cycleId);
      expect(ended.revision).toBe(activated + 1);
      expect(ended.requests).toEqual([{ status: "applied", kind: "end" }]);
      const status = await withPool(
        async (pool) =>
          (
            await pool.query<{ status: string }>(
              "select status from training_cycles where id = $1",
              [cycleId],
            )
          ).rows[0]?.status,
      );
      expect(status).toBe("archived");

      // The Plan page now offers a new plan in its place.
      await page.goto("/plan");
      await expect(page.getByTestId(`cycle-status-${cycleId}`)).toHaveText("Archived");
      await expect(page.getByTestId("no-live-cycle")).toBeVisible({ timeout: 20_000 });
    } finally {
      await useScenario({ kind: "not_json" });
      await authenticator.dispose();
    }
  });

  test("Kai extends by a week", async ({ page }) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "More weeks");
      await onboard(page);
      // The plan onboarding generated, lived as it is: a generated plan is one
      // the gates accept, so a week copied from it is too.
      await page.getByTestId("activate-cycle").click();
      await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });

      const shape = () =>
        withPool(async (pool) => {
          const cycle = await pool.query<{ id: string; ends_on: string }>(
            "select id, ends_on::text as ends_on from training_cycles where status = 'active'",
          );
          const row = cycle.rows[0]!;
          const days = await pool.query<{ count: string }>(
            "select count(*) from workout_days where cycle_id = $1",
            [row.id],
          );
          return {
            cycleId: row.id,
            endsOn: row.ends_on,
            dayCount: Number(days.rows[0]!.count),
          };
        });
      const before = await shape();
      const activated = (await planState(before.cycleId)).revision;

      await useScenario({
        kind: "propose_extend",
        weeks: 1,
        reply: "I can add a week to this plan.",
      });
      await askFromPlan(page, "Add a week to my plan");

      await expect(page.getByTestId("coach-proposal")).toBeVisible({ timeout: 60_000 });
      // The coach was offered the control and the weeks it may name.
      expect(await lastPrompt()).toContain("extend_plan");
      // What the plan gains is the server's own line, not the model's reply.
      await expect(page.getByTestId("extend-adds")).toContainText("Adds 7 days");
      await expect(page.getByTestId("coach-proposal-approve")).toHaveText(
        "Extend plan",
      );
      // Intent only: no day was added and the revision has not moved.
      expect(await shape()).toEqual(before);
      expect(await planState(before.cycleId)).toEqual({
        revision: activated,
        requests: [{ status: "pending", kind: "extend" }],
      });

      await page.getByTestId("coach-proposal-approve").click();

      await expect(page.getByTestId("toast")).toHaveText("Plan extended", {
        timeout: 30_000,
      });
      await expect(page.getByTestId("coach-proposal-review")).toHaveCount(0);
      const after = await shape();
      expect(after.dayCount).toBe(before.dayCount + 7);
      const endsOn = new Date(`${before.endsOn}T00:00:00Z`);
      endsOn.setUTCDate(endsOn.getUTCDate() + 7);
      expect(after.endsOn).toBe(endsOn.toISOString().slice(0, 10));
      const applied = await planState(before.cycleId);
      expect(applied.revision).toBe(activated + 1);
      expect(applied.requests).toEqual([{ status: "applied", kind: "extend" }]);
    } finally {
      await useScenario({ kind: "not_json" });
      await authenticator.dispose();
    }
  });

  test("Kai adds an exercise on approval", async ({ page }) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "One more lift");
      await onboard(page);
      await page.getByTestId("activate-cycle").click();
      await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });

      const shape = () =>
        withPool(async (pool) => {
          const cycle = await pool.query<{ id: string }>(
            "select id from training_cycles where status = 'active'",
          );
          const cycleId = cycle.rows[0]!.id;
          const rows = await pool.query<{ exercise_id: string }>(
            `select pe.exercise_id
               from planned_exercises pe
               join workout_days wd on wd.id = pe.workout_day_id
              where wd.cycle_id = $1`,
            [cycleId],
          );
          return {
            cycleId,
            exerciseIds: rows.rows.map((row) => row.exercise_id).sort(),
            count: rows.rows.length,
          };
        });
      // Room under every limit: a generated plan can already sit near the
      // weekly sets a muscle may hold, which would refuse any addition.
      await withPool(async (pool) => {
        await pool.query(
          `update planned_exercises pe set sets = 2
             from workout_days wd, training_cycles tc
            where wd.id = pe.workout_day_id and tc.id = wd.cycle_id
              and tc.status = 'active' and pe.planned_sets is null and pe.sets > 2`,
        );
      });
      const before = await shape();
      const activated = (await planState(before.cycleId)).revision;

      await useScenario({
        kind: "propose_add_exercise",
        sets: 3,
        repMin: 10,
        repMax: 12,
        reply: "I can add one more exercise to a day coming up.",
      });
      await askFromPlan(page, "Add one more exercise to an upcoming day");

      await expect(page.getByTestId("coach-proposal")).toBeVisible({ timeout: 60_000 });
      // The coach was offered the direct edits, and the limits were stated to it.
      expect(await lastPrompt()).toContain("edit_days changes days still ahead");
      // The card says what would be added, in the app's words, and offers the
      // button for edits the coach wrote.
      await expect(page.getByTestId("plan-edit-line")).toContainText("Add ");
      await expect(page.getByTestId("plan-edit-line")).toContainText("3 sets of 10–12");
      await expect(page.getByTestId("coach-proposal-approve")).toHaveText(
        "Apply changes",
      );
      // Intent only: no row exists yet and the revision has not moved.
      expect(await shape()).toEqual(before);
      expect(await planState(before.cycleId)).toEqual({
        revision: activated,
        requests: [{ status: "pending", kind: "edit" }],
      });

      await page.getByTestId("coach-proposal-approve").click();

      await expect(page.getByText("Plan updated")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("coach-proposal-review")).toHaveCount(0);
      const after = await shape();
      expect(after.count).toBe(before.count + 1);
      const applied = await planState(before.cycleId);
      expect(applied.revision).toBe(activated + 1);
      expect(applied.requests).toEqual([{ status: "applied", kind: "edit" }]);
    } finally {
      await useScenario({ kind: "not_json" });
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
      const cycleId = await buildAndActivate(page, { regularCycle: true });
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

      // Deleting lives in the header's menu, away from Ask.
      await page.getByTestId("coach-menu").click();
      await page.getByTestId("coach-delete").click();
      await page.getByTestId("coach-delete-confirm-confirm").click();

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

  test("the panel never reopens by itself after expanding, and Escape closes it from anywhere", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "Expanding");
      await onboard(page);
      await page.setViewportSize({ width: 375, height: 812 });

      await page.goto("/today");
      const bubble = page.getByTestId("coach-bubble");
      const panel = page.getByTestId("coach-panel");
      const shell = page.locator(".app-shell");
      await expect(bubble).toBeVisible({ timeout: 20_000 });

      // --- at phone width the panel is modal, and Escape lets the page go ---
      await bubble.click();
      await expect(panel).toBeVisible();
      await expect(panel).toHaveAttribute("aria-modal", "true");
      await expect(shell).toHaveAttribute("inert", "");
      await expect(page.locator("#tabbar")).toHaveAttribute("inert", "");
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
      await expect(bubble).toBeFocused();
      await expect(shell).not.toHaveAttribute("inert", "");

      // --- expanding closes the panel; leaving the page shows the bubble ----
      await bubble.click();
      await expect(panel).toBeVisible();
      await page.getByTestId("coach-panel-expand").click();
      await expect(page).toHaveURL(/\/coach$/, { timeout: 20_000 });
      await expect(panel).toHaveAttribute("data-presentation", "full");
      await expect(shell).not.toHaveAttribute("inert", "");

      await page.getByTestId("coach-route-home").click();
      await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
      await expect(bubble).toBeVisible({ timeout: 20_000 });
      await expect(panel).toBeHidden();

      await page.getByTestId("settings-link").click();
      await expect(page).toHaveURL(/\/settings/, { timeout: 20_000 });
      await expect(bubble).toBeVisible({ timeout: 20_000 });
      await expect(panel).toBeHidden();

      // A full load restores nothing either.
      await page.reload();
      await expect(bubble).toBeVisible({ timeout: 20_000 });
      await expect(panel).toBeHidden();

      // --- wide, focus wanders into the page, and Escape still closes it ----
      await page.setViewportSize({ width: 1280, height: 800 });
      await bubble.click();
      await expect(panel).toHaveAttribute("aria-modal", "false");
      await expect(shell).not.toHaveAttribute("inert", "");
      await shell.locator("a[href], button").first().focus();
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
      await expect(bubble).toBeFocused();
    } finally {
      await authenticator.dispose();
    }
  });

  test("keeps the composer on screen under a long transcript and a keyboard", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);
    try {
      await register(page, "Typing");
      await onboard(page);
      const cycleId = await buildAndActivate(page);

      await page.addInitScript(installFakeViewport);
      await overrideSafeArea(page);
      await page.setViewportSize(PHONE);
      await page.goto(`/plan/${cycleId}`);

      await page.getByTestId("cycle-coach-entry").click();
      const panel = page.getByTestId("coach-panel");
      await expect(panel).toBeVisible({ timeout: 20_000 });
      const inset = await resolvedInset(page);
      test.info().annotations.push({
        type: "safe-area-inset",
        description:
          inset === SAFE_AREA.top
            ? "env(safe-area-inset-top) overridden through CDP"
            : `CDP override unavailable; --sat measured ${String(inset)}px`,
      });
      await expectComposerOnScreen(page);

      // A transcript taller than the panel. Inside the scroller it would have
      // carried the composer off the bottom with it.
      for (const question of LONG_QUESTIONS) {
        await page.getByTestId("coach-input").fill(question);
        await page.getByTestId("coach-send").click();
        await expect(page.getByTestId("coach-input")).toHaveValue("", {
          timeout: 60_000,
        });
      }
      // The transcript has to outgrow the panel for this to prove anything —
      // and it has to be a real reading pane while it does, because the frame
      // clips paint and a scroller squeezed to its own padding still reports
      // overflow and still takes clicks.
      const transcript = await transcriptHeights(page);
      expect(transcript.visible, "the transcript at rest").toBeGreaterThanOrEqual(
        TRANSCRIPT_FLOOR,
      );
      expect(transcript.content).toBeGreaterThan(transcript.visible);
      await expectComposerOnScreen(page);
      // Each answer landed where it could be read: the latest question and
      // its reply both start inside the pane, not below the fold. A short
      // reply leaves the pane at the foot, so the question need not be at
      // the very top.
      const pane = await boxOf(page.getByTestId("coach-transcript"));
      for (const turn of ["coach-question", "coach-reply"]) {
        const box = await boxOf(page.getByTestId(turn).last());
        expect(box.y, `the latest ${turn} starts on screen`).toBeGreaterThanOrEqual(
          pane.y,
        );
        expect(box.y).toBeLessThan(pane.y + pane.height);
      }

      // Now the keyboard. The window keeps its height — that is the iOS case
      // this is standing in for — and only the visual viewport shrinks.
      const windowHeight = await page.evaluate(() => window.innerHeight);
      const band = { top: 0, bottom: windowHeight - KEYBOARD };
      // With room to spare the text box keeps its three rows; shrinking is for
      // the keyboard, not the resting state.
      const restingInPanel = await boxOf(page.getByTestId("coach-input"));
      expect(restingInPanel.height).toBeGreaterThanOrEqual(RESTING_TEXTAREA);
      await cover(page, KEYBOARD);

      await expect(panel).toHaveAttribute("style", /--kb:\s*300px/);
      await expectComposerOnScreen(page, band);
      await expectFooterFitsFrame(page, panel);
      // Lifted, not pushed off the top: the height cap gives back whatever the
      // bottom edge took, so the panel still starts below the notch.
      expect((await boxOf(panel)).y).toBeGreaterThanOrEqual(inset - 1);

      // The keyboard going away leaves the panel where it rested.
      await cover(page, 0);
      await expect(panel).toHaveAttribute("style", /--kb:\s*0px/);
      await expectComposerOnScreen(page);
      expect(
        Math.abs((await boxOf(page.getByTestId("coach-input"))).y - restingInPanel.y),
      ).toBeLessThanOrEqual(1);

      // The same fixed element given the whole screen. This is a client
      // navigation, so the fake viewport survives it: record where the
      // composer rests on the route, then raise the keyboard again. The page
      // header is taller here, so this is the presentation with the least
      // room under a keyboard.
      await page.getByTestId("coach-panel-expand").click();
      await expect(page).toHaveURL(/\/coach$/, { timeout: 20_000 });
      await expect(page.getByTestId("coach-input")).toBeVisible({ timeout: 20_000 });
      await expect(panel).toHaveAttribute("style", /--kb:\s*0px/);
      await expectComposerOnScreen(page);
      const resting = await boxOf(page.getByTestId("coach-input"));
      expect(resting.height).toBeGreaterThanOrEqual(RESTING_TEXTAREA);
      expect((await transcriptHeights(page)).visible).toBeGreaterThanOrEqual(
        TRANSCRIPT_FLOOR,
      );

      await cover(page, KEYBOARD);
      await expect(panel).toHaveAttribute("style", /--kb:\s*300px/);
      await expectComposerOnScreen(page, band);
      await expectFooterFitsFrame(page, panel);

      // And the keyboard going away leaves no jump behind.
      await cover(page, 0);
      await expect(panel).toHaveAttribute("style", /--kb:\s*0px/);
      await expectComposerOnScreen(page);
      expect(
        Math.abs((await boxOf(page.getByTestId("coach-input"))).y - resting.y),
      ).toBeLessThanOrEqual(1);
    } finally {
      await authenticator.dispose();
    }
  });
});
