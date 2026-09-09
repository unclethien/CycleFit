import { describe, expect, it } from "vitest";

import type {
  PlanCandidate,
  PlanDraftDay,
  PlanDraftExercise,
  PlanDraftPayload,
  PlannerProfile,
  PreviousCyclePromptData,
} from "@/domain/planning/contract";
import { FakeGateway } from "@/server/ai/gateway/fake-gateway";
import {
  validateNextCycle,
  type NextCycleContext,
  type PreviousCycleForGates,
  type ReviewAction,
} from "@/domain/planning/validate-next-cycle";
import type { GateError, GateId } from "@/domain/planning/validate-first-cycle";
import { CYCLE_DAY_COUNT } from "@/lib/cycles/plan-input";
import { PLAN_DRAFT_SCHEMA_VERSION } from "@/domain/planning/contract";

/**
 * A reviewed fortnight, its engine-approved moves, and one draft per way of
 * disobeying them.
 *
 * Every rejecting fixture starts from the compliant draft and changes one
 * thing, so a case proves which rule caught it rather than that something did.
 * The compliant draft passing first is what makes the rest meaningful: a
 * validator that refused everything would satisfy each failure case on its own.
 */

/** A Monday, so the Mondays and Thursdays of the fortnight are 0, 3, 7 and 10. */
const STARTS_ON = "2026-09-07";
const MONDAY = 1;
const THURSDAY = 4;
const TRAINING_OFFSETS = [0, 3, 7, 10];

const BENCH: PlanCandidate = {
  exerciseId: "00000000-0000-4000-8000-000000000001",
  name: "Barbell Bench Press",
  modality: "strength",
  laterality: "bilateral",
  difficulty: "beginner",
  patternSlug: "horizontal-push",
  equipmentSlug: "barbell",
};

const ROW: PlanCandidate = {
  exerciseId: "00000000-0000-4000-8000-000000000002",
  name: "Barbell Row",
  modality: "strength",
  laterality: "bilateral",
  difficulty: "beginner",
  patternSlug: "horizontal-pull",
  equipmentSlug: "barbell",
};

const PLANK: PlanCandidate = {
  exerciseId: "00000000-0000-4000-8000-000000000003",
  name: "Front Plank",
  modality: "isometric",
  laterality: "bilateral",
  difficulty: "beginner",
  patternSlug: "anti-extension",
  equipmentSlug: "bodyweight",
};

const SIDE_PLANK: PlanCandidate = {
  exerciseId: "00000000-0000-4000-8000-000000000004",
  name: "Side Plank",
  modality: "isometric",
  laterality: "unilateral",
  difficulty: "beginner",
  patternSlug: "anti-lateral-flexion",
  equipmentSlug: "bodyweight",
};

const PROFILE: PlannerProfile = {
  goal: "Build strength",
  experience: "intermediate",
  availableDays: [MONDAY, THURSDAY],
  workoutsPerWeek: 2,
  maxWorkoutMinutes: 90,
  effortScale: "rir",
  noveltyPreference: "balanced",
  unitSystem: "metric",
  restrictions: [],
};

/** The engine raised the bench; everything else holds where it was. */
const BENCH_UP: ReviewAction = {
  id: "00000000-0000-4000-a000-000000000001",
  action: "increase_weight",
  exerciseId: BENCH.exerciseId,
  workoutDayId: null,
  blocked: false,
  proposed: {
    sets: 3,
    repMin: 8,
    repMax: 12,
    targetLoad: 62.5,
    targetDurationSeconds: null,
  },
};

/**
 * A hold whose bundle names no set count, as the assembler writes one for a row
 * whose sets differ day to day. Its two draft rows must therefore keep their
 * own day's set count rather than share one.
 */
const ROW_HELD: ReviewAction = {
  id: "00000000-0000-4000-a000-000000000002",
  action: "keep",
  exerciseId: ROW.exerciseId,
  workoutDayId: null,
  blocked: false,
  proposed: {
    sets: null,
    repMin: 10,
    repMax: 15,
    targetLoad: 40,
    targetDurationSeconds: null,
  },
};

const PLANK_HELD: ReviewAction = {
  id: "00000000-0000-4000-a000-000000000003",
  action: "keep",
  exerciseId: PLANK.exerciseId,
  workoutDayId: null,
  blocked: false,
  proposed: {
    sets: 3,
    repMin: null,
    repMax: null,
    targetLoad: null,
    targetDurationSeconds: 30,
  },
};

