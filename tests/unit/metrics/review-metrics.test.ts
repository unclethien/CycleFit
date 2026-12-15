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

  it("does not count a workout discarded with nothing logged as abandoned", () => {
    const input = baseline();
    // A start by mistake: the set rows exist but none was ticked.
    const discarded = session({
      id: "s7",
      workoutDayId: "day-10",
      startedAt: "2026-09-04T17:00:00Z",
      status: "abandoned",
      logs: [
        exerciseLog({
          exerciseId: SQUAT,
          plannedExerciseId: "squat-10",
          sets: [{ done: false }, { done: false }],
        }),
      ],
    });
    const adherence = computeAdherence({
      ...input,
      sessions: [...input.sessions, discarded],
    });
    // Still only s5, which logged three sets before it was abandoned.
    expect(adherence.abandonedWorkouts).toBe(1);
  });

  it("counts an abandoned workout that logged a single set", () => {
    const input = baseline();
    const cutShort = session({
      id: "s7",
      workoutDayId: "day-10",
      startedAt: "2026-09-04T17:00:00Z",
      status: "abandoned",
      logs: [
        exerciseLog({
          exerciseId: SQUAT,
          plannedExerciseId: "squat-10",
          sets: [{ done: true }, { done: false }],
        }),
      ],
    });
    const adherence = computeAdherence({
      ...input,
      sessions: [...input.sessions, cutShort],
    });
    expect(adherence.abandonedWorkouts).toBe(2);
  });

  it("does not count a workout left with only one side of a set ticked as abandoned", () => {
    const input = baseline();
    const oneSide = exerciseLog({
      exerciseId: SQUAT,
      plannedExerciseId: "squat-10",
      sets: [{ done: true }, { done: false }],
    });
    // The left and right rows of a one-sided set share its number, and the
    // set is done only once both sides are.
    const cutShort = session({
      id: "s7",
      workoutDayId: "day-10",
      startedAt: "2026-09-04T17:00:00Z",
      status: "abandoned",
      logs: [
        { ...oneSide, sets: oneSide.sets.map((set) => ({ ...set, setNumber: 1 })) },
      ],
    });
    const adherence = computeAdherence({
      ...input,
      sessions: [...input.sessions, cutShort],
    });
    expect(adherence.abandonedWorkouts).toBe(1);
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
      trainedDayIds: ["day-0"],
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
    // Nothing was deferred, so the original ask and the accepted one agree.
    expect(completion.originalPlannedSets).toBe(24);
    expect(completion.deferredSets).toBe(0);
    expect(completion.byExercise.get(SQUAT)).toEqual({
      exerciseId: SQUAT,
      plannedSets: 12,
      completedSets: 12,
      originalPlannedSets: 12,
      deferredSets: 0,
      sessions: 4,
    });
    expect(completion.byExercise.get(PUSH_UP)).toEqual({
      exerciseId: PUSH_UP,
      plannedSets: 12,
      completedSets: 11,
      originalPlannedSets: 12,
      deferredSets: 0,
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

  it("counts a workout as rated when any performed working set was rated", () => {
    const rows = [
      // Workout one: a warm-up and an unticked set carry ratings that never count,
      // and the two working sets are rated at least once.
      ["w1", setRow(0, { loadKg: 60, reps: 5, warmup: true, rir: 6 })],
      ["w1", setRow(1, { loadKg: 100, reps: 5, rir: 3 })],
      ["w1", setRow(2, { loadKg: 100, reps: 5 })],
      ["w1", setRow(3, { loadKg: 100, reps: 5, done: false, rir: 0 })],
      // Workout two: three sets, one tap.
      ["w2", setRow(1, { loadKg: 100, reps: 5 })],
      ["w2", setRow(2, { loadKg: 100, reps: 5, rir: 1 })],
      ["w2", setRow(3, { loadKg: 100, reps: 5 })],
      // Workout three: performed, never rated.
      ["w3", setRow(1, { loadKg: 100, reps: 4 })],
    ].map(([sessionId, set]) => ({
      ...(set as ReviewSetInput),
      exerciseId: SQUAT,
      sessionId: sessionId as string,
      startedAt: "2026-08-24T17:00:00Z",
      painFlag: false,
    }));
    // Three workouts performed, two with a tap: (3 + 1) / 2 = 2.
    expect(summariseEffort(rows)).toEqual({
      avgRir: 2,
      ratableWorkouts: 3,
      ratedWorkouts: 2,
    });
  });
});

describe("missing data", () => {
  it("says nothing is missing when the cycle recorded it all", () => {
    expect(computeReviewMetrics(baseline()).missingData).toEqual([]);
  });

  it("reports effort when fewer than half the performed workouts were rated", () => {
    // Ten workouts performed, four rated: 4 < 5.
    expect(
      computeMissingData({
        exercises: [{ modality: "strength", sessions: 2, loadLogged: true }],
        effort: { ratableWorkouts: 10, ratedWorkouts: 4 },
        checkins: 1,
      }),
    ).toEqual(["effort"]);
  });

  it("does not report effort when exactly half the workouts were rated", () => {
    expect(
      computeMissingData({
        exercises: [{ modality: "strength", sessions: 2, loadLogged: true }],
        effort: { ratableWorkouts: 10, ratedWorkouts: 5 },
        checkins: 1,
      }),
    ).toEqual([]);
  });

  it("does not report effort when every workout carries a single tap", () => {
    // Six sets a workout, one tapped: a third of the sets, all of the workouts.
    const rows = ["w1", "w2", "w3"].flatMap((sessionId) =>
      [0, 1, 2, 3, 4, 5].map((index) => ({
        ...setRow(index, { loadKg: 100, reps: 5, ...(index === 5 ? { rir: 2 } : {}) }),
        exerciseId: SQUAT,
        sessionId,
        startedAt: "2026-08-24T17:00:00Z",
        painFlag: false,
      })),
    );
    expect(
      computeMissingData({
        exercises: [{ modality: "strength", sessions: 3, loadLogged: true }],
        effort: summariseEffort(rows),
        checkins: 1,
      }),
    ).toEqual([]);
  });

  it("counts workouts, not exercises, when every workout carries one tap across several exercises", () => {
    // Three workouts of three exercises, one tap a workout on the squat. Counted per
    // exercise that is nine ratable against three rated; counted per workout it is
    // three against three.
    const offsets = [0, 2, 4];
    const dipSlot = (offset: number): ReviewPlannedExerciseInput => ({
      ...squatSlot(offset),
      id: `dip-${offset}`,
      exerciseId: DIP,
      position: 2,
      name: "Dip",
    });
    const days = Array.from({ length: 14 }, (_, offset) =>
      offsets.includes(offset)
        ? workoutDay(offset, [squatSlot(offset), pushUpSlot(offset), dipSlot(offset)])
        : restDay(offset),
    );
    const sessions = offsets.map((offset, index) =>
      session({
        id: `w${index}`,
        workoutDayId: `day-${offset}`,
        startedAt: `2026-08-${24 + offset}T17:00:00Z`,
        logs: [
          exerciseLog({
            exerciseId: SQUAT,
            plannedExerciseId: `squat-${offset}`,
            sets: [
              { loadKg: 100, reps: 5 },
              { loadKg: 100, reps: 5 },
              { loadKg: 100, reps: 5, rir: 2 },
            ],
          }),
          exerciseLog({
            exerciseId: PUSH_UP,
            plannedExerciseId: `push-up-${offset}`,
            sets: [{ reps: 12 }, { reps: 12 }, { reps: 12 }],
          }),
          exerciseLog({
            exerciseId: DIP,
            plannedExerciseId: `dip-${offset}`,
            sets: [
              { loadKg: 20, reps: 5 },
              { loadKg: 20, reps: 5 },
              { loadKg: 20, reps: 5 },
            ],
          }),
        ],
      }),
    );
    const input = cycle({ days, sessions, checkins: CHECKINS });
    expect(computeReviewMetrics(input).missingData).toEqual([]);
  });

  it("reports effort when most workouts across several exercises carry no tap", () => {
    const offsets = [0, 2, 4];
    const days = Array.from({ length: 14 }, (_, offset) =>
      offsets.includes(offset)
        ? workoutDay(offset, [squatSlot(offset)])
        : restDay(offset),
    );
    // Only the first of three workouts is rated.
    const sessions = offsets.map((offset, index) =>
      session({
        id: `w${index}`,
        workoutDayId: `day-${offset}`,
        startedAt: `2026-08-${24 + offset}T17:00:00Z`,
        logs: [
          exerciseLog({
            exerciseId: SQUAT,
            plannedExerciseId: `squat-${offset}`,
            sets: [{ loadKg: 100, reps: 5, ...(index === 0 ? { rir: 2 } : {}) }],
          }),
        ],
      }),
    );
    const input = cycle({ days, sessions, checkins: CHECKINS });
    expect(computeReviewMetrics(input).missingData).toEqual(["effort"]);
  });

  it("reports load for a loadable exercise logged with none, and never for bodyweight", () => {
    const effort = { ratableWorkouts: 6, ratedWorkouts: 6 };
    expect(
      computeMissingData({
        exercises: [
          { modality: "strength", sessions: 2, loadLogged: false },
          { modality: "bodyweight", sessions: 2, loadLogged: false },
          { modality: "timed", sessions: 2, loadLogged: false },
        ],
        effort,
        checkins: 1,
      }),
    ).toEqual(["load"]);
    expect(
      computeMissingData({
        exercises: [
          { modality: "bodyweight", sessions: 2, loadLogged: false },
          // Never performed: nothing was recorded because nothing happened.
          { modality: "strength", sessions: 0, loadLogged: false },
        ],
        effort,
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
      why: ["Every rep last time. {0} {1} more.", 5, "kg"],
    });
    // Push-up: fifteen reps in every set is the top of the range, so the
    // bodyweight branch adds a set instead of load and goes back to the bottom
    // of the 10 to 15 range (ten reps), not to the top.
    expect(rowFor(metrics, PUSH_UP)).toMatchObject({
      status: "up",
      stallCount: 0,
      why: ["{0} reps in every set. Add a set and go back to {1}.", 15, 10],
    });
    expect(metrics.stalls).toEqual([]);
  });

  it("reads an assisted exercise stored on a maximum-based rule as no automatic progression", () => {
    const slot = (offset: number, assisted: boolean): ReviewPlannedExerciseInput => ({
      ...squatSlot(offset),
      assisted,
      targets: {
        ...squatSlot(offset).targets,
        progressionStrategy: "training_max",
        trainingMaxKg: 120,
      },
    });
    const reviewed = (assisted: boolean) =>
      computeReviewMetrics(
        cycle({
          days: [0, 2, 4].map((offset) => workoutDay(offset, [slot(offset, assisted)])),
          sessions: [
            session({
              id: "s1",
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
        }),
      );

    // The same rule and the same log: a lifter's squat is prescribed a weight
    // from the maximum, an assisted row has no weight box to read it from.
    expect(rowFor(reviewed(false), SQUAT).status).not.toBe("off");
    expect(rowFor(reviewed(true), SQUAT).status).toBe("off");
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

describe("captured completion and review evidence", () => {
  function captured(sets = [1, 2], unilateral = false) {
    return {
      version: 1,
      exerciseId: SQUAT,
      plannedExerciseId: null,
      modality: "strength",
      manual: false,
      reason: null,
      previousSessionId: null,
      sets: sets.flatMap((setNumber) =>
        (unilateral ? ["left", "right"] : ["both"]).map((side) => ({
          setNumber,
          side,
          isWarmup: false,
          values: {
            loadKg: 100,
            addedLoadKg: null,
            assistedLoadKg: null,
            reps: 5,
            durationSeconds: null,
            distanceM: null,
            speedKmh: null,
            inclinePct: null,
            rir: null,
            rpe: null,
          },
          sources: {
            loadKg: "plan",
            addedLoadKg: "unknown",
            assistedLoadKg: "unknown",
            reps: "progression",
            durationSeconds: "unknown",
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
  function inputFor(logs: ReviewExerciseLogInput[]) {
    return cycle({
      days: [workoutDay(0, [squatSlot(0)])],
      sessions: [
        session({
          id: "one",
          workoutDayId: "day-0",
          startedAt: "2026-08-24T17:00:00Z",
          logs,
        }),
      ],
    });
  }
  function log(
    sets: ReviewSetInput[],
    targetSnapshot: unknown = captured(),
  ): ReviewExerciseLogInput {
    return {
      id: "log",
      exerciseId: SQUAT,
      plannedExerciseId: "squat-0",
      substituted: false,
      painFlag: false,
      sets,
      targetSnapshot,
    };
  }
  it("keeps removed targets and prevents bonus numbers and warmups from covering them", () => {
    const input = inputFor([
      log([
        setRow(0, { reps: 5, loadKg: 100 }),
        setRow(1, { reps: 5, loadKg: 100, warmup: true }),
        setRow(2, { reps: 5, loadKg: 100 }),
      ]),
    ]);
    expect(computeCompletion(input)).toMatchObject({
      plannedSets: 2,
      completedSets: 1,
    });
    expect(computeReviewMetrics(input).exercises[0]).toMatchObject({
      targetEvaluation: "graded",
      stallCount: 1,
      capturedTarget: { sets: 2, reps: 5, seconds: null },
    });
  });
  it("retains an empty target-bearing log in review grading", () => {
    const input = inputFor([log([])]);
    expect(computeCompletion(input)).toMatchObject({
      plannedSets: 2,
      completedSets: 0,
    });
    expect(computeReviewMetrics(input).exercises[0]).toMatchObject({
      targetEvaluation: "graded",
      stallCount: 1,
    });
  });
  it("counts unilateral working sets only when both captured sides were completed", () => {
    const left = { ...setRow(0, { reps: 5, loadKg: 100 }), side: "left" as const };
    const right = { ...left, side: "right" as const };
    expect(
      computeCompletion(inputFor([log([left], captured([1], true))])),
    ).toMatchObject({ plannedSets: 1, completedSets: 0 });
    expect(
      computeCompletion(inputFor([log([left, right], captured([1], true))])),
    ).toMatchObject({ plannedSets: 1, completedSets: 1 });
  });
  it("adds identical repeated slots without allowing their identities to overlap", () => {
    const first = log([setRow(0, { reps: 5, loadKg: 100 })], captured([1]));
    const second = { ...log([], captured([1])), id: "log2" };
    expect(computeCompletion(inputFor([first, second]))).toMatchObject({
      plannedSets: 2,
      completedSets: 1,
    });
  });
  it("uses frozen identities even when the current day and slot have been removed", () => {
    const slotId = uuidv7();
    const logId = uuidv7();
    const startContext = {
      version: 1,
      cycleId: uuidv7(),
      workoutDayId: uuidv7(),
      planRevision: 1,
      plannedFor: "2026-08-24",
      name: "Original day",
      groups: [],
      acceptedSlotIds: [slotId],
      baseSlots: [
        {
          id: slotId,
          exerciseId: SQUAT,
          exerciseLogId: logId,
          name: "Squat",
          modality: "strength",
          position: 0,
          groupId: null,
          groupPosition: null,
          sets: 2,
          plannedSets: null,
          repMin: 5,
          repMax: 5,
          targetLoadKg: "100",
          targetRir: null,
          targetRpe: null,
          targetDurationSeconds: null,
          targetDistanceM: null,
          targetAssistedLoadKg: null,
          restSeconds: 60,
          progressionStrategy: "linear",
          note: null,
          workingSets: [
            { setNumber: 1, sides: ["left", "right"] },
            { setNumber: 2, sides: ["left", "right"] },
          ],
        },
      ],
    };
    const input = cycle({
      sessions: [
        {
          ...session({
            id: "one",
            workoutDayId: null,
            startedAt: "2026-08-24T17:00:00Z",
            logs: [
              {
                ...log([
                  { ...setRow(0, { reps: 5, loadKg: 100 }), side: "left" },
                  { ...setRow(0, { reps: 5, loadKg: 100 }), side: "right" },
                  { ...setRow(1, { reps: 5, loadKg: 100 }), side: "left" },
                ]),
                id: logId,
              },
            ],
          }),
          startContext,
        },
      ],
    });
    expect(computeCompletion(input)).toMatchObject({
      plannedSets: 2,
      completedSets: 1,
    });
  });
  it("marks mixed captured targets non-evaluable in the review", () => {
    const snapshot = captured();
    snapshot.sets[1]!.values.reps = 8;
    const input = inputFor([
      log(
        [setRow(0, { reps: 5, loadKg: 100 }), setRow(1, { reps: 8, loadKg: 100 })],
        snapshot,
      ),
    ]);
    expect(computeReviewMetrics(input).exercises[0]).toMatchObject({
      targetEvaluation: "non-evaluable",
      stallCount: 0,
      status: "hold",
      capturedTarget: null,
    });
  });
});

/**
 * A workout the user shortened on purpose, scored twice over.
 *
 * The point of every number here is that two different questions have two
 * different denominators: what the session asked of the user, which is what
 * completion is a percentage of, and what the day originally held, which is
 * what says how much was set aside. A fixture small enough to add up by hand —
 * three slots of four working sets, one of them deferred — is what makes the
 * difference between them legible.
 */
describe("a shorter workout", () => {
  const SQUAT_SLOT = uuidv7();
  const PUSH_UP_SLOT = uuidv7();
  const PLANK_SLOT = uuidv7();
  const SQUAT_LOG = uuidv7();
  const PUSH_UP_LOG = uuidv7();

  function plannedSlot(
    id: string,
    exerciseId: string,
    position: number,
    name: string,
  ): ReviewPlannedExerciseInput {
    return {
      id,
      exerciseId,
      position,
      name,
      modality: "strength",
      targetMuscleSlugs: ["quadriceps"],
      targets: {
        sets: 4,
        repMin: 5,
        repMax: 5,
        targetDurationSeconds: null,
        progressionStrategy: "linear",
      },
      plannedSets: null,
    };
  }

  /** The whole original day, as the session froze it at the start. */
  function frozenSlot(
    id: string,
    exerciseId: string,
    position: number,
    exerciseLogId: string | null,
    unilateral = false,
  ) {
    return {
      id,
      exerciseId,
      exerciseLogId,
      name: "Frozen slot",
      modality: "strength",
      position,
      groupId: null,
      groupPosition: null,
      sets: 4,
      plannedSets: null,
      repMin: 5,
      repMax: 5,
      targetLoadKg: "100",
      targetRir: null,
      targetRpe: null,
      targetDurationSeconds: null,
      targetDistanceM: null,
      targetAssistedLoadKg: null,
      restSeconds: 60,
      progressionStrategy: "linear",
      note: null,
      workingSets: [1, 2, 3, 4].map((setNumber) => ({
        setNumber,
        sides: unilateral ? ["left", "right"] : ["both"],
      })),
    };
  }

  /**
   * Squat and push-up accepted, plank deferred. The squat is unilateral, and
   * its last set was only ever performed on one side: an accepted set left
   * half-done is still a miss, whatever the reason the workout was short.
   */
  function shorterSession(): ReviewSessionInput {
    const startContext = {
      version: 2,
      cycleId: uuidv7(),
      workoutDayId: uuidv7(),
      planRevision: 0,
      plannedFor: "2026-08-24",
      name: "Shortened day",
      groups: [],
      acceptedSlotIds: [SQUAT_SLOT, PUSH_UP_SLOT],
      baseSlots: [
        frozenSlot(SQUAT_SLOT, SQUAT, 0, SQUAT_LOG, true),
        frozenSlot(PUSH_UP_SLOT, PUSH_UP, 1, PUSH_UP_LOG),
        frozenSlot(PLANK_SLOT, PLANK, 2, null),
      ],
      timeBudget: {
        budgetMinutes: 25,
        selectorVersion: 1,
        protectionPolicyVersion: 1,
        durationEstimatorVersion: 1,
        proof: "proof.signature",
        baseEstimatedMinutes: 40,
        acceptedEstimatedMinutes: 24,
        retainedUnitIds: [SQUAT_SLOT, PUSH_UP_SLOT],
        deferredUnitIds: [PLANK_SLOT],
      },
    };

    const sided = (setNumber: number, side: "left" | "right") => ({
      ...setRow(setNumber - 1, { reps: 5, loadKg: 100 }),
      side,
    });

    return {
      ...session({
        id: "short",
        workoutDayId: "day-0",
        startedAt: "2026-08-24T17:00:00Z",
        logs: [
          {
            ...exerciseLog({
              exerciseId: SQUAT,
              plannedExerciseId: SQUAT_SLOT,
              sets: [],
            }),
            id: SQUAT_LOG,
            sets: [
              sided(1, "left"),
              sided(1, "right"),
              sided(2, "left"),
              sided(2, "right"),
              sided(3, "left"),
              sided(3, "right"),
              // The fourth set was started and never finished on the right.
              sided(4, "left"),
            ],
          },
          {
            ...exerciseLog({
              exerciseId: PUSH_UP,
              plannedExerciseId: PUSH_UP_SLOT,
              sets: [1, 2, 3, 4].map(() => ({ reps: 12 })),
            }),
            id: PUSH_UP_LOG,
          },
        ],
      }),
      startContext,
    };
  }

  function shorterCycle(): ReviewCycleInput {
    return cycle({
      days: [
        workoutDay(0, [
          plannedSlot(SQUAT_SLOT, SQUAT, 0, "Back Squat"),
          plannedSlot(PUSH_UP_SLOT, PUSH_UP, 1, "Push-up"),
          plannedSlot(PLANK_SLOT, PLANK, 2, "Plank"),
        ]),
      ],
      sessions: [shorterSession()],
    });
  }

  it("scores the accepted work and reports the deferred work beside it", () => {
    // Accepted: 4 squat + 4 push-up = 8, of which the half-done squat set
    // misses: 7 of 8. Original: 12, so 4 sets were deferred.
    const completion = computeCompletion(shorterCycle());
    expect(completion).toMatchObject({
      plannedSets: 8,
      completedSets: 7,
      originalPlannedSets: 12,
      deferredSets: 4,
      setCompletionPct: 87.5,
    });
  });

  it("never counts deferred work as planned, missed or performed", () => {
    const completion = computeCompletion(shorterCycle());
    expect(completion.byExercise.get(PLANK)).toEqual({
      exerciseId: PLANK,
      plannedSets: 0,
      completedSets: 0,
      originalPlannedSets: 4,
      deferredSets: 4,
      sessions: 0,
    });
    expect(completion.byExercise.get(SQUAT)).toEqual({
      exerciseId: SQUAT,
      plannedSets: 4,
      completedSets: 3,
      originalPlannedSets: 4,
      deferredSets: 0,
      sessions: 1,
    });
  });

  it("carries both denominators into the stored envelope", () => {
    const metrics = computeReviewMetrics(shorterCycle());
    expect(reviewMetricsSchema.parse(metrics)).toBeTruthy();
    expect(metrics).toMatchObject({
      schemaVersion: REVIEW_METRICS_SCHEMA_VERSION,
      plannedSets: 8,
      completedSets: 7,
      originalPlannedSets: 12,
      deferredSets: 4,
    });

    const plank = metrics.exercises.find((row) => row.exerciseId === PLANK);
    expect(plank).toMatchObject({
      sessions: 0,
      plannedSets: 0,
      completedSets: 0,
      originalPlannedSets: 4,
      deferredSets: 4,
    });
  });

  it("measures nothing for a session whose day this cycle's plan does not hold", () => {
    // The frozen plan describes a day that is not part of this cycle, so every
    // denominator it would contribute to belongs to another review.
    const base = shorterCycle();
    const elsewhere = { ...base.sessions[0]!, workoutDayId: uuidv7() };
    const completion = computeCompletion({ ...base, sessions: [elsewhere] });

    expect(completion).toMatchObject({
      plannedSets: 0,
      completedSets: 0,
      originalPlannedSets: 0,
      deferredSets: 0,
    });
    expect(completion.byExercise.size).toBe(0);
  });

  it("reads an ordinary start exactly as it did before the budget existed", () => {
    const ordinary = cycle({
      days: [
        workoutDay(0, [
          plannedSlot(SQUAT_SLOT, SQUAT, 0, "Back Squat"),
          plannedSlot(PUSH_UP_SLOT, PUSH_UP, 1, "Push-up"),
          plannedSlot(PLANK_SLOT, PLANK, 2, "Plank"),
        ]),
      ],
      sessions: [
        (() => {
          const short = shorterSession();
          const { timeBudget: _budget, ...context } = short.startContext as {
            timeBudget: unknown;
            baseSlots: ReturnType<typeof frozenSlot>[];
          };
          return {
            ...short,
            startContext: {
              ...context,
              version: 1,
              acceptedSlotIds: [SQUAT_SLOT, PUSH_UP_SLOT],
              baseSlots: context.baseSlots.filter((slot) => slot.id !== PLANK_SLOT),
            },
          };
        })(),
      ],
    });

    // The same two accepted slots, with no third slot to have deferred: one
    // ask, one denominator, and nothing set aside.
    expect(computeCompletion(ordinary)).toMatchObject({
      plannedSets: 8,
      completedSets: 7,
      originalPlannedSets: 8,
      deferredSets: 0,
      setCompletionPct: 87.5,
    });
  });
});
