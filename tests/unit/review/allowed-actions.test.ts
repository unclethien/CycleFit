import { describe, expect, it } from "vitest";

import { PAIN_HOLD_WHY } from "@/domain/progression/from-cyclefit";
import type { Prescription } from "@/domain/progression/next-prescription";
import {
  assembleAllowedActions,
  type AssembleAllowedActionsInput,
} from "@/domain/review/allowed-actions";
import type {
  ReviewCycleDay,
  ReviewDayCompletion,
  ReviewPlannedExercise,
} from "@/domain/review/inputs";
import {
  ALLOWED_ACTION_KINDS,
  allowedActionViewSchema,
  inspirationProposalSchema,
  type AllowedActionKind,
  type AllowedActionView,
  type ReviewExerciseMetrics,
  type ReviewMetrics,
} from "@/lib/reviews/contract";

/**
 * One cycle carrying every case the rules distinguish, so the assembled set can
 * be read as a whole rather than through seven separate fixtures.
 *
 * The prescriptions are written out as literals — the engine's own outputs for
 * a clean linear lift, a bodyweight movement at the top of its range, a painful
 * curl, a stalled squat, a timed hold, an exercise on manual progression and
 * one with a single session behind it. They are literals on purpose: this
 * module must echo the engine, so a test that recomputed them would be testing
 * the engine twice and the echo not at all.
 */

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const BENCH = uuid(1);
const PUSHUP = uuid(2);
const CURL = uuid(3);
const SQUAT = uuid(4);
const PLANK = uuid(5);
const CARRY = uuid(6);
const ROW = uuid(7);
/** Approved in the inspiration inbox, so never part of the reviewed cycle. */
const SLED = uuid(8);
const ROPE = uuid(9);
const HOP = uuid(10);
const dayId = (dayIndex: number) => uuid(100 + dayIndex);

/** Training on days 0, 2 and 4; the rest of the fortnight is rest. */
const TRAINING_DAYS = [0, 2, 4];

const PRESCRIPTIONS: ReadonlyMap<string, Prescription> = new Map([
  [
    BENCH,
    {
      policy: "linear",
      kind: "up",
      weight: 62.5,
      why: ["Every rep last time — {0} {1} more.", 2.5, "kg"],
    },
  ],
  [
    PUSHUP,
    {
      policy: "double",
      kind: "up",
      weight: 0,
      reps: 12,
      sets: 4,
      why: ["{0} reps in every set — add a set and go back to {1}.", 12, 12],
    },
  ],
  [CURL, { policy: "greyskull", kind: "hold", weight: 15, why: [PAIN_HOLD_WHY] }],
  [
    SQUAT,
    {
      policy: "linear",
      kind: "deload",
      weight: 90,
      why: ["Missed reps {0} sessions running — reset to {1} {2}.", 3, 90, "kg"],
    },
  ],
  [
    PLANK,
    {
      policy: "time",
      kind: "up",
      seconds: 50,
      why: ["Held every set for the full time — target up by {0}s.", 5],
    },
  ],
  [CARRY, { policy: "off", kind: "off" }],
  [
    ROW,
    {
      policy: "linear",
      kind: "first",
      why: ["Nothing logged yet — this session sets the baseline."],
    },
  ],
] satisfies readonly [string, Prescription][]);

function planned(
  overrides: Pick<ReviewPlannedExercise, "exerciseId" | "name"> &
    Partial<ReviewPlannedExercise>,
): ReviewPlannedExercise {
  return {
    plannedExerciseId: uuid(200 + Number(overrides.exerciseId.slice(-3))),
    groupId: null,
    plannedSets: null,
    sets: 3,
    repMin: 8,
    repMax: 8,
    targetLoad: null,
    targetDurationSeconds: null,
    targetRir: 2,
    targetRpe: null,
    restSeconds: 120,
    progressionStrategy: "linear",
    ...overrides,
  };
}