/** A substitution proposes no numbers: which exercise replaces this one is not
 * the engine's decision. */
const PLANK_SUBSTITUTE: ReviewAction = {
  id: "00000000-0000-4000-a000-000000000004",
  action: "substitute_exercise",
  exerciseId: PLANK.exerciseId,
  workoutDayId: null,
  blocked: false,
  proposed: null,
};

/** Offered and refused: two sessions is not enough history for more volume. */
const BENCH_MORE_SETS: ReviewAction = {
  id: "00000000-0000-4000-a000-000000000005",
  action: "increase_sets",
  exerciseId: BENCH.exerciseId,
  workoutDayId: null,
  blocked: true,
  proposed: {
    sets: 4,
    repMin: 8,
    repMax: 12,
    targetLoad: 60,
    targetDurationSeconds: null,
  },
};

const ACTIONS: ReviewAction[] = [
  BENCH_UP,
  ROW_HELD,
  PLANK_HELD,
  PLANK_SUBSTITUTE,
  BENCH_MORE_SETS,
];

/**
 * The reviewed cycle: four training days across two weekdays, one exercise
 * whose set count differs between them, and one that is trained once.
 */
const PREVIOUS: PreviousCycleForGates = {
  unit: "kg",
  days: Array.from({ length: CYCLE_DAY_COUNT }, (_unused, dayOffset) => {
    if (!TRAINING_OFFSETS.includes(dayOffset))
      return { dayOffset, isRest: true, exercises: [] };

    const bench = {
      exerciseId: BENCH.exerciseId,
      sets: 3,
      repMin: 8,
      repMax: 12,
      targetDurationSeconds: null,
      targetLoadKg: 60,
    };
    const monday = dayOffset % 7 === 0;
    const row = {
      exerciseId: ROW.exerciseId,
      sets: monday ? 3 : 4,
      repMin: 10,
      repMax: 15,
      targetDurationSeconds: null,
      targetLoadKg: 40,
    };
    const plank = {
      exerciseId: PLANK.exerciseId,
      sets: 3,
      repMin: null,
      repMax: null,
      targetDurationSeconds: 30,
      targetLoadKg: null,
    };

    return {
      dayOffset,
      isRest: false,
      exercises: dayOffset === 0 ? [bench, row, plank] : [bench, row],
    };
  }),
};

function repRow(overrides: Partial<PlanDraftExercise> = {}): PlanDraftExercise {
  return {
    exerciseId: BENCH.exerciseId,
    allowedActionId: BENCH_UP.id,
    sets: 3,
    repMin: 8,
    repMax: 12,
    targetDurationSeconds: null,
    targetRir: 2,
    targetRpe: null,
    restSeconds: 120,
    progressionStrategy: "double_progression",
    sourceType: "progression",
    explanation: "Same range, a little more on the bar.",
    ...overrides,
  };
}

function holdRow(overrides: Partial<PlanDraftExercise> = {}): PlanDraftExercise {
  return repRow({
    exerciseId: PLANK.exerciseId,
    allowedActionId: PLANK_HELD.id,
    repMin: null,
    repMax: null,
    targetDurationSeconds: 30,
    // A timed variant records no effort at all.
    targetRir: null,
    restSeconds: 60,
    progressionStrategy: "time_progression",
    sourceType: "established",
    explanation: "Hold the same time again.",
    ...overrides,
  });
}

function rowRow(overrides: Partial<PlanDraftExercise> = {}): PlanDraftExercise {
  return repRow({
    exerciseId: ROW.exerciseId,
    allowedActionId: ROW_HELD.id,
    repMin: 10,
    repMax: 15,
    sourceType: "established",
    explanation: "Same pull, same targets.",
    ...overrides,
  });
}

/** The draft the engine's own decisions add up to. */
function compliantDays(): PlanDraftDay[] {
  return Array.from({ length: CYCLE_DAY_COUNT }, (_unused, dayOffset) => {
    if (!TRAINING_OFFSETS.includes(dayOffset))
      return { dayOffset, name: "Rest", isRest: true, exercises: [] };

    const monday = dayOffset % 7 === 0;

    return {
      dayOffset,
      name: monday ? "Full body A" : "Full body B",
      isRest: false,
      exercises: [
        repRow(),
        rowRow(monday ? {} : { sets: 4 }),
        ...(dayOffset === 0 ? [holdRow()] : []),
      ],
    };
  });
}

