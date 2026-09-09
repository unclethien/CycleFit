import { describe, expect, it } from "vitest";
import { uuidv7 } from "uuidv7";

import { computeAdherence } from "@/domain/metrics/adherence";
import { computeCompletion, workingSetCount } from "@/domain/metrics/completion";
import { computeMissingData, summariseEffort } from "@/domain/metrics/effort";
import {
  localDateOf,
  type ReviewCheckinInput,
  type ReviewCycleInput,
  type ReviewDayInput,
  type ReviewExerciseLogInput,
  type ReviewPlannedExerciseInput,
  type ReviewSessionInput,
  type ReviewSetInput,
} from "@/domain/metrics/inputs";
import { computeReview, computeReviewMetrics } from "@/domain/metrics/review";
import { previewRestDayRotation } from "@/domain/planning/rotate-rest-day";
import {
  REVIEW_METRICS_SCHEMA_VERSION,
  reviewMetricsSchema,
  type ReviewMetrics,
} from "@/lib/reviews/contract";

/**
 * The review's arithmetic, against fixtures small enough to compute by hand.
 *
 * Every expected number below is derived in a comment from the fixture rather
 * than copied from a run, because the whole promise of this module is that the
 * same logs always produce the same review — a test that agrees with whatever
 * the code did today would prove nothing about the numbers a person is shown.
 *
 * The awkward cases are the point: a rest day rotated to another offset, a
 * local hour that happens twice on the night the clocks go back, an abandoned
 * session, a bonus set, and a substitution that did the planned slot's work
 * with another movement.
 */

const TIME_ZONE = "America/Chicago";
const SQUAT = uuidv7();
const PUSH_UP = uuidv7();
const DIP = uuidv7();
const PLANK = uuidv7();
const CARRY = uuidv7();

/** The baseline cycle: fourteen days, six of them workouts. */
const STARTS_ON = "2026-08-24";
const ENDS_ON = "2026-09-06";
const WORKOUT_OFFSETS = [0, 2, 4, 7, 9, 11];

type SetSpec = {
  reps?: number | null;
  loadKg?: number | null;
  seconds?: number | null;
  done?: boolean;
  warmup?: boolean;
  rir?: number | null;
  rpe?: number | null;
};

function setRow(index: number, spec: SetSpec): ReviewSetInput {
  return {
    setNumber: index + 1,
    isWarmup: spec.warmup ?? false,
    completed: spec.done ?? true,
    loadKg: spec.loadKg ?? null,
    addedLoadKg: null,
    assistedLoadKg: null,
    reps: spec.reps ?? null,
    durationSeconds: spec.seconds ?? null,
    rir: spec.rir ?? null,
    rpe: spec.rpe ?? null,
  };
}

function exerciseLog(spec: {
  exerciseId: string;
  plannedExerciseId?: string | null;
  substituted?: boolean;
  painFlag?: boolean;
  sets: SetSpec[];
}): ReviewExerciseLogInput {
  return {
    id: `log-${spec.exerciseId}-${spec.plannedExerciseId ?? "adhoc"}`,
    plannedExerciseId: spec.plannedExerciseId ?? null,
    exerciseId: spec.exerciseId,
    substituted: spec.substituted ?? false,
    painFlag: spec.painFlag ?? false,
    sets: spec.sets.map((set, index) => setRow(index, set)),
  };
}

function session(spec: {
  id: string;
  workoutDayId: string | null;
  startedAt: string;
  status?: ReviewSessionInput["status"];
  logs: ReviewExerciseLogInput[];
}): ReviewSessionInput {
  const status = spec.status ?? "completed";
  return {
    id: spec.id,
    workoutDayId: spec.workoutDayId,
    status,
    startedAt: spec.startedAt,
    completedAt: status === "completed" ? spec.startedAt : null,
    exerciseLogs: spec.logs,
  };
}

