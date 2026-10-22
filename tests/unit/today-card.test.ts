import { describe, expect, it } from "vitest";

import { newOperationId } from "@/lib/offline/uuid";
import type { TodayCompletion } from "@/lib/workouts/active-session";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";
import {
  offersFreestyle,
  todayCardFor,
  type TodayCard,
} from "@/lib/workouts/today-card";

/**
 * What Today's workout box shows when no session is open.
 *
 * One pure function decides it, so the states that only occur around midnight
 * (a plan cut for yesterday, a day finished while the phone was offline) are
 * asserted here without a clock or a screen.
 */

const ZONE = "America/Chicago";
/** 13:00 Chicago on the 29th. */
const NOW = new Date("2026-08-29T18:00:00Z");

type Plan = NonNullable<WorkoutSnapshotPayload["todayPlan"]>;

function plan(overrides: Partial<Plan> = {}): Plan {
  return {
    cycleId: newOperationId(),
    cycleStartsOn: "2026-08-24",
    progress: { sessionsDone: 0, streakWeeks: 0 },
    date: "2026-08-29",
    dayOffset: 5,
    workoutDayId: newOperationId(),
    name: "Lower A",
    isRest: false,
    estimatedMinutes: 55,
    notes: null,
    groups: [],
    plannedExercises: [],
    ...overrides,
  };
}

function snapshot(
  todayPlan: Plan | null,
  preferences: Partial<WorkoutSnapshotPayload["preferences"]> = {},
): WorkoutSnapshotPayload {
  return {
    activeSession: null,
    todayPlan,
    exerciseNames: [],
    preferences: {
      unitSystem: "imperial",
      effortScale: "rir",
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
      timezone: ZONE,
      ...preferences,
    },
  };
}

const COMPLETION: TodayCompletion = {
  sessionId: newOperationId(),
  endedAt: "2026-08-29T16:00:00.000Z",
  queued: false,
};

describe("with no plan for today", () => {
  it("is none without a snapshot or anything to point at", () => {
    expect(todayCardFor({ snapshot: null, completion: null, now: NOW })).toEqual({
      kind: "none",
    });
    expect(
      todayCardFor({ snapshot: snapshot(null), completion: null, now: NOW }),
    ).toEqual({
      kind: "none",
    });
  });

  it("is upcoming while a cycle waits for its first day", () => {
    const card = todayCardFor({
      snapshot: snapshot(null, {
        upcomingCycleStartsOn: "2026-09-01",
        upcomingCycleHasEarlierPlan: true,
      }),
      completion: null,
      now: NOW,
    });

    expect(card).toEqual({
      kind: "upcoming",
      startsOn: "2026-09-01",
      followsEarlier: true,
    });
  });

  it("says the cycle ended, from the snapshot alone, so it reads the same offline", () => {
    const card = todayCardFor({
      snapshot: snapshot(null, { endedCycleEndsOn: "2026-08-23" }),
      completion: null,
      now: NOW,
    });

    expect(card).toEqual({ kind: "ended-cycle", endsOn: "2026-08-23" });
  });

  it("is a draft when the only plan was built and never started", () => {
    const draft = {
      id: newOperationId(),
      startsOn: "2026-09-01",
      endsOn: "2026-09-14",
      goal: "Build strength",
      dayCount: 14,
    };

    expect(
      todayCardFor({
        snapshot: snapshot(null, { draftCycle: draft }),
        completion: null,
        now: NOW,
      }),
    ).toEqual({ kind: "draft", draft });
  });

  it("reads a copy cached before drafts were carried as nothing planned", () => {
    expect(
      todayCardFor({
        snapshot: snapshot(null, { draftCycle: undefined }),
        completion: null,
        now: NOW,
      }),
    ).toEqual({ kind: "none" });
  });

  it("prefers a waiting or finished cycle over a draft", () => {
    const draftCycle = {
      id: newOperationId(),
      startsOn: "2026-09-01",
      endsOn: "2026-09-14",
      goal: null,
      dayCount: 14,
    };

    expect(
      todayCardFor({
        snapshot: snapshot(null, { upcomingCycleStartsOn: "2026-09-01", draftCycle }),
        completion: null,
        now: NOW,
      }).kind,
    ).toBe("upcoming");
    expect(
      todayCardFor({
        snapshot: snapshot(null, { endedCycleEndsOn: "2026-08-23", draftCycle }),
        completion: null,
        now: NOW,
      }).kind,
    ).toBe("ended-cycle");
  });

  it("prefers a cycle that is coming over one that ended", () => {
    const card = todayCardFor({
      snapshot: snapshot(null, {
        upcomingCycleStartsOn: "2026-09-01",
        endedCycleEndsOn: "2026-08-23",
      }),
      completion: null,
      now: NOW,
    });

    expect(card.kind).toBe("upcoming");
  });
});

