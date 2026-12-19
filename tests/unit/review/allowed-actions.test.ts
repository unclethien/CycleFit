import { describe, expect, it } from "vitest";

import { FEEL_DROP_WHY, FEEL_HOLD_WHY } from "@/domain/progression/effort";
import { PAIN_HOLD_WHY } from "@/domain/progression/from-cyclefit";
import {
  HEAVIER_HOLD_WHY,
  HOLD_CEILING_WHY,
  NON_EVALUABLE_WHY,
  REP_CLIMB_HOLD_WHY,
  type Prescription,
} from "@/domain/progression/next-prescription";
import {
  assembleAllowedActions,
  nearestRestDayIndex,
  type AssembleAllowedActionsInput,
} from "@/domain/review/allowed-actions";
import type {
  ReviewCycleDay,
  ReviewDayCompletion,
  ReviewPlannedExercise,
} from "@/domain/review/inputs";
import { TENURE_THRESHOLDS } from "@/domain/review/refresh-eligibility";
import type { RankedRefreshCandidate } from "@/domain/review/refresh-ranking";
import {
  ALLOWED_ACTION_KINDS,
  allowedActionViewSchema,
  inspirationProposalSchema,
  refreshProposalSchema,
  REVIEW_METRICS_SCHEMA_VERSION,
  UNREAD_REFRESH_SIGNALS,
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
      why: ["Every rep last time. {0} {1} more.", 2.5, "kg"],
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
      why: ["{0} reps in every set. Add a set and go back to {1}.", 12, 12],
    },
  ],
  [CURL, { policy: "greyskull", kind: "hold", weight: 15, why: [PAIN_HOLD_WHY] }],
  [
    SQUAT,
    {
      policy: "linear",
      kind: "deload",
      weight: 90,
      why: ["Missed reps {0} sessions running. Reset to {1} {2}.", 3, 90, "kg"],
    },
  ],
  [
    PLANK,
    {
      policy: "time",
      kind: "up",
      seconds: 50,
      why: ["Held every set for the full time. Target up by {0}s.", 5],
    },
  ],
  [CARRY, { policy: "off", kind: "off" }],
  [
    ROW,
    {
      policy: "linear",
      kind: "first",
      why: ["Nothing logged yet. This session sets the baseline."],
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
    ...UNREAD_REFRESH_SIGNALS,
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
    schemaVersion: REVIEW_METRICS_SCHEMA_VERSION,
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
      // Bodyweight, so the role classifier calls a push-up accessory work
      // however much of a push it is.
      exerciseMetrics({ exerciseId: PUSHUP, name: "Push-up", role: "accessory" }),
      exerciseMetrics({
        exerciseId: CURL,
        name: "Biceps Curl",
        role: "accessory",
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
        role: "accessory",
        modality: "isometric",
      }),
      exerciseMetrics({
        exerciseId: CARRY,
        name: "Farmer Carry",
        role: "accessory",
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
  {
    workoutDayId: dayId(0),
    completedSessions: 2,
    averageActualMinutes: 60,
    timeBudgetSessions: 0,
  },
  {
    workoutDayId: dayId(2),
    completedSessions: 1,
    averageActualMinutes: 45,
    timeBudgetSessions: 0,
  },
  // Never trained.
  {
    workoutDayId: dayId(4),
    completedSessions: 0,
    averageActualMinutes: null,
    timeBudgetSessions: 0,
  },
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
 * Every kind, including `refresh_exercise`.
 *
 * The refresh action is emitted for each accessory whatever the verdict — a
 * blocked one is the review saying "not yet, and here is why" — so the whole
 * vocabulary is decided here, and a kind added and never emitted anywhere
 * fails this comparison.
 */
const ASSEMBLED_KINDS = ALLOWED_ACTION_KINDS;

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

  describe("a hold that keeps or resets its time", () => {
    const withPlank = (prescription: Prescription) =>
      assemble({ prescriptions: new Map([...PRESCRIPTIONS, [PLANK, prescription]]) });
    const MISLEADING = /short|deload|backing off|less weight|lighter|stalled|missed/i;

    it("reads a hold at its ceiling as nothing to change, never as one that came up short", () => {
      const plank = forExercise(
        withPlank({
          policy: "time",
          kind: "hold",
          seconds: 45,
          why: [HOLD_CEILING_WHY, 45],
        }),
        PLANK,
      );
      const keep = plank.get("keep");

      expect(keep?.blocked).toBe(false);
      expect(keep?.reasonCode).toBe("no_change_needed");
      expect(keep?.proposed).toMatchObject({ targetDurationSeconds: 45 });
      expect(keep?.explanation).toContain("add weight or move to a harder variation");
      expect(keep?.explanation).not.toMatch(MISLEADING);
      expect(plank.get("increase_repetitions")?.blocked).toBe(true);
      expect(plank.get("decrease_weight")?.blocked).toBe(true);
    });

    it("carries a heavier hold's new time on its keep, without a miss or a deload", () => {
      const plank = forExercise(
        withPlank({
          policy: "time",
          kind: "hold",
          seconds: 40,
          why: [HEAVIER_HOLD_WHY, 40],
        }),
        PLANK,
      );
      const keep = plank.get("keep");

      expect(keep?.blocked).toBe(false);
      expect(keep?.reasonCode).toBe("no_change_needed");
      expect(keep?.current).toMatchObject({ targetDurationSeconds: 45 });
      expect(keep?.proposed).toEqual({
        sets: 3,
        repMin: null,
        repMax: null,
        targetLoad: null,
        targetDurationSeconds: 40,
      });
      expect(keep?.explanation).toContain("held with more weight");
      expect(keep?.explanation).toContain("40");
      expect(keep?.explanation).not.toMatch(MISLEADING);
      expect(plank.get("decrease_weight")?.blocked).toBe(true);
      expect(plank.get("no_change")?.proposed).toMatchObject({
        targetDurationSeconds: 45,
      });
    });

    it("keeps every other hold at the plan's own targets", () => {
      const keep = forExercise(
        withPlank({
          policy: "time",
          kind: "hold",
          seconds: 50,
          why: ["Last time came up short. Same target again."],
        }),
        PLANK,
      ).get("keep");

      expect(keep?.reasonCode).toBe("missed_target");
      expect(keep?.proposed).toEqual(keep?.current);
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

  it("does not describe a non-evaluable captured cohort as a missed target", () => {
    const prescriptions = new Map(PRESCRIPTIONS);
    prescriptions.set(BENCH, {
      policy: "linear",
      kind: "hold",
      why: [NON_EVALUABLE_WHY],
    });
    const actions = forExercise(assemble({ prescriptions }), BENCH);
    expect(actions.get("keep")?.reasonCode).toBe("insufficient_history");
    expect(actions.get("keep")?.explanation).not.toContain("missed");
  });

  it("names a Hard last set as the reason for a hold, never a missed target", () => {
    const prescriptions = new Map(PRESCRIPTIONS);
    prescriptions.set(BENCH, {
      policy: "linear",
      kind: "hold",
      weight: 60,
      why: [FEEL_HOLD_WHY],
    });
    const bench = forExercise(assemble({ prescriptions }), BENCH);
    expect(bench.get("keep")?.reasonCode).toBe("felt_hard");
    expect(bench.get("keep")?.explanation).toContain("felt hard");
    expect(bench.get("keep")?.explanation).not.toContain("short of");
    expect(bench.get("increase_weight")?.blocked).toBe(true);
  });

  describe("a double-progression hold", () => {
    /** The bench is on a 10-15 double progression at 20 kg for these cases. */
    function doubleBench(prescription: Prescription): AllowedActionView[] {
      const prescriptions = new Map(PRESCRIPTIONS);
      prescriptions.set(BENCH, prescription);
      const cycleDays = days().map((day) => ({
        ...day,
        exercises: day.exercises.map((exercise) =>
          exercise.exerciseId === BENCH
            ? {
                ...exercise,
                repMin: 10,
                repMax: 15,
                targetLoad: 20,
                progressionStrategy: "double_progression",
              }
            : exercise,
        ),
      }));
      return assemble({
        prescriptions,
        cycle: {
          cycleId: uuid(99),
          title: "Strength block",
          startsOn: "2026-08-24",
          unit: "kg",
          days: cycleDays,
        },
      });
    }

    it("reads a clean session below the top as a rep climb, never a miss", () => {
      const bench = forExercise(
        doubleBench({
          policy: "double",
          kind: "hold",
          weight: 20,
          reps: 11,
          why: [REP_CLIMB_HOLD_WHY, 11],
        }),
        BENCH,
      );
      const keep = bench.get("keep");

      expect(keep?.reasonCode).toBe("rep_climb");
      expect(keep?.blocked).toBe(false);
      expect(keep?.explanation).toContain("was clean last cycle");
      expect(keep?.explanation).toContain("the weight stays");
      expect(keep?.explanation).not.toContain("short of");
      // The plan's numbers do not move; only the day's aim does.
      expect(keep?.proposed).toEqual(keep?.current);
      expect(bench.get("increase_weight")?.blocked).toBe(true);
      expect(bench.get("increase_repetitions")?.blocked).toBe(true);
    });

    it("still reads a real miss, held on the older wording, as a missed target", () => {
      const bench = forExercise(
        doubleBench({
          policy: "double",
          kind: "hold",
          weight: 20,
          reps: 10,
          why: ["Same weight. Aim for {0} reps this time.", 10],
        }),
        BENCH,
      );

      expect(bench.get("keep")?.reasonCode).toBe("missed_target");
      expect(bench.get("keep")?.explanation).toContain("came up short");
    });
  });

  it("offers a Hard drop as a lighter weight for felt_hard, not a stall deload", () => {
    const prescriptions = new Map(PRESCRIPTIONS);
    prescriptions.set(BENCH, {
      policy: "linear",
      kind: "deload",
      weight: 57.5,
      why: [FEEL_DROP_WHY, 2.5, "kg"],
    });
    const bench = forExercise(assemble({ prescriptions }), BENCH);
    const drop = bench.get("decrease_weight");
    expect(drop?.blocked).toBe(false);
    expect(drop?.reasonCode).toBe("felt_hard");
    expect(drop?.proposed).toMatchObject({ targetLoad: 57.5 });
    expect(drop?.explanation).not.toContain("stalled");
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

  it("offers a refresh for every accessory and for no compound", () => {
    const refreshed = assemble()
      .filter((action) => action.action === "refresh_exercise")
      .map((action) => action.exerciseId);

    expect(refreshed).toEqual([PUSHUP, CURL, PLANK, CARRY]);
  });

  it("blocks every refresh for a user who asked for the same lifts", () => {
    // No novelty preference on the input reads as `consistent`: a review
    // assembled without the profile must not rotate anything by default.
    for (const action of assemble()) {
      if (action.action !== "refresh_exercise") continue;

      expect(action.blocked).toBe(true);
      expect(action.proposed).toBeNull();
      expect(action.blockingReasons.map((reason) => reason.reasonCode)).toEqual([
        action.exerciseId === CURL ? "pain_reported" : "novelty_consistent",
      ]);
    }
  });

  it("offers the ranked candidates for a disliked accessory, best first", () => {
    const actions = assemble({
      noveltyPreference: "fresh",
      metrics: dislikedCarry(),
      refreshCandidates: new Map([[CARRY, CARRY_CANDIDATES]]),
    });
    const refresh = forExercise(actions, CARRY).get("refresh_exercise");

    expect(refresh?.blocked).toBe(false);
    expect(refresh?.blockingReasons).toEqual([]);
    expect(refresh?.reasonCode).toBe("refresh_due_disliked");
    expect(refreshProposalSchema.parse(refresh?.proposed)).toEqual({
      candidates: [
        { ...CARRY_CANDIDATES[0], why: "refresh_due_disliked" },
        { ...CARRY_CANDIDATES[1], why: "refresh_due_disliked" },
      ],
    });
    // The sentence names the exercise going out and the one coming in, because
    // that is the whole decision the reader is being asked to accept.
    expect(refresh?.explanation).toContain("Farmer Carry");
    expect(refresh?.explanation).toContain("Suitcase Carry");
  });

  it("blocks a due refresh that has nothing to offer in its place", () => {
    const actions = assemble({ noveltyPreference: "fresh", metrics: dislikedCarry() });
    const refresh = forExercise(actions, CARRY).get("refresh_exercise");

    expect(refresh?.blocked).toBe(true);
    expect(refresh?.proposed).toBeNull();
    expect(refresh?.reasonCode).toBe("no_refresh_candidates");
    expect(refresh?.blockingReasons.map((reason) => reason.reasonCode)).toEqual([
      "no_refresh_candidates",
    ]);
  });

  it("blocks a refresh on a painful exercise however fresh the user asked to be", () => {
    const actions = assemble({
      noveltyPreference: "experimental",
      refreshCandidates: new Map([[CURL, CARRY_CANDIDATES]]),
    });
    const refresh = forExercise(actions, CURL).get("refresh_exercise");

    expect(refresh?.blocked).toBe(true);
    expect(refresh?.proposed).toBeNull();
    expect(refresh?.reasonCode).toBe("pain_reported");
  });

  it("offers a refresh on tenure alone once the level's threshold is reached", () => {
    const actions = assemble({
      noveltyPreference: "balanced",
      metrics: withCarrySignals({ tenureCycles: TENURE_THRESHOLDS.balanced }),
      refreshCandidates: new Map([[CARRY, CARRY_CANDIDATES]]),
    });
    const refresh = forExercise(actions, CARRY).get("refresh_exercise");

    expect(refresh?.blocked).toBe(false);
    expect(refresh?.reasonCode).toBe("refresh_due_tenure");
    expect(refresh?.explanation).toContain("3 cycles");
  });

  it("counts the sessions a skip was measured against, skips included", () => {
    // Two skips out of the two sessions that planned it: the metrics envelope
    // reports the sessions that WORKED it, so the classifier has to add the
    // skips back or a skipped exercise could never pass its own test.
    const actions = assemble({
      noveltyPreference: "balanced",
      metrics: withCarrySignals({ skippedSessions: 2 }),
      refreshCandidates: new Map([[CARRY, CARRY_CANDIDATES]]),
    });
    const refresh = forExercise(actions, CARRY).get("refresh_exercise");

    expect(refresh?.blocked).toBe(false);
    expect(refresh?.reasonCode).toBe("refresh_due_skipped");
  });
});

/** Two ranked replacements for the carry, as the service would hand them over. */
const CARRY_CANDIDATES = [
  {
    exerciseId: SLED,
    name: "Suitcase Carry",
    sets: 3,
    repMin: 10,
    repMax: 10,
    source: "inspiration",
  },
  {
    exerciseId: ROPE,
    name: "Overhead Carry",
    sets: 3,
    repMin: 10,
    repMax: 10,
    source: "catalog",
  },
] as const satisfies readonly RankedRefreshCandidate[];

/** The same review with the carry's refresh signals changed. */
function withCarrySignals(signals: Partial<ReviewExerciseMetrics>): ReviewMetrics {
  const base = metrics();

  return {
    ...base,
    exercises: base.exercises.map((exercise) =>
      exercise.exerciseId === CARRY ? { ...exercise, ...signals } : exercise,
    ),
  };
}

function dislikedCarry(): ReviewMetrics {
  return withCarrySignals({ disliked: true });
}

/**
 * 5/3/1's second week, exactly as the engine writes it: a heavier top set for
 * fewer reps because of which week it is, not because anything was earned.
 */
const WAVE_WEEK_TWO: Prescription = {
  policy: "wave",
  kind: "up",
  weight: 90,
  reps: 3,
  why: [
    "Wave week {0}: ramp {1} of the training max, then {2} {3} for {4}+ reps.",
    2,
    "70 % then 80 %",
    90,
    "kg",
    3,
  ],
};

/** The wave's fourth week, which takes weight off on the calendar. */
const WAVE_LIGHT_WEEK: Prescription = {
  policy: "wave",
  kind: "deload",
  weight: 60,
  reps: 5,
  why: [
    "Week {0} is the light week: {1} {2} for {3} reps, then the wave starts again.",
    4,
    60,
    "kg",
    5,
  ],
};

/** The reviewed cycle reduced to one lift on 5/3/1, with its own review row. */
function assembleWave(
  prescription: Prescription,
  options: { stalled?: boolean } = {},
): AllowedActionView[] {
  const bench = planned({
    exerciseId: BENCH,
    name: "Barbell Bench Press",
    progressionStrategy: "wave_531",
    repMin: 5,
    repMax: 5,
    targetLoad: 85,
  });

  return assemble({
    prescriptions: new Map([[BENCH, prescription]]),
    metrics: {
      ...metrics(),
      stalls: options.stalled === true ? [BENCH] : [],
      painExercises: [],
      exercises: [
        exerciseMetrics({
          exerciseId: BENCH,
          name: bench.name,
          stallCount: options.stalled === true ? 3 : 0,
        }),
      ],
    },
    cycle: {
      cycleId: uuid(99),
      title: "Wave block",
      startsOn: "2026-08-24",
      unit: "kg",
      days: [
        {
          workoutDayId: dayId(0),
          dayIndex: 0,
          name: "Workout 0",
          isRest: false,
          estimatedMinutes: 45,
          groups: [],
          exercises: [bench],
        },
      ],
    },
  });
}

describe("a rule whose steps arrive on the calendar", () => {
  it("offers no progression change for a wave's next week", () => {
    const actions = assembleWave(WAVE_WEEK_TWO);
    const bench = forExercise(actions, BENCH);

    expect(unblockedKinds(actions, BENCH)).toEqual([
      "keep",
      "substitute_exercise",
      "no_change",
    ]);
    expect(bench.get("keep")?.reasonCode).toBe("no_change_needed");
    // The plan's own targets, because the week is derived from the sessions
    // logged when the workout is prescribed rather than stored by the review.
    expect(bench.get("keep")?.proposed).toEqual(bench.get("keep")?.current);
    expect(
      bench.get("increase_weight")?.blockingReasons.map((reason) => reason.reasonCode),
    ).toContain("no_change_needed");
  });

  it("does not read a scheduled light week as a stall", () => {
    const actions = assembleWave(WAVE_LIGHT_WEEK, { stalled: true });
    const bench = forExercise(actions, BENCH);

    expect(bench.get("keep")?.blocked).toBe(false);
    expect(bench.get("keep")?.reasonCode).toBe("no_change_needed");
    expect(
      bench.get("decrease_weight")?.blockingReasons.map((reason) => reason.reasonCode),
    ).toContain("no_change_needed");
    // Three sessions short of the top set is three sessions of 5/3/1, not a
    // stall: the rule repeats a week rather than ordering a deload for it.
    expect(bench.get("change_rep_range")?.blocked).toBe(true);
    expect(bench.get("change_rep_range")?.reasonCode).toBe("rep_range_unchanged");
    expect(bench.get("substitute_exercise")?.reasonCode).toBe("no_change_needed");
    // Offered moves explain why they stand rather than reading as refused.
    expect(bench.get("substitute_exercise")?.explanation).toContain("calls for a swap");
    expect(bench.get("keep")?.explanation).toContain("targets stay as they are");
    expect(
      bench
        .get("decrease_weight")
        ?.blockingReasons.find((reason) => reason.reasonCode === "no_change_needed")
        ?.explanation,
    ).toBe("Nothing in this cycle calls for that change.");
  });
});

describe("nearestRestDayIndex", () => {
  function schedule(length: number, rests: number[]): ReviewCycleDay[] {
    return Array.from({ length }, (_, dayIndex) => ({
      workoutDayId: `day-${String(dayIndex)}`,
      dayIndex,
      name: null,
      isRest: rests.includes(dayIndex),
      estimatedMinutes: null,
      groups: [],
      exercises: [],
    }));
  }

  it("keeps a fourteen-day cycle's two halves", () => {
    expect(nearestRestDayIndex(schedule(14, [2, 7]), 5)).toBe(2);
    expect(nearestRestDayIndex(schedule(14, [2, 7]), 8)).toBe(7);
  });

  it("treats a twelve-day cycle's lead-in as its own week", () => {
    // Offsets 0-4 are the lead-in (Wednesday to Sunday), 5-11 the full week.
    expect(nearestRestDayIndex(schedule(12, [5]), 4)).toBeNull();
    expect(nearestRestDayIndex(schedule(12, [1, 5]), 4)).toBe(1);
    expect(nearestRestDayIndex(schedule(12, [1, 5]), 6)).toBe(5);
  });

  it("counts a seventeen-day cycle's weeks back from its last day", () => {
    // Lead-in 0-2, then 3-9 and 10-16.
    expect(nearestRestDayIndex(schedule(17, [2, 9, 16]), 3)).toBe(9);
    expect(nearestRestDayIndex(schedule(17, [2, 9, 16]), 10)).toBe(16);
  });

  it("finds nothing outside the cycle", () => {
    expect(nearestRestDayIndex(schedule(12, [5]), 12)).toBeNull();
  });
});