function cycle(overrides: Partial<ReviewCycleInput> = {}): ReviewCycleInput {
  return {
    startsOn: STARTS_ON,
    endsOn: ENDS_ON,
    timeZone: TIME_ZONE,
    days: [],
    sessions: [],
    checkins: [],
    records: 0,
    ...overrides,
  };
}

function restDay(offset: number): ReviewDayInput {
  return {
    id: `day-${offset}`,
    dayOffset: offset,
    isRest: true,
    estimatedMinutes: null,
    plannedExercises: [],
  };
}

function workoutDay(
  offset: number,
  plannedExercises: ReviewPlannedExerciseInput[],
): ReviewDayInput {
  return {
    id: `day-${offset}`,
    dayOffset: offset,
    isRest: false,
    estimatedMinutes: 55,
    plannedExercises,
  };
}

/** Three working sets of five, plain linear, a load that steps in fives. */
function squatSlot(offset: number): ReviewPlannedExerciseInput {
  return {
    id: `squat-${offset}`,
    exerciseId: SQUAT,
    position: 0,
    name: "Back Squat",
    modality: "strength",
    targetMuscleSlugs: ["quadriceps"],
    targets: {
      sets: 3,
      repMin: 5,
      repMax: 5,
      targetDurationSeconds: null,
      progressionStrategy: "linear",
    },
    plannedSets: null,
  };
}

/** Three working sets, ten to fifteen reps, no load to add: reps and sets grow. */
function pushUpSlot(offset: number): ReviewPlannedExerciseInput {
  return {
    id: `push-up-${offset}`,
    exerciseId: PUSH_UP,
    position: 1,
    name: "Push-up",
    modality: "bodyweight",
    targetMuscleSlugs: ["chest"],
    targets: {
      sets: 3,
      repMin: 10,
      repMax: 15,
      targetDurationSeconds: null,
      progressionStrategy: "bodyweight_progression",
    },
    plannedSets: {
      version: 1,
      items: [1, 2, 3].map((setNumber) => ({
        setNumber,
        role: "working" as const,
        reps: 10,
        durationSeconds: null,
        tempo: null,
      })),
    },
  };
}

function baselineDays(): ReviewDayInput[] {
  return Array.from({ length: 14 }, (_, offset) =>
    WORKOUT_OFFSETS.includes(offset)
      ? workoutDay(offset, [squatSlot(offset), pushUpSlot(offset)])
      : restDay(offset),
  );
}

const squatSets = (loadKg: number, reps: number[], warmUp = false): SetSpec[] => [
  ...(warmUp ? [{ loadKg: 60, reps: 5, warmup: true, rir: 6 }] : []),
  ...reps.map((count) => ({ loadKg, reps: count, rir: 2 })),
];

const pushUpSets = (reps: (number | [number, false])[]): SetSpec[] =>
  reps.map((entry) =>
    Array.isArray(entry) ? { reps: entry[0], done: false } : { reps: entry, rpe: 8 },
  );

/**
 * Four completed sessions, one abandoned, one ad-hoc.
 *
 * Squat: 100 → 105 → 110 → 115 kg, three clean sets of five every time, plus a
 * ticked warm-up on the first day and a bonus fourth set on the third.
 * Push-up: 12/12/12, then 12/12 and one set never ticked, then 15/15/15, then
 * substituted for a dip.
 */