function draft(days?: PlanDraftDay[]): PlanDraftPayload {
  return {
    schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
    cycleTitle: "Next cycle",
    summary: "The same two days, one heavier press.",
    warnings: [],
    days: days ?? compliantDays(),
  };
}

/** The compliant draft with one day's exercises replaced. */
function withDay(dayOffset: number, exercises: PlanDraftExercise[]): PlanDraftPayload {
  const days = compliantDays();
  const day = days[dayOffset];
  if (!day) throw new Error(`No day at offset ${String(dayOffset)}.`);
  days[dayOffset] = { ...day, exercises };
  return draft(days);
}

let idCounter = 0;

function context(overrides: Partial<NextCycleContext> = {}): NextCycleContext {
  idCounter = 0;

  return {
    startsOn: STARTS_ON,
    profile: PROFILE,
    candidatesById: new Map(
      [BENCH, ROW, PLANK, SIDE_PLANK].map((candidate) => [
        candidate.exerciseId,
        candidate,
      ]),
    ),
    userEquipmentSlugs: new Set(["barbell", "bodyweight"]),
    restrictedPatternSlugs: new Set(),
    restrictedExerciseIds: new Set(),
    newId: () => {
      idCounter += 1;
      return `00000000-0000-4000-9000-${String(idCounter).padStart(12, "0")}`;
    },
    actions: ACTIONS,
    previous: PREVIOUS,
    ...overrides,
  };
}

/** The compliant draft with every row of the barbell row naming no action. */
function withoutRowActions(): PlanDraftPayload {
  return draft(
    compliantDays().map((day) => ({
      ...day,
      exercises: day.exercises.map((exercise) =>
        exercise.exerciseId === ROW.exerciseId
          ? { ...exercise, allowedActionId: null }
          : exercise,
      ),
    })),
  );
}

/** A review that issued nothing for the barbell row. */
function rowActionsWithheld(): NextCycleContext {
  return context({
    actions: ACTIONS.filter((action) => action.exerciseId !== ROW.exerciseId),
  });
}

function errorsOf(payload: PlanDraftPayload, ctx = context()): GateError[] {
  const result = validateNextCycle(payload, ctx);
  return result.ok ? [] : result.errors;
}

function gatesOf(payload: PlanDraftPayload, ctx = context()): GateId[] {
  return [...new Set(errorsOf(payload, ctx).map((error) => error.gate))].sort();
}

