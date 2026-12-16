import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import { onboard, register, withPool } from "./support/cycle-journey";
import { resetIdentity } from "./support/reset-database";

/**
 * The app at a larger system text size.
 *
 * The type scale is in rem over the root's size, so raising the root is what a
 * larger setting does: Chromium has no Dynamic Type, and the root's size is
 * the one input the stylesheet reads. 135% is where each size stops growing;
 * 115% is the first step up. At each, nothing runs off the side of a phone,
 * no control is cut off by the box it sits in, no word runs into its
 * neighbour, icons keep their px size, the set's check and every stepper
 * button keep a thumb-sized target, the empty-weight hint shows whole, and
 * Today's rows leave the exercise name room to read. At 115% the set row
 * keeps weight, reps and the check on one line under a header that leaves
 * the first set on the first screen.
 *
 * What this cannot show is iOS itself: the `-apple-system-body` root and the
 * gate that keeps it to iPhone and iPad are checked on a real device.
 */

const PHONES = [
  { width: 320, height: 568 },
  { width: 375, height: 812 },
] as const;

/** The root's size as a share of the default, set after each load. */
async function textSize(page: Page, percent: number): Promise<void> {
  await page.evaluate((value) => {
    document.documentElement.style.fontSize = `${String(value)}%`;
  }, percent);
  // A frame for the new sizes to lay out.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => resolve(null))),
  );
}

/**
 * Every visible empty weight cell's hint, with the width its text needs in the
 * hint's own font and the width the cell leaves it inside its padding.
 */
async function emptyWeightHints(
  page: Page,
): Promise<{ hint: string; room: number; needs: number }[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLInputElement>("input[data-hint='true']")]
      .filter((input) => input.getClientRects().length > 0 && input.value === "")
      .map((input) => {
        const style = getComputedStyle(input);
        const hint = getComputedStyle(input, "::placeholder");
        const context = document.createElement("canvas").getContext("2d")!;
        context.font = `${hint.fontWeight} ${hint.fontSize} ${hint.fontFamily}`;
        return {
          hint: input.placeholder,
          room:
            input.getBoundingClientRect().width -
            parseFloat(style.paddingLeft) -
            parseFloat(style.paddingRight),
          needs: context.measureText(input.placeholder).width,
        };
      }),
  );
}

/**
 * Every visible element that ends past the right edge of the screen, and every
 * control cut off by a box that clips its overflow. A scroller of its own
 * holds what is wider than it on purpose (a strip that scrolls sideways), and
 * text that ends in an ellipsis is cut on purpose. The root clips sideways
 * overflow, so the page's scroll width cannot show either.
 */
async function pastTheEdge(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const found: string[] = [];
    const name = (element: HTMLElement): string =>
      `${element.tagName.toLowerCase()} ${element.dataset.testid ?? element.className.toString().slice(0, 40)}`;
    for (const element of document.body.querySelectorAll<HTMLElement>("*")) {
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      // Screen-reader-only text is a clipped pixel.
      if (box.width <= 1 && box.height <= 1) continue;
      const style = getComputedStyle(element);
      if (style.visibility === "hidden") continue;
      if (style.textOverflow === "ellipsis") continue;
      // A word wider than its own box, run into the next thing on its line.
      const ownText = [...element.childNodes].some(
        (node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim() !== "",
      );
      if (
        ownText &&
        !style.display.startsWith("inline") &&
        style.overflowX === "visible" &&
        element.scrollWidth > element.clientWidth + 1
      ) {
        const reach = box.left + element.scrollWidth;
        for (
          let next = element.nextElementSibling;
          next !== null;
          next = next.nextElementSibling
        ) {
          const beside = next.getBoundingClientRect();
          if (beside.width === 0 || beside.left >= reach) continue;
          if (beside.bottom <= box.top || beside.top >= box.bottom) continue;
          if (next.textContent!.trim() === "" && next.querySelector("svg") === null)
            continue;
          found.push(
            `${name(element)} runs ${(reach - beside.left).toFixed(1)} px into ${name(next as HTMLElement)}`,
          );
          break;
        }
      }
      let clipper: HTMLElement | null = null;
      for (
        let parent = element.parentElement;
        parent !== null && parent !== document.body;
        parent = parent.parentElement
      ) {
        if (getComputedStyle(parent).overflowX !== "visible") {
          clipper = parent;
          break;
        }
      }
      if (clipper === null) {
        if (box.right > width + 0.5) {
          found.push(`${name(element)} ends at ${box.right.toFixed(1)}`);
        }
        continue;
      }
      const overflow = getComputedStyle(clipper).overflowX;
      if (overflow === "auto" || overflow === "scroll") continue;
      if (!element.matches("button, a, input, select, textarea")) continue;
      const edge = clipper.getBoundingClientRect().right;
      if (box.right > edge + 0.5) {
        found.push(
          `${name(element)} ends at ${box.right.toFixed(1)}, cut at ${edge.toFixed(1)} by ${name(clipper)}`,
        );
      }
    }
    return found;
  });
}

