import { describe, expect, it } from "vitest";

import { computeReviewMetrics } from "@/domain/metrics/review";
import type {
  ReviewCycleInput,
  ReviewDayInput,
  ReviewPlannedExerciseInput,
  ReviewSessionInput,
} from "@/domain/metrics/inputs";
import {
  groupHistory,
  prescribe,
  toExerciseConfig,
  toGradingEntry,
  toLoggedEntry,
  type ExerciseFacts,
  type HistorySession,
  type HistorySetRow,
  type PlannedTargets,
} from "@/domain/progression/from-cyclefit";
import {
  HEAVIER_HOLD_WHY,
  HOLD_CEILING_WHY,
  NON_EVALUABLE_WHY,
  nextPrescription,
  sessionsFor,
  stallCount,
  type ExerciseConfig,
  type LoggedEntry,
} from "@/domain/progression/next-prescription";
import { HOLD_CEILING_SECONDS } from "@/domain/progression/policies";
import type { ExerciseTargetSnapshot } from "@/domain/workouts/exercise-target-snapshot";

/**
 * Holds: the 60 s ceiling, the baseline a heavier hold rebuilds from, and the
 * rule a hold runs on, read through the engine, the adapter and the review.
 */

const HOLD = "11111111-1111-4111-8111-111111111111";

// ── The engine on its own ──────────────────────────────────────────────────

const holdConfig: ExerciseConfig = {
  mode: "time",
  policy: "time",
  sets: 2,
  maxSeconds: HOLD_CEILING_SECONDS,
};

/** One graded workout: its goal, each set's time, and the weight it was held at. */
const timed = (goal: number, held: number[], weight = 0, day = 1): LoggedEntry => ({
  date: `2026-09-${String(day).padStart(2, "0")}`,
  evaluation: "graded",
  target: { mode: "time", sets: held.length, seconds: goal },
  sets: held.map((seconds) => ({ done: true, seconds, weight })),
});

const ask = (entries: LoggedEntry[], config: ExerciseConfig = holdConfig) =>
  nextPrescription({
    entries,
    config: { ...config, seconds: entries.at(-1)?.target?.seconds },
  });

describe("the hold ceiling", () => {
  it("adds the step below the ceiling", () => {
    expect(ask([timed(50, [50, 52])])).toMatchObject({ kind: "up", seconds: 55 });
  });

  it("stops a step at the ceiling", () => {
    expect(ask([timed(58, [58, 58])])).toMatchObject({
      kind: "up",
      seconds: 60,
      why: ["Held every set for the full time. Target up by {0}s.", 2],
    });
  });

  it("holds at the ceiling and points at weight or a harder variation", () => {
    expect(ask([timed(60, [60, 61])])).toEqual({
      policy: "time",
      kind: "hold",
      seconds: 60,
      why: [HOLD_CEILING_WHY, 60],
    });
  });

  it("never lowers a goal the lifter set above the ceiling", () => {
    expect(ask([timed(75, [75, 75])])).toMatchObject({ kind: "hold", seconds: 75 });
  });

  it("lets a timed exercise, which has no ceiling, keep growing", () => {
    const { maxSeconds: _none, ...timedConfig } = holdConfig;
    expect(ask([timed(60, [60, 60])], timedConfig)).toMatchObject({
      kind: "up",
      seconds: 65,
    });
  });

  it("deloads from the ceiling as before", () => {
    const short = [1, 2, 3].map((day) => timed(60, [60, 40], 0, day));
    const { maxSeconds: _none, ...timedConfig } = holdConfig;
    expect(ask(short)).toMatchObject({ kind: "deload", seconds: 55 });
    expect(ask(short, timedConfig)).toMatchObject({ kind: "deload", seconds: 55 });
  });
});