const BY_DAY: Record<number, ReviewPlannedExercise[]> = {
  0: [
    planned({
      exerciseId: BENCH,
      name: "Barbell Bench Press",
      sets: 3,
      repMin: 5,
      repMax: 5,
      targetLoad: 60,
    }),
    planned({
      exerciseId: PUSHUP,
      name: "Push-up",
      repMin: 12,
      repMax: 12,
      progressionStrategy: "bodyweight_progression",
    }),
    planned({
      exerciseId: CURL,
      name: "Biceps Curl",
      targetLoad: 15,
      progressionStrategy: "amrap_based",
    }),
  ],
  2: [
    planned({
      exerciseId: SQUAT,
      name: "Back Squat",
      sets: 5,
      repMin: 5,
      repMax: 5,
      targetLoad: 100,
    }),
    planned({
      exerciseId: PLANK,
      name: "Front Plank",
      repMin: null,
      repMax: null,
      targetDurationSeconds: 45,
      targetRir: null,
      progressionStrategy: "time_progression",
    }),
    planned({
      exerciseId: CARRY,
      name: "Farmer Carry",
      repMin: 10,
      repMax: 10,
      targetLoad: 20,
      progressionStrategy: "manual",
    }),
  ],
  4: [
    planned({
      exerciseId: ROW,
      name: "Seated Row",
      repMin: 8,
      repMax: 12,
      targetLoad: 40,
    }),
  ],
};

const ESTIMATED_MINUTES: Record<number, number> = { 0: 45, 2: 50, 4: 30 };

function days(): ReviewCycleDay[] {
  return Array.from({ length: 14 }, (_unused, dayIndex) => {
    const training = TRAINING_DAYS.includes(dayIndex);
    return {
      workoutDayId: dayId(dayIndex),
      dayIndex,
      name: training ? `Workout ${String(dayIndex)}` : "Rest",
      isRest: !training,
      estimatedMinutes: training ? (ESTIMATED_MINUTES[dayIndex] ?? null) : null,
      groups: [],
      exercises: training ? (BY_DAY[dayIndex] ?? []) : [],
    };
  });
}

function exerciseMetrics(
  overrides: Pick<ReviewExerciseMetrics, "exerciseId" | "name"> &
    Partial<ReviewExerciseMetrics>,
): ReviewExerciseMetrics {
  return {
    modality: "strength",
    sessions: 4,
    plannedSets: 12,
    completedSets: 12,
    status: "up",
    stallCount: 0,
    trend: { metric: null, first: null, last: null, unit: null },
    avgRir: 2,
    painSessions: 0,
    why: null,
    ...overrides,
  };
}

function metrics(): ReviewMetrics {
  return {
    schemaVersion: 1,
    window: {
      startsOn: "2026-08-24",
      endsOn: "2026-09-06",
      timeZone: "America/Chicago",
    },
    scheduledWorkouts: 3,
    completedWorkouts: 2,
    abandonedWorkouts: 0,
    plannedSets: 51,
    completedSets: 45,
    exercises: [
      exerciseMetrics({ exerciseId: BENCH, name: "Barbell Bench Press" }),
      exerciseMetrics({ exerciseId: PUSHUP, name: "Push-up" }),
      exerciseMetrics({
        exerciseId: CURL,
        name: "Biceps Curl",
        sessions: 3,
        status: "pain",
        painSessions: 2,
      }),
      exerciseMetrics({
        exerciseId: SQUAT,
        name: "Back Squat",
        status: "deload",
        stallCount: 3,
      }),
      exerciseMetrics({
        exerciseId: PLANK,
        name: "Front Plank",
        modality: "isometric",
      }),
      exerciseMetrics({
        exerciseId: CARRY,
        name: "Farmer Carry",
        sessions: 2,
        status: "off",
      }),
      // One logged session: too little to add volume or change a range on.
      exerciseMetrics({
        exerciseId: ROW,
        name: "Seated Row",
        sessions: 1,
        status: "first",
      }),
    ],
    stalls: [SQUAT],
    painExercises: [CURL],
    records: 1,
    missingData: [],
  };
}

const COMPLETIONS: ReviewDayCompletion[] = [
  // 60 minutes against a 45-minute estimate: a third over, so it ran long.
  { workoutDayId: dayId(0), completedSessions: 2, averageActualMinutes: 60 },
  { workoutDayId: dayId(2), completedSessions: 1, averageActualMinutes: 45 },
  // Never trained.
  { workoutDayId: dayId(4), completedSessions: 0, averageActualMinutes: null },
];

function minter(): () => string {
  let next = 1000;
  return () => {
    next += 1;
    return uuid(next);
  };
}

