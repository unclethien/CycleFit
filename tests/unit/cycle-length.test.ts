import { describe, expect, it } from "vitest";

import {
  cycleDayCount,
  dayCountOf,
  FIRST_CYCLE_MAX_DAYS,
  FIRST_CYCLE_MIN_DAYS,
  firstCycleDayCount,
  planWeekOf,
  planWeeks,
  STORED_CYCLE_MAX_DAYS,
  STORED_CYCLE_MIN_DAYS,
} from "@/lib/cycles/cycle-length";
import { cycleEndDate } from "@/lib/cycles/plan-input";

/**
 * A first cycle ends on the first Sunday at least 13 days from its start, so
 * the next one starts on a Monday. One case per weekday, from the week of Monday
 * 2026-09-28.
 */
const WEEK = [
  { startsOn: "2026-09-28", weekday: "Monday", days: 14, endsOn: "2026-10-11" },
  { startsOn: "2026-09-29", weekday: "Tuesday", days: 13, endsOn: "2026-10-11" },
  { startsOn: "2026-09-30", weekday: "Wednesday", days: 19, endsOn: "2026-10-18" },
  { startsOn: "2026-10-01", weekday: "Thursday", days: 18, endsOn: "2026-10-18" },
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
    expect([FIRST_CYCLE_MIN_DAYS, FIRST_CYCLE_MAX_DAYS]).toEqual([13, 19]);
  });

  it("is never shorter than thirteen days and always ends on a Sunday, any date", () => {
    for (let offset = 0; offset < 366; offset += 1) {
      const startsOn = new Date(Date.UTC(2026, 0, 1) + offset * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const days = firstCycleDayCount(startsOn);
      expect(days).toBeGreaterThanOrEqual(FIRST_CYCLE_MIN_DAYS);
      expect(days).toBeLessThanOrEqual(FIRST_CYCLE_MAX_DAYS);
      expect(new Date(`${cycleEndDate(startsOn, days)}T00:00:00Z`).getUTCDay()).toBe(0);
    }
  });
});

describe("stored cycle bounds", () => {
  it("accept the 11 and 12 day cycles written under the earlier rule", () => {
    expect([STORED_CYCLE_MIN_DAYS, STORED_CYCLE_MAX_DAYS]).toEqual([11, 28]);
    expect(STORED_CYCLE_MIN_DAYS).toBeLessThan(FIRST_CYCLE_MIN_DAYS);
  });

  it("are wider than a new first cycle's range, which generation still uses", () => {
    expect(STORED_CYCLE_MAX_DAYS).toBeGreaterThan(FIRST_CYCLE_MAX_DAYS);
    expect(FIRST_CYCLE_MAX_DAYS).toBe(19);
    for (const day of WEEK) {
      expect(cycleDayCount(day.startsOn, { first: true })).toBeLessThanOrEqual(
        FIRST_CYCLE_MAX_DAYS,
      );
    }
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
    [
      18,
      [
        [0, 3],
        [4, 10],
        [11, 17],
      ],
    ],
    [
      19,
      [
        [0, 4],
        [5, 11],
        [12, 18],
      ],
    ],
    [
      24,
      [
        [0, 2],
        [3, 9],
        [10, 16],
        [17, 23],
      ],
    ],
    [
      28,
      [
        [0, 6],
        [7, 13],
        [14, 20],
        [21, 27],
      ],
    ],
  ])("counts %i days back from the end", (dayCount, blocks) => {
    expect(planWeeks(dayCount)).toEqual(
      blocks.map(([first, last]) => ({ first, last })),
    );
  });

  it("keeps the lead-in and every existing week when whole weeks are added to the end", () => {
    for (
      let dayCount = STORED_CYCLE_MIN_DAYS;
      dayCount + 7 <= STORED_CYCLE_MAX_DAYS;
      dayCount += 1
    ) {
      const added = planWeeks(dayCount + 7);
      expect(added.slice(0, -1)).toEqual(planWeeks(dayCount));
      expect(added.at(-1)).toEqual({ first: dayCount, last: dayCount + 6 });
    }
    // Any other number of days regroups the weeks already trained.
    expect(planWeeks(13 + 3).slice(0, -1)).not.toEqual(planWeeks(13));
  });

  it("finds the week of every offset and nothing outside the cycle", () => {
    for (
      let dayCount = STORED_CYCLE_MIN_DAYS;
      dayCount <= STORED_CYCLE_MAX_DAYS;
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
