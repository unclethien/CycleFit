import { describe, expect, it } from "vitest";

import {
  PLAN_DRAFT_SCHEMA_VERSION,
  type PlanDraftDay,
  type PlanDraftExercise,
  type PlanDraftPayload,
} from "@/domain/planning/contract";
import { diffPlans } from "@/domain/planning/diff-plan";
import { planDiffSchema } from "@/lib/cycles/plan-diff";

/**
 * One hand-built pair covering every kind of change at once, pinned whole.
 *
 * Pinned rather than spot-checked because this output is stored and rendered:
 * a field that quietly changes name or a count that drifts by one is a panel
 * that tells the user something untrue about their own plan, and only a
 * complete expectation catches that.
 */

const BENCH = "00000000-0000-4000-8000-000000000001";
const PLANK = "00000000-0000-4000-8000-000000000002";
const TRICEPS = "00000000-0000-4000-8000-000000000003";
const ROW = "00000000-0000-4000-8000-000000000004";
const LUNGE = "00000000-0000-4000-8000-000000000005";
const CURL = "00000000-0000-4000-8000-000000000006";

const BENCH_ACTION = "00000000-0000-4000-a000-000000000001";

const NAMES = new Map([
  [BENCH, "Barbell Bench Press"],
  [PLANK, "Front Plank"],
  [TRICEPS, "Triceps Pushdown"],
  [ROW, "Barbell Row"],
  [LUNGE, "Walking Lunge"],
]);

const ACTIONS = new Map([
  [BENCH_ACTION, { kind: "increase_weight", reasonCode: "all_reps_hit" }],
]);

function exercise(
  exerciseId: string,
  overrides: Partial<PlanDraftExercise> = {},
): PlanDraftExercise {
  return {
    exerciseId,
    allowedActionId: null,
    sets: 3,
    repMin: 8,
    repMax: 12,
    targetLoadKg: null,
    targetDurationSeconds: null,
    targetRir: 2,
    targetRpe: null,
    restSeconds: 120,
    progressionStrategy: "double_progression",
    sourceType: "established",
    explanation: "Unchanged.",
    ...overrides,
  };
}

function payload(days: PlanDraftDay[]): PlanDraftPayload {
  return {
    schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
    cycleTitle: "Next cycle",
    summary: "A fortnight.",
    warnings: [],
    days,
  };
}

const BENCH_BEFORE = exercise(BENCH, { targetLoadKg: 60 });
const PLANK_BEFORE = exercise(PLANK, {
  repMin: null,
  repMax: null,
  targetDurationSeconds: 30,
  targetRir: null,
  progressionStrategy: "time_progression",
});
const LUNGE_BEFORE = exercise(LUNGE, { targetLoadKg: 20 });
const ROW_BEFORE = exercise(ROW, { repMin: 10, repMax: 15, targetLoadKg: 40 });

const PREVIOUS = payload([
  {
    dayOffset: 0,
    name: "Push",
    isRest: false,
    exercises: [BENCH_BEFORE, PLANK_BEFORE, exercise(TRICEPS)],
  },
  { dayOffset: 1, name: "Rest", isRest: true, exercises: [] },
  { dayOffset: 2, name: "Pull", isRest: false, exercises: [ROW_BEFORE, LUNGE_BEFORE] },
]);

const NEXT = payload([
  {
    dayOffset: 0,
    name: "Push",
    isRest: false,
    exercises: [
      exercise(BENCH, {
        allowedActionId: BENCH_ACTION,
        targetLoadKg: 62.5,
        sourceType: "progression",
        explanation: "A little more on the bar.",
      }),
      PLANK_BEFORE,
    ],
  },
  {
    dayOffset: 1,
    name: "Legs",
    isRest: false,
    exercises: [
      exercise(LUNGE, {
        targetLoadKg: 20,
        explanation: "Moved off the pull day so it gets fresh legs.",
      }),
    ],
  },
  {
    dayOffset: 2,
    name: "Pull",
    isRest: false,
    exercises: [
      ROW_BEFORE,
      exercise(CURL, { explanation: "A curl in place of the lunge's slot." }),
    ],
  },
]);

