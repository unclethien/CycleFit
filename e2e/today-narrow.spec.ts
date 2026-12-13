import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { Pool } from "pg";

import { register } from "./support/auth";
import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import { buildAndActivate, onboard } from "./support/cycle-journey";
import { E2E_DATABASE_URL, resetIdentity } from "./support/reset-database";

/**
 * Today on the narrowest phones it supports, where the type is the same size
 * and the room is not: the two smaller actions under the start button, and the
 * month labels over the contribution graph's squares.
 */

test.describe.configure({ mode: "serial", timeout: 180_000 });
test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.todayNarrow),
});

test.beforeEach(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
  } finally {
    await pool.end();
  }
});

/** The graph's month labels as drawn: where each one's text is, and whether it shows. */
async function monthLabels(page: Page) {
  return page.evaluate(() => {
    const box = document.querySelector<HTMLElement>(".nx-graph-box")!;
    const outer = box.getBoundingClientRect();
    const style = getComputedStyle(box);
    const inner = {
      left: outer.left + Number.parseFloat(style.borderLeftWidth),
      right: outer.right - Number.parseFloat(style.borderRightWidth),
    };
    const all = [...box.querySelectorAll<HTMLElement>(".nx-graph-month")];
    const labels = all
      .map((label, column) => ({ label, column }))
      .filter(({ label }) => (label.textContent ?? "") !== "")
      .map(({ label, column }) => {
        const range = document.createRange();
        range.selectNodeContents(label);
        const text = range.getBoundingClientRect();
        return {
          text: label.textContent ?? "",
          fromEnd: all.length - 1 - column,
          shown: getComputedStyle(label).visibility === "visible",
          end: label.dataset.end !== undefined,
          left: text.left,
          right: text.right,
        };
      });
    return { inner, labels };
  });
}

test.describe("Today on a narrow phone", () => {
  test("keeps the two smaller actions 44 px tall and apart at 320 px", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await register(page, "Narrow");
    await onboard(page);
    await buildAndActivate(page);

    await page.setViewportSize({ width: 320, height: 640 });
    await expect(page.getByTestId("workout-duration-open")).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId("rest-today-preview")).toBeVisible();

    const fit = await page.evaluate(() => {
      const measure = (testId: string) => {
        const button = document.querySelector<HTMLElement>(
          `[data-testid="${testId}"]`,
        )!;
        const box = button.getBoundingClientRect();
        const style = getComputedStyle(button);
        const inside = {
          left: box.left + Number.parseFloat(style.paddingLeft),
          right: box.right - Number.parseFloat(style.paddingRight),
        };
        // Every line of the label, and the icon, wherever they wrapped to.
        const range = document.createRange();
        range.selectNodeContents(button);
        const drawn = [...range.getClientRects()].filter((rect) => rect.width > 0);
        return {
          box: { top: box.top, bottom: box.bottom, left: box.left, right: box.right },
          height: box.height,
          fontSize: Number.parseFloat(style.fontSize),
          spills: drawn.some(
            (rect) =>
              rect.left < inside.left - 0.5 ||
              rect.right > inside.right + 0.5 ||
              rect.top < box.top ||
              rect.bottom > box.bottom,
          ),
          cut: button.scrollWidth > button.clientWidth + 1,
        };
      };
      const sm = document.createElement("button");
      sm.className = "nx-btn";
      sm.dataset.size = "sm";
      document.body.append(sm);
      const smallButtonType = Number.parseFloat(getComputedStyle(sm).fontSize);
      sm.remove();
      return {
        smallButtonType,
        shorter: measure("workout-duration-open"),
        rest: measure("rest-today-preview"),
      };
    });

    for (const [name, button] of [
      ["Short on time?", fit.shorter],
      ["Take rest today", fit.rest],
    ] as const) {
      expect(button.height, `${name} is a 44 px target`).toBeGreaterThanOrEqual(44);
      expect(button.spills, `${name}'s label stays inside it`).toBe(false);
      expect(button.cut, `${name}'s label is not cut`).toBe(false);
      // Fitting is never bought with smaller type.
      expect(button.fontSize, `${name}'s type`).toBe(fit.smallButtonType);
    }
    const [a, b] = [fit.shorter.box, fit.rest.box];
    const apart =
      a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
    expect(apart, "the two actions do not overlap").toBe(true);
  });

  test("shows the newest month's label wherever it opens, and keeps every label clear at 320 and 375 px", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await register(page, "Months");
    await onboard(page);
    await buildAndActivate(page);

    // Days in Chicago. Each one puts the newest month somewhere else among the
    // graph's 26 weekly columns, the last of which is the current week.
    const days = [
      // December opens in the last column, November five columns before it.
      { day: "2026-12-09T12:00:00-06:00", newest: "Dec", fromEnd: 0 },
      // December in the second-to-last column.
      { day: "2026-12-16T12:00:00-06:00", newest: "Dec", fromEnd: 1 },
      // December three columns from the end, reading on to the right.
      { day: "2026-12-23T12:00:00-06:00", newest: "Dec", fromEnd: 2 },
      // January in the last column, December only four columns before it.
      { day: "2027-01-06T12:00:00-06:00", newest: "Jan", fromEnd: 0 },
    ];

    for (const { day, newest, fromEnd } of days) {
      await page.clock.setFixedTime(new Date(day));
      for (const width of [320, 375]) {
        await page.setViewportSize({ width, height: 812 });
        await page.goto("/today");
        const graph = page.getByTestId("today-graph");
        await expect(graph).toBeVisible({ timeout: 20_000 });
        await expect(graph).not.toHaveAttribute("data-pending");
        await page.evaluate(() => document.fonts.ready);
        const at = `${day.slice(0, 10)} at ${String(width)} px`;

        const { inner, labels } = await monthLabels(page);
        const last = labels.at(-1)!;
        const before = labels.at(-2)!;
        expect(last.text, at).toBe(newest);
        expect(last.fromEnd, at).toBe(fromEnd);
        expect(last.shown, `${newest} is shown, ${at}`).toBe(true);
        expect(last.end, `${newest} ends at its column, ${at}`).toBe(fromEnd < 2);

        const shown = labels.filter((label) => label.shown);
        for (const label of shown) {
          expect(
            label.left - inner.left,
            `${label.text} clear of the box's border, ${at}`,
          ).toBeGreaterThanOrEqual(2);
          expect(
            inner.right - label.right,
            `${label.text} clear of the box's border, ${at}`,
          ).toBeGreaterThanOrEqual(2);
        }
        for (let index = 1; index < shown.length; index++) {
          expect(
            shown[index]!.left - shown[index - 1]!.right,
            `${shown[index - 1]!.text} to ${shown[index]!.text}, ${at}`,
          ).toBeGreaterThanOrEqual(4);
        }

        // Only the label before the newest gives way, and only where the two
        // would really come closer than 4 px; where both fit, both show.
        for (const hidden of labels.filter((label) => !label.shown)) {
          expect(hidden, `only the label before the newest gives way, ${at}`).toEqual(
            before,
          );
        }
        expect(before.shown, `${before.text} beside ${newest}, ${at}`).toBe(
          last.left - before.right >= 4,
        );
      }
    }
  });
});