function baselineSessions(): ReviewSessionInput[] {
  return [
    session({
      id: "s1",
      workoutDayId: "day-0",
      startedAt: "2026-08-24T17:00:00Z",
      logs: [
        exerciseLog({
          exerciseId: SQUAT,
          plannedExerciseId: "squat-0",
          sets: squatSets(100, [5, 5, 5], true),
        }),
        exerciseLog({
          exerciseId: PUSH_UP,
          plannedExerciseId: "push-up-0",
          sets: pushUpSets([12, 12, 12]),
        }),
      ],
    }),
    session({
      id: "s2",
      workoutDayId: "day-2",
      startedAt: "2026-08-26T17:00:00Z",
      logs: [
        exerciseLog({
          exerciseId: SQUAT,
          plannedExerciseId: "squat-2",
          sets: squatSets(105, [5, 5, 5]),
        }),
        exerciseLog({
          exerciseId: PUSH_UP,
          plannedExerciseId: "push-up-2",
          sets: pushUpSets([12, 12, [12, false]]),
        }),
      ],
    }),
    session({
      id: "s3",
      workoutDayId: "day-4",
      startedAt: "2026-08-28T17:00:00Z",
      logs: [
        exerciseLog({
          exerciseId: SQUAT,
          plannedExerciseId: "squat-4",
          // A bonus fourth set: work, but the plan asked for three.
          sets: squatSets(110, [5, 5, 5, 5]),
        }),
        exerciseLog({
          exerciseId: PUSH_UP,
          plannedExerciseId: "push-up-4",
          sets: pushUpSets([15, 15, 15]),
        }),
      ],
    }),
    session({
      id: "s4",
      workoutDayId: "day-7",
      startedAt: "2026-08-31T17:00:00Z",
      logs: [
        exerciseLog({
          exerciseId: SQUAT,
          plannedExerciseId: "squat-7",
          sets: squatSets(115, [5, 5, 5]),
        }),
        exerciseLog({
          exerciseId: DIP,
          plannedExerciseId: "push-up-7",
          substituted: true,
          sets: [
            { loadKg: 20, reps: 8, rir: 1 },
            { loadKg: 20, reps: 8, rir: 1 },
            { loadKg: 20, reps: 8, rir: 1 },
          ],
        }),
      ],
    }),
    // Abandoned: its sets are not a performance, so nothing reads them.
    session({
      id: "s5",
      workoutDayId: "day-9",
      startedAt: "2026-09-02T17:00:00Z",
      status: "abandoned",
      logs: [
        exerciseLog({
          exerciseId: SQUAT,
          plannedExerciseId: "squat-9",
          sets: squatSets(140, [5, 5, 5]),
        }),
      ],
    }),
    // Ad-hoc: real work with no planned day to score it against.
    session({
      id: "s6",
      workoutDayId: null,
      startedAt: "2026-09-03T17:00:00Z",
      logs: [exerciseLog({ exerciseId: CARRY, sets: [{ loadKg: 32, seconds: 40 }] })],
    }),
  ];
}

const CHECKINS: ReviewCheckinInput[] = [{ date: "2026-08-25", soreness: 2 }];

function baseline(): ReviewCycleInput {
  return cycle({
    days: baselineDays(),
    sessions: baselineSessions(),
    checkins: CHECKINS,
    records: 3,
  });
}

function rowFor(metrics: ReviewMetrics, exerciseId: string) {
  const row = metrics.exercises.find((entry) => entry.exerciseId === exerciseId);
  if (!row) throw new Error(`No review row for ${exerciseId}`);
  return row;
}

