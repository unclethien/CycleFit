import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { register } from "./support/auth";
import { forwardedFor } from "./support/client-address";
import { buildAndActivate, onboard } from "./support/cycle-journey";
import { E2E_DATABASE_URL, resetIdentity } from "./support/reset-database";

/**
 * Forced-colours mode (Windows high contrast) must never draw a tick on an
 * unfinished set, erase the contribution graph, or hide selected controls.
 */

test.describe.configure({ mode: "serial", timeout: 180_000 });
test.use({
  viewport: { width: 375, height: 812 },
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor("192.0.2.46"),
});

test.beforeEach(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
  } finally {
    await pool.end();
  }
});

test.describe("forced colours", () => {
  test("shows a visible tick only on completed sets, and preserves graph and selection states", async ({
    page,
  }) => {
    await page.emulateMedia({ forcedColors: "active" });

    await register(page, "Contrast");
    await onboard(page);
    await buildAndActivate(page);
    await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });

    await page.getByTestId("start-workout").click();
    await expect(page).toHaveURL(/\/workout/, { timeout: 20_000 });

    const rows = page.locator(
      '.nx-exlist > li:not([hidden]) [data-testid^="set-row-"]',
    );
    await expect(rows.first()).toBeVisible({ timeout: 20_000 });
    const rowCount = await rows.count();
    expect(rowCount).toBeGreaterThanOrEqual(2);

    const visibleTicks = async () =>
      page.evaluate(() => {
        const checks = Array.from(
          document.querySelectorAll<HTMLButtonElement>(
            '.nx-exlist > li:not([hidden]) [data-testid^="complete-set-"]',
          ),
        );
        return checks.map((button) => {
          const box = button.querySelector<HTMLElement>(".nx-check-box");
          const svg = box?.querySelector("svg");
          const svgStyle = svg ? getComputedStyle(svg) : null;
          const boxStyle = box ? getComputedStyle(box) : null;
          return {
            state: button.dataset.state ?? "",
            tickVisible:
              svgStyle !== null &&
              svgStyle.display !== "none" &&
              svgStyle.visibility !== "hidden",
            borderWidth: boxStyle ? Number.parseFloat(boxStyle.borderTopWidth) : 0,
            background: boxStyle?.backgroundColor ?? "",
          };
        });
      });

    // Before completing any set, zero checks show a visible tick and every box has a border.
    const before = await visibleTicks();
    expect(before.length).toBeGreaterThanOrEqual(2);
    expect(before.filter((c) => c.tickVisible)).toHaveLength(0);
    for (const check of before) {
      expect(check.borderWidth).toBeGreaterThan(0);
    }

    // Complete set 1 with a logged weight and reps.
    const firstRow = rows.first();
    const loadInput = firstRow.getByTestId(/^set-load-[0-9a-f-]{36}$/);
    if ((await loadInput.count()) > 0) {
      await loadInput.fill("40");
    }
    const repsInput = firstRow.getByTestId(/^set-reps-[0-9a-f-]{36}$/);
    if ((await repsInput.count()) > 0) {
      await repsInput.fill("10");
    }
    await firstRow.getByTestId(/^complete-set-/).click();
    await expect(firstRow.getByTestId(/^complete-set-/)).toHaveAttribute(
      "data-state",
      "done",
      { timeout: 20_000 },
    );

    // Exactly one set check shows a visible tick; unfinished sets stay empty.
    const after = await visibleTicks();
    expect(after.filter((c) => c.tickVisible)).toHaveLength(1);
    expect(after[0]?.state).toBe("done");
    expect(after[0]?.tickVisible).toBe(true);
    for (const undone of after.slice(1)) {
      expect(undone.state).toBe("todo");
      expect(undone.tickVisible).toBe(false);
    }

    // The tick started a rest: its countdown keeps a drawn track, and the part
    // still to run is filled with the system's own highlight colour.
    await expect(page.locator(".nx-restbar-track")).toBeVisible({ timeout: 20_000 });
    const restBar = await page.evaluate(() => {
      const track = document.querySelector<HTMLElement>(".nx-restbar-track")!;
      const probe = document.createElement("i");
      probe.style.backgroundColor = "Highlight";
      document.body.append(probe);
      const highlight = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return {
        highlight,
        trackBorder: Number.parseFloat(getComputedStyle(track).borderTopWidth),
        fill: getComputedStyle(track.querySelector("i")!).backgroundColor,
      };
    });
    expect(restBar.trackBorder).toBeGreaterThan(0);
    expect(restBar.fill).toBe(restBar.highlight);

    // On Today, the contribution graph cells carry borders and the active tab is distinct.
    await page.goto("/today");
    await expect(page.getByTestId("bottom-nav")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("today-graph")).toBeVisible({ timeout: 20_000 });
    const todayCheck = await page.evaluate(() => {
      const cells = Array.from(
        document.querySelectorAll<HTMLElement>(
          '.nx-graph-grid > i:not([data-future="true"])',
        ),
      );
      const cellBorders = cells.filter(
        (el) => Number.parseFloat(getComputedStyle(el).borderTopWidth) > 0,
      );
      const currentTab = document.querySelector<HTMLElement>(
        '.nx-tab[aria-current="page"]',
      );
      const otherTab = document.querySelector<HTMLElement>(
        '.nx-tab:not([aria-current="page"])',
      );
      // A label on a Highlight fill must opt out of the browser's Canvas text
      // plate, or it is drawn as a blank box.
      const plate = (selector: string) => {
        const label = document.querySelector(selector);
        return label
          ? getComputedStyle(label).getPropertyValue("forced-color-adjust")
          : "";
      };
      return {
        currentTabLabelPlate: plate(
          '.nx-tab[aria-current="page"] > span:not(.nx-tab-pending)',
        ),
        primaryLabelPlate: plate('.nx-page .nx-btn[data-variant="primary"] > span'),
        cellCount: cells.length,
        borderedCount: cellBorders.length,
        currentTabBg: currentTab ? getComputedStyle(currentTab).backgroundColor : "",
        otherTabBg: otherTab ? getComputedStyle(otherTab).backgroundColor : "",
      };
    });
    expect(todayCheck.cellCount).toBeGreaterThan(20);
    expect(todayCheck.borderedCount).toBe(todayCheck.cellCount);
    expect(todayCheck.currentTabBg).not.toBe(todayCheck.otherTabBg);
    expect(todayCheck.currentTabLabelPlate).toBe("none");
    expect(todayCheck.primaryLabelPlate).toBe("none");

    // With no connection, the tabs and the Settings button whose pages need
    // one keep their quieter mark in the system's colour for unavailable.
    // A computed colour shows a system colour only when the stylesheet sets
    // it, so it is compared with a probe's resolved GrayText.
    await page.context().setOffline(true);
    await expect(page.getByTestId("nav-plan")).toHaveAttribute(
      "data-needs-connection",
      "true",
      { timeout: 20_000 },
    );
    const marks = await page.evaluate(() => {
      const probe = document.createElement("i");
      probe.style.color = "GrayText";
      document.body.append(probe);
      const grayText = getComputedStyle(probe).color;
      probe.remove();
      const color = (selector: string) =>
        getComputedStyle(document.querySelector(selector)!).color;
      return {
        grayText,
        plan: color('[data-testid="nav-plan"] .icn'),
        today: color('[data-testid="nav-today"] .icn'),
        settings: color('[data-testid="settings-link"]'),
      };
    });
    expect(marks.plan).toBe(marks.grayText);
    expect(marks.settings).toBe(marks.grayText);
    expect(marks.today).not.toBe(marks.grayText);
    await page.context().setOffline(false);
    await expect(page.getByTestId("nav-plan")).not.toHaveAttribute(
      "data-needs-connection",
      { timeout: 20_000 },
    );

    // On Settings, selected weekdays have a distinct background from unselected ones.
    await page.goto("/settings");
    const sunday = page.getByTestId("preferences-pick-day-0");
    await expect(sunday).toBeVisible({ timeout: 20_000 });
    if ((await sunday.getAttribute("aria-pressed")) === "true") {
      await sunday.click();
      await expect(sunday).toHaveAttribute("aria-pressed", "false");
    }
    const weekdays = await page.evaluate(() => {
      const days = Array.from(
        document.querySelectorAll<HTMLButtonElement>(".nx-weekpick-day"),
      );
      return days.map((button) => {
        const span = button.querySelector("span")!;
        const style = getComputedStyle(span);
        return {
          pressed: button.getAttribute("aria-pressed") === "true",
          borderWidth: Number.parseFloat(style.borderTopWidth),
          background: style.backgroundColor,
        };
      });
    });
    const selectedDay = weekdays.find((d) => d.pressed);
    const unselectedDay = weekdays.find((d) => !d.pressed);
    expect(selectedDay).toBeDefined();
    expect(unselectedDay).toBeDefined();
    expect(selectedDay!.borderWidth).toBeGreaterThan(0);
    expect(unselectedDay!.borderWidth).toBeGreaterThan(0);
    expect(selectedDay!.background).not.toBe(unselectedDay!.background);

    // A keyboard ring drawn inside a highlight-filled control is the colour
    // paired with that fill, so it can be told from it.
    const pressedTheme = page.locator('.nx-seg > button[aria-pressed="true"]').first();
    await expect(pressedTheme).toBeVisible();
    await page.keyboard.press("Tab");
    await pressedTheme.focus();
    const ring = await pressedTheme.evaluate((button) => {
      const probe = document.createElement("i");
      probe.style.color = "HighlightText";
      document.body.append(probe);
      const highlightText = getComputedStyle(probe).color;
      probe.remove();
      const style = getComputedStyle(button);
      return {
        highlightText,
        focusVisible: button.matches(":focus-visible"),
        outlineStyle: style.outlineStyle,
        outlineColor: style.outlineColor,
        background: style.backgroundColor,
      };
    });
    expect(ring.focusVisible).toBe(true);
    expect(ring.outlineStyle).toBe("solid");
    expect(ring.outlineColor).toBe(ring.highlightText);
    expect(ring.outlineColor).not.toBe(ring.background);

    // A muscle row open on the figure and a row the keyboard is on are told
    // apart: the open one carries a highlight bar on its start edge, the
    // keyboard one the ring, and a row that is both carries both.
    const rankRows = await page.evaluate(() => {
      const probe = document.createElement("i");
      probe.style.backgroundColor = "Highlight";
      document.body.append(probe);
      const highlight = getComputedStyle(probe).backgroundColor;
      probe.remove();
      const host = document.createElement("div");
      host.className = "nx-ranks";
      host.innerHTML = `
        <button type="button" class="nx-rank" aria-pressed="true"><span>Chest</span></button>
        <button type="button" class="nx-rank" aria-pressed="false"><span>Biceps</span></button>
        <button type="button" class="nx-rank" aria-pressed="true"><span>Calves</span></button>`;
      document.body.append(host);
      const [open, focused, both] = Array.from(
        host.querySelectorAll<HTMLButtonElement>(".nx-rank"),
      );
      const read = (row: HTMLButtonElement) => {
        const style = getComputedStyle(row);
        return {
          focusVisible: row.matches(":focus-visible"),
          outline: style.outlineStyle,
          outlineColor: style.outlineColor,
          bar: Number.parseFloat(style.borderInlineStartWidth),
          barColor: style.borderInlineStartColor,
        };
      };
      focused!.focus();
      const focusedRow = read(focused!);
      const openRow = read(open!);
      both!.focus();
      const bothRow = read(both!);
      host.remove();
      return { highlight, open: openRow, focused: focusedRow, both: bothRow };
    });
    expect(rankRows.focused.focusVisible).toBe(true);
    expect(rankRows.open.outline).toBe("none");
    expect(rankRows.open.bar).toBeGreaterThan(2);
    expect(rankRows.open.barColor).toBe(rankRows.highlight);
    expect(rankRows.focused.outline).toBe("solid");
    expect(rankRows.focused.outlineColor).toBe(rankRows.highlight);
    expect(rankRows.focused.bar).toBe(0);
    expect(rankRows.both.outline).toBe("solid");
    expect(rankRows.both.bar).toBe(rankRows.open.bar);

    // States no journey step reaches are read from the stylesheet itself: an
    // unavailable primary button, a drafting bar and the lift a chart draws.
    const states = await page.evaluate(() => {
      const system = (name: string) => {
        const probe = document.createElement("i");
        probe.style.backgroundColor = name;
        document.body.append(probe);
        const value = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return value;
      };
      const host = document.createElement("div");
      host.innerHTML = `
        <button class="nx-btn" data-variant="primary" disabled><span>Save</span></button>
        <button class="nx-btn" data-variant="primary" aria-disabled="true"><span>Save</span></button>
        <button class="nx-btn" data-variant="primary"><span>Save</span></button>
        <div class="nx-drafting-track"><div class="nx-drafting-fill"></div></div>
        <div class="nx-lifts"><button aria-pressed="true"></button><button aria-pressed="false"></button></div>
        <button class="nx-pick nx-pattern-pick" aria-pressed="true"><span><span class="nx-pattern-pick-primary">Overhead pressing</span> <span class="nx-pattern-pick-secondary">Vertical Push</span></span></button>
        <nav class="nx-setup-sections"><button class="nx-setup-section-btn" aria-current="step">Schedule</button><button class="nx-setup-section-btn">Review</button></nav>
        <ol class="nx-daypick"><li><button class="nx-daypick-day" aria-current="location">Day 1</button></li><li><button class="nx-daypick-day">Day 2</button></li></ol>`;
      document.body.append(host);
      const section = (index: number) => {
        const style = getComputedStyle(
          host.querySelectorAll(".nx-setup-section-btn")[index]!,
        );
        return {
          border: Number.parseFloat(style.borderTopWidth),
          background: style.backgroundColor,
          plate: style.getPropertyValue("forced-color-adjust"),
        };
      };
      const pickedDay = (index: number) =>
        Number.parseFloat(
          getComputedStyle(host.querySelectorAll(".nx-daypick-day")[index]!)
            .borderInlineStartWidth,
        );
      const button = (index: number) => {
        const el = host.querySelectorAll<HTMLElement>(".nx-btn")[index]!;
        const style = getComputedStyle(el);
        return {
          background: style.backgroundColor,
          opacity: style.opacity,
          labelPlate: getComputedStyle(el.firstElementChild!).getPropertyValue(
            "forced-color-adjust",
          ),
        };
      };
      const lift = (index: number) =>
        Number.parseFloat(
          getComputedStyle(host.querySelectorAll(".nx-lifts > button")[index]!)
            .borderInlineStartWidth,
        );
      const result = {
        canvas: system("Canvas"),
        highlight: system("Highlight"),
        disabled: button(0),
        ariaDisabled: button(1),
        available: button(2),
        draftingBorder: Number.parseFloat(
          getComputedStyle(host.querySelector(".nx-drafting-track")!).borderTopWidth,
        ),
        draftingFill: getComputedStyle(host.querySelector(".nx-drafting-fill")!)
          .backgroundColor,
        selectedLift: lift(0),
        otherLift: lift(1),
        highlightText: system("HighlightText"),
        patternTerm: getComputedStyle(host.querySelector(".nx-pattern-pick-secondary")!)
          .color,
        currentSection: section(0),
        otherSection: section(1),
        currentDay: pickedDay(0),
        otherDay: pickedDay(1),
      };
      host.remove();
      return result;
    });
    for (const unavailable of [states.disabled, states.ariaDisabled]) {
      expect(unavailable.background).toBe(states.canvas);
      expect(unavailable.opacity).toBe("1");
      expect(unavailable.labelPlate).toBe("auto");
    }
    expect(states.available.background).toBe(states.highlight);
    expect(states.available.labelPlate).toBe("none");
    expect(states.draftingBorder).toBeGreaterThan(0);
    expect(states.draftingFill).toBe(states.highlight);
    expect(states.selectedLift).toBeGreaterThan(states.otherLift);
    // Controls other screens add keep their selected state too: the second
    // line of a pressed movement pattern, the section of setup being edited
    // and the day a plan is open on.
    expect(states.patternTerm).toBe(states.highlightText);
    expect(states.currentSection.border).toBeGreaterThan(0);
    expect(states.otherSection.border).toBeGreaterThan(0);
    expect(states.currentSection.background).toBe(states.highlight);
    expect(states.otherSection.background).not.toBe(states.highlight);
    expect(states.currentSection.plate).toBe("none");
    expect(states.currentDay).toBeGreaterThan(states.otherDay);
  });
  test("says a link needs a connection in the colour of the button it sits in", async ({
    page,
  }) => {
    await page.emulateMedia({ forcedColors: "active" });
    await page.goto("/~offline");

    const colours = await page.evaluate(() => {
      const host = document.createElement("main");
      host.className = "nx-page";
      host.innerHTML = ["primary", "tinted"]
        .map(
          (variant) =>
            `<a class="nx-btn" href="#" data-variant="${variant}">Review this cycle <span class="nx-needs-connection">Needs connection</span></a>`,
        )
        .join("");
      document.body.append(host);
      const result = [...host.querySelectorAll<HTMLElement>(".nx-btn")].map(
        (button) => {
          button.style.transition = "none";
          const style = getComputedStyle(button);
          return {
            variant: button.dataset.variant,
            button: style.color,
            fill: style.backgroundColor,
            mark: getComputedStyle(button.querySelector(".nx-needs-connection")!).color,
          };
        },
      );
      host.remove();
      return result;
    });

    for (const { button, fill, mark } of colours) {
      expect(mark).toBe(button);
      expect(mark).not.toBe(fill);
    }
  });
});