describe("validateNextCycle", () => {
  it("accepts a draft that enacts exactly what the review offered", () => {
    const result = validateNextCycle(draft(), context());

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.days).toHaveLength(CYCLE_DAY_COUNT);
    expect(result.warnings).toEqual([]);
  });

  it("keeps a held target at its own day's value", () => {
    // The hold proposes no set count, so a Thursday keeps its own four sets
    // rather than borrowing the Monday's three.
    const errors = errorsOf(withDay(3, [repRow(), rowRow({ sets: 3 })]));

    expect(errors).toHaveLength(1);
    expect(errors[0]?.gate).toBe(11);
    expect(errors[0]?.path).toBe("days[3].exercises[1].sets");
  });

  it("carries an exercise the review offered nothing for at last cycle's values", () => {
    // Every action for the row blocked or none issued: the row names no action
    // on any of its days and is held exactly where it was.
    expect(errorsOf(withoutRowActions(), rowActionsWithheld())).toEqual([]);
  });

  it("refuses moving a target on an exercise the review offered nothing for", () => {
    const moved = withoutRowActions();
    const row = moved.days[0]?.exercises[1];
    if (!row) throw new Error("fixture lost its row");
    row.sets = 4;
    const errors = errorsOf(moved, rowActionsWithheld());

    expect(errors).toHaveLength(1);
    expect(errors[0]?.gate).toBe(11);
    expect(errors[0]?.path).toBe("days[0].exercises[1].sets");
  });

  it("refuses a target above what the named action proposes", () => {
    const errors = errorsOf(withDay(0, [repRow({ sets: 4 }), rowRow(), holdRow()]));

    expect(errors).toHaveLength(1);
    expect(errors[0]?.gate).toBe(11);
    expect(errors[0]?.path).toBe("days[0].exercises[0].sets");
    expect(errors[0]?.message).toContain(BENCH.exerciseId);
  });

  it("refuses a rep range the action never proposed", () => {
    const errors = errorsOf(withDay(0, [repRow(), rowRow({ repMax: 20 }), holdRow()]));

    expect(errors).toHaveLength(1);
    expect(errors[0]?.gate).toBe(11);
    expect(errors[0]?.path).toBe("days[0].exercises[1].repMax");
  });

  it("refuses a target neither the action nor the previous cycle named", () => {
    // The pull was prescribed as "up to fifteen" with no floor, and the hold
    // proposes none either; the draft's ten is a number the model chose.
    const openRange: ReviewAction = {
      ...ROW_HELD,
      proposed: {
        sets: null,
        repMin: null,
        repMax: 15,
        targetLoad: 40,
        targetDurationSeconds: null,
      },
    };
    const errors = errorsOf(
      draft(),
      context({
        actions: ACTIONS.map((action) =>
          action.id === ROW_HELD.id ? openRange : action,
        ),
        previous: {
          ...PREVIOUS,
          days: PREVIOUS.days.map((day) => ({
            ...day,
            exercises: day.exercises.map((exercise) =>
              exercise.exerciseId === ROW.exerciseId
                ? { ...exercise, repMin: null }
                : exercise,
            ),
          })),
        },
      }),
    );

    expect(errors).toHaveLength(TRAINING_OFFSETS.length);
    expect(errors[0]?.gate).toBe(11);
    expect(errors[0]?.path).toBe("days[0].exercises[1].repMin");
  });

  it("refuses an action id this review never issued", () => {
    const errors = errorsOf(
      withDay(0, [
        repRow({ allowedActionId: "00000000-0000-4000-a000-0000000000ff" }),
        rowRow(),
        holdRow(),
      ]),
    );

    expect(errors).toHaveLength(1);
    expect(errors[0]?.gate).toBe(12);
    expect(errors[0]?.path).toBe("days[0].exercises[0].allowedActionId");
  });

  it("refuses an action issued for another exercise", () => {
    const errors = errorsOf(
      withDay(0, [repRow({ allowedActionId: ROW_HELD.id }), rowRow(), holdRow()]),
    );

    expect(errors).toHaveLength(1);
    expect(errors[0]?.gate).toBe(12);
    expect(errors[0]?.path).toBe("days[0].exercises[0].allowedActionId");
  });

  it("refuses an action the review blocked", () => {
    const errors = errorsOf(
      withDay(0, [
        repRow({ allowedActionId: BENCH_MORE_SETS.id, sets: 4 }),
        rowRow(),
        holdRow(),
      ]),
    );

    expect(errors).toHaveLength(1);
    expect(errors[0]?.gate).toBe(12);
    expect(errors[0]?.path).toBe("days[0].exercises[0].allowedActionId");
  });

  it("refuses one decision enacted twice on a day", () => {
    const errors = errorsOf(withDay(0, [repRow(), rowRow(), holdRow(), repRow()]));

    expect(errors).toHaveLength(1);
    expect(errors[0]?.gate).toBe(12);
    expect(errors[0]?.path).toBe("days[0].exercises[3].allowedActionId");
  });

  it("accepts a replacement where the review offered a substitution", () => {
    const result = validateNextCycle(
      withDay(0, [
        repRow(),
        rowRow(),
        holdRow({
          exerciseId: SIDE_PLANK.exerciseId,
          allowedActionId: null,
          sets: 3,
          explanation: "A side hold instead, while the front plank settles.",
        }),
      ]),
      context(),
    );

    expect(result.ok).toBe(true);
  });

  it("refuses a new exercise no substitution authorised", () => {
    const replacement = withDay(0, [
      repRow(),
      rowRow(),
      holdRow({
        exerciseId: SIDE_PLANK.exerciseId,
        allowedActionId: null,
        explanation: "A side hold nobody offered.",
      }),
    ]);
    const withoutSubstitution = context({
      actions: ACTIONS.filter((action) => action.id !== PLANK_SUBSTITUTE.id),
    });
    const errors = errorsOf(replacement, withoutSubstitution);

    expect(errors).toHaveLength(1);
    expect(errors[0]?.gate).toBe(11);
    expect(errors[0]?.path).toBe("days[0].exercises[2].allowedActionId");
  });

  it("refuses a replacement that keeps the exercise it claims to replace", () => {
    const errors = errorsOf(
      withDay(0, [
        repRow(),
        rowRow(),
        holdRow(),
        holdRow({
          exerciseId: SIDE_PLANK.exerciseId,
          allowedActionId: null,
          explanation: "Extra volume dressed as a substitution.",
        }),
      ]),
    );

    expect(errors).toHaveLength(1);
    expect(errors[0]?.gate).toBe(11);
    expect(errors[0]?.path).toBe("days[0].exercises[3].allowedActionId");
  });

  it("refuses a replacement that carries more than the row it replaces", () => {
    const errors = errorsOf(
      withDay(0, [
        repRow(),
        rowRow(),
        holdRow({
          exerciseId: SIDE_PLANK.exerciseId,
          allowedActionId: null,
          sets: 4,
          explanation: "A side hold, with a set the engine never awarded.",
        }),
      ]),
    );

    expect(errors).toHaveLength(1);
    expect(errors[0]?.gate).toBe(11);
    expect(errors[0]?.path).toBe("days[0].exercises[2].sets");
  });

  it("refuses an inspiration exercise outright", () => {
    const errors = errorsOf(
      withDay(0, [repRow({ sourceType: "inspiration" }), rowRow(), holdRow()]),
    );

    expect(errors).toHaveLength(1);
    expect(errors[0]?.gate).toBe(13);
    expect(errors[0]?.path).toBe("days[0].exercises[0].sourceType");
  });

  it("reports only the first-cycle gates when the draft is not a plan at all", () => {
    // An exercise from outside the pool, carrying a set count no action
    // authorised: the caller gets the reason it can act on rather than both
    // walls at once.
    const outsidePool = withDay(0, [
      repRow({ exerciseId: "00000000-0000-4000-8000-0000000000ff", sets: 9 }),
    ]);

    expect(gatesOf(outsidePool)).toEqual([3]);
  });
});

