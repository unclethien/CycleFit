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
 * the set's check keeps a thumb-sized target, and at 115% the set row keeps
 * weight, reps and the check on one line under a header that leaves the first
 * set on the first screen.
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
 * Every visible element that ends past the right edge of the screen, unless a
 * scroller of its own holds it (a strip that scrolls sideways on purpose).
 * The root clips sideways overflow, so the page's scroll width cannot show it.
 */
async function pastTheEdge(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const found: string[] = [];
    for (const element of document.body.querySelectorAll<HTMLElement>("*")) {
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      if (box.right <= width + 0.5) continue;
      if (getComputedStyle(element).visibility === "hidden") continue;
      let held = false;
      for (
        let parent = element.parentElement;
        parent !== null && parent !== document.body;
        parent = parent.parentElement
      ) {
        const overflow = getComputedStyle(parent).overflowX;
        if (overflow !== "visible") {
          held = true;
          break;
        }
      }
      if (held) continue;
      // Screen-reader-only text is a clipped pixel.
      if (box.width <= 1 && box.height <= 1) continue;
      const id = element.dataset.testid ?? element.className.toString().slice(0, 40);
      found.push(
        `${element.tagName.toLowerCase()} ${id} ends at ${box.right.toFixed(1)}`,
      );
    }
    return found;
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
  });
});
