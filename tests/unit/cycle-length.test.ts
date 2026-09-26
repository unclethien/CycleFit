import { describe, expect, it } from "vitest";

import {
  cycleDayCount,
  dayCountOf,
  FIRST_CYCLE_MAX_DAYS,
  FIRST_CYCLE_MIN_DAYS,
  firstCycleDayCount,
  planWeekOf,
  planWeeks,
} from "@/lib/cycles/cycle-length";
import { cycleEndDate } from "@/lib/cycles/plan-input";

/**
 * A first cycle ends on the nearest Sunday so the next one starts on a Monday.
 * One case per weekday, from the week of Monday 2026-09-28.
 */
const WEEK = [
  { startsOn: "2026-09-28", weekday: "Monday", days: 14, endsOn: "2026-10-11" },
  { startsOn: "2026-09-29", weekday: "Tuesday", days: 13, endsOn: "2026-10-11" },
  { startsOn: "2026-09-30", weekday: "Wednesday", days: 12, endsOn: "2026-10-11" },
  { startsOn: "2026-10-01", weekday: "Thursday", days: 11, endsOn: "2026-10-11" },
  { startsOn: "2026-10-02", weekday: "Friday", days: 17, endsOn: "2026-10-18" },
  { startsOn: "2026-10-03", weekday: "Saturday", days: 16, endsOn: "2026-10-18" },
  { startsOn: "2026-10-04", weekday: "Sunday", days: 15, endsOn: "2026-10-18" },
];

describe("firstCycleDayCount", () => {
  it.each(WEEK)(
    "a $weekday start runs $days days to Sunday $endsOn",
    ({ startsOn, days, endsOn }) => {
      expect(firstCycleDayCount(startsOn)).toBe(days);
      expect(cycleEndDate(startsOn, days)).toBe(endsOn);
      expect(new Date(`${endsOn}T00:00:00Z`).getUTCDay()).toBe(0);
      expect(dayCountOf(startsOn, endsOn)).toBe(days);
    },
  );

  it("stays inside the first-cycle bounds", () => {
    const counts = WEEK.map((day) => firstCycleDayCount(day.startsOn));
    expect(Math.min(...counts)).toBe(FIRST_CYCLE_MIN_DAYS);
    expect(Math.max(...counts)).toBe(FIRST_CYCLE_MAX_DAYS);
  });
});

describe("cycleDayCount", () => {
  it("is fourteen for any cycle that is not the first", () => {
    for (const day of WEEK) {
      expect(cycleDayCount(day.startsOn, { first: false })).toBe(14);
      expect(cycleDayCount(day.startsOn, { first: true })).toBe(day.days);
    }
  });

  it("leaves the default end date at thirteen days on", () => {
    expect(cycleEndDate("2026-09-30")).toBe("2026-10-13");
  });
});

describe("planWeeks", () => {
  it("splits fourteen days into the two halves it always had", () => {
    expect(planWeeks(14)).toEqual([
      { first: 0, last: 6 },
      { first: 7, last: 13 },
    ]);
  });

  it.each([
    [
      11,
      [
        [0, 3],
        [4, 10],
      ],
    ],
    [
      12,
      [
        [0, 4],
        [5, 11],
      ],
    ],
    [
      13,
      [
        [0, 5],
        [6, 12],
      ],
    ],
    [
      15,
      [
        [0, 0],
        [1, 7],
        [8, 14],
      ],
    ],
    [
      16,
      [
        [0, 1],
        [2, 8],
        [9, 15],
      ],
    ],
    [
      17,
      [
        [0, 2],
        [3, 9],
        [10, 16],
      ],
    ],
  ])("counts %i days back from the end", (dayCount, blocks) => {
    expect(planWeeks(dayCount)).toEqual(
      blocks.map(([first, last]) => ({ first, last })),
    );
  });

  it("finds the week of every offset and nothing outside the cycle", () => {
    for (
      let dayCount = FIRST_CYCLE_MIN_DAYS;
      dayCount <= FIRST_CYCLE_MAX_DAYS;
      dayCount += 1
    ) {
      const weeks = planWeeks(dayCount);
      for (let dayOffset = 0; dayOffset < dayCount; dayOffset += 1) {
        const week = planWeekOf(dayOffset, dayCount);
        expect(weeks).toContainEqual(week);
        expect(dayOffset).toBeGreaterThanOrEqual(week!.first);
        expect(dayOffset).toBeLessThanOrEqual(week!.last);
      }
      expect(planWeekOf(dayCount, dayCount)).toBeNull();
      expect(planWeekOf(-1, dayCount)).toBeNull();
    }
  });
});