describe("a heavier hold, in the engine", () => {
  it("rebuilds from the time held at the new weight", () => {
    expect(ask([timed(60, [60, 60]), timed(60, [42, 43], 10, 3)])).toEqual({
      policy: "time",
      kind: "hold",
      seconds: 40,
      why: [HEAVIER_HOLD_WHY, 40],
    });
  });

  it("starts at one step however short the hold, and grows no further than a minute", () => {
    expect(ask([timed(30, [30, 30]), timed(30, [3, 4], 5, 3)])).toMatchObject({
      seconds: 5,
    });
    expect(ask([timed(30, [30, 30]), timed(30, [70, 80], 5, 3)])).toMatchObject({
      seconds: 60,
      why: [HEAVIER_HOLD_WHY, 60],
    });
    // A goal set above the ceiling caps the rebuild instead.
    expect(ask([timed(75, [75, 75]), timed(75, [90, 90], 5, 3)])).toMatchObject({
      seconds: 75,
    });
  });

  it("is not a heavier hold at the same weight or a lighter one", () => {
    expect(ask([timed(40, [40, 40], 10), timed(40, [30, 30], 10, 3)])).toMatchObject({
      kind: "hold",
      seconds: 40,
      why: ["Last time came up short. Same target again."],
    });
    expect(ask([timed(40, [40, 40], 10), timed(40, [42, 42], 5, 3)])).toMatchObject({
      kind: "up",
      seconds: 45,
    });
  });

  it("compares against the last graded hold with a recorded time", () => {
    const before = timed(60, [60, 60]);
    const after = timed(60, [42, 43], 10, 3);
    const ungraded = timed(60, [50, 50], 15, 2);
    for (const ignored of [
      timed(60, [0, 0], 15, 2),
      { ...ungraded, evaluation: "non-evaluable" as const },
      { ...ungraded, evaluation: "legacy-unknown" as const },
    ]) {
      expect(ask([before, ignored, after])).toMatchObject({
        seconds: 40,
        why: [HEAVIER_HOLD_WHY, 40],
      });
    }
  });

  it("ignores a heavier set with no time when another working hold was timed", () => {
    const after = timed(60, [42, 43], 10, 2);
    const sets = [...after.sets, { done: true, seconds: null, weight: 20 }];
    expect(ask([timed(60, [60, 60]), { ...after, sets }])).toMatchObject({
      seconds: 40,
      why: [HEAVIER_HOLD_WHY, 40],
    });
  });

  it("starts the streak of short workouts over", () => {
    const sessions = sessionsFor([
      timed(60, [50, 50], 0, 1),
      timed(60, [50, 50], 0, 2),
      timed(60, [42, 42], 10, 3),
      timed(40, [30, 30], 10, 4),
      timed(40, [30, 30], 10, 5),
    ]);
    expect(sessions.map((session) => session.rebased ?? false)).toEqual([
      false,
      false,
      true,
      false,
      false,
    ]);
    expect(stallCount(sessions)).toBe(2);
  });
});

// ── Through the adapter, from logged rows ──────────────────────────────────

type SetSpec = {
  seconds?: number | null;
  added?: number | null;
  done?: boolean;
  warmup?: boolean;
  side?: "both" | "left" | "right";
  setNumber?: number;
};

/** What a workout froze for the hold: a time per set, or per side. */
function snapshot(
  seconds: number,
  options: {
    sets?: number;
    sides?: ("both" | "left" | "right")[];
    addedLoadKg?: number | null;
    /** A captured progression load fills `loadKg` as well. */
    bothColumns?: boolean;
    manual?: boolean;
  } = {},
): ExerciseTargetSnapshot {
  const sides = options.sides ?? ["both"];
  return {
    version: 1,
    exerciseId: HOLD,
    plannedExerciseId: null,
    modality: "isometric",
    manual: options.manual ?? false,
    reason: null,
    previousSessionId: null,
    sets: Array.from(
      { length: options.sets ?? 2 },
      (_unused, index) => index + 1,
    ).flatMap((setNumber) =>
      sides.map((side) => ({
        setNumber,
        side,
        isWarmup: false,
        values: {
          loadKg: options.bothColumns ? (options.addedLoadKg ?? null) : null,
          addedLoadKg: options.addedLoadKg ?? null,
          assistedLoadKg: null,
          reps: null,
          durationSeconds: seconds,
          distanceM: null,
          speedKmh: null,
          inclinePct: null,
          rir: null,
          rpe: null,
        },
        sources: {
          loadKg:
            options.bothColumns && options.addedLoadKg != null
              ? "progression"
              : "unknown",
          addedLoadKg: options.addedLoadKg == null ? "unknown" : "progression",
          assistedLoadKg: "unknown",
          reps: "unknown",
          durationSeconds: "progression",
          distanceM: "unknown",
          speedKmh: "unknown",
          inclinePct: "unknown",
          rir: "unknown",
          rpe: "unknown",
        },
      })),
    ),
  };
}