/**
 * The reviewed cycle as the prompt carries it, built from the same rows the
 * gates judge so that the two doubles and the gates cannot drift apart
 * unnoticed: what the fake gateway answers from this block must be what the
 * gates accept.
 */
function previousCyclePrompt(): PreviousCyclePromptData {
  const names = new Map(
    [BENCH, ROW, PLANK, SIDE_PLANK].map((candidate) => [
      candidate.exerciseId,
      candidate.name,
    ]),
  );

  return {
    days: compliantDays().map((day) => ({
      dayOffset: day.dayOffset,
      name: day.name,
      isRest: day.isRest,
      groups: [],
      exercises: day.exercises.map((exercise) => ({
        exerciseId: exercise.exerciseId,
        name: names.get(exercise.exerciseId) ?? exercise.exerciseId,
        sets: exercise.sets,
        repMin: exercise.repMin,
        repMax: exercise.repMax,
        targetDurationSeconds: exercise.targetDurationSeconds,
        targetRir: exercise.targetRir,
        targetRpe: exercise.targetRpe,
        restSeconds: exercise.restSeconds,
        progressionStrategy: exercise.progressionStrategy,
        groupId: null,
        status: "hold",
        offeredActions: ACTIONS.filter(
          (action) => !action.blocked && action.exerciseId === exercise.exerciseId,
        ).map((action) => ({
          id: action.id,
          kind: action.action,
          proposed:
            action.proposed === null
              ? null
              : {
                  sets: action.proposed.sets,
                  repMin: action.proposed.repMin,
                  repMax: action.proposed.repMax,
                  targetDurationSeconds: action.proposed.targetDurationSeconds,
                },
        })),
      })),
    })),
  };
}

describe("the fake gateway against the review gates", () => {
  it("answers a review-mode draft the gates accept", async () => {
    const result = await new FakeGateway().generateWorkoutPlan({
      userId: "00000000-0000-4000-8000-0000000000aa",
      cycleReviewId: "00000000-0000-4000-8000-0000000000bb",
      startsOn: STARTS_ON,
      profile: PROFILE,
      candidates: [BENCH, ROW, PLANK, SIDE_PLANK],
      allowedActions: ACTIONS.filter((action) => !action.blocked).map((action) => ({
        id: action.id,
        exerciseId: action.exerciseId ?? "",
        kind: action.action,
        description: action.action,
      })),
      review: {
        window: { startsOn: "2026-08-24", endsOn: "2026-09-06" },
        adherencePct: 100,
        setCompletionPct: 100,
        completedWorkouts: 4,
        scheduledWorkouts: 4,
        records: 0,
        missingData: [],
        previousCycle: previousCyclePrompt(),
      },
    });

    expect(result.outcome).toBe("ok");
    if (result.outcome !== "ok") return;

    const gated = validateNextCycle(result.data, context());
    expect(gated.ok ? [] : gated.errors).toEqual([]);
  });
});
