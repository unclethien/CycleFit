import { describe, expect, it } from "vitest";

import {
  MAX_START_OFFSET_DAYS,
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