describe("adherence", () => {
  it("counts scheduled days against the days completed", () => {
    // Six non-rest days; day-0, day-2, day-4 and day-7 were completed.
    // 4 / 6 × 100 = 66.666… → 66.67.
    expect(computeAdherence(baseline())).toEqual({
      scheduledWorkouts: 6,
      completedWorkouts: 4,
      abandonedWorkouts: 1,
      unscheduledSessions: 1,
      adherencePct: 66.67,
    });
  });

  it("counts a day completed twice only once", () => {
    const input = baseline();
    const repeat = session({
      id: "s1-again",
      workoutDayId: "day-0",
      startedAt: "2026-08-24T23:00:00Z",
      logs: [
        exerciseLog({
          exerciseId: SQUAT,
          plannedExerciseId: "squat-0",
          sets: squatSets(100, [5, 5, 5]),
        }),
      ],
    });
    const adherence = computeAdherence({
      ...input,
      sessions: [...input.sessions, repeat],
    });
    expect(adherence.completedWorkouts).toBe(4);
    expect(adherence.adherencePct).toBe(66.67);
  });

  it("is unmoved by a rest day rotating to another offset", () => {
    const input = baseline();
    // Rotate on day-2: the workout slides to offset 3 and the rest day takes
    // its place. Nothing about how many days are workouts changes.
    const rotation = previewRestDayRotation({
      startsOn: STARTS_ON,
      today: "2026-08-26",
      days: input.days.map((day) => ({
        id: day.id,
        dayOffset: day.dayOffset,
        name: null,
        isRest: day.isRest,
      })),
      availableWeekdays: [0, 1, 2, 3, 4, 5, 6],
      startedDayIds: ["day-0"],
    });
    expect(rotation.ok).toBe(true);
    if (!rotation.ok) return;
    expect(rotation.preview.moves).toEqual([
      expect.objectContaining({ workoutDayId: "day-2", toOffset: 3 }),
      expect.objectContaining({ workoutDayId: "day-3", toOffset: 2 }),
    ]);

    const moved = new Map(
      rotation.preview.moves.map((move) => [move.workoutDayId, move.toOffset]),
    );
    const rotated = {
      ...input,
      days: input.days.map((day) => ({
        ...day,
        dayOffset: moved.get(day.id) ?? day.dayOffset,
      })),
    };
    expect(computeAdherence(rotated)).toEqual(computeAdherence(input));
  });

  it("is 0 when the cycle schedules nothing", () => {
    const input = cycle({ days: [restDay(0), restDay(1)] });
    expect(computeAdherence(input)).toMatchObject({
      scheduledWorkouts: 0,
      completedWorkouts: 0,
      adherencePct: 0,
    });
  });
});

describe("the window on the night the clocks go back", () => {
  // 2026-11-01 in America/Chicago: 01:30 happens twice, at 06:30 UTC on
  // central daylight time and again at 07:30 UTC on central standard time.
  const AMBIGUOUS_CDT = "2026-11-01T06:30:00Z";
  const AMBIGUOUS_CST = "2026-11-01T07:30:00Z";

  const dstCycle = (sessions: ReviewSessionInput[]): ReviewCycleInput =>
    cycle({
      startsOn: "2026-10-25",
      endsOn: "2026-11-07",
      days: Array.from({ length: 14 }, (_, offset) =>
        offset === 7 ? workoutDay(offset, [squatSlot(offset)]) : restDay(offset),
      ),
      sessions,
    });

  it("reads both halves of the repeated hour as the same calendar day", () => {
    expect(localDateOf(AMBIGUOUS_CDT, TIME_ZONE)).toBe("2026-11-01");
    expect(localDateOf(AMBIGUOUS_CST, TIME_ZONE)).toBe("2026-11-01");
  });

  it("counts a workout started in that hour once", () => {
    const input = dstCycle([
      session({
        id: "dst",
        workoutDayId: "day-7",
        startedAt: AMBIGUOUS_CDT,
        logs: [
          exerciseLog({
            exerciseId: SQUAT,
            plannedExerciseId: "squat-7",
            sets: squatSets(100, [5, 5, 5]),
          }),
        ],
      }),
    ]);
    expect(computeAdherence(input)).toMatchObject({
      scheduledWorkouts: 1,
      completedWorkouts: 1,
      adherencePct: 100,
    });
  });

  it("keeps the window's last local day and drops the one after it", () => {
    // 05:00 UTC is 23:00 on 2026-11-07 in Chicago; 07:00 UTC is already the 8th.
    const inside = dstCycle([
      session({
        id: "late",
        workoutDayId: "day-7",
        startedAt: "2026-11-08T05:00:00Z",
        logs: [],
      }),
    ]);
    const outside = dstCycle([
      session({
        id: "after",
        workoutDayId: "day-7",
        startedAt: "2026-11-08T07:00:00Z",
        logs: [],
      }),
    ]);
    expect(computeAdherence(inside).completedWorkouts).toBe(1);
    expect(computeAdherence(outside).completedWorkouts).toBe(0);
  });
});