describe("diffPlans", () => {
  it("describes every kind of change once, with exact counts", () => {
    const diff = diffPlans(PREVIOUS, NEXT, NAMES, ACTIONS);

    expect(diff).toEqual({
      schemaVersion: 1,
      summary: { added: 1, removed: 1, changed: 1, kept: 2, moved: 1 },
      days: [
        {
          dayOffset: 0,
          kind: "changed",
          changes: [
            {
              kind: "targets",
              exerciseId: BENCH,
              name: "Barbell Bench Press",
              before: {
                sets: 3,
                repMin: 8,
                repMax: 12,
                targetDurationSeconds: null,
                targetLoadKg: 60,
                targetRir: 2,
                targetRpe: null,
                progressionStrategy: "double_progression",
              },
              after: {
                sets: 3,
                repMin: 8,
                repMax: 12,
                targetDurationSeconds: null,
                targetLoadKg: 62.5,
                targetRir: 2,
                targetRpe: null,
                progressionStrategy: "double_progression",
              },
              fields: ["targetLoadKg"],
              allowedActionKind: "increase_weight",
              allowedActionReason: "all_reps_hit",
              explanation: "A little more on the bar.",
            },
            {
              kind: "kept",
              exerciseId: PLANK,
              name: "Front Plank",
              allowedActionKind: null,
              allowedActionReason: null,
              explanation: "Unchanged.",
            },
            {
              kind: "removed",
              exerciseId: TRICEPS,
              name: "Triceps Pushdown",
              before: {
                sets: 3,
                repMin: 8,
                repMax: 12,
                targetDurationSeconds: null,
                targetLoadKg: null,
                targetRir: 2,
                targetRpe: null,
                progressionStrategy: "double_progression",
              },
            },
          ],
        },
        {
          dayOffset: 1,
          kind: "rest_to_workout",
          changes: [
            {
              kind: "moved",
              exerciseId: LUNGE,
              name: "Walking Lunge",
              fromDayOffset: 2,
              toDayOffset: 1,
              explanation: "Moved off the pull day so it gets fresh legs.",
            },
          ],
        },
        {
          dayOffset: 2,
          kind: "changed",
          changes: [
            {
              kind: "kept",
              exerciseId: ROW,
              name: "Barbell Row",
              allowedActionKind: null,
              allowedActionReason: null,
              explanation: "Unchanged.",
            },
            {
              kind: "added",
              exerciseId: CURL,
              // No catalog entry was supplied, so the id stands in for a name.
              name: CURL,
              sourceType: "established",
              after: {
                sets: 3,
                repMin: 8,
                repMax: 12,
                targetDurationSeconds: null,
                targetLoadKg: null,
                targetRir: 2,
                targetRpe: null,
                progressionStrategy: "double_progression",
              },
              explanation: "A curl in place of the lunge's slot.",
            },
          ],
        },
      ],
    });
  });

  it("produces a diff the stored contract accepts", () => {
    expect(() => planDiffSchema.parse(diffPlans(PREVIOUS, NEXT, NAMES))).not.toThrow();
  });

  it("says an added exercise came from the inspiration inbox", () => {
    const next = payload([
      {
        dayOffset: 0,
        name: "Push",
        isRest: false,
        exercises: [
          BENCH_BEFORE,
          exercise(CURL, {
            sourceType: "inspiration",
            explanation: "The curl you approved from your inbox.",
          }),
        ],
      },
    ]);
    const previous = payload([
      { dayOffset: 0, name: "Push", isRest: false, exercises: [BENCH_BEFORE] },
    ]);
    const change = diffPlans(previous, next, NAMES).days[0]?.changes[1];

    expect(change?.kind).toBe("added");
    expect(change?.kind === "added" ? change.sourceType : null).toBe("inspiration");
    expect(planDiffSchema.safeParse(diffPlans(previous, next, NAMES)).success).toBe(
      true,
    );
  });

  it("holds a day offset on the last date of a twenty-eight-day cycle and no further", () => {
    const day = (dayOffset: number) => ({
      schemaVersion: 1,
      summary: { added: 0, removed: 0, changed: 0, kept: 0, moved: 0 },
      days: [{ dayOffset, kind: "kept", changes: [] }],
    });

    expect(planDiffSchema.safeParse(day(18)).success).toBe(true);
    expect(planDiffSchema.safeParse(day(27)).success).toBe(true);
    expect(planDiffSchema.safeParse(day(28)).success).toBe(false);
  });

  it("leaves the source out where the payload names one the diff cannot hold", () => {
    // A source the contract does not name would only stop the whole diff
    // parsing, and a comparison is worth more than a label.
    const next = payload([
      {
        dayOffset: 0,
        name: "Push",
        isRest: false,
        exercises: [exercise(CURL, { sourceType: "smuggled" })],
      },
    ]);
    const previous = payload([
      { dayOffset: 0, name: "Push", isRest: false, exercises: [] },
    ]);
    const change = diffPlans(previous, next, NAMES).days[0]?.changes[0];

    expect(change?.kind === "added" ? "sourceType" in change : true).toBe(false);
    expect(planDiffSchema.safeParse(diffPlans(previous, next, NAMES)).success).toBe(
      true,
    );
  });

  it("leaves the action kind null when the actions are not to hand", () => {
    const diff = diffPlans(PREVIOUS, NEXT, NAMES);
    const change = diff.days[0]?.changes[0];

    expect(change?.kind).toBe("targets");
    expect(change?.kind === "targets" ? change.allowedActionKind : "unset").toBeNull();
  });

  it("carries the review's reason beside the kind, so a felt-hard cut is not a deload", () => {
    const actions = new Map([
      [BENCH_ACTION, { kind: "decrease_weight", reasonCode: "felt_hard" }],
    ]);
    const change = diffPlans(PREVIOUS, NEXT, NAMES, actions).days[0]?.changes[0];

    expect(change?.kind).toBe("targets");
    expect(change?.kind === "targets" ? change.allowedActionKind : null).toBe(
      "decrease_weight",
    );
    expect(change?.kind === "targets" ? change.allowedActionReason : null).toBe(
      "felt_hard",
    );
  });

  it("still parses a diff stored before the reason existed", () => {
    const stored = JSON.parse(
      JSON.stringify(diffPlans(PREVIOUS, NEXT, NAMES, ACTIONS)),
    );
    for (const day of stored.days) {
      for (const change of day.changes) delete change.allowedActionReason;
    }
    const parsed = planDiffSchema.safeParse(stored);

    expect(parsed.success).toBe(true);
    const change = parsed.success ? parsed.data.days[0]?.changes[0] : undefined;
    expect(change?.kind === "targets" ? change.allowedActionKind : null).toBe(
      "increase_weight",
    );
    expect(change?.kind === "targets" ? change.allowedActionReason : "set").toBe(
      undefined,
    );
  });

  it("lists every target that moved, in the order a card lays them out", () => {
    const next = payload([
      {
        dayOffset: 0,
        name: "Push",
        isRest: false,
        exercises: [
          exercise(BENCH, {
            sets: 4,
            repMax: 10,
            targetLoadKg: 65,
            progressionStrategy: "linear",
          }),
        ],
      },
    ]);
    const previous = payload([
      { dayOffset: 0, name: "Push", isRest: false, exercises: [BENCH_BEFORE] },
    ]);
    const change = diffPlans(previous, next, NAMES).days[0]?.changes[0];

    expect(change?.kind === "targets" ? change.fields : []).toEqual([
      "sets",
      "repMax",
      "targetLoadKg",
      "progressionStrategy",
    ]);
  });

  it("does not read a move between effort targets as a change", () => {
    // The old plan aimed at an RPE, the new one at a RIR: nothing a person can
    // see changed, since no screen states either.
    const previous = payload([
      {
        dayOffset: 0,
        name: "Push",
        isRest: false,
        exercises: [exercise(BENCH, { targetRir: null, targetRpe: 8 })],
      },
    ]);
    const next = payload([
      { dayOffset: 0, name: "Push", isRest: false, exercises: [exercise(BENCH)] },
    ]);
    const diff = diffPlans(previous, next, NAMES);

    expect(diff.days[0]?.changes[0]?.kind).toBe("kept");
    expect(diff.summary.changed).toBe(0);
  });

  it("reads a day that stopped being trained as a rest flip", () => {
    const previous = payload([
      { dayOffset: 3, name: "Pull", isRest: false, exercises: [ROW_BEFORE] },
    ]);
    const next = payload([{ dayOffset: 3, name: "Rest", isRest: true, exercises: [] }]);
    const diff = diffPlans(previous, next, NAMES);

    expect(diff.days[0]?.kind).toBe("workout_to_rest");
    expect(diff.summary).toEqual({
      added: 0,
      removed: 1,
      changed: 0,
      kept: 0,
      moved: 0,
    });
  });

  it("holds an untouched fortnight as kept, day and exercise alike", () => {
    const diff = diffPlans(PREVIOUS, PREVIOUS, NAMES);

    expect(diff.days.map((day) => day.kind)).toEqual(["kept", "kept", "kept"]);
    expect(diff.summary).toEqual({
      added: 0,
      removed: 0,
      changed: 0,
      kept: 5,
      moved: 0,
    });
  });

  it("reads a jump into the other week as a removal and an addition", () => {
    // The weeks of a fortnight are not interchangeable, so this is two facts
    // about two weeks rather than one exercise sliding sideways.
    const previous = payload([
      { dayOffset: 2, name: "Pull", isRest: false, exercises: [ROW_BEFORE] },
      { dayOffset: 9, name: "Pull", isRest: false, exercises: [] },
    ]);
    const next = payload([
      { dayOffset: 2, name: "Pull", isRest: false, exercises: [] },
      { dayOffset: 9, name: "Pull", isRest: false, exercises: [ROW_BEFORE] },
    ]);
    const diff = diffPlans(previous, next, NAMES);

    expect(diff.days.map((day) => day.changes.map((change) => change.kind))).toEqual([
      ["removed"],
      ["added"],
    ]);
    expect(diff.summary.moved).toBe(0);
  });
});
