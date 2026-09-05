import { describe, expect, it } from "vitest";

import { projectPendingOps } from "@/lib/workouts/active-session";
import { newOperationId } from "@/lib/offline/uuid";
import {
  formatRest,
  restAnchorFor,
  restStateAt,
  type RestAnchor,
} from "@/lib/workouts/rest-timer";
import type { PendingOp } from "@/lib/offline/db";
import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";

/**
 * The rest timer's arithmetic (phase 3 step 6; PWA.md §3).
 *
 * The accuracy requirement — within two seconds across a three-minute screen
 * lock — is a property of this module rather than of the component that draws
 * it, which is the reason the arithmetic lives on its own. Moving the clock
 * without delivering a single tick is exactly what an iOS screen lock does to a
 * backgrounded page, and it is testable here in milliseconds.
 */

const LOG_ID = "018f9c3a-0000-7000-8000-0000000000a1";
const OTHER_LOG_ID = "018f9c3a-0000-7000-8000-0000000000a2";
const PLANNED_ID = "018f9c3a-0000-7000-8000-0000000000a3";
const OTHER_PLANNED_ID = "018f9c3a-0000-7000-8000-0000000000a4";
const EXERCISE_ID = "018f9c3a-0000-7000-8000-0000000000a5";
const OTHER_EXERCISE_ID = "018f9c3a-0000-7000-8000-0000000000a6";

type SetLog = SnapshotActiveSessionPayload["exerciseLogs"][number]["setLogs"][number];

function setLog(
  id: string,
  exerciseLogId: string,
  overrides: Partial<SetLog> = {},
): SetLog {
  return {
    id,
    exerciseLogId,
    setNumber: 1,
    isWarmup: false,
    completed: false,
    side: "both",
    loadKg: null,
    addedLoadKg: null,
    assistedLoadKg: null,
    bodyweightKg: null,
    reps: null,
    durationSeconds: null,
    distanceM: null,
    speedKmh: null,
    inclinePct: null,
    rir: null,
    rpe: null,
    effortScale: null,
    entryUnit: null,
    completedAt: null,
    ...overrides,
  };
}

function session(setLogs: SetLog[], otherLogSets: SetLog[] = []) {
  const logs = [
    {
      id: LOG_ID,
      plannedExerciseId: PLANNED_ID,
      exerciseId: EXERCISE_ID,
      position: 0,
      substituted: false,
      substitutionReason: null,
      painFlag: false,
      notes: null,
      setLogs,
    },
    {
      id: OTHER_LOG_ID,
      plannedExerciseId: OTHER_PLANNED_ID,
      exerciseId: OTHER_EXERCISE_ID,
      position: 1,
      substituted: false,
      substitutionReason: null,
      painFlag: false,
      notes: null,
      setLogs: otherLogSets,
    },
  ];

  return {
    id: "018f9c3a-0000-7000-8000-0000000000a7",
    cycleId: null,
    workoutDayId: null,
    startedAt: "2026-08-29T15:00:00.000Z",
    timezone: "America/Chicago",
    energy: null,
    soreness: null,
    notes: null,
    exerciseLogs: logs,
  } satisfies SnapshotActiveSessionPayload;
}

const GROUP_ID = "018f9c3a-0000-7000-8000-0000000000b1";