describe("set completion", () => {
  it("scores completed sessions against the working sets they planned", () => {
    // Planned: 4 completed sessions × (3 squat + 3 push-up) = 24.
    // Squat done: 3 + 3 + 3 (the bonus fourth set does not inflate) + 3 = 12.
    // Push-up done: 3 + 2 + 3 + 3 (the dip did the slot's work) = 11.
    // 23 / 24 × 100 = 95.833… → 95.83.
    const completion = computeCompletion(baseline());
    expect(completion.plannedSets).toBe(24);
    expect(completion.completedSets).toBe(23);
    expect(completion.setCompletionPct).toBe(95.83);
    expect(completion.byExercise.get(SQUAT)).toEqual({
      exerciseId: SQUAT,
      plannedSets: 12,
      completedSets: 12,
      sessions: 4,
    });
    expect(completion.byExercise.get(PUSH_UP)).toEqual({
      exerciseId: PUSH_UP,
      plannedSets: 12,
      completedSets: 11,
      sessions: 4,
    });
  });

  it("ignores an abandoned session and an ad-hoc one", () => {
    const input = baseline();
    const withoutExtras = {
      ...input,
      sessions: input.sessions.filter(
        (entry) => entry.id !== "s5" && entry.id !== "s6",
      ),
    };
    expect(computeCompletion(withoutExtras)).toMatchObject({
      plannedSets: 24,
      completedSets: 23,
    });
  });

  it("counts the working sets of an individual sequence, not its warm-ups", () => {
    const planned: ReviewPlannedExerciseInput = {
      ...squatSlot(0),
      targets: { ...squatSlot(0).targets, sets: 5 },
      plannedSets: {
        version: 1,
        items: [
          { setNumber: 1, role: "warmup", reps: 8, durationSeconds: null, tempo: null },
          { setNumber: 2, role: "warmup", reps: 5, durationSeconds: null, tempo: null },
          {
            setNumber: 3,
            role: "working",
            reps: 5,
            durationSeconds: null,
            tempo: null,
          },
          {
            setNumber: 4,
            role: "working",
            reps: 5,
            durationSeconds: null,
            tempo: null,
          },
          {
            setNumber: 5,
            role: "working",
            reps: 5,
            durationSeconds: null,
            tempo: null,
          },
        ],
      },
    };
    // Five rows in the sequence, three of them work: the scalar 5 is ignored.
    expect(workingSetCount(planned)).toBe(3);

    const input = cycle({
      days: [workoutDay(0, [planned])],
      sessions: [
        session({
          id: "one",
          workoutDayId: "day-0",
          startedAt: "2026-08-24T17:00:00Z",
          logs: [
            exerciseLog({
              exerciseId: SQUAT,
              plannedExerciseId: planned.id,
              sets: squatSets(100, [5, 5], true),
            }),
          ],
        }),
      ],
    });
    // Two working sets ticked out of three planned: 66.67 %.
    expect(computeCompletion(input)).toMatchObject({
      plannedSets: 3,
      completedSets: 2,
      setCompletionPct: 66.67,
    });
  });
});

