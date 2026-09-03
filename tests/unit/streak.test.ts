import { describe, expect, it } from "vitest";

import { weekStreak } from "@/lib/workouts/streak";

// 2026-08-25 is a Tuesday; its week starts on Monday the 24th.
const TODAY = "2026-08-25";

describe("the week streak", () => {
  it("counts consecutive weeks with a workout, this week first", () => {
    expect(weekStreak(["2026-08-24", "2026-08-18", "2026-08-12"], TODAY)).toBe(3);
  });

  it("does not break before this week has had its first workout", () => {
    expect(weekStreak(["2026-08-19", "2026-08-11"], TODAY)).toBe(2);
  });

  it("ends at the first empty week", () => {
    expect(weekStreak(["2026-08-24", "2026-08-10"], TODAY)).toBe(1);
  });

  it("is zero with nothing recent", () => {
    expect(weekStreak([], TODAY)).toBe(0);
    expect(weekStreak(["2026-08-01"], TODAY)).toBe(0);
  });

  it("runs weeks from Monday to Sunday", () => {
    // A Sunday and the Monday before it share a week; the next Monday does not.
    expect(weekStreak(["2026-08-24"], "2026-08-30")).toBe(1);
    expect(weekStreak(["2026-08-30"], "2026-08-31")).toBe(1);
    expect(weekStreak(["2026-08-23"], "2026-08-31")).toBe(0);
  });

  it("counts a week once however many workouts it holds", () => {
    expect(weekStreak(["2026-08-24", "2026-08-25", "2026-08-25"], TODAY)).toBe(1);
  });
});
