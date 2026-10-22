import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  ExtendPreviewDetails,
  ReschedulePreviewDetails,
  ResetPreviewDetails,
  RewritePreviewDetails,
  SkipPreviewDetails,
  StartWithUnmetNote,
  SwapPreviewDetails,
} from "@/features/cycles/plan-change-preview";
import { dayDate, formatDateRange } from "@/lib/cycles/describe";
import type {
  ExtendPreview,
  ReschedulePreview,
  ResetPreview,
  RestDayPreview,
  RewritePreview,
  SwapPreview,
} from "@/lib/cycles/plan-change-client";

/*
 * How a plan change dates its moves. Every preview says a date the same way:
 * "today" and "tomorrow" in words, any other day as its weekday and date, and
 * never the ISO form the server sends.
 */

const CYCLE_ID = "01936b3c-0000-7000-8000-0000000000c1";
const DAY = (n: number) => `01936b3c-0000-7000-8000-0000000000d${String(n)}`;
const TODAY = "2026-10-14";

const base = {
  cycleId: CYCLE_ID,
  expectedRevision: 3,
  contextHash: "b".repeat(64),
  today: TODAY,
  previewOnly: true as const,
};

function skip(overrides: Partial<RestDayPreview> = {}): RestDayPreview {
  return {
    ...base,
    kind: "skip",
    restDayId: DAY(2),
    moves: [
      {
        workoutDayId: DAY(0),
        name: "Push",
        isRest: false,
        fromDate: TODAY,
        toDate: "2026-10-15",
      },
      {
        workoutDayId: DAY(1),
        name: "Pull",
        isRest: false,
        fromDate: "2026-10-15",
        toDate: "2026-10-16",
      },
      {
        workoutDayId: DAY(2),
        name: null,
        isRest: true,
        fromDate: "2026-10-16",
        toDate: TODAY,
      },
    ],
    unavailableDates: [],
    consecutiveWorkouts: [],
    requiresAvailabilityConfirmation: false,
    ...overrides,
  };
}

function swap(landsInPast = false): SwapPreview {
  return {
    ...base,
    kind: "swap",
    dates: ["2026-10-12", "2026-10-20"],
    moves: [
      {
        workoutDayId: DAY(0),
        name: "Legs",
        isRest: false,
        fromOffset: 0,
        toOffset: 8,
        fromDate: "2026-10-20",
        toDate: "2026-10-12",
        landsInPast,
      },
      {
        workoutDayId: DAY(1),
        name: null,
        isRest: true,
        fromOffset: 8,
        toOffset: 0,
        fromDate: "2026-10-12",
        toDate: "2026-10-20",
        landsInPast: false,
      },
    ],
    unavailableDates: [],
    requiresAvailabilityConfirmation: false,
  };
}

function reschedule(): ReschedulePreview {
  const move = (n: number, name: string | null, from: number, to: number) => ({
    workoutDayId: DAY(n),
    name,
    isRest: name === null,
    fromOffset: from,
    toOffset: to,
    fromDate: `2026-10-${String(14 + from)}`,
    toDate: `2026-10-${String(14 + to)}`,
    landsInPast: false,
  });
  return {
    ...base,
    kind: "reschedule",
    moves: [move(1, "Pull", 1, 0), move(0, "Push", 0, 1), move(2, null, 2, 4)],
    unavailableDates: [],
    requiresAvailabilityConfirmation: false,
  };
}