function rows(
  day: number,
  target: ExerciseTargetSnapshot,
  sets: SetSpec[],
): HistorySetRow[] {
  return sets.map((set, index) => ({
    exerciseId: HOLD,
    exerciseLogId: `log-${String(day)}`,
    targetSnapshot: target,
    side: set.side ?? "both",
    sessionId: `s-${String(day).padStart(2, "0")}`,
    startedAt: `2026-09-${String(day).padStart(2, "0")}T17:00:00Z`,
    setNumber: set.setNumber ?? (set.warmup ? 0 : index + 1),
    isWarmup: set.warmup ?? false,
    completed: set.done ?? true,
    loadKg: null,
    addedLoadKg: set.added == null ? null : String(set.added),
    assistedLoadKg: null,
    reps: null,
    durationSeconds: set.seconds ?? null,
    painFlag: false,
  }));
}

/** Two working sets, each held for `seconds`, at `added` kilograms. */
const workout = (day: number, goal: number, seconds: number[], added = 0) =>
  rows(
    day,
    snapshot(goal),
    seconds.map((held) => ({ seconds: held, added: added || null })),
  );

const history = (...workouts: HistorySetRow[][]): HistorySession[] =>
  groupHistory(workouts.flat()).get(HOLD) ?? [];

const plan: PlannedTargets = {
  sets: 2,
  repMin: null,
  repMax: null,
  targetDurationSeconds: 60,
  progressionStrategy: "time_progression",
};
const isometric: ExerciseFacts = {
  modality: "isometric",
  targetMuscleSlugs: ["abdominals"],
};
const timedCustom: ExerciseFacts = { modality: "timed", targetMuscleSlugs: [] };

const next = (
  sessions: readonly HistorySession[],
  overrides: { planned?: Partial<PlannedTargets>; facts?: ExerciseFacts } = {},
) =>
  prescribe({
    planned: { ...plan, ...overrides.planned },
    facts: overrides.facts ?? isometric,
    sessions,
    unit: "kg",
  });

describe("the engine config for a hold", () => {
  it("gives every isometric exercise the ceiling, and a timed one none", () => {
    expect(toExerciseConfig(plan, isometric, "kg").maxSeconds).toBe(60);
    expect(toExerciseConfig(plan, timedCustom, "kg").maxSeconds).toBeNull();
  });

  it("runs a hold planned on a reps rule as time progression", () => {
    for (const progressionStrategy of [
      "bodyweight_progression",
      "linear",
      "double_progression",
    ]) {
      expect(
        next(history(workout(1, 50, [50, 50])), {
          planned: { progressionStrategy, targetDurationSeconds: 50 },
        }),
      ).toMatchObject({ policy: "time", kind: "up", seconds: 55 });
    }
    expect(
      next(history(workout(1, 50, [50, 50])), {
        planned: { progressionStrategy: "manual" },
      }),
    ).toMatchObject({ policy: "off", kind: "off" });
  });

  it("stops an isometric exercise at a minute and lets a timed one go on", () => {
    expect(next(history(workout(1, 60, [60, 60])))).toMatchObject({
      kind: "hold",
      seconds: 60,
      why: [HOLD_CEILING_WHY, 60],
    });
    expect(
      next(history(workout(1, 60, [60, 60])), { facts: timedCustom }),
    ).toMatchObject({ kind: "up", seconds: 65 });
  });
});

describe("a hold's weight", () => {
  it("comes from the added weight, counted once", () => {
    const [session] = history(workout(1, 45, [45, 45], 10));
    expect(toLoggedEntry(session!, "kg").sets.map((set) => set.weight)).toEqual([
      10, 10,
    ]);
    expect(toGradingEntry(session!, "kg").sets.map((set) => set.weight)).toEqual([
      10, 10,
    ]);
  });

  it("reads an unfinished set's asked weight from the added weight it shows", () => {
    // Whether or not the captured load also filled `loadKg`, the hold shows one.
    for (const bothColumns of [false, true]) {
      const [session] = history(
        rows(1, snapshot(45, { addedLoadKg: 10, bothColumns }), [
          { seconds: 45, added: 10 },
          { seconds: null, done: false },
        ]),
      );
      expect(toGradingEntry(session!, "kg").sets.map((set) => set.weight)).toEqual([
        10, 10,
      ]);
    }
  });

  it("never treats the weight an unfinished set was asked for as a heavier hold", () => {
    const sessions = history(
      workout(1, 60, [60, 60]),
      rows(3, snapshot(60, { addedLoadKg: 10 }), [
        { seconds: 50 },
        { seconds: null, done: false },
      ]),
    );
    expect(next(sessions)).toMatchObject({
      kind: "hold",
      seconds: 60,
      why: ["Last time came up short. Same target again."],
    });
  });
});

