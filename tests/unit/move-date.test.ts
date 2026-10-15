import { describe, expect, it } from "vitest";

import { formatMoveDate } from "@/features/cycles/move-date";
import { dayDate } from "@/lib/cycles/describe";

describe("formatMoveDate", () => {
  it("says today and tomorrow in words", () => {
    expect(formatMoveDate("2026-10-14", "2026-10-14")).toBe("today");
    expect(formatMoveDate("2026-10-15", "2026-10-14")).toBe("tomorrow");
  });

  it("finds tomorrow across a month and a year end", () => {
    expect(formatMoveDate("2026-11-01", "2026-10-31")).toBe("tomorrow");
    expect(formatMoveDate("2027-01-01", "2026-12-31")).toBe("tomorrow");
  });

  it("gives any other day its weekday and date, never the ISO form", () => {
    const later = formatMoveDate("2026-10-14", "2026-10-01");
    // The same words a day card uses for the date it lands on.
    expect(later).toBe(dayDate("2026-10-14", 0));
    expect(later).toMatch(/Wed/);
    expect(later).toMatch(/14/);
    expect(later).not.toContain("2026");

    // Yesterday is a date like any other: only today and tomorrow are relative.
    expect(formatMoveDate("2026-10-13", "2026-10-14")).toBe(dayDate("2026-10-13", 0));
  });

  it("falls back to the raw date when it cannot be read", () => {
    expect(formatMoveDate("not-a-date", "2026-10-14")).toBe("not-a-date");
  });

  it("dates every day absolutely when today cannot be read", () => {
    expect(formatMoveDate("2026-10-14", "")).toBe(dayDate("2026-10-14", 0));
  });
});