describe("plan change previews", () => {
  it("says a rest day's moves relative to today, in words", () => {
    render(<SkipPreviewDetails preview={skip()} testId="moves" />);

    const moves = screen.getByTestId("moves").textContent ?? "";
    expect(moves).toContain("Push: today → tomorrow");
    expect(moves).toContain(`Pull: tomorrow → ${dayDate("2026-10-16", 0)}`);
    expect(moves).toContain(`Rest day: ${dayDate("2026-10-16", 0)} → today`);
    expect(moves).not.toContain("2026-");
  });

  it("dates a run of workouts the same way as its moves", () => {
    render(
      <SkipPreviewDetails
        preview={skip({
          consecutiveWorkouts: [
            { startsOn: "2026-10-15", endsOn: "2026-10-18", days: 4 },
          ],
        })}
      />,
    );

    expect(
      screen.getByText("This makes 4 workouts in a row from tomorrow."),
    ).toBeDefined();
  });

  it("dates both directions of a swap, and the passed date it warns about", () => {
    render(<SwapPreviewDetails preview={swap(true)} testId="swap" />);

    const moves = screen.getByTestId("swap").textContent ?? "";
    const passed = dayDate("2026-10-12", 0);
    const later = dayDate("2026-10-20", 0);
    expect(moves).toContain(`Legs: ${later} → ${passed}`);
    expect(moves).toContain(`Rest day: ${passed} → ${later}`);
    expect(moves).not.toContain("2026-");

    const warning = screen.getByTestId("swap-lands-in-past").textContent ?? "";
    expect(warning).toContain(
      `Legs moves back to ${passed}, a date that has already passed`,
    );
  });

  it("dates every move of a reschedule, rest days included, without a past warning", () => {
    render(<ReschedulePreviewDetails preview={reschedule()} testId="reschedule" />);

    const moves = screen.getByTestId("reschedule").textContent ?? "";
    expect(moves).toContain("Pull: tomorrow → today");
    expect(moves).toContain("Push: today → tomorrow");
    expect(moves).toContain(
      `Rest day: ${dayDate("2026-10-16", 0)} → ${dayDate("2026-10-18", 0)}`,
    );
    expect(moves).not.toContain("2026-");
    expect(screen.queryByTestId("swap-lands-in-past")).toBeNull();
    expect(
      screen.getByText("Only the dates change. Every workout keeps its exercises."),
    ).toBeDefined();
  });

  it("dates the plan a reset keeps in place as a range, not ISO dates", () => {
    const preview: ResetPreview = {
      ...base,
      kind: "reset",
      currentStartsOn: "2026-10-01",
      currentEndsOn: "2026-10-14",
      startsOn: base.today,
      loggedWorkouts: 0,
      keepsCurrentPlan: true,
      requiresReplacementApproval: true,
    };
    const { container } = render(<ResetPreviewDetails preview={preview} />);

    const text = container.textContent ?? "";
    expect(text).toContain(`(${formatDateRange("2026-10-01", "2026-10-14")})`);
    expect(text).toContain("stays in place until you approve a replacement");
    expect(text).not.toContain("2026-");
    expect(screen.queryByTestId("reset-asked-for")).toBeNull();
    // Nothing is logged on the plan, so there is no cost of archiving to state.
    expect(screen.queryByTestId("reset-consequence")).toBeNull();
  });

  it("names the day the replacement starts, as a weekday and date", () => {
    const preview: ResetPreview = {
      ...base,
      kind: "reset",
      currentStartsOn: "2026-10-01",
      currentEndsOn: "2026-10-14",
      startsOn: "2026-10-16",
      loggedWorkouts: 0,
      keepsCurrentPlan: true,
      requiresReplacementApproval: true,
    };
    render(<ResetPreviewDetails preview={preview} />);

    const starts = screen.getByTestId("reset-starts");
    expect(starts.textContent).toBe(`Starts ${dayDate("2026-10-16", 0)}`);
    expect(starts.textContent).not.toContain("2026-");
  });

  it("names the session the replacement should open with", () => {
    const preview: ResetPreview = {
      ...base,
      kind: "reset",
      currentStartsOn: "2026-10-01",
      currentEndsOn: "2026-10-14",
      startsOn: "2026-10-16",
      startWith: "Legs",
      loggedWorkouts: 0,
      keepsCurrentPlan: true,
      requiresReplacementApproval: true,
    };
    render(<ResetPreviewDetails preview={preview} />);

    const starts = screen.getByTestId("reset-starts");
    expect(starts.textContent).toBe(`Starts ${dayDate("2026-10-16", 0)} with Legs`);
    expect(starts.textContent).toMatch(/^Starts \w{3}, \w{3} 16 with Legs$/);
  });

  it.each([
    [
      1,
      "Your 1 logged workout stays in history; your current plan won't get a review.",
    ],
    [
      3,
      "Your 3 logged workouts stay in history; your current plan won't get a review.",
    ],
  ])(
    "states what archiving a trained plan costs, from the server's count (%i)",
    (loggedWorkouts, line) => {
      const preview: ResetPreview = {
        ...base,
        kind: "reset",
        currentStartsOn: "2026-10-01",
        currentEndsOn: "2026-10-14",
        startsOn: "2026-10-16",
        loggedWorkouts,
        keepsCurrentPlan: true,
        requiresReplacementApproval: true,
      };
      render(<ResetPreviewDetails preview={preview} />);

      expect(screen.getByTestId("reset-consequence").textContent).toBe(line);
    },
  );

  it("says what the lifter asked the replacement for, as plain text", () => {
    const preview: ResetPreview = {
      ...base,
      kind: "reset",
      currentStartsOn: "2026-10-01",
      currentEndsOn: "2026-10-14",
      startsOn: base.today,
      loggedWorkouts: 0,
      keepsCurrentPlan: true,
      requiresReplacementApproval: true,
    };
    render(<ResetPreviewDetails preview={preview} wish="start with <b>Pull</b>" />);

    const line = screen.getByTestId("reset-asked-for");
    expect(line.textContent).toBe("Asked for: start with <b>Pull</b>");
    expect(line.querySelector("b")).toBeNull();
  });
});