describe("a heavier hold, from logged rows", () => {
  const heavier = () => history(workout(1, 60, [60, 60]), workout(3, 60, [42, 43], 10));

  it("rebuilds from the time held at the new weight", () => {
    expect(next(heavier())).toEqual({
      policy: "time",
      kind: "hold",
      seconds: 40,
      why: [HEAVIER_HOLD_WHY, 40],
    });
  });

  it("then grows from the new baseline", () => {
    const sessions = history(
      workout(1, 60, [60, 60]),
      workout(3, 60, [42, 43], 10),
      workout(5, 40, [40, 41], 10),
    );
    expect(next(sessions)).toMatchObject({ kind: "up", seconds: 45 });
  });

  it("deloads only after three short workouts at the new weight", () => {
    const short = (day: number) => workout(day, 40, [30, 30], 10);
    const base = [workout(1, 60, [60, 60]), workout(3, 60, [42, 43], 10)];

    expect(next(history(...base, short(5), short(7)))).toMatchObject({
      kind: "hold",
      seconds: 40,
    });
    expect(next(history(...base, short(5), short(7), short(9)))).toMatchObject({
      kind: "deload",
      seconds: 35,
    });
  });

  it("rebuilds from the heaviest completed sets, not a lighter or skipped one", () => {
    const sessions = history(
      workout(1, 60, [60, 60, 60]),
      rows(3, snapshot(60, { sets: 3 }), [
        { seconds: 42, added: 10 },
        { seconds: 20, added: 5 },
        { seconds: 15, added: 10, done: false },
      ]),
    );
    expect(next(sessions, { planned: { sets: 3 } })).toMatchObject({
      seconds: 40,
      why: [HEAVIER_HOLD_WHY, 40],
    });
  });

  it("is not set by a heavier warm-up", () => {
    const sessions = history(
      workout(1, 60, [60, 60]),
      rows(3, snapshot(60), [
        { warmup: true, seconds: 30, added: 20 },
        { seconds: 50, setNumber: 1 },
        { seconds: 50, setNumber: 2 },
      ]),
    );
    expect(next(sessions)).toMatchObject({
      kind: "hold",
      seconds: 60,
      why: ["Last time came up short. Same target again."],
    });
  });

  it("needs both sides of a paired hold, and then reads the shorter side", () => {
    const sides = snapshot(60, { sets: 1, sides: ["left", "right"] });
    const before = rows(1, sides, [
      { side: "left", seconds: 60, setNumber: 1 },
      { side: "right", seconds: 60, setNumber: 1 },
    ]);
    const oneSide = rows(3, sides, [
      { side: "left", seconds: 42, added: 10, setNumber: 1 },
      { side: "right", seconds: null, added: 10, done: false, setNumber: 1 },
    ]);
    const bothSides = rows(3, sides, [
      { side: "left", seconds: 42, added: 10, setNumber: 1 },
      { side: "right", seconds: 47, added: 10, setNumber: 1 },
    ]);

    expect(next(history(before, oneSide), { planned: { sets: 1 } })).toMatchObject({
      kind: "hold",
      seconds: 60,
      why: ["Last time came up short. Same target again."],
    });
    expect(next(history(before, bothSides), { planned: { sets: 1 } })).toMatchObject({
      seconds: 40,
      why: [HEAVIER_HOLD_WHY, 40],
    });
  });

  it("keeps a workout that cannot be set against its target as it was", () => {
    const sessions = history(
      workout(1, 60, [60, 60]),
      rows(3, snapshot(60, { manual: true }), [
        { seconds: 42, added: 10 },
        { seconds: 42, added: 10 },
      ]),
    );
    expect(next(sessions)).toMatchObject({ kind: "hold", why: [NON_EVALUABLE_WHY] });
  });

  it("counts two earlier misses, the reset and two later misses as a streak of two", () => {
    const sessions = history(
      workout(1, 60, [60, 60]),
      workout(2, 60, [50, 50]),
      workout(3, 60, [50, 50]),
      workout(4, 60, [42, 43], 10),
      workout(5, 40, [30, 30], 10),
      workout(6, 40, [30, 30], 10),
    );
    const graded = sessionsFor(
      sessions.map((session) => toGradingEntry(session, "kg")),
    );

    expect(stallCount(graded)).toBe(2);
    expect(next(sessions)).toMatchObject({ kind: "hold", seconds: 40 });
  });
});

