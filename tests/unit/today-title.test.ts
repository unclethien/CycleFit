import { describe, expect, it } from "vitest";

import { newOperationId } from "@/lib/offline/uuid";
import { todayTitleFor, upcomingTitle } from "@/lib/today/title";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";
import type { TodayCard } from "@/lib/workouts/today-card";

/**
 * Today's title is the day's workout: what the lifter came to do, ahead of the
 * greeting. One pure rule so every card state is asserted without a screen.
 */

type Plan = NonNullable<WorkoutSnapshotPayload["todayPlan"]>;

function plan(overrides: Partial<Plan> = {}): Plan {
  return {
    cycleId: newOperationId(),
    cycleStartsOn: "2026-08-24",
    progress: { sessionsDone: 0, streakWeeks: 0 },
    date: "2026-08-29",
    dayOffset: 5,
    workoutDayId: newOperationId(),
    name: "Push",
    isRest: false,
    estimatedMinutes: 55,
    notes: null,
    groups: [],
    plannedExercises: [],
    ...overrides,
  };
}

const completion = {
  sessionId: newOperationId(),
  endedAt: "2026-08-29T18:00:00Z",
  queued: false,
};

function title(card: TodayCard): string {
  return todayTitleFor({ card, session: null });
}

describe("Today's title", () => {
  it("names the workout on a day to start", () => {
    expect(title({ kind: "start", plan: plan() })).toBe("Push");
  });

  it("falls back to plain words when the day has no name", () => {
    expect(title({ kind: "start", plan: plan({ name: null }) })).toBe(
      "Today’s workout",
    );
  });

  it("says rest day on a rest day, with or without a catch-up offer", () => {
    expect(title({ kind: "rest", plan: plan({ isRest: true }) })).toBe("Rest day");
    expect(
      title({
        kind: "catch-up",
        plan: plan({ isRest: true }),
        missed: [{ date: "2026-08-28", name: "Pull" }],
      }),
    ).toBe("Rest day");
  });

  it("names today's own workout under a catch-up offer, not the missed one", () => {
    expect(
      title({
        kind: "catch-up",
        plan: plan(),
        missed: [{ date: "2026-08-28", name: "Pull" }],
      }),
    ).toBe("Push");
  });

  it("keeps naming the workout once it is done", () => {
    expect(title({ kind: "done", plan: plan(), completion })).toBe("Push");
    expect(title({ kind: "moved-done", plan: plan() })).toBe("Push");
  });

  it("names a stale plan's workout only when it can still be started", () => {
    expect(
      title({
        kind: "stale-day",
        plan: plan(),
        planDate: "2026-08-28",
        startable: true,
      }),
    ).toBe("Push");
    expect(
      title({
        kind: "stale-day",
        plan: plan({ isRest: true }),
        planDate: "2026-08-28",
        startable: false,
      }),
    ).toBe("Today");
  });

  it("uses the existing wording before the plan starts and when there is no plan", () => {
    const upcoming: TodayCard = {
      kind: "upcoming",
      startsOn: "2026-09-07",
      followsEarlier: false,
    };
    expect(title(upcoming)).toBe(upcomingTitle(upcoming));
    expect(title(upcoming)).toMatch(/^Your first cycle starts /);
    expect(
      title({ kind: "upcoming", startsOn: "2026-09-07", followsEarlier: true }),
    ).toMatch(/^Your new plan starts /);
    expect(title({ kind: "none" })).toBe("Nothing planned today");
  });

  it("says Today for states that are not a day's workout", () => {
    expect(title({ kind: "ended-cycle", endsOn: "2026-08-20" })).toBe("Today");
    expect(
      title({
        kind: "draft",
        draft: {
          id: newOperationId(),
          goal: null,
          startsOn: "2026-09-07",
          endsOn: "2026-09-20",
          dayCount: 14,
        },
      }),
    ).toBe("Today");
  });

  it("names the workout under way ahead of whatever the plan says", () => {
    expect(
      todayTitleFor({
        card: { kind: "rest", plan: plan() },
        session: { name: "Legs", forgotten: false },
      }),
    ).toBe("Legs");
    expect(
      todayTitleFor({
        card: { kind: "none" },
        session: { name: null, forgotten: false },
      }),
    ).toBe("Workout in progress");
  });

  it("calls an unnamed workout left open overnight unfinished, as its card does", () => {
    expect(
      todayTitleFor({
        card: { kind: "none" },
        session: { name: null, forgotten: true },
      }),
    ).toBe("Unfinished workout");
    // A named one keeps its name; the card under it says the rest.
    expect(
      todayTitleFor({
        card: { kind: "none" },
        session: { name: "Legs", forgotten: true },
      }),
    ).toBe("Legs");
  });

  it("never leaves the title blank for a name that is only spaces", () => {
    expect(title({ kind: "start", plan: plan({ name: "  " }) })).toBe(
      "Today’s workout",
    );
    expect(title({ kind: "moved-done", plan: plan({ name: "" }) })).toBe(
      "Today’s workout",
    );
    expect(
      todayTitleFor({
        card: { kind: "none" },
        session: { name: " ", forgotten: false },
      }),
    ).toBe("Workout in progress");
    expect(title({ kind: "start", plan: plan({ name: "  Push " }) })).toBe("Push");
  });
});