/** Two planned exercises: one with its own rest, one without. */
function plan(
  restSeconds: number | null,
  group?: {
    kind: "superset" | "circuit" | "normal";
    restSecondsAfter: number | null;
    /** Where the FIRST planned exercise sits in the group. */
    firstPosition: number;
  },
): SnapshotTodayPlanPayload {
  const planned = (
    id: string,
    exerciseId: string,
    rest: number | null,
    groupPosition: number | null = null,
  ) => ({
    id,
    exerciseId,
    position: 0,
    groupId: group === undefined ? null : GROUP_ID,
    groupPosition,
    sets: 3,
    repMin: 5,
    repMax: 8,
    targetLoadKg: null,
    targetRir: null,
    targetRpe: null,
    targetDurationSeconds: null,
    targetDistanceM: null,
    targetAssistedLoadKg: null,
    restSeconds: rest,
    progressionStrategy: "linear",
    note: null,
    previousPerformance: null,
    prescription: null,
  });

  return {
    cycleId: "018f9c3a-0000-7000-8000-0000000000a8",
    cycleStartsOn: "2026-08-24",
    progress: { sessionsDone: 0, streakWeeks: 0 },
    date: "2026-08-29",
    dayOffset: 5,
    workoutDayId: "018f9c3a-0000-7000-8000-0000000000a9",
    name: "Lower A",
    isRest: false,
    estimatedMinutes: 55,
    notes: null,
    groups:
      group === undefined
        ? []
        : [
            {
              id: GROUP_ID,
              kind: group.kind,
              label: "A",
              rounds: 3,
              restSecondsAfter: group.restSecondsAfter,
              position: 0,
            },
          ],
    plannedExercises: [
      planned(
        PLANNED_ID,
        EXERCISE_ID,
        restSeconds,
        group === undefined ? null : group.firstPosition,
      ),
      planned(OTHER_PLANNED_ID, OTHER_EXERCISE_ID, 45, group === undefined ? null : 1),
    ],
  };
}

const AT = (iso: string) => Date.parse(iso);

function op(
  seq: number,
  kind: PendingOp["kind"],
  entityId: string,
  payload: unknown = {},
): PendingOp {
  return {
    seq,
    opId: newOperationId(),
    kind,
    queueGroup: `session:${entityId}`,
    entityId,
    payload,
    createdAt: seq,
    status: "pending",
    attempts: 0,
    lastAttemptAt: null,
    lastError: null,
  };
}

describe("choosing what the rest is measured from", () => {
  it("is nothing at all until a set has been completed", () => {
    const anchor = restAnchorFor({
      session: session([setLog("s1", LOG_ID)]),
      plan: plan(150),
      defaultRestSeconds: 120,
    });

    expect(anchor).toBeNull();
  });

  it("takes the most recently completed set, wherever it is in the workout", () => {
    const anchor = restAnchorFor({
      session: session(
        [
          setLog("s1", LOG_ID, {
            completed: true,
            completedAt: "2026-08-29T15:10:00.000Z",
          }),
        ],
        [
          setLog("s2", OTHER_LOG_ID, {
            completed: true,
            completedAt: "2026-08-29T15:12:00.000Z",
          }),
        ],
      ),
      plan: plan(150),
      defaultRestSeconds: 120,
    });

    // The second exercise's set is newer, so its rest is the one being served —
    // a person rests from the set they just did, not from the card they happen
    // to be looking at.
    expect(anchor?.setId).toBe("s2");
    expect(anchor?.restSeconds).toBe(45);
  });

  it("takes the rest from the exercise the set belongs to", () => {
    const anchor = restAnchorFor({
      session: session([
        setLog("s1", LOG_ID, {
          completed: true,
          completedAt: "2026-08-29T15:10:00.000Z",
        }),
      ]),
      plan: plan(150),
      defaultRestSeconds: 120,
    });

    expect(anchor?.restSeconds).toBe(150);
  });

  it("falls back to the profile's default when the plan names no rest", () => {
    const anchor = restAnchorFor({
      session: session([
        setLog("s1", LOG_ID, {
          completed: true,
          completedAt: "2026-08-29T15:10:00.000Z",
        }),
      ]),
      plan: plan(null),
      defaultRestSeconds: 90,
    });

    expect(anchor?.restSeconds).toBe(90);
  });

  it("falls back to the profile's default with no cached plan at all", () => {
    // The cold start a queued `start_session` produces on a device whose plan
    // cache was cleared: there is a workout, and nothing to look a rest up in.
    const anchor = restAnchorFor({
      session: session([
        setLog("s1", LOG_ID, {
          completed: true,
          completedAt: "2026-08-29T15:10:00.000Z",
        }),
      ]),
      plan: null,
      defaultRestSeconds: 90,
    });

    expect(anchor?.restSeconds).toBe(90);
  });

  it("ignores a set marked complete that carries no instant to measure from", () => {
    // Not a state the appliers can produce, but resting from an unparseable
    // date would render a timer that never moves.
    const anchor = restAnchorFor({
      session: session([
        setLog("s1", LOG_ID, { completed: true, completedAt: null }),
        setLog("s2", LOG_ID, { completed: true, completedAt: "not a date" }),
      ]),
      plan: plan(150),
      defaultRestSeconds: 120,
    });

    expect(anchor).toBeNull();
  });
});