function assemble(
  overrides: Partial<AssembleAllowedActionsInput> = {},
): AllowedActionView[] {
  return assembleAllowedActions({
    metrics: metrics(),
    cycle: {
      cycleId: uuid(99),
      title: "Strength block",
      startsOn: "2026-08-24",
      unit: "kg",
      days: days(),
    },
    prescriptions: PRESCRIPTIONS,
    dayCompletions: COMPLETIONS,
    sorenessAverage: 2.5,
    newId: minter(),
    ...overrides,
  });
}

function forExercise(
  actions: readonly AllowedActionView[],
  exerciseId: string,
): Map<AllowedActionKind, AllowedActionView> {
  return new Map(
    actions
      .filter((action) => action.exerciseId === exerciseId)
      .map((action) => [action.action, action]),
  );
}

function unblockedKinds(
  actions: readonly AllowedActionView[],
  exerciseId: string,
): AllowedActionKind[] {
  return actions
    .filter((action) => action.exerciseId === exerciseId && !action.blocked)
    .map((action) => action.action);
}

function dayAction(
  actions: readonly AllowedActionView[],
  dayIndex: number,
  kind: AllowedActionKind,
): AllowedActionView {
  const found = actions.find(
    (action) => action.workoutDayId === dayId(dayIndex) && action.action === kind,
  );
  if (!found) throw new Error(`No ${kind} on day ${String(dayIndex)}`);
  return found;
}

function cycleAction(
  actions: readonly AllowedActionView[],
  kind: AllowedActionKind,
): AllowedActionView {
  const found = actions.find(
    (action) => action.scope === "cycle" && action.action === kind,
  );
  if (!found) throw new Error(`No cycle-scope ${kind}`);
  return found;
}

/**
 * `refresh_exercise` is the one kind this function does not decide.
 *
 * It needs the candidate pool — the user's approved inspirations and the
 * planning catalog — which this pure assembler is never given, so it is
 * produced alongside these rows rather than among them. Named here rather than
 * dropped from the comparison, so a kind added and then never emitted anywhere
 * still fails.
 */
const ASSEMBLED_KINDS = ALLOWED_ACTION_KINDS.filter(
  (kind) => kind !== "refresh_exercise",
);