describe("with a plan for today", () => {
  it("offers to start a workout day", () => {
    const today = plan();
    expect(
      todayCardFor({ snapshot: snapshot(today), completion: null, now: NOW }),
    ).toEqual({
      kind: "start",
      plan: today,
    });
  });

  it("shows a rest day as rest", () => {
    const today = plan({ isRest: true });
    expect(
      todayCardFor({ snapshot: snapshot(today), completion: null, now: NOW }).kind,
    ).toBe("rest");
  });

  it("shows the day done once there is a finish for it", () => {
    const today = plan();
    expect(
      todayCardFor({ snapshot: snapshot(today), completion: COMPLETION, now: NOW }),
    ).toEqual({ kind: "done", plan: today, completion: COMPLETION });
  });

  it("keeps showing the day done after a plan edit that came after the finish", () => {
    // The edit bumped the revision, but the day is still on today's date, so the
    // server names no moved workout and the finish is simply today's.
    const today = plan({
      planRevision: 4,
      completedToday: { sessionId: COMPLETION.sessionId, endedAt: COMPLETION.endedAt },
    });
    expect(
      todayCardFor({ snapshot: snapshot(today), completion: COMPLETION, now: NOW }),
    ).toEqual({ kind: "done", plan: today, completion: COMPLETION });
  });

  it("shows a day finished on a plan that has since moved as moved-done", () => {
    const today = plan({ completedSessionId: newOperationId() });
    expect(
      todayCardFor({ snapshot: snapshot(today), completion: COMPLETION, now: NOW })
        .kind,
    ).toBe("moved-done");
  });
});

describe("with a plan cut for another day", () => {
  const yesterdays = (overrides: Partial<Plan> = {}) =>
    plan({ date: "2026-08-28", ...overrides });

  it("says the plan is stale and still startable when it was a workout to do", () => {
    const today = yesterdays();
    expect(
      todayCardFor({ snapshot: snapshot(today), completion: null, now: NOW }),
    ).toEqual({
      kind: "stale-day",
      plan: today,
      planDate: "2026-08-28",
      startable: true,
    });
  });

  it("is stale ahead of done or rest: a finish for yesterday is no claim about today", () => {
    expect(
      todayCardFor({
        snapshot: snapshot(yesterdays()),
        completion: COMPLETION,
        now: NOW,
      }),
    ).toMatchObject({ kind: "stale-day", startable: false });
    expect(
      todayCardFor({
        snapshot: snapshot(yesterdays({ isRest: true })),
        completion: null,
        now: NOW,
      }),
    ).toMatchObject({ kind: "stale-day", startable: false });
  });

  it("judges by the profile's midnight, not the phone's", () => {
    // 04:00 UTC on the 29th is still the 28th in Chicago: the plan is current.
    const earlier = new Date("2026-08-29T04:00:00Z");
    expect(
      todayCardFor({ snapshot: snapshot(yesterdays()), completion: null, now: earlier })
        .kind,
    ).toBe("start");
  });

  it("cannot tell without a zone, so it trusts the plan", () => {
    expect(
      todayCardFor({
        snapshot: snapshot(yesterdays(), { timezone: undefined }),
        completion: null,
        now: NOW,
      }).kind,
    ).toBe("start");
  });
});