/**
 * §13 asks for rest AFTER THE LAST exercise of a group, and the manual cycle
 * builder can already save a superset day — so these are not a rehearsal for
 * D4's superset UI, they cover workouts a user can build today.
 */
describe("a set inside a superset", () => {
  const completed = [
    setLog("s1", LOG_ID, { completed: true, completedAt: "2026-08-29T15:10:00.000Z" }),
  ];

  it("is owed no rest while its partner is still to come", () => {
    const anchor = restAnchorFor({
      session: session(completed),
      // Position 0 of a two-exercise group: A2 has not been performed yet.
      plan: plan(150, { kind: "superset", restSecondsAfter: 90, firstPosition: 0 }),
      defaultRestSeconds: 120,
    });

    expect(anchor?.restSeconds).toBe(0);
  });

  it("rests the group's own length once the group is finished", () => {
    const anchor = restAnchorFor({
      session: session(completed),
      // Position 1 is the last in the group, so the rest is owed here.
      plan: plan(150, { kind: "superset", restSecondsAfter: 90, firstPosition: 1 }),
      defaultRestSeconds: 120,
    });

    expect(anchor?.restSeconds).toBe(90);
  });

  it("falls back to the exercise's own rest when the group names none", () => {
    const anchor = restAnchorFor({
      session: session(completed),
      plan: plan(150, { kind: "superset", restSecondsAfter: null, firstPosition: 1 }),
      defaultRestSeconds: 120,
    });

    expect(anchor?.restSeconds).toBe(150);
  });

  it("treats a circuit the same way", () => {
    const anchor = restAnchorFor({
      session: session(completed),
      plan: plan(150, { kind: "circuit", restSecondsAfter: 30, firstPosition: 0 }),
      defaultRestSeconds: 120,
    });

    expect(anchor?.restSeconds).toBe(0);
  });

  it("leaves an ordinary group resting normally", () => {
    // `normal` is a grouping for display, not a superset: rest is per exercise.
    const anchor = restAnchorFor({
      session: session(completed),
      plan: plan(150, { kind: "normal", restSecondsAfter: 30, firstPosition: 0 }),
      defaultRestSeconds: 120,
    });

    expect(anchor?.restSeconds).toBe(150);
  });
});