describe("assembleAllowedActions", () => {
  it("emits every action kind it decides, and every row parses as the contract", () => {
    const actions = assemble();

    expect(new Set(actions.map((action) => action.action))).toEqual(
      new Set(ASSEMBLED_KINDS),
    );

    for (const action of actions) {
      const parsed = allowedActionViewSchema.safeParse(action);
      expect(parsed.success, `${action.action}: ${parsed.error?.message ?? ""}`).toBe(
        true,
      );
      expect(action.explanation.length).toBeGreaterThan(0);
      // The contract's promise: a blocked action always says why, an offered
      // one never carries a reason it is unavailable.
      expect(action.blocked).toBe(action.blockingReasons.length > 0);
    }
  });

  it("orders exercises by day and position, then days, then the cycle", () => {
    const actions = assemble();

    const exerciseOrder = [
      ...new Set(
        actions
          .filter((action) => action.scope === "exercise")
          .map((action) => action.exerciseId),
      ),
    ];
    expect(exerciseOrder).toEqual([BENCH, PUSHUP, CURL, SQUAT, PLANK, CARRY, ROW]);

    const scopes = [...new Set(actions.map((action) => action.scope))];
    expect(scopes).toEqual(["exercise", "workout_day", "cycle"]);

    const dayOrder = [
      ...new Set(
        actions
          .filter((action) => action.scope === "workout_day")
          .map((action) => action.workoutDayId),
      ),
    ];
    expect(dayOrder).toEqual([dayId(0), dayId(2), dayId(4)]);
  });

  it("is deterministic for the same inputs", () => {
    expect(assemble()).toEqual(assemble());
  });

  it("turns a clean linear lift into one unblocked weight increase", () => {
    const actions = assemble();
    const bench = forExercise(actions, BENCH);

    expect(unblockedKinds(actions, BENCH)).toEqual([
      "increase_weight",
      "substitute_exercise",
      "no_change",
    ]);

    const increase = bench.get("increase_weight");
    expect(increase?.reasonCode).toBe("every_set_hit");
    expect(increase?.current).toEqual({
      sets: 3,
      repMin: 5,
      repMax: 5,
      targetLoad: 60,
      targetDurationSeconds: null,
    });
    expect(increase?.proposed).toEqual({
      sets: 3,
      repMin: 5,
      repMax: 5,
      targetLoad: 62.5,
      targetDurationSeconds: null,
    });
    expect(increase?.explanation).toContain("62.5 kg");
    // Nothing about this lift calls for backing off, and the review says so
    // rather than leaving the action out.
    expect(bench.get("decrease_weight")?.blockingReasons).toEqual([
      { reasonCode: "no_change_needed", explanation: expect.any(String) },
    ]);
  });

  it("reads the bodyweight branch's extra set as an added set", () => {
    const pushup = forExercise(assemble(), PUSHUP);

    expect(pushup.get("increase_sets")?.blocked).toBe(false);
    expect(pushup.get("increase_sets")?.reasonCode).toBe("top_of_range");
    expect(pushup.get("increase_sets")?.proposed).toEqual({
      sets: 4,
      repMin: 12,
      repMax: 12,
      targetLoad: 0,
      targetDurationSeconds: null,
    });
  });

  it("reads a longer hold as a target increase", () => {
    const plank = forExercise(assemble(), PLANK);

    expect(plank.get("increase_repetitions")?.blocked).toBe(false);
    expect(plank.get("increase_repetitions")?.reasonCode).toBe("held_full_time");
    expect(plank.get("increase_repetitions")?.proposed).toMatchObject({
      targetDurationSeconds: 50,
    });
  });

  it("offers a stalled lift its deload and a rep-range change", () => {
    const squat = forExercise(assemble(), SQUAT);

    expect(unblockedKinds(assemble(), SQUAT)).toEqual([
      "decrease_weight",
      "change_rep_range",
      "substitute_exercise",
      "no_change",
    ]);
    expect(squat.get("decrease_weight")?.reasonCode).toBe("deload_due");
    expect(squat.get("decrease_weight")?.proposed).toMatchObject({ targetLoad: 90 });
    expect(squat.get("change_rep_range")?.reasonCode).toBe("stalled");
    // The engine has no rule for choosing a range, so it offers the change
    // without a number.
    expect(squat.get("change_rep_range")?.proposed).toEqual(
      squat.get("change_rep_range")?.current,
    );
    expect(squat.get("substitute_exercise")?.reasonCode).toBe("stalled");
  });

  it("leaves a painful exercise only substitution, recovery and no change", () => {
    const actions = assemble();
    const curl = forExercise(actions, CURL);

    expect(unblockedKinds(actions, CURL)).toEqual(["substitute_exercise", "no_change"]);
    expect(cycleAction(actions, "add_recovery").blocked).toBe(false);

    for (const [kind, action] of curl) {
      if (kind === "substitute_exercise" || kind === "no_change") continue;
      expect(
        action.blockingReasons.map((reason) => reason.reasonCode),
        kind,
      ).toContain("pain_reported");
    }
    expect(curl.get("keep")?.reasonCode).toBe("pain_reported");
    expect(curl.get("keep")?.explanation).toContain("Biceps Curl");
  });

  it("blocks volume and range changes on one session of history", () => {
    const row = forExercise(assemble(), ROW);

    for (const kind of ["increase_sets", "change_rep_range"] as const) {
      expect(
        row.get(kind)?.blockingReasons.map((reason) => reason.reasonCode),
        kind,
      ).toContain("insufficient_history");
    }
    expect(row.get("keep")?.blocked).toBe(false);
    expect(row.get("keep")?.reasonCode).toBe("insufficient_history");
  });

  it("keeps an exercise on manual progression exactly as it is", () => {
    const carry = forExercise(assemble(), CARRY);

    expect(unblockedKinds(assemble(), CARRY)).toEqual([
      "keep",
      "substitute_exercise",
      "no_change",
    ]);
    expect(carry.get("keep")?.reasonCode).toBe("progression_off");
    expect(carry.get("increase_weight")?.blockingReasons).toEqual([
      { reasonCode: "progression_off", explanation: expect.any(String) },
    ]);
  });

  it("offers to move a day that was never trained onto its week's rest day", () => {
    const actions = assemble();
    const move = dayAction(actions, 4, "move_workout");

    expect(move.blocked).toBe(false);
    expect(move.reasonCode).toBe("workout_never_done");
    // Days 3 and 5 are both one day away; the earlier one wins so the same
    // review always proposes the same move.
    expect(move.proposed).toEqual({ dayIndex: 3 });
    expect(dayAction(actions, 0, "move_workout").blocked).toBe(true);
  });

  it("offers to shorten only the day that ran long", () => {
    const actions = assemble();
    const long = dayAction(actions, 0, "shorten_workout");

    expect(long.blocked).toBe(false);
    expect(long.reasonCode).toBe("workouts_ran_long");
    expect(long.current).toEqual({
      estimatedMinutes: 45,
      averageMinutes: 60,
      exercises: 3,
    });
    expect(long.proposed).toEqual({ exercises: 2 });

    const onTime = dayAction(actions, 2, "shorten_workout");
    expect(onTime.blocked).toBe(true);
    expect(onTime.reasonCode).toBe("no_change_needed");
  });

  it("adds recovery for high soreness even with no pain flagged", () => {
    const withoutPain: ReviewMetrics = { ...metrics(), painExercises: [] };
    const actions = assemble({ metrics: withoutPain, sorenessAverage: 4.2 });
    const recovery = cycleAction(actions, "add_recovery");

    expect(recovery.blocked).toBe(false);
    expect(recovery.reasonCode).toBe("soreness_high");
    expect(recovery.current).toEqual({ restDays: 11 });
    expect(recovery.proposed).toEqual({ restDays: 12 });
  });

  it("holds recovery back when neither pain nor soreness asks for it", () => {
    const withoutPain: ReviewMetrics = { ...metrics(), painExercises: [] };
    const recovery = cycleAction(
      assemble({ metrics: withoutPain, sorenessAverage: 2 }),
      "add_recovery",
    );

    expect(recovery.blocked).toBe(true);
    expect(recovery.reasonCode).toBe("no_change_needed");
  });

  it("blocks the inspiration action while the inbox has nothing approved", () => {
    const inspiration = cycleAction(assemble(), "introduce_inspiration_exercise");

    expect(inspiration.blocked).toBe(true);
    expect(inspiration.blockingReasons.map((reason) => reason.reasonCode)).toEqual([
      "no_inspiration_approved",
    ]);
    expect(inspiration.proposed).toBeNull();
  });

  it("offers every approved exercise at two sets and a range the app plans in", () => {
    const inspiration = cycleAction(
      assemble({
        inspiration: [
          {
            exerciseId: SLED,
            name: "Sled Push",
            suggestedRepMin: 6,
            suggestedRepMax: 10,
          },
          // No suggestion at all, and one nobody could plan from: both land on
          // a range the app is willing to write.
          {
            exerciseId: ROPE,
            name: "Jump Rope",
            suggestedRepMin: null,
            suggestedRepMax: null,
          },
          {
            exerciseId: HOP,
            name: "Pogo Hop",
            suggestedRepMin: 1,
            suggestedRepMax: 60,
          },
        ],
      }),
      "introduce_inspiration_exercise",
    );

    expect(inspiration.blocked).toBe(false);
    expect(inspiration.blockingReasons).toEqual([]);
    expect(inspiration.reasonCode).toBe("inspiration_available");
    expect(inspirationProposalSchema.parse(inspiration.proposed)).toEqual({
      exercises: [
        { exerciseId: SLED, name: "Sled Push", sets: 2, repMin: 6, repMax: 10 },
        { exerciseId: ROPE, name: "Jump Rope", sets: 2, repMin: 8, repMax: 12 },
        { exerciseId: HOP, name: "Pogo Hop", sets: 2, repMin: 5, repMax: 20 },
      ],
    });
    // The count is what makes this action's sentence worth reading.
    expect(inspiration.explanation).toContain("3 exercises");
  });

  it("names one approved exercise in the singular", () => {
    const inspiration = cycleAction(
      assemble({
        inspiration: [
          {
            exerciseId: SLED,
            name: "Sled Push",
            suggestedRepMin: 8,
            suggestedRepMax: 8,
          },
        ],
      }),
      "introduce_inspiration_exercise",
    );

    expect(inspiration.explanation).toContain("1 exercise ");
    expect(inspirationProposalSchema.parse(inspiration.proposed).exercises).toEqual([
      { exerciseId: SLED, name: "Sled Push", sets: 2, repMin: 8, repMax: 8 },
    ]);
  });

  it("keeps the cycle's shape as an offered action", () => {
    const keep = cycleAction(assemble(), "keep");

    expect(keep.blocked).toBe(false);
    expect(keep.reasonCode).toBe("keep_structure");
    expect(keep.current).toEqual({ days: 14, workouts: 3, restDays: 11 });
  });
});