describe("trends", () => {
  it("prefers an estimated one-rep max for loaded rep work", () => {
    const metrics = computeReviewMetrics(baseline());
    // Epley on the first and last completed session: 100 × (1 + 5/30) = 116.7,
    // 115 × (1 + 5/30) = 134.2. The abandoned 140 kg session is not a
    // performance, so the trend ends at 115.
    expect(rowFor(metrics, SQUAT).trend).toEqual({
      metric: "e1rm",
      first: 116.7,
      last: 134.2,
      unit: "kg",
    });
  });

  it("counts reps when there is no load to compare", () => {
    const metrics = computeReviewMetrics(baseline());
    // Push-up: 12 + 12 + 12 = 36 ticked reps first, 15 × 3 = 45 last. The
    // substituted dip is another movement and is not part of this series.
    expect(rowFor(metrics, PUSH_UP).trend).toEqual({
      metric: "reps",
      first: 36,
      last: 45,
      unit: "reps",
    });
  });

  it("compares held time for timed work", () => {
    const plank: ReviewPlannedExerciseInput = {
      id: "plank-0",
      exerciseId: PLANK,
      position: 0,
      name: "Plank",
      modality: "timed",
      targetMuscleSlugs: ["abdominals"],
      targets: {
        sets: 2,
        repMin: null,
        repMax: null,
        targetDurationSeconds: 45,
        progressionStrategy: "time_progression",
      },
      plannedSets: null,
    };
    const held = (seconds: number): SetSpec[] => [
      { seconds, rir: 2 },
      { seconds, rir: 2 },
    ];
    const input = cycle({
      days: [workoutDay(0, [plank]), workoutDay(2, [{ ...plank, id: "plank-2" }])],
      sessions: [
        session({
          id: "t1",
          workoutDayId: "day-0",
          startedAt: "2026-08-24T17:00:00Z",
          logs: [
            exerciseLog({
              exerciseId: PLANK,
              plannedExerciseId: "plank-0",
              sets: held(45),
            }),
          ],
        }),
        session({
          id: "t2",
          workoutDayId: "day-2",
          startedAt: "2026-08-26T17:00:00Z",
          logs: [
            exerciseLog({
              exerciseId: PLANK,
              plannedExerciseId: "plank-2",
              sets: held(60),
            }),
          ],
        }),
      ],
    });
    expect(rowFor(computeReviewMetrics(input), PLANK).trend).toEqual({
      metric: "duration",
      first: 45,
      last: 60,
      unit: "s",
    });
  });

  it("has no trend from a single session", () => {
    const input = cycle({
      days: [workoutDay(0, [squatSlot(0)])],
      sessions: [
        session({
          id: "only",
          workoutDayId: "day-0",
          startedAt: "2026-08-24T17:00:00Z",
          logs: [
            exerciseLog({
              exerciseId: SQUAT,
              plannedExerciseId: "squat-0",
              sets: squatSets(100, [5, 5, 5]),
            }),
          ],
        }),
      ],
    });
    expect(rowFor(computeReviewMetrics(input), SQUAT).trend).toEqual({
      metric: null,
      first: null,
      last: null,
      unit: null,
    });
  });
});

describe("effort", () => {
  it("averages in reps-in-reserve and converts an RPE log", () => {
    const metrics = computeReviewMetrics(baseline());
    // Squat: thirteen performed working sets, every one at RIR 2.
    expect(rowFor(metrics, SQUAT).avgRir).toBe(2);
    // Push-up: eight performed working sets at RPE 8, which is RIR 2.
    expect(rowFor(metrics, PUSH_UP).avgRir).toBe(2);
  });

  it("counts only performed working sets as ratable", () => {
    const rows = [
      setRow(0, { loadKg: 60, reps: 5, warmup: true, rir: 6 }),
      setRow(1, { loadKg: 100, reps: 5, rir: 3 }),
      setRow(2, { loadKg: 100, reps: 5, rir: 1 }),
      setRow(3, { loadKg: 100, reps: 5, done: false, rir: 0 }),
      setRow(4, { loadKg: 100, reps: 4 }),
    ].map((set) => ({
      ...set,
      exerciseId: SQUAT,
      sessionId: "s",
      startedAt: "2026-08-24T17:00:00Z",
      painFlag: false,
    }));
    // Three performed working sets, two rated: (3 + 1) / 2 = 2.
    expect(summariseEffort(rows)).toEqual({
      avgRir: 2,
      ratableSets: 3,
      ratedSets: 2,
    });
  });
});

