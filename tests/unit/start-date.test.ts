import { describe, expect, it } from "vitest";

import {
  MAX_RESET_START_OFFSET_DAYS,
  MAX_START_OFFSET_DAYS,
  resetStartDateIssue,
  resetStartDates,
  shiftDate,
  startDateIssue,
} from "@/lib/cycles/start-date";

const TODAY = "2026-09-16";

describe("shiftDate", () => {
  it("counts days forward in UTC, across a month and a year boundary", () => {
    expect(shiftDate(TODAY, 0)).toBe(TODAY);
    expect(shiftDate(TODAY, 1)).toBe("2026-09-17");
    expect(shiftDate("2026-09-30", 1)).toBe("2026-10-01");
    expect(shiftDate("2026-12-31", MAX_START_OFFSET_DAYS)).toBe("2027-01-30");
  });
});

describe("startDateIssue", () => {
  it("accepts today and every day up to the horizon", () => {
    expect(startDateIssue(TODAY, TODAY)).toBeNull();
    expect(startDateIssue(shiftDate(TODAY, 1), TODAY)).toBeNull();
    expect(startDateIssue(shiftDate(TODAY, MAX_START_OFFSET_DAYS), TODAY)).toBeNull();
  });

  it("asks for a date when the field was cleared", () => {
    expect(startDateIssue("", TODAY)).toBe("Pick a start date.");
  });

  it("refuses yesterday", () => {
    expect(startDateIssue(shiftDate(TODAY, -1), TODAY)).toBe(
      "A cycle cannot start in the past.",
    );
  });

  it("refuses a day past the horizon", () => {
    expect(startDateIssue(shiftDate(TODAY, MAX_START_OFFSET_DAYS + 1), TODAY)).toBe(
      "Start within the next 30 days.",
    );
  });

  it("reads the horizon across a year boundary rather than within a month", () => {
    expect(startDateIssue("2027-01-30", "2026-12-31")).toBeNull();
    expect(startDateIssue("2027-01-31", "2026-12-31")).toBe(
      "Start within the next 30 days.",
    );
  });
});

describe("resetStartDateIssue", () => {
  it("accepts today and the six days after it", () => {
    for (let offset = 0; offset <= MAX_RESET_START_OFFSET_DAYS; offset += 1)
      expect(resetStartDateIssue(shiftDate(TODAY, offset), TODAY)).toBeNull();
  });

  it("refuses yesterday and the seventh day out", () => {
    expect(resetStartDateIssue(shiftDate(TODAY, -1), TODAY)).toBe(
      "A new plan cannot start in the past.",
    );
    expect(
      resetStartDateIssue(shiftDate(TODAY, MAX_RESET_START_OFFSET_DAYS + 1), TODAY),
    ).toBe("A new plan starts within the next 6 days.");
  });

  it("reads the window across a month boundary", () => {
    expect(resetStartDateIssue("2026-10-06", "2026-09-30")).toBeNull();
    expect(resetStartDateIssue("2026-10-07", "2026-09-30")).not.toBeNull();
  });
});

describe("resetStartDates", () => {
  it("lists today through today plus six, in order", () => {
    expect(resetStartDates(TODAY)).toEqual([
      "2026-09-16",
      "2026-09-17",
      "2026-09-18",
      "2026-09-19",
      "2026-09-20",
      "2026-09-21",
      "2026-09-22",
    ]);
  });

  it("starts at a later day when asked, and still ends at the window's end", () => {
    expect(resetStartDates(TODAY, shiftDate(TODAY, 1))).toEqual([
      "2026-09-17",
      "2026-09-18",
      "2026-09-19",
      "2026-09-20",
      "2026-09-21",
      "2026-09-22",
    ]);
  });
});