describe("what the rest reads at a given instant", () => {
  const anchor: RestAnchor = {
    setId: "s1",
    exerciseLogId: LOG_ID,
    completedAtMs: AT("2026-08-29T15:10:00.000Z"),
    restSeconds: 180,
  };

  it("reads its full length the moment the set is completed", () => {
    const state = restStateAt({ anchor, now: anchor.completedAtMs });

    expect(state.remainingSeconds).toBe(180);
    expect(state.isOver).toBe(false);
  });

  /**
   * The phase's accuracy criterion, as arithmetic.
   *
   * Three minutes pass with no tick delivered at all, which is what iOS does to
   * a backgrounded page. A counter would come back reading 3:00; this comes
   * back reading the truth.
   */
  it("is exact after three minutes in which no tick was delivered", () => {
    const anchor240: RestAnchor = { ...anchor, restSeconds: 240 };
    const state = restStateAt({
      anchor: anchor240,
      now: anchor.completedAtMs + 180_000,
    });

    expect(state.remainingSeconds).toBe(60);
    expect(Math.abs(state.remainingSeconds - 60)).toBeLessThanOrEqual(2);
  });

  it("reads its full length when asked with a clock older than the set", () => {
    // Redraws stop when a rest ends, so the reading a component is holding can
    // predate the set that starts the next one.
    const state = restStateAt({ anchor, now: anchor.completedAtMs - 90_000 });

    expect(state.remainingSeconds).toBe(180);
    expect(state.isStale).toBe(false);
  });

  it("does not go negative once the rest is spent", () => {
    const state = restStateAt({ anchor, now: anchor.completedAtMs + 200_000 });

    expect(state.remainingSeconds).toBe(0);
    expect(state.isOver).toBe(true);
    expect(state.overrunSeconds).toBe(20);
  });

  it("goes stale once it is more overdue than it was long", () => {
    const fresh = restStateAt({ anchor, now: anchor.completedAtMs + 359_000 });
    const stale = restStateAt({ anchor, now: anchor.completedAtMs + 360_000 });

    expect(fresh.isStale).toBe(false);
    expect(stale.isStale).toBe(true);
  });

  it("lengthens and shortens without becoming a countdown", () => {
    const longer = restStateAt({
      anchor,
      now: anchor.completedAtMs + 60_000,
      addedSeconds: 30,
    });

    expect(longer.totalSeconds).toBe(210);
    expect(longer.remainingSeconds).toBe(150);

    const shorter = restStateAt({
      anchor,
      now: anchor.completedAtMs + 60_000,
      addedSeconds: -30,
    });

    expect(shorter.remainingSeconds).toBe(90);
  });

  it("floors a rest trimmed past zero rather than owing the user time", () => {
    const state = restStateAt({
      anchor,
      now: anchor.completedAtMs,
      addedSeconds: -600,
    });

    expect(state.totalSeconds).toBe(0);
    expect(state.remainingSeconds).toBe(0);
  });

  it("does not retire itself because the user shortened it", () => {
    /**
     * Trimming twelve times over is an adjustment, not a dismissal. Measured
     * against the trimmed total alone this rest would go stale on the tap that
     * made it — and the button that would undo it disappears with the bar.
     */
    const state = restStateAt({
      anchor,
      now: anchor.completedAtMs + 120_000,
      addedSeconds: -150,
    });

    expect(state.totalSeconds).toBe(30);
    expect(state.isOver).toBe(true);
    expect(state.isStale).toBe(false);
  });

  it("restarts from an instant rather than from a reset counter", () => {
    const restartedAt = anchor.completedAtMs + 100_000;
    const state = restStateAt({
      anchor,
      now: restartedAt + 20_000,
      startedAtMs: restartedAt,
    });

    expect(state.remainingSeconds).toBe(160);
  });
});

/**
 * The timer against the queue it reads from.
 *
 * The anchor is projected, so operations move it — and two of them must NOT.
 * These are pins rather than demonstrations: an edit payload that started
 * carrying `completedAt` would silently restart every rest in the app, and
 * nothing else in the suite would notice.
 */
describe("what the queue does to the rest", () => {
  const COMPLETED_AT = "2026-08-29T15:10:00.000Z";

  function projected(ops: PendingOp[]) {
    return projectPendingOps(
      session([
        setLog("s1", LOG_ID, { completed: true, completedAt: COMPLETED_AT }),
        setLog("s2", LOG_ID, { setNumber: 2 }),
      ]),
      ops,
    );
  }

  it("starts the rest at the tap, not at the drain", () => {
    // The operation is still queued; the rest is already running.
    const anchor = restAnchorFor({
      session: projected([
        op(1, "complete_set", "s2", {
          reps: 5,
          completedAt: "2026-08-29T15:13:00.000Z",
        }),
      ]),
      plan: plan(150),
      defaultRestSeconds: 120,
    });

    expect(anchor?.setId).toBe("s2");
    expect(anchor?.completedAtMs).toBe(AT("2026-08-29T15:13:00.000Z"));
  });

  it("does not restart when a completed set is corrected", () => {
    // D2's Update flow: `editSet` never names `completedAt`, so the rest the
    // user is already taking goes on running.
    const anchor = restAnchorFor({
      session: projected([op(1, "edit_set", "s1", { reps: 8 })]),
      plan: plan(150),
      defaultRestSeconds: 120,
    });

    expect(anchor?.completedAtMs).toBe(AT(COMPLETED_AT));
  });

  it("stops resting when the set it was resting from is removed", () => {
    const anchor = restAnchorFor({
      session: projected([op(1, "remove_set", "s1")]),
      plan: plan(150),
      defaultRestSeconds: 120,
    });

    expect(anchor).toBeNull();
  });
});

describe("reading a rest at arm's length", () => {
  it("pads the seconds so the numbers do not jump about", () => {
    expect(formatRest(180)).toBe("3:00");
    expect(formatRest(65)).toBe("1:05");
    expect(formatRest(9)).toBe("0:09");
    expect(formatRest(0)).toBe("0:00");
    expect(formatRest(-5)).toBe("0:00");
  });
});
