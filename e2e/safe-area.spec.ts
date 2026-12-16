import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { Pool } from "pg";

import { register } from "./support/auth";
import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import { buildAndActivate, onboard } from "./support/cycle-journey";
import { E2E_DATABASE_URL, resetIdentity } from "./support/reset-database";

/**
 * The notch gap, measured rather than eyeballed.
 *
 * `env(safe-area-inset-top)` is `0px` on every desktop browser, so the defect
 * this journey pins — the inset applied by the body *and* by the screen, which
 * starts every screen a notch too low — is invisible until something tells the
 * renderer there is a notch. Chromium's DevTools protocol will:
 * `Emulation.setSafeAreaInsetsOverride` feeds the `env()` variables directly,
 * so the geometry below is the real cascade under a real inset.
 *
 * The acceptance is still a screenshot from an installed iPhone. A 393px
 * Chromium window is not iOS Safari, and sticky offsets on a negatively
 * margined box are exactly where the two engines have differed. What this
 * journey buys is that the arithmetic is checked on every run instead of once,
 * by hand, on one phone.
 */

/** A generous iPhone status bar; any value the rules do not special-case will do. */
const INSET = 59;
/** The home indicator, overridden with it so the bottom inset is not left unset. */
const HOME_INDICATOR = 34;
/** `.page`'s own top padding, the 8px beside `var(--sat)`. */
const PAGE_GAP = 8;
/** `.hdr`'s top margin, inside `.page`'s padding. */
const HDR_MARGIN = 8;
/**
 * The logger header's title row: at least the height of the buttons beside it,
 * with a title shorter than that centred in it.
 */
const TITLE_ROW = 44;

/** A phone, because the inset is a phone's problem and sticky needs a short page. */
const PHONE = { width: 393, height: 620 };

/**
 * One word longer than the line. A name with spaces wraps wherever it likes;
 * a single word only wraps if the heading is allowed to shrink below it, and a
 * heading that cannot pushes the icon button beside it off the screen.
 */
const LONG_WORD_NAME = "Wolfeschlegelsteinhausen";

test.describe.configure({ mode: "serial", timeout: 180_000 });
test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.safeArea),
});

test.beforeEach(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
  } finally {
    await pool.end();
  }
});

/**
 * How the inset was made to exist, so a run that silently lost the real thing
 * says so.
 *
 * The fallback declares `--sat` instead. Every remaining top-inset consumer
 * reads `var(--sat)`, so it reproduces the geometry exactly — but it proves the
 * arithmetic rather than `env()` itself, which is a weaker statement and has to
 * be reported as one.
 */
type InsetOverride = {
  path: "cdp" | "css-variable";
  /** Re-states the override after a navigation; the CDP path needs nothing. */
  reapply: (page: Page) => Promise<void>;
};

/** What `var(--sat)` actually resolves to, whichever path put it there. */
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

async function overrideTopInset(page: Page): Promise<InsetOverride> {
  const styleTag = `:root{--sat:${String(INSET)}px}`;
  const declareVariable = async (target: Page): Promise<void> => {
    await target.addStyleTag({ content: styleTag });
  };

  try {
    const client = await page.context().newCDPSession(page);
    await client.send("Emulation.setSafeAreaInsetsOverride", {
      insets: { top: INSET, bottom: HOME_INDICATOR },
    });
  } catch {
    return { path: "css-variable", reapply: declareVariable };
  }

  // The command is experimental, so a build that accepts it and ignores it is
  // as possible as one that refuses it outright. Both end at the fallback.
  if ((await resolvedInset(page)) !== INSET) {
    return { path: "css-variable", reapply: declareVariable };
  }

  return {
    path: "cdp",
    reapply: async () => {
      // Nothing: the emulation override belongs to the page, not the document.
    },
  };
}

/** The element's top edge in the viewport, which is what a person sees. */
async function topOf(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("the element has to be laid out to be measured");
  return box.y;
}

function expectWithinAPixel(actual: number, expected: number, what: string): void {
  expect(
    Math.abs(actual - expected),
    `${what}: measured ${String(actual)}, expected ${String(expected)}`,
  ).toBeLessThanOrEqual(1);
}

