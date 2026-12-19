import { describe, expect, it } from "vitest";

import type {
  PlanCandidate,
  PlanDraftDay,
  PlanDraftExercise,
  PlanDraftPayload,
  PlannerProfile,
  PreviousCyclePromptData,
} from "@/domain/planning/contract";
import { cardioRow } from "@/domain/planning/cardio-block";
import { foldFortnight } from "@/domain/planning/mirror-week";
import { FakeGateway } from "@/server/ai/gateway/fake-gateway";
import {
  validateNextCycle,
  type NextCycleContext,
  type NextCycleInspirationOffer,
  type NextCycleRefreshOffer,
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

/** Approved in the inspiration inbox, so it is in the pool but not in the cycle. */
const SLED: PlanCandidate = {
  exerciseId: "00000000-0000-4000-8000-000000000005",
  name: "Sled Push",
  modality: "strength",
  laterality: "bilateral",
  difficulty: "beginner",
  patternSlug: "carry",
  equipmentSlug: "bodyweight",
};

/** Approved too, and measured in minutes rather than repetitions. */
const JUMP_ROPE: PlanCandidate = {
  exerciseId: "00000000-0000-4000-8000-000000000006",
  name: "Jump Rope",
  modality: "cardio",
  laterality: "bilateral",
  difficulty: "beginner",
  patternSlug: "conditioning",
  equipmentSlug: "bodyweight",
};

/** Listed by a refresh offer, so it is in the pool but not in the cycle. */
const CHEST_SUPPORTED_ROW: PlanCandidate = {
  exerciseId: "00000000-0000-4000-8000-000000000007",
  name: "Chest-Supported Row",
  modality: "strength",
  laterality: "bilateral",
  difficulty: "beginner",
  patternSlug: "horizontal-pull",
  equipmentSlug: "barbell",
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

/**
 * The review's one cycle-scope inspiration decision, and the exercise it
 * approved at the targets it clamped them to.
 */
const INSPIRATION_ACTION_ID = "00000000-0000-4000-a000-000000000006";

const INSPIRATION_OFFER: NextCycleInspirationOffer = {
  actionId: INSPIRATION_ACTION_ID,
  exercises: new Map([
    [SLED.exerciseId, { sets: 2, repMin: 8, repMax: 12 }],
    [JUMP_ROPE.exerciseId, { sets: 2, repMin: 8, repMax: 12 }],
  ]),
};

/** The same decision as the review stores it: cycle scope, so no exercise. */
const INSPIRATION_ACTION: ReviewAction = {
  id: INSPIRATION_ACTION_ID,
  action: "introduce_inspiration_exercise",
  exerciseId: null,
  workoutDayId: null,
  blocked: false,
  proposed: null,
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

/** The row that adds the approved exercise exactly as the offer states it. */
function inspirationRow(overrides: Partial<PlanDraftExercise> = {}): PlanDraftExercise {
  return repRow({
    exerciseId: SLED.exerciseId,
    allowedActionId: INSPIRATION_ACTION_ID,
    sets: 2,
    repMin: 8,
    repMax: 12,
    restSeconds: 90,
    sourceType: "inspiration",
    explanation: "The sled push you approved from your inbox, to try twice.",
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
      [BENCH, ROW, PLANK, SIDE_PLANK, SLED, JUMP_ROPE, CHEST_SUPPORTED_ROW].map(
        (candidate) => [candidate.exerciseId, candidate],
      ),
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

  describe("a heavier hold's keep that restates the time", () => {
    // The review's keep for a hold done with more weight proposes the time it
    // builds back up from, against the 30 s the plan carried.
    const PLANK_REBUILT: ReviewAction = {
      ...PLANK_HELD,
      current: { ...PLANK_HELD.proposed!, targetDurationSeconds: 30 },
      proposed: { ...PLANK_HELD.proposed!, targetDurationSeconds: 25 },
    };
    const rebuilt = () =>
      context({
        actions: ACTIONS.map((action) =>
          action.id === PLANK_HELD.id ? PLANK_REBUILT : action,
        ),
      });

    it("accepts a draft that carries the new time under the keep", () => {
      const payload = withDay(0, [
        repRow(),
        rowRow(),
        holdRow({ targetDurationSeconds: 25, sourceType: "progression" }),
      ]);

      expect(errorsOf(payload, rebuilt())).toEqual([]);
    });

    it("refuses a stale hold time when the draft omits the review decision", () => {
      const payload = withDay(0, [
        repRow(),
        rowRow(),
        holdRow({ allowedActionId: null }),
      ]);
      expect(errorsOf(payload, rebuilt())).toMatchObject([
        { gate: 12, path: "days[0].exercises[2].allowedActionId" },
      ]);
    });

    it("refuses the old time under the keep that restated it", () => {
      const errors = errorsOf(draft(), rebuilt());

      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({
        gate: 11,
        path: "days[0].exercises[2].targetDurationSeconds",
      });
    });
  });

  describe("an exercise trained on two days at different set counts", () => {
    /*
     * The review writes one action per exercise from its first appearance, so
     * a hold's bundle states Monday's three sets and says so in `current` too:
     * three sets is what the action leaves alone, not a number it hands out.
     */
    const ROW_KEPT: ReviewAction = {
      ...ROW_HELD,
      current: {
        sets: 3,
        repMin: 10,
        repMax: 15,
        targetLoad: 40,
        targetDurationSeconds: null,
      },
      proposed: {
        sets: 3,
        repMin: 10,
        repMax: 15,
        targetLoad: 40,
        targetDurationSeconds: null,
      },
    };

    const keptContext = (overrides: Partial<NextCycleContext> = {}) =>
      context({
        actions: ACTIONS.map((action) =>
          action.id === ROW_HELD.id ? ROW_KEPT : action,
        ),
        ...overrides,
      });

    it("holds each day to its own count under a keep action", () => {
      expect(errorsOf(draft(), keptContext())).toEqual([]);
    });

    it("refuses a Thursday that changes its own count", () => {
      const errors = errorsOf(
        withDay(3, [repRow(), rowRow({ sets: 5 })]),
        keptContext(),
      );

      expect(errors).toHaveLength(1);
      expect(errors[0]?.gate).toBe(11);
      expect(errors[0]?.path).toBe("days[3].exercises[1].sets");
    });

    it("refuses a Thursday that borrows the Monday's count", () => {
      const errors = errorsOf(
        withDay(3, [repRow(), rowRow({ sets: 3 })]),
        keptContext(),
      );

      expect(errors).toHaveLength(1);
      expect(errors[0]?.gate).toBe(11);
      expect(errors[0]?.path).toBe("days[3].exercises[1].sets");
    });

    it("still moves the target the action moves and holds the counts", () => {
      const rowUp: ReviewAction = {
        ...ROW_KEPT,
        action: "increase_repetitions",
        proposed: { ...ROW_KEPT.proposed!, repMin: 11, repMax: 16 },
      };
      const ctx = keptContext({
        actions: ACTIONS.map((action) => (action.id === ROW_HELD.id ? rowUp : action)),
      });
      const moved = draft(
        compliantDays().map((day) => ({
          ...day,
          exercises: day.exercises.map((exercise) =>
            exercise.exerciseId === ROW.exerciseId
              ? {
                  ...exercise,
                  repMin: 11,
                  repMax: 16,
                  sourceType: "progression" as const,
                }
              : exercise,
          ),
        })),
      );

      expect(errorsOf(moved, ctx)).toEqual([]);

      const heldReps = errorsOf(draft(), ctx);
      expect(heldReps.map((error) => error.path)).toContain(
        "days[0].exercises[1].repMax",
      );
    });

    it("keeps trusting the action's own number when it carries no current", () => {
      // A stored action whose `current` could not be read still proposes sets:
      // with nothing saying it leaves them alone, they are what it enacts.
      const unreadable: ReviewAction = { ...ROW_KEPT, current: null };
      const errors = errorsOf(
        draft(),
        context({
          actions: ACTIONS.map((action) =>
            action.id === ROW_HELD.id ? unreadable : action,
          ),
        }),
      );

      expect(errors.map((error) => error.path)).toEqual([
        "days[3].exercises[1].sets",
        "days[10].exercises[1].sets",
      ]);
    });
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
 * The one route a draft has to an exercise the previous cycle never carried,
 * other than a substitution.
 *
 * Every case starts from the row the offer authorises and breaks one term of
 * it, for the same reason the progression cases do: the rule is a conjunction,
 * and a validator that only ever checked the exercise id would satisfy half
 * these tests while letting a model write its own targets.
 */
describe("validateNextCycle on an exercise from the inspiration inbox", () => {
  const offered = (): NextCycleContext => context({ inspiration: INSPIRATION_OFFER });

  /** The compliant draft with the approved exercise added to one training day. */
  function withInspirationOn(
    dayOffset: number,
    overrides: Partial<PlanDraftExercise> = {},
  ): PlanDraftPayload {
    const days = compliantDays();
    const day = days[dayOffset];
    if (!day) throw new Error(`No day at offset ${String(dayOffset)}.`);
    days[dayOffset] = {
      ...day,
      exercises: [...day.exercises, inspirationRow(overrides)],
    };
    return draft(days);
  }

  it("accepts a row that adds it on the offer's own terms", () => {
    const result = validateNextCycle(withInspirationOn(0), offered());

    expect(result.ok ? [] : result.errors).toEqual([]);
  });

  it("accepts it once in each week of the fortnight", () => {
    const days = withInspirationOn(0).days;
    const second = days[7];
    if (!second) throw new Error("the fixture lost its second week");
    days[7] = { ...second, exercises: [...second.exercises, inspirationRow()] };

    expect(errorsOf(draft(days), offered())).toEqual([]);
  });

  it("refuses it when the review approved nothing from the inbox", () => {
    const errors = errorsOf(withInspirationOn(0));

    expect(errors).toHaveLength(1);
    expect(errors[0]?.gate).toBe(13);
    expect(errors[0]?.path).toBe("days[0].exercises[3].sourceType");
    expect(errors[0]?.message).toContain(SLED.exerciseId);
  });

  it("refuses an exercise the inbox never approved", () => {
    // An exercise the cycle already carries, dressed as an addition from the
    // inbox: extra volume with a source type on it.
    const errors = errorsOf(
      withInspirationOn(0, { exerciseId: BENCH.exerciseId }),
      offered(),
    );

    expect(errors).toHaveLength(1);
    expect(errors[0]?.gate).toBe(13);
    expect(errors[0]?.path).toBe("days[0].exercises[3].exerciseId");
    expect(errors[0]?.message).toContain(BENCH.exerciseId);
  });

  it("refuses a row that names another decision, or none", () => {
    for (const allowedActionId of [BENCH_UP.id, null]) {
      const errors = errorsOf(withInspirationOn(0, { allowedActionId }), offered());

      expect(errors).toHaveLength(1);
      expect(errors[0]?.gate).toBe(13);
      expect(errors[0]?.path).toBe("days[0].exercises[3].allowedActionId");
      expect(errors[0]?.message).toContain(INSPIRATION_ACTION_ID);
    }
  });

  it("refuses a set the offer did not include", () => {
    const errors = errorsOf(withInspirationOn(0, { sets: 3 }), offered());

    expect(errors).toHaveLength(1);
    expect(errors[0]?.gate).toBe(13);
    expect(errors[0]?.path).toBe("days[0].exercises[3].sets");
    expect(errors[0]?.message).toContain("at most 2 sets");
  });

  it("refuses a rep range wider than the one the review clamped", () => {
    expect(errorsOf(withInspirationOn(0, { repMin: 5 }), offered())).toMatchObject([
      { gate: 13, path: "days[0].exercises[3].repMin" },
    ]);
    expect(errorsOf(withInspirationOn(0, { repMax: 20 }), offered())).toMatchObject([
      { gate: 13, path: "days[0].exercises[3].repMax" },
    ]);
    // Reps left out altogether are not "within the range" either.
    expect(
      errorsOf(withInspirationOn(0, { repMin: null, repMax: null }), offered()).map(
        (error) => error.path,
      ),
    ).toEqual(["days[0].exercises[3].repMin", "days[0].exercises[3].repMax"]);
  });

  it("refuses a row that turns an approved exercise into a timed one", () => {
    // The offer is stated in sets and repetitions; a row that answers in
    // seconds instead is neither what was approved nor within it.
    const errors = errorsOf(
      withInspirationOn(0, {
        exerciseId: JUMP_ROPE.exerciseId,
        repMin: null,
        repMax: null,
        targetRir: null,
        targetDurationSeconds: 45,
        progressionStrategy: "time_progression",
      }),
      offered(),
    );

    expect(errors.map((error) => [error.gate, error.path])).toEqual([
      [13, "days[0].exercises[3].repMin"],
      [13, "days[0].exercises[3].repMax"],
      [13, "days[0].exercises[3].targetDurationSeconds"],
    ]);
  });

  it("refuses it twice in one week of the cycle", () => {
    const days = withInspirationOn(0).days;
    const sameWeek = days[3];
    if (!sameWeek) throw new Error("the fixture lost its second training day");
    days[3] = { ...sameWeek, exercises: [...sameWeek.exercises, inspirationRow()] };
    const errors = errorsOf(draft(days), offered());

    expect(errors).toHaveLength(1);
    expect(errors[0]?.gate).toBe(13);
    expect(errors[0]?.path).toBe("days[3].exercises[2].exerciseId");
    expect(errors[0]?.message).toContain("once a week");
  });

  it("refuses the same decision enacted twice on one day", () => {
    const days = compliantDays();
    const day = days[0];
    if (!day) throw new Error("the fixture lost its first day");
    days[0] = {
      ...day,
      exercises: [...day.exercises, inspirationRow(), inspirationRow()],
    };
    const errors = errorsOf(draft(days), offered());

    // Once per day and once per week are two rules, and a row that breaks both
    // says so twice rather than hiding one behind the other.
    expect(errors.map((error) => error.gate)).toEqual([12, 13]);
    for (const error of errors) {
      expect(error.path).toContain("days[0].exercises[4]");
    }
  });

  it("refuses an established row that claims the inspiration decision", () => {
    // The cycle-scope decision is on the review like any other, and citing it
    // on an exercise the previous cycle already carried is not adding anything.
    const errors = errorsOf(
      withDay(0, [
        repRow({ allowedActionId: INSPIRATION_ACTION_ID }),
        rowRow(),
        holdRow(),
      ]),
      context({
        actions: [...ACTIONS, INSPIRATION_ACTION],
        inspiration: INSPIRATION_OFFER,
      }),
    );

    expect(errors).toHaveLength(1);
    expect(errors[0]?.gate).toBe(12);
    expect(errors[0]?.path).toBe("days[0].exercises[0].allowedActionId");
  });

  it("leaves a substitution alone", () => {
    // The same draft, with the offer present and a swap carried out beside it:
    // the replacement still answers to gate 11, not to the inbox.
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
        inspirationRow(),
      ]),
      offered(),
    );

    expect(result.ok).toBe(true);
  });
});

/** The review's one unblocked refresh: the barbell row, and what may replace it. */
const REFRESH_ACTION_ID = "00000000-0000-4000-a000-000000000007";

/** The same decision as the review stores it, against the exercise it rotates. */
const REFRESH_ACTION: ReviewAction = {
  id: REFRESH_ACTION_ID,
  action: "refresh_exercise",
  exerciseId: ROW.exerciseId,
  workoutDayId: null,
  blocked: false,
  proposed: null,
};

const REFRESH_OFFER: NextCycleRefreshOffer = {
  actionId: REFRESH_ACTION_ID,
  exerciseId: ROW.exerciseId,
  candidates: new Map([
    [CHEST_SUPPORTED_ROW.exerciseId, { sets: 3, repMin: 10, repMax: 15 }],
    // Stored review data, which the gate does not trust to be measured in
    // repetitions just because the ranking that wrote it only offers such
    // exercises. A row may still only answer the offer as it is stated.
    [JUMP_ROPE.exerciseId, { sets: 3, repMin: 10, repMax: 15 }],
  ]),
};

/** A second offer, so a row can cite one action with the other's candidate. */
const OTHER_REFRESH_ACTION_ID = "00000000-0000-4000-a000-000000000008";

const OTHER_REFRESH_OFFER: NextCycleRefreshOffer = {
  actionId: OTHER_REFRESH_ACTION_ID,
  exerciseId: PLANK.exerciseId,
  candidates: new Map([[SLED.exerciseId, { sets: 3, repMin: 10, repMax: 15 }]]),
};

describe("validateNextCycle on an accessory refreshed for variety", () => {
  const offered = (): NextCycleContext =>
    context({ refresh: [REFRESH_OFFER, OTHER_REFRESH_OFFER] });

  /** The row the replacement is planned as: the offer's own targets, no more. */
  function refreshRow(overrides: Partial<PlanDraftExercise> = {}): PlanDraftExercise {
    return repRow({
      exerciseId: CHEST_SUPPORTED_ROW.exerciseId,
      allowedActionId: REFRESH_ACTION_ID,
      sets: 3,
      repMin: 10,
      repMax: 15,
      sourceType: "refresh",
      explanation: "The barbell row has been in your plan a while — this instead.",
      ...overrides,
    });
  }

  /**
   * The compliant draft with the row rotated out everywhere it appeared.
   *
   * Every day, because a swap that left the old exercise on one of them would
   * add volume rather than exchange it — which the gate refuses, and which the
   * accepted fixture therefore must not do. The replacement takes the offer's
   * own set count rather than the day's, since the offer is what authorises it.
   */
  function refreshed(overrides: Partial<PlanDraftExercise> = {}): PlanDraftPayload {
    return draft(
      compliantDays().map((day) => ({
        ...day,
        exercises: day.exercises.map((exercise) =>
          exercise.exerciseId === ROW.exerciseId ? refreshRow(overrides) : exercise,
        ),
      })),
    );
  }

  /** The distinct gates a draft failed, since each day fails the same way. */
  function gates(payload: PlanDraftPayload, ctx = offered()): number[] {
    return [...new Set(errorsOf(payload, ctx).map((error) => error.gate))].sort();
  }

  it("accepts the replacement on the offer's own terms", () => {
    const result = validateNextCycle(refreshed(), offered());

    expect(result.ok ? [] : result.errors).toEqual([]);
  });

  it("accepts a draft that declined the offer and kept the exercise", () => {
    // Declining is a legal answer, and the gates must not read "the offer was
    // made" as "the offer must be taken".
    expect(errorsOf(draft(), offered())).toEqual([]);
  });

  it("refuses a refresh row when the review offered none", () => {
    const errors = errorsOf(refreshed());

    expect(gates(refreshed(), context())).toEqual([13]);
    expect(errors[0]?.path).toBe("days[0].exercises[1].allowedActionId");
    expect(errors[0]?.message).toContain("not a refresh this review offers");
  });

  it("refuses a row that names another decision, or none", () => {
    for (const allowedActionId of [BENCH_UP.id, null]) {
      const errors = errorsOf(refreshed({ allowedActionId }), offered());

      expect(errors[0]?.gate).toBe(13);
      expect(errors[0]?.path).toBe("days[0].exercises[1].allowedActionId");
    }
  });

  it("refuses another offer's candidate under this offer's action", () => {
    // The candidates were ranked for the exercise being replaced, so a list
    // borrowed from another action trains another pattern entirely.
    const errors = errorsOf(refreshed({ exerciseId: SLED.exerciseId }), offered());

    expect(gates(refreshed({ exerciseId: SLED.exerciseId }))).toEqual([13]);
    expect(errors[0]?.path).toBe("days[0].exercises[1].exerciseId");
    expect(errors[0]?.message).toContain("offered in place of");
  });

  it("refuses a swap that keeps the exercise it replaces", () => {
    const days = compliantDays();
    const first = days[0];
    if (!first) throw new Error("the fixture lost its first day");
    days[0] = { ...first, exercises: [...first.exercises, refreshRow()] };
    const errors = errorsOf(draft(days), offered());

    expect(errors).toMatchObject([
      { gate: 13, path: "days[0].exercises[3].exerciseId" },
    ]);
    expect(errors[0]?.message).toContain("replaces an exercise rather than adding");
  });

  it("refuses more sets or a wider range than the candidate inherited", () => {
    expect(errorsOf(refreshed({ sets: 5 }), offered())[0]).toMatchObject({
      gate: 13,
      path: "days[0].exercises[1].sets",
    });
    expect(errorsOf(refreshed({ repMin: 6 }), offered())[0]).toMatchObject({
      gate: 13,
      path: "days[0].exercises[1].repMin",
    });
    expect(errorsOf(refreshed({ repMax: 20 }), offered())[0]).toMatchObject({
      gate: 13,
      path: "days[0].exercises[1].repMax",
    });
    // Reps left out altogether are not "within the range" either.
    expect(
      errorsOf(refreshed({ repMin: null, repMax: null }), offered())
        .filter((error) => error.path.startsWith("days[0]"))
        .map((error) => error.path),
    ).toEqual(["days[0].exercises[1].repMin", "days[0].exercises[1].repMax"]);
  });

  it("refuses a replacement planned in seconds rather than repetitions", () => {
    // The offer inherits the outgoing row's sets and repetitions, so a row that
    // answers in seconds is neither what was offered nor within it.
    const errors = errorsOf(
      refreshed({
        exerciseId: JUMP_ROPE.exerciseId,
        repMin: null,
        repMax: null,
        targetRir: null,
        targetDurationSeconds: 45,
        progressionStrategy: "time_progression",
      }),
      offered(),
    );

    expect(
      errors
        .filter((error) => error.path.startsWith("days[0]"))
        .map((error) => [error.gate, error.path]),
    ).toEqual([
      [13, "days[0].exercises[1].repMin"],
      [13, "days[0].exercises[1].repMax"],
      [13, "days[0].exercises[1].targetDurationSeconds"],
    ]);
  });

  it("refuses the same offer enacted twice on one day", () => {
    const days = refreshed().days;
    const first = days[0];
    if (!first) throw new Error("the fixture lost its first day");
    days[0] = { ...first, exercises: [...first.exercises, refreshRow()] };
    const errors = errorsOf(draft(days), offered());

    // Twice on one day is two rows for one decision (gate 12) and a second
    // exercise the day now carries twice, which is gate 13's business too.
    expect(errors[0]).toMatchObject({
      gate: 12,
      path: "days[0].exercises[3].allowedActionId",
    });
  });

  it("refuses a replacement that is not in the planning pool at all", () => {
    // Gates 3 to 5 still apply: a refresh offer widens the pool the caller
    // reads, it does not exempt a row from being in one.
    const narrow = context({
      refresh: [REFRESH_OFFER, OTHER_REFRESH_OFFER],
      candidatesById: new Map(
        [BENCH, ROW, PLANK, SIDE_PLANK].map((candidate) => [
          candidate.exerciseId,
          candidate,
        ]),
      ),
    });

    expect(gates(refreshed(), narrow)).toContain(3);
  });
});

/**
 * The reviewed cycle as the prompt carries it: the same rows the gates judge,
 * folded onto one week exactly as the service folds them, so that the two
 * doubles and the gates cannot drift apart unnoticed. What the fake gateway
 * answers from this block must be what the gates accept.
 */
function previousCyclePrompt(): PreviousCyclePromptData {
  const names = new Map(
    [BENCH, ROW, PLANK, SIDE_PLANK].map((candidate) => [
      candidate.exerciseId,
      candidate.name,
    ]),
  );

  return {
    days: foldFortnight(
      compliantDays().map((day) => ({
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
    ),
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
        inspiration: [],
        refresh: [],
        previousCycle: previousCyclePrompt(),
        previousWeeksDiffer: false,
      },
    });

    expect(result.outcome).toBe("ok");
    if (result.outcome !== "ok") return;

    const gated = validateNextCycle(result.data, context());
    expect(gated.ok ? [] : gated.errors).toEqual([]);
  });

  it("adds an approved inspiration exercise on the terms gate 13 accepts", async () => {
    const result = await new FakeGateway().generateWorkoutPlan(reviewInputWithOffer());

    expect(result.outcome).toBe("ok");
    if (result.outcome !== "ok") return;

    // Added to one day of the week the fake answers with, so the fortnight it
    // repeats that week into carries it once in each week — which is the once
    // a week the approved-exercise gate allows.
    const added = result.data.days
      .flatMap((day) => day.exercises)
      .filter((row) => row.sourceType === "inspiration");
    expect(added.map((row) => row.exerciseId)).toEqual([
      SLED.exerciseId,
      SLED.exerciseId,
    ]);

    const gated = validateNextCycle(
      result.data,
      context({ inspiration: INSPIRATION_OFFER }),
    );
    expect(gated.ok ? [] : gated.errors).toEqual([]);
  });

  it("rotates a stale accessory on the terms gate 13 accepts", async () => {
    const result = await new FakeGateway().generateWorkoutPlan(
      reviewInputWithRefresh(),
    );

    expect(result.outcome).toBe("ok");
    if (result.outcome !== "ok") return;

    const rows = result.data.days
      .flatMap((day) => day.exercises)
      .filter((row) => row.sourceType === "refresh");
    expect(new Set(rows.map((row) => row.exerciseId))).toEqual(
      new Set([CHEST_SUPPORTED_ROW.exerciseId]),
    );
    // The exercise it replaced is gone from the fortnight, not doubled up.
    expect(
      result.data.days
        .flatMap((day) => day.exercises)
        .some((row) => row.exerciseId === ROW.exerciseId),
    ).toBe(false);

    const gated = validateNextCycle(result.data, refreshContext());
    expect(gated.ok ? [] : gated.errors).toEqual([]);
  });

  it("passes the gates when it declines the offer and keeps the exercise", async () => {
    const result = await new FakeGateway({
      failWith: "refresh_declined",
    }).generateWorkoutPlan(reviewInputWithRefresh());

    expect(result.outcome).toBe("ok");
    if (result.outcome !== "ok") return;
    expect(
      result.data.days.flatMap((day) => day.exercises).map((row) => row.sourceType),
    ).not.toContain("refresh");

    const gated = validateNextCycle(result.data, refreshContext());
    expect(gated.ok ? [] : gated.errors).toEqual([]);
  });

  it("is caught by gate 13 when it rotates in an exercise nobody ranked", async () => {
    const result = await new FakeGateway({
      failWith: "forged_refresh",
    }).generateWorkoutPlan(reviewInputWithRefresh());

    expect(result.outcome).toBe("ok");
    if (result.outcome !== "ok") return;

    const gated = validateNextCycle(result.data, refreshContext());
    expect(gated.ok).toBe(false);
    if (gated.ok) return;
    expect(gated.errors.map((error) => error.gate)).toContain(13);
  });

  it("is caught by gate 13 when it forges an exercise nobody approved", async () => {
    const result = await new FakeGateway({
      failWith: "forged_inspiration",
    }).generateWorkoutPlan(reviewInputWithOffer());

    expect(result.outcome).toBe("ok");
    if (result.outcome !== "ok") return;

    const gated = validateNextCycle(
      result.data,
      context({ inspiration: INSPIRATION_OFFER }),
    );
    expect(gated.ok).toBe(false);
    if (gated.ok) return;
    expect(gated.errors.map((error) => error.gate)).toContain(13);
  });
});

/** The reviewed cycle with one exercise approved in the inbox and offered. */
function reviewInputWithOffer() {
  return {
    userId: "00000000-0000-4000-8000-0000000000aa",
    cycleReviewId: "00000000-0000-4000-8000-0000000000bb",
    startsOn: STARTS_ON,
    profile: PROFILE,
    candidates: [BENCH, ROW, PLANK, SIDE_PLANK, SLED],
    allowedActions: [
      ...ACTIONS.filter((action) => !action.blocked),
      INSPIRATION_ACTION,
    ].map((action) => ({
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
      inspiration: [
        {
          actionId: INSPIRATION_ACTION_ID,
          exerciseId: SLED.exerciseId,
          name: SLED.name,
          sets: 2,
          repMin: 8,
          repMax: 12,
        },
      ],
      refresh: [],
      previousCycle: previousCyclePrompt(),
      previousWeeksDiffer: false,
    },
  };
}

/** The gates as the review that offered the rotation states them. */
function refreshContext(): NextCycleContext {
  return context({
    refresh: [REFRESH_OFFER],
    actions: [...ACTIONS, REFRESH_ACTION],
    candidatesById: new Map(
      [BENCH, ROW, PLANK, SIDE_PLANK, SLED, CHEST_SUPPORTED_ROW].map((candidate) => [
        candidate.exerciseId,
        candidate,
      ]),
    ),
  });
}

/** The reviewed cycle with one accessory offered for rotation. */
function reviewInputWithRefresh() {
  return {
    userId: "00000000-0000-4000-8000-0000000000aa",
    cycleReviewId: "00000000-0000-4000-8000-0000000000bb",
    startsOn: STARTS_ON,
    profile: PROFILE,
    // The sled is in the pool and in nobody's candidate list, which is what the
    // forged rotation reaches for: a real exercise the review never offered.
    candidates: [BENCH, ROW, PLANK, SIDE_PLANK, CHEST_SUPPORTED_ROW, SLED],
    allowedActions: [
      ...ACTIONS.filter((action) => !action.blocked),
      REFRESH_ACTION,
    ].map((action) => ({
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
      inspiration: [],
      refresh: [
        {
          actionId: REFRESH_ACTION_ID,
          exerciseId: ROW.exerciseId,
          why: "The barbell row has been in your plan a while.",
          candidates: [
            {
              exerciseId: CHEST_SUPPORTED_ROW.exerciseId,
              name: CHEST_SUPPORTED_ROW.name,
              sets: 3,
              repMin: 10,
              repMax: 15,
              source: "catalog",
            },
          ],
        },
      ],
      previousCycle: previousCyclePrompt(),
      previousWeeksDiffer: false,
    },
  };
}

describe("validateNextCycle on the app's cardio block", () => {
  /** Thursday of week one: its previous day carried the press and the pull only. */
  const THURSDAY_OFFSET = 3;
  const thursdayWith = (extra: PlanDraftExercise) =>
    withDay(THURSDAY_OFFSET, [repRow(), rowRow({ sets: 4 }), extra]);

  it("lets the block onto a day whose previous cycle had no cardio", () => {
    expect(errorsOf(thursdayWith(cardioRow(JUMP_ROPE)))).toEqual([]);
  });

  it("lets the block onto every training day of the cycle", () => {
    const days = compliantDays().map((day) =>
      day.isRest
        ? day
        : { ...day, exercises: [...day.exercises, cardioRow(JUMP_ROPE)] },
    );

    expect(errorsOf(draft(days))).toEqual([]);
  });

  it("refuses a cardio row of any other length the review did not ask for", () => {
    const errors = errorsOf(
      thursdayWith({ ...cardioRow(JUMP_ROPE), targetDurationSeconds: 1200 }),
    );

    expect(errors).toHaveLength(1);
    expect(errors[0]?.gate).toBe(11);
    expect(errors[0]?.path).toBe(
      `days[${String(THURSDAY_OFFSET)}].exercises[2].allowedActionId`,
    );
  });

  it("refuses the block's shape on a strength exercise before the review gates", () => {
    // Thirty minutes is not a target a strength exercise can record, so the
    // gates every draft passes catch it first.
    const errors = errorsOf(thursdayWith(cardioRow(CHEST_SUPPORTED_ROW)));

    expect(errors.map((error) => [error.gate, error.path])).toEqual([
      [7, `days[${String(THURSDAY_OFFSET)}].exercises[2]`],
    ]);
  });

  it("refuses the block's shape on a held exercise the review did not ask for", () => {
    // A side plank is held on both sides, so the block's thirty minutes count
    // twice: the session is widened so the day's length is not what is refused.
    const errors = errorsOf(
      thursdayWith(cardioRow(SIDE_PLANK)),
      context({ profile: { ...PROFILE, maxWorkoutMinutes: 120 } }),
    );

    expect(errors.map((error) => [error.gate, error.path])).toEqual([
      [11, `days[${String(THURSDAY_OFFSET)}].exercises[2].allowedActionId`],
    ]);
  });

  it("refuses the block when it claims a review action", () => {
    const errors = errorsOf(
      thursdayWith({ ...cardioRow(JUMP_ROPE), allowedActionId: PLANK_HELD.id }),
    );

    expect(errors.map((error) => error.gate)).toContain(12);
  });
});