describe("ExtendPreviewDetails", () => {
  const extend = (overrides: Partial<ExtendPreview> = {}): ExtendPreview => ({
    ...base,
    kind: "extend",
    weeks: 1,
    currentEndsOn: "2026-10-18",
    endsOn: "2026-10-25",
    dayCount: 18,
    days: [
      { dayOffset: 11, date: "2026-10-19", name: "Pull", isRest: false },
      { dayOffset: 12, date: "2026-10-20", name: null, isRest: true },
      { dayOffset: 13, date: "2026-10-21", name: "Legs", isRest: false },
    ],
    ...overrides,
  });

  it("counts every day it adds and lists the workouts by weekday and date", () => {
    render(<ExtendPreviewDetails preview={extend()} testId="days" />);

    expect(screen.getByTestId("extend-adds").textContent).toBe("Adds 3 days:");
    const days = screen.getByTestId("days").textContent ?? "";
    expect(days).toContain(`Pull: ${dayDate("2026-10-19", 0)}`);
    expect(days).toContain(`Legs: ${dayDate("2026-10-21", 0)}`);
    expect(days).not.toContain("2026-");
  });

  it("says when the plan then ends in the same words as every other date", () => {
    render(<ExtendPreviewDetails preview={extend()} />);

    expect(screen.getByTestId("extend-ends").textContent).toBe(
      `The plan then ends ${dayDate("2026-10-25", 0)}.`,
    );
  });

  it("reads a single day in the singular, and a week of rest without a list", () => {
    const { unmount } = render(
      <ExtendPreviewDetails
        preview={extend({
          days: [{ dayOffset: 11, date: "2026-10-19", name: "Pull", isRest: false }],
        })}
      />,
    );
    expect(screen.getByTestId("extend-adds").textContent).toBe("Adds 1 day:");
    unmount();

    render(
      <ExtendPreviewDetails
        preview={extend({
          days: [{ dayOffset: 11, date: "2026-10-19", name: null, isRest: true }],
        })}
        testId="days"
      />,
    );
    expect(screen.getByTestId("extend-adds").textContent).toBe("Adds 1 day.");
    expect(screen.getByTestId("days").children).toHaveLength(0);
  });

  it("names tomorrow in words when an added day falls on it", () => {
    render(
      <ExtendPreviewDetails
        preview={extend({
          days: [{ dayOffset: 11, date: "2026-10-15", name: "Pull", isRest: false }],
        })}
        testId="days"
      />,
    );

    expect(screen.getByTestId("days").textContent).toContain("Pull: tomorrow");
  });
});

describe("RewritePreviewDetails", () => {
  const rewrite = (overrides: Partial<RewritePreview> = {}): RewritePreview => ({
    ...base,
    kind: "rewrite",
    dates: [
      { dayOffset: 6, date: TODAY, name: "Pull", isRest: false },
      { dayOffset: 7, date: "2026-10-15", name: "Legs", isRest: false },
    ],
    includesToday: true,
    budgetMinutes: 60,
    ...overrides,
  });

  it("says which session the new days start with", () => {
    render(<RewritePreviewDetails preview={rewrite({ startWith: "Pull" })} />);

    expect(screen.getByTestId("rewrite-starts-with").textContent).toBe(
      "Starts with Pull",
    );
  });

  it("shows the name as plain text", () => {
    render(<RewritePreviewDetails preview={rewrite({ startWith: "<b>Pull</b>" })} />);

    const line = screen.getByTestId("rewrite-starts-with");
    expect(line.textContent).toBe("Starts with <b>Pull</b>");
    expect(line.querySelector("b")).toBeNull();
  });

  it("says nothing about a starting session when none was asked for", () => {
    render(<RewritePreviewDetails preview={rewrite()} />);

    expect(screen.queryByTestId("rewrite-starts-with")).toBeNull();
  });
});

describe("StartWithUnmetNote", () => {
  it("says which session could not open the plan and which one does", () => {
    render(<StartWithUnmetNote unmet={{ requested: "Legs", actual: "Push" }} />);

    expect(screen.getByTestId("start-with-unmet").textContent).toBe(
      "Couldn't start with Legs; this plan starts with Push.",
    );
  });

  it("names the days it is about when told the subject", () => {
    render(
      <StartWithUnmetNote
        unmet={{ requested: "Legs", actual: "Push" }}
        subject="the new days start"
      />,
    );

    expect(screen.getByTestId("start-with-unmet").textContent).toBe(
      "Couldn't start with Legs; the new days start with Push.",
    );
  });

  it("says only what could not be done when no day trains", () => {
    render(<StartWithUnmetNote unmet={{ requested: "Legs", actual: null }} />);

    expect(screen.getByTestId("start-with-unmet").textContent).toBe(
      "Couldn't start with Legs.",
    );
  });

  it("shows both names as plain text", () => {
    render(
      <StartWithUnmetNote
        unmet={{ requested: "<i>Legs</i>", actual: "<b>Push</b>" }}
      />,
    );

    const note = screen.getByTestId("start-with-unmet");
    expect(note.textContent).toContain("<i>Legs</i>");
    expect(note.querySelector("b, i")).toBeNull();
  });
});
