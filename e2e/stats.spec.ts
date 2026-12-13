import { expect, test } from "@playwright/test";

import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import {
  buildAndActivate,
  logAndFinishToday,
  onboard,
  register,
  withPool,
} from "./support/cycle-journey";
import { resetIdentity } from "./support/reset-database";
import { addVirtualAuthenticator } from "./support/virtual-authenticator";

/**
 * PRODUCT_SPEC.md §27 journey 34 — a finished workout turns up in the records
 * timeline, the weekly trend and the record marks on the curve.
 *
 * One test, and a long one, because that is what the claim is: these three
 * readings are the SAME workout seen three ways. Split across three tests they
 * would each need their own user, their own cycle and their own session, and
 * three sessions logged by three people prove nothing about whether one
 * session reaches all three screens.
 *
 * Nothing here is seeded behind the app's back. The records are written by the
 * finish path, the estimate by the same service, and the volume is read back
 * out of the sets that were typed into the logger — which is the only way to
 * catch a reading that agrees with a fixture but not with the write path.
 */

test.describe.configure({ mode: "serial", timeout: 180_000 });

/** Cycles start on "today" in the profile's zone; pin the browser to it. */
test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.stats),
});

test.beforeEach(async () => {
  await withPool(resetIdentity);
});

test.describe("what a logged workout adds to Stats", () => {
  test("one session shows up as a record, a week of volume and a mark on the curve", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await register(page, "Statistician");
      await onboard(page);
      await buildAndActivate(page);
      // 60 kg for 8, on every set of the one exercise on the plan.
      await logAndFinishToday(page);

      // --- Overview: the records the session set ---------------------------
      await page.goto("/stats");
      await expect(page.getByTestId("records-timeline")).toBeVisible({
        timeout: 20_000,
      });

      // A first session of a lift sets its heaviest load, its best estimate
      // and its most reps at that load — so the count is whatever the write
      // path decided, and what this asserts is that it is not zero and not the
      // dash a failed read would leave.
      await expect(page.getByTestId("tile-records")).toHaveText(/^[1-9][0-9]*$/);

      const timeline = page.getByTestId("records-timeline");
      await expect(timeline).toContainText("Bench Variation 00");
      await expect(timeline).toContainText("Heaviest set");
      // The lift is named once, with every record it set listed under it.
      await expect(timeline.getByRole("heading", { level: 3 })).toHaveText([
        "Bench Variation 00",
      ]);
      // The profile is metric and the set was logged in kilograms, so the
      // number on screen is the number that was typed.
      await expect(timeline).toContainText("60 kg");
      await expect(timeline).toContainText("Today");
      await expect(page.getByTestId("records-empty")).toHaveCount(0);

      // --- Body: this week's tonnage, under the region it trained ----------
      await page.getByTestId("pick-stats-tab-body").click();
      await expect(page.getByTestId("volume-chart")).toBeVisible({ timeout: 20_000 });

      // One week of the eight has load in it, and the exercise is a chest
      // press, so the bar is chest. The week is not named: which Monday today
      // belongs to is the calendar's business, and pinning it here would make
      // the journey fail every Monday for a reason that is not a bug.
      await expect(page.getByTestId(/^volume-bar-.+-chest$/)).toHaveCount(1);
      await expect(page.getByTestId("volume-legend-chest")).toContainText("kg");
      // The reading a screen reader gets, from the same numbers.
      await expect(page.getByTestId("volume-table")).toContainText("Chest");

      // A muscle row opens its region as the figure does, and both mark it.
      await page.getByTestId("body-row-chest").click();
      const regionSheet = page.getByTestId("region-sheet-chest");
      await expect(regionSheet).toContainText("Bench Variation 00");
      await regionSheet.getByRole("button", { name: "Done" }).click();
      await expect(page.getByTestId("body-row-chest")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(page.getByTestId("body-region-chest").first()).toHaveAttribute(
        "data-selected",
        "true",
      );
      // The hidden table no longer widens the page on a phone.
      await page.setViewportSize({ width: 375, height: 812 });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(375);
      await expect(page.getByTestId("volume-chart")).toHaveAttribute(
        "aria-label",
        /1 of 8 weeks with load/,
      );

      // --- Exercises: the estimate, marked as the record it was ------------
      await page.getByTestId("pick-stats-tab-exercises").click();
      await expect(page.getByTestId("e1rm-chart")).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId("stats-exercise")).toContainText(
        "Bench Variation 00",
      );
      // One session, one stored estimate, and nothing before it to beat: the
      // ring comes from that stored row rather than from the plotted maximum.
      await expect(page.getByTestId("chart-record")).toHaveCount(1);
    } finally {
      await authenticator.dispose();
    }
  });
});