test.describe("the top safe-area inset", () => {
  test("is added once above Today, and once by the workout header that sticks", async ({
    page,
  }) => {
    await register(page, LONG_WORD_NAME);
    await onboard(page);
    await buildAndActivate(page);
    await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });

    await page.setViewportSize(PHONE);
    await page.goto("/today");

    const greeting = page.getByTestId("today-greeting");
    await expect(greeting).toBeVisible({ timeout: 20_000 });
    expect(await resolvedInset(page), "no notch before one is emulated").toBe(0);
    const flatTop = await topOf(greeting);

    const override = await overrideTopInset(page);
    test.info().annotations.push({
      type: "safe-area-inset",
      description:
        override.path === "cdp"
          ? "env(safe-area-inset-top) overridden through CDP"
          : "CDP override unavailable; --sat declared instead",
    });

    await page.goto("/today");
    await override.reapply(page);
    await expect(greeting).toBeVisible({ timeout: 20_000 });
    expect(await resolvedInset(page)).toBe(INSET);

    // The whole header moves down by one notch, not two. Two is what the body
    // and `.page` between them used to produce.
    const notchedTop = await topOf(greeting);
    expectWithinAPixel(notchedTop - flatTop, INSET, "the greeting's extra gap");
    // And where that leaves it: `.page`'s `calc(var(--sat) + 8px)` plus the
    // 8px margin `.hdr` carries inside it, with nothing else contributing.
    expectWithinAPixel(
      notchedTop,
      INSET + PAGE_GAP + HDR_MARGIN,
      "the greeting's top edge",
    );

    // The long single-word name breaks inside the word rather than widening
    // the page: the greeting line still names the person in full, the screen
    // does not scroll sideways, and the gear stays on screen beside it.
    expect(await greeting.textContent()).toContain(LONG_WORD_NAME);
    // The day's workout titles the page under the greeting, however many
    // lines the name took, and stays on screen too.
    const greetingBox = await greeting.boundingBox();
    const titleBox = await page.getByTestId("today-title").boundingBox();
    if (greetingBox === null || titleBox === null) {
      throw new Error("the greeting and the title have to be laid out");
    }
    expect(titleBox.y).toBeGreaterThanOrEqual(greetingBox.y + greetingBox.height - 1);
    expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(PHONE.width);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(PHONE.width);
    const gear = await page.getByTestId("settings-link").boundingBox();
    if (gear === null) throw new Error("the gear button has to be laid out");
    expect(gear.x + gear.width).toBeLessThanOrEqual(PHONE.width);

    // The panel is fixed to the viewport, so the body's padding never reached
    // it and its own inset was never the doubled one. This checks that the rule
    // still resolves to a single inset for a node the cascade sees; the real
    // panel needs a model behind the deployment, which this instance has none
    // of, so its layout is coach-conversation.spec.ts's business.
    expect(await page.locator("#coach-panel").count()).toBe(0);
    const panelHeaderGap = await page.evaluate(() => {
      const panel = document.createElement("section");
      panel.id = "coach-panel";
      panel.dataset.presentation = "full";
      const head = document.createElement("header");
      panel.append(head);
      document.body.append(panel);
      const value = Number.parseFloat(getComputedStyle(head).paddingTop);
      panel.remove();
      return value;
    });
    expect(panelHeaderGap).toBe(INSET + PAGE_GAP);

    await page.getByTestId("start-workout").click();
    await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });
    await override.reapply(page);

    const header = page.getByTestId("workout-header");
    const title = page.getByTestId("workout-title");
    await expect(title).toBeVisible({ timeout: 20_000 });

    // Unscrolled, the negative margin cancels `.page`'s gap and the header's
    // own padding puts it back inside the header's box: the box starts at the
    // top of the screen and the title row starts below the notch. A one-line
    // title is centred in that row, so its own box starts half the difference
    // between the row and its line lower.
    const titleHeight = (await title.boundingBox())!.height;
    const titleTop = INSET + PAGE_GAP + Math.max(0, (TITLE_ROW - titleHeight) / 2);
    expectWithinAPixel(await topOf(header), 0, "the unscrolled header's top edge");
    expectWithinAPixel(await topOf(title), titleTop, "the title's top edge");
    const restingTop = await topOf(title);

    await page.evaluate(() => {
      window.scrollTo(0, document.scrollingElement?.scrollHeight ?? 0);
    });
    // Past one header height of scroll an unstuck header's title would have
    // left the viewport, so "title still at its resting place" below can only
    // hold if the header stuck. Less scroll than that would prove nothing.
    await expect
      .poll(() => page.evaluate(() => window.scrollY), { timeout: 10_000 })
      .toBeGreaterThanOrEqual(INSET + PAGE_GAP);

    // Stuck at `top: 0` the same padding is what clears the notch, so the title
    // does not move as the header sticks.
    expectWithinAPixel(await topOf(header), 0, "the stuck header's top edge");
    expectWithinAPixel(await topOf(title), titleTop, "the stuck title's top edge");
    expectWithinAPixel(
      await topOf(title),
      restingTop,
      "the title, before and after sticking",
    );
  });

  test("tabbing through Settings keeps every focused control above the fixed tab bar", async ({
    page,
  }) => {
    await register(page, "Keyboard");
    await onboard(page);
    await buildAndActivate(page);
    await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/settings");
    await expect(page.getByTestId("bottom-nav")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("save-preferences")).toBeVisible({
      timeout: 20_000,
    });

    const tabbarBox = await page.getByTestId("bottom-nav").boundingBox();
    if (tabbarBox === null) throw new Error("bottom-nav must be laid out");

    // Start from the first focusable control in the page and Tab through every
    // control until focus enters the tab bar or wraps back to the start.
    const visited = new Set<string>();
    const obscured: string[] = [];
    let steps = 0;

    while (steps < 120) {
      await page.keyboard.press("Tab");
      steps += 1;
      const state = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return null;
        if (el.closest("#tabbar")) return { inTabbar: true as const };
        const rect = el.getBoundingClientRect();
        const label =
          el.getAttribute("data-testid") ??
          el.getAttribute("aria-label") ??
          el.textContent?.trim().slice(0, 30) ??
          el.tagName;
        return {
          inTabbar: false as const,
          key: `${el.tagName}:${label}:${Math.round(rect.top)}`,
          label,
          top: rect.top,
          bottom: rect.bottom,
          height: rect.height,
        };
      });
      if (state === null) continue;
      if (state.inTabbar) break;
      if (visited.has(state.key)) break;
      visited.add(state.key);
      if (state.height > 0 && state.bottom > tabbarBox.y + 0.5) {
        obscured.push(
          `${state.label} (bottom=${String(Math.round(state.bottom))}, tabbarTop=${String(Math.round(tabbarBox.y))})`,
        );
      }
    }

    expect(visited.size).toBeGreaterThan(10);
    expect(obscured).toEqual([]);
  });
});