// ── The review reads the same streak ───────────────────────────────────────

describe("the review's stall count after a heavier hold", () => {
  const slot: ReviewPlannedExerciseInput = {
    id: "hold-slot",
    exerciseId: HOLD,
    position: 0,
    name: "Forearm Plank",
    modality: "isometric",
    targetMuscleSlugs: ["abdominals"],
    targets: { ...plan, targetDurationSeconds: 40 },
    plannedSets: null,
  };
  const OFFSETS = [0, 2, 4, 7, 9, 11, 13];

  function reviewOf(workouts: { goal: number; held: number[]; added: number }[]) {
    const days: ReviewDayInput[] = Array.from({ length: 14 }, (_unused, offset) => ({
      id: `day-${String(offset)}`,
      dayOffset: offset,
      isRest: !OFFSETS.includes(offset),
      estimatedMinutes: OFFSETS.includes(offset) ? 30 : null,
      plannedExercises: OFFSETS.includes(offset) ? [slot] : [],
    }));
    const sessions: ReviewSessionInput[] = workouts.map((spec, index) => {
      const offset = OFFSETS[index]!;
      const startedAt = new Date(Date.UTC(2026, 7, 24 + offset, 17)).toISOString();
      return {
        id: `session-${String(index)}`,
        workoutDayId: `day-${String(offset)}`,
        status: "completed",
        startedAt,
        completedAt: startedAt,
        exerciseLogs: [
          {
            id: `log-${String(index)}`,
            plannedExerciseId: slot.id,
            exerciseId: HOLD,
            substituted: false,
            painFlag: false,
            targetSnapshot: snapshot(spec.goal),
            sets: spec.held.map((seconds, set) => ({
              setNumber: set + 1,
              side: "both" as const,
              isWarmup: false,
              completed: true,
              loadKg: null,
              addedLoadKg: spec.added ? String(spec.added) : null,
              assistedLoadKg: null,
              reps: null,
              durationSeconds: seconds,
              rir: null,
              rpe: null,
            })),
          },
        ],
      };
    });
    const input: ReviewCycleInput = {
      startsOn: "2026-08-24",
      endsOn: "2026-09-06",
      timeZone: "America/Chicago",
      days,
      sessions,
      checkins: [],
      records: 0,
    };
    const metrics = computeReviewMetrics(input);
    return { metrics, row: metrics.exercises.find((row) => row.exerciseId === HOLD)! };
  }

  const earlier = [
    { goal: 60, held: [60, 60], added: 0 },
    { goal: 60, held: [50, 50], added: 0 },
    { goal: 60, held: [50, 50], added: 0 },
    { goal: 60, held: [42, 43], added: 10 },
  ];
  const shortAtTen = { goal: 40, held: [30, 30], added: 10 };

  it("counts only the short workouts after the reset", () => {
    const { metrics, row } = reviewOf([...earlier, shortAtTen, shortAtTen]);

    expect(row).toMatchObject({ stallCount: 2, status: "hold" });
    expect(metrics.stalls).not.toContain(HOLD);
  });

  it("calls a deload only on the third short workout after it", () => {
    const { metrics, row } = reviewOf([...earlier, shortAtTen, shortAtTen, shortAtTen]);

    expect(row).toMatchObject({ stallCount: 3, status: "deload" });
    expect(metrics.stalls).toContain(HOLD);
  });

  it("reports the heavier hold itself as a hold rebuilding from its new time", () => {
    const { row } = reviewOf(earlier);

    expect(row).toMatchObject({
      stallCount: 0,
      status: "hold",
      why: [HEAVIER_HOLD_WHY, 40],
    });
  });
});
