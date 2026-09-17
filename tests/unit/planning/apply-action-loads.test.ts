import { describe, expect, it } from "vitest";

import { applyActionLoads } from "@/domain/planning/apply-action-loads";
import {
  PLAN_DRAFT_SCHEMA_VERSION,
  type PlanDraftExercise,
  type PlanDraftPayload,
} from "@/domain/planning/contract";
import type {
  PreviousCycleForGates,
  ReviewAction,
} from "@/domain/planning/validate-next-cycle";

/**
 * The weight comes from the engine's action or from last cycle, and from
 * nowhere else.
 *
 * The interesting cases are all the ones that must stay empty: a hold with a
 * number in its bundle, a movement with nowhere to put a weight, an exercise
 * with no history at all. A load written into any of those is a number nobody
 * derived from a log.
 */

const BENCH = "00000000-0000-4000-8000-000000000001";
const ROW = "00000000-0000-4000-8000-000000000002";
const PLANK = "00000000-0000-4000-8000-000000000003";
const SIDE_PLANK = "00000000-0000-4000-8000-000000000004";

const BENCH_UP: ReviewAction = {
  id: "00000000-0000-4000-a000-000000000001",
  action: "increase_weight",
  exerciseId: BENCH,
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

/** A hold carries the current load in its bundle; it is not a load change. */
const ROW_HELD: ReviewAction = {
  id: "00000000-0000-4000-a000-000000000002",
  action: "keep",
  exerciseId: ROW,
  workoutDayId: null,
  blocked: false,
  proposed: {
    sets: 3,
    repMin: 10,
    repMax: 15,
    targetLoad: 999,
    targetDurationSeconds: null,
  },
};

/** The engine prescribes a belt weight for a plank too; a plan row has no place for it. */
const PLANK_HELD: ReviewAction = {
  id: "00000000-0000-4000-a000-000000000003",
  action: "increase_weight",
  exerciseId: PLANK,
  workoutDayId: null,
  blocked: false,
  proposed: {
    sets: 3,
    repMin: null,
    repMax: null,
    targetLoad: 2.5,
    targetDurationSeconds: 30,
  },
};

const ACTIONS = [BENCH_UP, ROW_HELD, PLANK_HELD];

const PREVIOUS: PreviousCycleForGates = {
  unit: "kg",
  days: [
    {
      dayOffset: 0,
      isRest: false,
      exercises: [
        {
          exerciseId: BENCH,
          sets: 3,
          repMin: 8,
          repMax: 12,
          targetDurationSeconds: null,
          targetLoadKg: 60,
        },
        {
          exerciseId: ROW,
          sets: 3,
          repMin: 10,
          repMax: 15,
          targetDurationSeconds: null,
          targetLoadKg: 40,
        },
        {
          exerciseId: PLANK,
          sets: 3,
          repMin: null,
          repMax: null,
          targetDurationSeconds: 30,
          targetLoadKg: null,
        },
      ],
    },
  ],
};

function row(
  exerciseId: string,
  allowedActionId: string | null,
  overrides: Partial<PlanDraftExercise> = {},
): PlanDraftExercise {
  return {
    exerciseId,
    allowedActionId,
    sets: 3,
    repMin: 8,
    repMax: 12,
    targetDurationSeconds: null,
    targetRir: 2,
    targetRpe: null,
    restSeconds: 120,
    progressionStrategy: "double_progression",
    sourceType: "progression",
    explanation: "As the review decided.",
    ...overrides,
  };
}

/** A model's draft: every target the model was allowed to name, and no load. */
function draft(exercises?: PlanDraftExercise[]): PlanDraftPayload {
  return {
    schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
    cycleTitle: "Next cycle",
    summary: "One heavier press.",
    warnings: [],
    days: [
      {
        dayOffset: 0,
        name: "Full body",
        isRest: false,
        exercises: exercises ?? [
          row(BENCH, BENCH_UP.id),
          row(ROW, ROW_HELD.id, { repMin: 10, repMax: 15 }),
          row(PLANK, PLANK_HELD.id, {
            repMin: null,
            repMax: null,
            targetDurationSeconds: 30,
            targetRir: null,
          }),
        ],
      },
    ],
  };
}

function loadsOf(payload: PlanDraftPayload): (number | null | undefined)[] {
  return (payload.days[0]?.exercises ?? []).map((exercise) => exercise.targetLoadKg);
}

describe("applyActionLoads", () => {
  it("takes the load from a load-moving action and holds the rest", () => {
    const applied = applyActionLoads(draft(), ACTIONS, PREVIOUS);

    // The bench takes the engine's number; the pull keeps last cycle's despite
    // the hold's bundle naming one; the plank stays empty.
    expect(loadsOf(applied)).toEqual([62.5, 40, null]);
  });

  it("converts a proposal stated in pounds into the kilograms a plan stores", () => {
    const imperial: PreviousCycleForGates = { ...PREVIOUS, unit: "lb" };
    const actions = ACTIONS.map((action) =>
      action.id === BENCH_UP.id && action.proposed !== null
        ? { ...action, proposed: { ...action.proposed, targetLoad: 140 } }
        : action,
    );
    const applied = applyActionLoads(draft(), actions, imperial);

    expect(loadsOf(applied)[0]).toBe(63.5);
  });

  it("gives a decrease the same treatment as an increase", () => {
    const deload = ACTIONS.map((action) =>
      action.id === BENCH_UP.id && action.proposed !== null
        ? {
            ...action,
            action: "decrease_weight" as const,
            proposed: { ...action.proposed, targetLoad: 55 },
          }
        : action,
    );
    const applied = applyActionLoads(draft(), deload, PREVIOUS);

    expect(loadsOf(applied)[0]).toBe(55);
  });

  it("never loads an exercise the previous cycle did not carry", () => {
    const applied = applyActionLoads(
      draft([
        row(SIDE_PLANK, null, {
          repMin: null,
          repMax: null,
          targetDurationSeconds: 30,
          targetRir: null,
        }),
      ]),
      ACTIONS,
      PREVIOUS,
    );

    expect(loadsOf(applied)).toEqual([null]);
  });

  it("ignores a blocked action's proposal and holds last cycle's load", () => {
    const blocked = ACTIONS.map((action) =>
      action.id === BENCH_UP.id ? { ...action, blocked: true } : action,
    );
    const applied = applyActionLoads(draft(), blocked, PREVIOUS);

    expect(loadsOf(applied)[0]).toBe(60);
  });

  it("holds last cycle's load for a row whose action the review never issued", () => {
    const applied = applyActionLoads(
      draft([row(BENCH, "00000000-0000-4000-a000-0000000000ff")]),
      ACTIONS,
      PREVIOUS,
    );

    expect(loadsOf(applied)[0]).toBe(60);
  });

  it("gives a mirrored session the same weight on both of its weeks", () => {
    // The fortnight it follows lifted heavier in its second week — a hand-
    // edited plan, or a cycle written before the planner wrote one week. The
    // new plan is one week repeated, so its two copies of a session must not
    // come out at two different weights.
    const heavierSecondWeek: PreviousCycleForGates = {
      unit: "kg",
      days: [
        ...PREVIOUS.days,
        {
          dayOffset: 7,
          isRest: false,
          exercises: [
            {
              exerciseId: ROW,
              sets: 3,
              repMin: 10,
              repMax: 15,
              targetDurationSeconds: null,
              targetLoadKg: 55,
            },
          ],
        },
      ],
    };

    const mirrored: PlanDraftPayload = {
      ...draft([row(ROW, ROW_HELD.id, { repMin: 10, repMax: 15 })]),
      days: [0, 7].map((dayOffset) => ({
        dayOffset,
        name: "Full body",
        isRest: false,
        exercises: [row(ROW, ROW_HELD.id, { repMin: 10, repMax: 15 })],
      })),
    };

    const applied = applyActionLoads(mirrored, ACTIONS, heavierSecondWeek);

    expect(applied.days.map((day) => day.exercises[0]?.targetLoadKg)).toEqual([40, 40]);
  });

  it("leaves the draft it was given untouched", () => {
    const original = draft();
    applyActionLoads(original, ACTIONS, PREVIOUS);

    expect(loadsOf(original)).toEqual([undefined, undefined, undefined]);
  });
});