/**
 * The size of every visible icon, by where it sits. Only text follows the
 * system size: an icon keeps its px size at any setting.
 */
async function iconSizes(page: Page): Promise<Record<string, number>> {
  return page.evaluate(() => {
    const sizes: Record<string, number> = {};
    let index = 0;
    for (const icon of document.querySelectorAll<SVGElement>("svg.icn")) {
      const box = icon.getBoundingClientRect();
      if (box.width === 0) continue;
      const host = icon.parentElement!;
      const where = `${String(index++)} ${host.tagName.toLowerCase()}.${host.className.toString().split(" ")[0] ?? ""}`;
      sizes[where] = Math.round(box.width * 100) / 100;
    }
    return sizes;
  });
}

test.describe("a larger system text size", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    await withPool(resetIdentity);
    page = await browser.newPage({
      viewport: PHONES[1],
      timezoneId: "America/Chicago",
      extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.designCapture),
    });
    await register(page, "Larger");
    await onboard(page);
    // Onboarding's own plan, activated as proposed: a real day of several
    // exercises, a long title and a long set row.
    await page.getByTestId("activate-cycle").click();
    await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
  });

  test.afterAll(async () => {
    await page.close();
  });

  for (const phone of PHONES) {
    test(`Today fits a ${String(phone.width)} px phone at 135%`, async () => {
      await page.setViewportSize(phone);
      await page.goto("/today");
      await expect(page.getByTestId("today-workout")).toBeVisible({ timeout: 20_000 });
      await textSize(page, 135);
      expect(await pastTheEdge(page)).toEqual([]);
    });

    test(`Settings fits a ${String(phone.width)} px phone at 135%`, async () => {
      await page.setViewportSize(phone);
      await page.goto("/settings");
      await expect(page.getByTestId("preferences-experience")).toBeVisible({
        timeout: 20_000,
      });
      await textSize(page, 135);
      expect(await pastTheEdge(page)).toEqual([]);
    });
  }

  for (const path of ["/today", "/settings", "/plan"]) {
    test(`keeps icons their size on ${path} at 135%`, async () => {
      await page.setViewportSize(PHONES[1]);
      await page.goto(path);
      await expect(page.locator("main").first()).toBeVisible({ timeout: 20_000 });
      await page.waitForLoadState("networkidle");
      await textSize(page, 100);
      const before = await iconSizes(page);
      await textSize(page, 135);
      expect(await iconSizes(page)).toEqual(before);
    });
  }

  for (const percent of [100, 135]) {
    test(`Today's exercise rows read cleanly on a 320 px phone at ${String(percent)}%`, async () => {
      await page.setViewportSize(PHONES[0]);
      await page.goto("/today");
      await expect(page.getByTestId("today-workout")).toBeVisible({ timeout: 20_000 });
      await textSize(page, percent);
      const rows = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".nx-daylist-row")].map((row) => {
          const name = row.querySelector<HTMLElement>(".nx-daylist-name")!;
          const what = row.querySelector<HTMLElement>(".nx-daylist-what")!;
          const nameBox = name.getBoundingClientRect();
          const whatBox = what.getBoundingClientRect();
          const rowBox = row.getBoundingClientRect();
          const style = getComputedStyle(name);
          return {
            name: name.textContent,
            em: parseFloat(style.fontSize),
            lines: Math.round(nameBox.height / parseFloat(style.lineHeight)),
            nameWidth: nameBox.width,
            whatLeft: whatBox.left,
            whatRight: whatBox.right,
            rowLeft: rowBox.left,
            rowRight: rowBox.right,
          };
        }),
      );
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        // A name that wraps keeps about twelve characters a line; when the
        // target would leave it less, the target goes under it.
        if (row.lines > 1)
          expect(row.nameWidth, row.name!).toBeGreaterThanOrEqual(row.em * 6);
        expect(row.whatLeft, row.name!).toBeGreaterThanOrEqual(row.rowLeft);
        expect(row.whatRight, row.name!).toBeLessThanOrEqual(row.rowRight);
      }
    });
  }

  for (const [phone, percent] of [
    [PHONES[1], 100],
    [PHONES[0], 135],
  ] as const) {
    test(`keeps the check-in's two buttons together on a ${String(phone.width)} px phone at ${String(percent)}%`, async () => {
      await page.setViewportSize(phone);
      await page.goto("/today");
      const open = page.getByTestId("checkin-prompt-open");
      await expect(open).toBeVisible({ timeout: 20_000 });
      await textSize(page, percent);
      const openBox = (await open.boundingBox())!;
      const skipBox = (await page.getByTestId("checkin-prompt-skip").boundingBox())!;
      expect(Math.abs(openBox.y - skipBox.y)).toBeLessThanOrEqual(1);
      if (percent === 100) {
        // At the default size on a usual phone the title keeps them beside it.
        const title = (await page.locator(".nx-checkin-title").boundingBox())!;
        expect(title.y + title.height).toBeGreaterThan(openBox.y);
        expect(title.x + title.width).toBeLessThanOrEqual(openBox.x);
      }
    });
  }

  test.describe("the workout", () => {
    test.beforeAll(async () => {
      await page.setViewportSize(PHONES[1]);
      await page.goto("/today");
      await page.getByTestId("start-workout").click();
      await expect(page.getByTestId("workout-header")).toBeVisible({ timeout: 20_000 });
    });

    for (const phone of PHONES) {
      test(`fits a ${String(phone.width)} px phone at 135% with a thumb-sized check`, async () => {
        await page.setViewportSize(phone);
        await page.goto("/workout");
        const row = page
          .getByTestId(/^set-row-/)
          .filter({ visible: true })
          .first();
        await expect(row).toBeVisible({ timeout: 20_000 });
        await textSize(page, 135);
        expect(await pastTheEdge(page)).toEqual([]);
        const check = await row.getByTestId(/^complete-set-/).boundingBox();
        expect(check!.width).toBeGreaterThanOrEqual(44);
        expect(check!.height).toBeGreaterThanOrEqual(44);
      });

      test(`keeps the logger's icons their size on a ${String(phone.width)} px phone at 135%`, async () => {
        await page.setViewportSize(phone);
        await page.goto("/workout");
        await expect(
          page
            .getByTestId(/^set-row-/)
            .filter({ visible: true })
            .first(),
        ).toBeVisible({ timeout: 20_000 });
        await textSize(page, 100);
        const before = await iconSizes(page);
        await textSize(page, 135);
        expect(await iconSizes(page)).toEqual(before);
      });

      test(`keeps every stepper button whole on a ${String(phone.width)} px phone at 135%`, async () => {
        await page.setViewportSize(phone);
        await page.goto("/workout");
        const row = page
          .getByTestId(/^set-row-/)
          .filter({ visible: true })
          .first();
        await expect(row).toBeVisible({ timeout: 20_000 });
        await textSize(page, 135);
        const buttons = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>(".nx-stepper")]
            .filter((stepper) => stepper.getClientRects().length > 0)
            .flatMap((stepper) => {
              const box = stepper.getBoundingClientRect();
              return [...stepper.querySelectorAll<HTMLElement>(":scope > button")].map(
                (button) => {
                  const own = button.getBoundingClientRect();
                  return {
                    label: button.getAttribute("aria-label") ?? "",
                    width: own.width,
                    inside: own.left >= box.left - 0.5 && own.right <= box.right + 0.5,
                  };
                },
              );
            }),
        );
        expect(buttons.length).toBeGreaterThan(0);
        for (const button of buttons) {
          expect(button.inside, button.label).toBe(true);
          expect(button.width, button.label).toBeGreaterThanOrEqual(44);
        }
      });

      test(`shows the whole empty-weight hint on a ${String(phone.width)} px phone`, async () => {
        await page.setViewportSize(phone);
        await page.goto("/workout");
        await expect(
          page
            .getByTestId(/^set-row-/)
            .filter({ visible: true })
            .first(),
        ).toBeVisible({ timeout: 20_000 });
        for (const percent of [100, 115, 135]) {
          await textSize(page, percent);
          const hints = await emptyWeightHints(page);
          expect(hints.length).toBeGreaterThan(0);
          for (const { hint, room, needs } of hints) {
            expect(needs, `${hint} at ${String(percent)}%`).toBeLessThanOrEqual(room);
          }
        }
      });

      test(`keeps the set on one line and on the first screen of a ${String(phone.width)} px phone at 115%`, async () => {
        await page.setViewportSize(phone);
        await page.goto("/workout");
        const row = page
          .getByTestId(/^set-row-/)
          .filter({ visible: true })
          .first();
        await expect(row).toBeVisible({ timeout: 20_000 });
        await textSize(page, 115);
        await page.evaluate(() => window.scrollTo(0, 0));

        const load = await row.locator("input[data-testid^='set-load-']").boundingBox();
        const reps = await row.locator("input[data-testid^='set-reps-']").boundingBox();
        const check = await row.getByTestId(/^complete-set-/).boundingBox();
        // One line: the three share a band.
        const middle = (box: { y: number; height: number }) => box.y + box.height / 2;
        expect(Math.abs(middle(load!) - middle(check!))).toBeLessThan(load!.height / 2);
        expect(Math.abs(middle(reps!) - middle(check!))).toBeLessThan(reps!.height / 2);
        // The header leaves the first set on the first screen.
        expect(check!.y + check!.height).toBeLessThanOrEqual(phone.height);
      });
    }

    // Last in the file: it ticks a set, which the checks above would see.
    test("shows the whole hint on a set ticked with no weight", async () => {
      await page.setViewportSize(PHONES[1]);
      await page.goto("/workout");
      const row = page
        .getByTestId(/^set-row-/)
        .filter({ visible: true })
        .filter({ has: page.locator("input[data-hint='true']") })
        .first();
      await expect(row).toBeVisible({ timeout: 20_000 });
      const setId = (await row.getAttribute("data-testid"))!.replace(/^set-row-/, "");

      // Reps but no weight: the lift asks once, and Log reps only keeps it so.
      await page.getByTestId(`set-load-${setId}`).fill("");
      await page.getByTestId(`set-reps-${setId}`).fill("8");
      await page.getByTestId(`complete-set-${setId}`).click();
      await page.getByTestId(`no-weight-${setId}-reps-only`).click();
      await expect(page.getByTestId(`complete-set-${setId}`)).toHaveText("Done", {
        timeout: 20_000,
      });

      for (const phone of PHONES) {
        await page.setViewportSize(phone);
        for (const percent of [100, 115, 135]) {
          await textSize(page, percent);
          const ticked = (await emptyWeightHints(page)).filter(({ hint }) =>
            hint.startsWith("No "),
          );
          expect(ticked.length, `${String(phone.width)} px`).toBeGreaterThan(0);
          for (const { hint, room, needs } of ticked) {
            expect(
              needs,
              `${hint} at ${String(percent)}% on ${String(phone.width)} px`,
            ).toBeLessThanOrEqual(room);
          }
        }
      }
    });
  });
});