describe("a skipped workout on offer", () => {
  const OFFER = { missed: [{ date: "2026-08-28", name: "Upper" }] };
  const offered = (overrides: Partial<Plan> = {}) =>
    plan({ planRevision: 2, catchUp: OFFER, ...overrides });

  it("takes the place of start and of rest, carrying today's own day", () => {
    expect(
      todayCardFor({ snapshot: snapshot(offered()), completion: null, now: NOW }),
    ).toMatchObject({ kind: "catch-up", missed: OFFER.missed });
    expect(
      todayCardFor({
        snapshot: snapshot(offered({ isRest: true })),
        completion: null,
        now: NOW,
      }),
    ).toMatchObject({ kind: "catch-up", plan: { isRest: true } });
  });

  it("still loses to a day done before a plan edit, so a finish today blocks it", () => {
    expect(
      todayCardFor({
        snapshot: snapshot(
          offered({
            planRevision: 5,
            completedToday: {
              sessionId: COMPLETION.sessionId,
              endedAt: COMPLETION.endedAt,
            },
          }),
        ),
        completion: COMPLETION,
        now: NOW,
      }).kind,
    ).toBe("done");
  });

  it("loses to a day already done, a moved day and a plan for another date", () => {
    expect(
      todayCardFor({ snapshot: snapshot(offered()), completion: COMPLETION, now: NOW })
        .kind,
    ).toBe("done");
    expect(
      todayCardFor({
        snapshot: snapshot(offered({ completedSessionId: newOperationId() })),
        completion: null,
        now: NOW,
      }).kind,
    ).toBe("moved-done");
    expect(
      todayCardFor({
        snapshot: snapshot(offered({ date: "2026-08-28" })),
        completion: null,
        now: NOW,
      }).kind,
    ).toBe("stale-day");
  });

  it("is not offered when the server sent none, or a copy that predates it", () => {
    expect(
      todayCardFor({
        snapshot: snapshot(plan({ planRevision: 2, catchUp: null })),
        completion: null,
        now: NOW,
      }).kind,
    ).toBe("start");
    expect(
      todayCardFor({
        snapshot: snapshot(plan({ planRevision: 2 })),
        completion: null,
        now: NOW,
      }).kind,
    ).toBe("start");
  });

  it("is not offered for a plan that never said which revision it is", () => {
    expect(
      todayCardFor({
        snapshot: snapshot(plan({ catchUp: OFFER })),
        completion: null,
        now: NOW,
      }).kind,
    ).toBe("start");
  });
});

describe("offersFreestyle", () => {
  const lift = {
    id: newOperationId(),
    exerciseId: newOperationId(),
  } as unknown as Plan["plannedExercises"][number];
  const withWork = plan({ plannedExercises: [lift] });
  const empty = plan({ plannedExercises: [] });
  const rest = plan({ isRest: true });
  const missed = [{ date: "2026-08-27", name: "Upper A" }];
  const draft = {
    id: newOperationId(),
    startsOn: "2026-09-01",
    endsOn: "2026-09-14",
    goal: null,
    dayCount: 14,
  };

  const cases: [string, TodayCard, boolean][] = [
    ["a rest day", { kind: "rest", plan: rest }, true],
    [
      "a cycle that has not begun",
      { kind: "upcoming", startsOn: "2026-09-01", followsEarlier: false },
      true,
    ],
    ["a finished cycle", { kind: "ended-cycle", endsOn: "2026-08-23" }, true],
    ["an unstarted draft", { kind: "draft", draft }, true],
    ["nothing planned", { kind: "none" }, true],
    ["a moved workout already done", { kind: "moved-done", plan: withWork }, true],
    [
      "a day already done",
      { kind: "done", plan: withWork, completion: COMPLETION },
      false,
    ],
    ["a workout to start", { kind: "start", plan: withWork }, false],
    ["a day to start with no exercises", { kind: "start", plan: empty }, true],
    ["a catch-up on a rest day", { kind: "catch-up", plan: rest, missed }, true],
    ["a catch-up with a workout", { kind: "catch-up", plan: withWork, missed }, false],
    [
      "a catch-up on an empty workout day",
      { kind: "catch-up", plan: empty, missed },
      true,
    ],
    [
      "an old plan that is no workout",
      { kind: "stale-day", plan: rest, planDate: "2026-08-28", startable: false },
      true,
    ],
    [
      "an old plan that is still a workout",
      { kind: "stale-day", plan: withWork, planDate: "2026-08-28", startable: true },
      false,
    ],
    [
      "an old plan that is a workout with no exercises",
      { kind: "stale-day", plan: empty, planDate: "2026-08-28", startable: true },
      true,
    ],
  ];

  it.each(cases)("%s", (_name, card, offered) => {
    expect(offersFreestyle(card)).toBe(offered);
  });
});
