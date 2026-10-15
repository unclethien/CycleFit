import { describe, expect, it } from "vitest";
import { rewritableOffsets } from "@/domain/planning/rewritable-days";

/**
 * Which days of a started plan a rewrite may replace.
 *
 * The answer is about what the user has already done: a day that was trained,
 * or whose workout has been opened at all, is history and is never touched.
 */

const DAYS = Array.from({ length: 14 }, (_, dayOffset) => ({
  id: `day-${String(dayOffset)}`,
  dayOffset,
}));

function offsets(
  overrides: Partial<Parameters<typeof rewritableOffsets>[0]> = {},
): number[] {
  return rewritableOffsets({
    days: DAYS,
    trainedDayIds: [],
    todaySessionExists: false,
    todayOffset: 5,
    ...overrides,
  });
}

describe("rewritableOffsets", () => {
  it("includes today when no session of any status exists for it, and every later day", () => {
    expect(offsets()).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13]);
  });

  it("excludes today as soon as any session exists for it, even one that was discarded", () => {
    expect(offsets({ todaySessionExists: true })).toEqual([6, 7, 8, 9, 10, 11, 12, 13]);
  });

  it("never includes a day before today", () => {
    expect(offsets({ todayOffset: 0 })[0]).toBe(0);
    expect(offsets({ todayOffset: 9 })).toEqual([9, 10, 11, 12, 13]);
    expect(offsets({ todayOffset: 9 }).every((offset) => offset >= 9)).toBe(true);
  });

  it("leaves out a later day the user has already trained", () => {
    expect(offsets({ trainedDayIds: ["day-7", "day-11"] })).toEqual([
      5, 6, 8, 9, 10, 12, 13,
    ]);
  });

  it("does not count a later day whose only session was discarded as trained", () => {
    // The caller passes trained ids only for sessions that count as training, so
    // a discarded-only day is simply absent from the list.
    expect(offsets({ trainedDayIds: [] })).toContain(8);
  });

  it("is empty once today is the last day and it has a session", () => {
    expect(offsets({ todayOffset: 13, todaySessionExists: true })).toEqual([]);
  });

  it("is empty when today is past the end of the plan", () => {
    expect(offsets({ todayOffset: 14 })).toEqual([]);
  });

  it("keeps ascending order whatever order the days arrive in", () => {
    expect(offsets({ days: [...DAYS].reverse(), todayOffset: 11 })).toEqual([
      11, 12, 13,
    ]);
  });
});