describe("missing data", () => {
  it("says nothing is missing when the cycle recorded it all", () => {
    expect(computeReviewMetrics(baseline()).missingData).toEqual([]);
  });

  it("reports effort when fewer than half the performed sets were rated", () => {
    // Ten performed working sets, four rated: 4 < 5.
    expect(
      computeMissingData({
        exercises: [
          {
            modality: "strength",
            sessions: 2,
            effort: { avgRir: 2, ratableSets: 10, ratedSets: 4 },
            loadLogged: true,
          },
        ],
        checkins: 1,
      }),
    ).toEqual(["effort"]);
  });

  it("does not report effort when exactly half the sets were rated", () => {
    expect(
      computeMissingData({
        exercises: [
          {
            modality: "strength",
            sessions: 2,
            effort: { avgRir: 2, ratableSets: 10, ratedSets: 5 },
            loadLogged: true,
          },
        ],
        checkins: 1,
      }),
    ).toEqual([]);
  });

  it("reports load for a loadable exercise logged with none, and never for bodyweight", () => {
    const effort = { avgRir: 2, ratableSets: 6, ratedSets: 6 };
    expect(
      computeMissingData({
        exercises: [
          { modality: "strength", sessions: 2, effort, loadLogged: false },
          { modality: "bodyweight", sessions: 2, effort, loadLogged: false },
          { modality: "timed", sessions: 2, effort, loadLogged: false },
        ],
        checkins: 1,
      }),
    ).toEqual(["load"]);
    expect(
      computeMissingData({
        exercises: [
          { modality: "bodyweight", sessions: 2, effort, loadLogged: false },
          // Never performed: nothing was recorded because nothing happened.
          { modality: "strength", sessions: 0, effort, loadLogged: false },
        ],
        checkins: 1,
      }),
    ).toEqual([]);
  });

  it("reports check-ins when the window holds none", () => {
    const input = { ...baseline(), checkins: [] };
    expect(computeReviewMetrics(input).missingData).toEqual(["checkins"]);
  });

  it("ignores a check-in from outside the window", () => {
    const input = { ...baseline(), checkins: [{ date: "2026-09-07", soreness: 3 }] };
    expect(computeReviewMetrics(input).missingData).toEqual(["checkins"]);
  });
});

describe("per-exercise progression", () => {
  it("carries the engine's own status, stall count and reason", () => {
    const metrics = computeReviewMetrics(baseline());
    // Squat: four clean sessions, so the linear policy adds its 5 kg step —
    // quadriceps take the lower-body jump.
    expect(rowFor(metrics, SQUAT)).toMatchObject({
      status: "up",
      stallCount: 0,
      why: ["Every rep last time — {0} {1} more.", 5, "kg"],
    });
    // Push-up: fifteen reps in every set is the top of the range, so the
    // bodyweight branch adds a set instead of load.
    expect(rowFor(metrics, PUSH_UP)).toMatchObject({
      status: "up",
      stallCount: 0,
      why: ["{0} reps in every set — add a set and go back to {1}.", 15, 15],
    });
    expect(metrics.stalls).toEqual([]);
  });

  it("lists an exercise that reached its policy's deload threshold", () => {
    // Linear deloads after three misses: four reps where five were asked for,
    // three sessions running.
    const days = [0, 2, 4].map((offset) => workoutDay(offset, [squatSlot(offset)]));
    const sessions = [0, 2, 4].map((offset, index) =>
      session({
        id: `miss-${offset}`,
        workoutDayId: `day-${offset}`,
        startedAt: `2026-08-2${4 + offset}T17:00:00Z`,
        logs: [
          exerciseLog({
            exerciseId: SQUAT,
            plannedExerciseId: `squat-${offset}`,
            sets: squatSets(100, [5, 4, 4 - index]),
          }),
        ],
      }),
    );
    const metrics = computeReviewMetrics(cycle({ days, sessions }));
    expect(rowFor(metrics, SQUAT)).toMatchObject({
      status: "deload",
      stallCount: 3,
    });
    expect(metrics.stalls).toEqual([SQUAT]);
  });

  it("never stalls an exercise whose progression is off", () => {
    const manual: ReviewPlannedExerciseInput = {
      ...squatSlot(0),
      targets: { ...squatSlot(0).targets, progressionStrategy: "manual" },
    };
    const input = cycle({
      days: [workoutDay(0, [manual])],
      sessions: [
        session({
          id: "manual",
          workoutDayId: "day-0",
          startedAt: "2026-08-24T17:00:00Z",
          logs: [
            exerciseLog({
              exerciseId: SQUAT,
              plannedExerciseId: manual.id,
              sets: squatSets(100, [4, 4, 4]),
            }),
          ],
        }),
      ],
    });
    const metrics = computeReviewMetrics(input);
    expect(rowFor(metrics, SQUAT).status).toBe("off");
    expect(metrics.stalls).toEqual([]);
  });

  it("reports pain instead of a prescription, and blocks the slot a substitute hurt", () => {
    const input = cycle({
      days: [workoutDay(0, [squatSlot(0), pushUpSlot(0)])],
      sessions: [
        session({
          id: "sore",
          workoutDayId: "day-0",
          startedAt: "2026-08-24T17:00:00Z",
          logs: [
            exerciseLog({
              exerciseId: SQUAT,
              plannedExerciseId: "squat-0",
              painFlag: true,
              sets: squatSets(100, [5, 5, 5]),
            }),
            exerciseLog({
              exerciseId: DIP,
              plannedExerciseId: "push-up-0",
              substituted: true,
              painFlag: true,
              sets: [{ loadKg: 20, reps: 8 }],
            }),
          ],
        }),
      ],
    });
    const metrics = computeReviewMetrics(input);
    expect(rowFor(metrics, SQUAT)).toMatchObject({ status: "pain", painSessions: 1 });
    expect(rowFor(metrics, PUSH_UP)).toMatchObject({
      status: "pain",
      painSessions: 1,
    });
    expect(metrics.painExercises).toEqual([SQUAT, PUSH_UP]);
  });

  it("counts a pain flag from a session that was abandoned", () => {
    const input = cycle({
      days: [workoutDay(0, [squatSlot(0)])],
      sessions: [
        session({
          id: "gave-up",
          workoutDayId: "day-0",
          startedAt: "2026-08-24T17:00:00Z",
          status: "abandoned",
          logs: [
            exerciseLog({
              exerciseId: SQUAT,
              plannedExerciseId: "squat-0",
              painFlag: true,
              sets: squatSets(100, [5]),
            }),
          ],
        }),
      ],
    });
    expect(rowFor(computeReviewMetrics(input), SQUAT)).toMatchObject({
      status: "pain",
      painSessions: 1,
      // Nothing was completed, so there is no work to report against the plan.
      sessions: 0,
      completedSets: 0,
    });
  });
});

describe("the envelope", () => {
  it("parses against the stored contract", () => {
    const metrics = computeReviewMetrics(baseline());
    expect(() => reviewMetricsSchema.parse(metrics)).not.toThrow();
    expect(reviewMetricsSchema.parse(metrics)).toEqual(metrics);
  });

  it("echoes the window and passes the record count through", () => {
    const metrics = computeReviewMetrics(baseline());
    expect(metrics.window).toEqual({
      startsOn: STARTS_ON,
      endsOn: ENDS_ON,
      timeZone: TIME_ZONE,
    });
    expect(metrics.records).toBe(3);
    expect(metrics.schemaVersion).toBe(REVIEW_METRICS_SCHEMA_VERSION);
  });

  it("carries the percentages the review's own columns store", () => {
    expect(computeReview(baseline())).toMatchObject({
      adherencePct: 66.67,
      setCompletionPct: 95.83,
      unscheduledSessions: 1,
    });
  });

  it("lists exercises in day then position order, once each", () => {
    const metrics = computeReviewMetrics(baseline());
    // Both exercises appear on all six days; the review reports each once, in
    // the order the first day performs them.
    expect(metrics.exercises.map((row) => row.exerciseId)).toEqual([SQUAT, PUSH_UP]);
  });

  it("produces the same review twice from the same input", () => {
    expect(computeReviewMetrics(baseline())).toEqual(computeReviewMetrics(baseline()));
  });

  it("refuses a window it cannot read a calendar day in", () => {
    expect(() =>
      computeReviewMetrics({ ...baseline(), timeZone: "Mars/Olympus_Mons" }),
    ).toThrow(/not a zone Intl recognises/);
  });
});
