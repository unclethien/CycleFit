import { describe, expect, it } from "vitest";

import type {
  PlanCandidate,
  PlanDraftDay,
  PlanDraftExercise,
  PlanDraftPayload,
  PlannerProfile,
} from "@/domain/planning/contract";
import {
  validateFirstCycle,
  revalidateStoredCycle,
  weekdayForOffset,
  type FirstCycleContext,
  type GateId,
} from "@/domain/planning/validate-first-cycle";
import { PLAN_DRAFT_SCHEMA_VERSION } from "@/server/ai/schemas/plan-draft";
import { CYCLE_DAY_COUNT } from "@/lib/cycles/plan-input";

/**
 * One rejecting fixture per gate, each violating only its own gate.
 *
 * That isolation is the point. A fixture that breaks three rules proves the
 * validator rejects something; a fixture that breaks one proves WHICH rule
 * caught it, which is what makes a gate a gate rather than a general feeling
 * that the draft looked wrong.
 */

/** A Monday, so offsets 0 and 7 are the only training days below. */
const STARTS_ON = "2026-09-07";
const MONDAY = 1;

const BENCH: PlanCandidate = {
  exerciseId: "00000000-0000-4000-8000-000000000001",
  name: "Barbell Bench Press",
  modality: "strength",
  laterality: "bilateral",
  difficulty: "beginner",
  patternSlug: "horizontal-push",
  equipmentSlug: "barbell",
};

const PLANK: PlanCandidate = {
  exerciseId: "00000000-0000-4000-8000-000000000002",
  name: "Front Plank",
  modality: "isometric",
  laterality: "bilateral",
  difficulty: "beginner",
  patternSlug: "anti-extension",
  equipmentSlug: "bodyweight",
};

/** Reps, but no weight on the row: an added load is not a load to take 90 % of. */
const PUSH_UP: PlanCandidate = {
  exerciseId: "00000000-0000-4000-8000-000000000003",
  name: "Push-Up",
  modality: "bodyweight",
  laterality: "bilateral",
  difficulty: "beginner",
  patternSlug: "horizontal-push",
  equipmentSlug: "bodyweight",
};

/** A band-assisted pull-up: reps and assistance, never a weight to take a share of. */
const ASSISTED_PULL_UP: PlanCandidate = {
  exerciseId: "00000000-0000-4000-8000-000000000004",
  name: "Assisted Pull-Up",
  modality: "strength",
  assisted: true,
  laterality: "bilateral",
  difficulty: "beginner",
  patternSlug: "vertical-pull",
  equipmentSlug: "barbell",
};

/** The candidate pool a case needs when it reaches past the two defaults. */
const CATALOG = new Map<string, PlanCandidate>([
  [BENCH.exerciseId, BENCH],
  [PLANK.exerciseId, PLANK],
  [PUSH_UP.exerciseId, PUSH_UP],
  [ASSISTED_PULL_UP.exerciseId, ASSISTED_PULL_UP],
]);

const PROFILE: PlannerProfile = {
  goal: "Build strength",
  experience: "beginner",
  availableDays: [MONDAY],
  maxWorkoutMinutes: 60,
  effortScale: "rir",
  noveltyPreference: "balanced",
  unitSystem: "metric",
  restrictions: [],
};

function repExercise(overrides: Partial<PlanDraftExercise> = {}): PlanDraftExercise {
  return {
    exerciseId: BENCH.exerciseId,
    allowedActionId: null,
    sets: 3,
    repMin: 8,
    repMax: 12,
    targetDurationSeconds: null,
    targetRir: 2,
    targetRpe: null,
    restSeconds: 120,
    progressionStrategy: "double_progression",
    sourceType: "established",
    explanation: "A compound press to open the day.",
    ...overrides,
  };
}

function holdExercise(overrides: Partial<PlanDraftExercise> = {}): PlanDraftExercise {
  return repExercise({
    exerciseId: PLANK.exerciseId,
    repMin: null,
    repMax: null,
    targetDurationSeconds: 30,
    // A timed variant records no effort at all, so a plank carrying RIR is a
    // gate 7 violation rather than a stylistic choice.
    targetRir: null,
    restSeconds: 60,
    progressionStrategy: "time_progression",
    explanation: "A braced hold to finish.",
    ...overrides,
  });
}

function draft(days?: PlanDraftDay[]): PlanDraftPayload {
  return {
    schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
    cycleTitle: "First cycle",
    summary: "One session a week, twice.",
    warnings: [],
    days: days ?? defaultDays(),
  };
}

function defaultDays(): PlanDraftDay[] {
  return Array.from({ length: CYCLE_DAY_COUNT }, (_unused, dayOffset) => {
    const training = dayOffset === 0 || dayOffset === 7;

    return {
      dayOffset,
      name: training ? "Full body A" : "Rest",
      isRest: !training,
      exercises: training ? [repExercise(), holdExercise()] : [],
    };
  });
}

let idCounter = 0;

function context(overrides: Partial<FirstCycleContext> = {}): FirstCycleContext {
  idCounter = 0;

  return {
    startsOn: STARTS_ON,
    profile: PROFILE,
    candidatesById: new Map([
      [BENCH.exerciseId, BENCH],
      [PLANK.exerciseId, PLANK],
    ]),
    userEquipmentSlugs: new Set(["barbell", "bodyweight"]),
    restrictedPatternSlugs: new Set(),
    restrictedExerciseIds: new Set(),
    newId: () => {
      idCounter += 1;
      return `00000000-0000-4000-9000-${String(idCounter).padStart(12, "0")}`;
    },
    ...overrides,
  };
}

/** The gates a result reports, deduplicated, so a case can name exactly one. */
function gatesOf(result: ReturnType<typeof validateFirstCycle>): GateId[] {
  if (result.ok) return [];
  return [...new Set(result.errors.map((error) => error.gate))].sort();
}

describe("weekdayForOffset", () => {
  it("walks forward from the start date", () => {
    expect(weekdayForOffset(STARTS_ON, 0)).toBe(MONDAY);
    expect(weekdayForOffset(STARTS_ON, 7)).toBe(MONDAY);
    expect(weekdayForOffset(STARTS_ON, 1)).toBe(2);
  });
});

describe("validateFirstCycle", () => {
  it("converts generated groups and per-set targets without loads", () => {
    const days = defaultDays();
    for (const offset of [0, 7]) {
      const groupId = `group-${offset}`;
      days[offset] = {
        ...days[offset]!,
        groups: [
          {
            id: groupId,
            kind: "superset",
            label: "A",
            rounds: 2,
            restSecondsAfter: 60,
          },
        ],
        exercises: [0, 1].map(() =>
          repExercise({
            groupId,
            sets: 2,
            progressionStrategy: "manual",
            plannedSets: {
              version: 1,
              items: [12, 8].map((reps, index) => ({
                setNumber: index + 1,
                role: "working",
                reps,
                durationSeconds: null,
                tempo: "3010",
              })),
            },
          }),
        ),
      };
    }
    const result = validateFirstCycle(draft(days), context());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const first = result.plan.days[0]!;
    expect(first.groups).toHaveLength(1);
    expect(first.groups[0]?.id).not.toBe("group-0");
    expect(
      first.exercises.every(
        (exercise) =>
          exercise.groupId === first.groups[0]?.id && exercise.targetLoadKg === null,
      ),
    ).toBe(true);
    expect(first.exercises[0]?.plannedSets?.items.map((set) => set.reps)).toEqual([
      12, 8,
    ]);
    expect(revalidateStoredCycle(result.plan, context())).toEqual([]);
    first.groups[0]!.rounds = 3;
    expect(
      revalidateStoredCycle(result.plan, context()).some((error) => error.gate === 8),
    ).toBe(true);
  });

  it("carries a stated load into the plan tree and refuses one the exercise cannot hold", () => {
    const priced = defaultDays().map((day) =>
      day.isRest
        ? day
        : { ...day, exercises: [repExercise({ targetLoadKg: 62.5 }), holdExercise()] },
    );
    const result = validateFirstCycle(draft(priced), context());

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.days[0]?.exercises[0]?.targetLoadKg).toBe(62.5);
    // The hold still states none, and the plank is what proves a load is not
    // just passed through unexamined.
    expect(result.plan.days[0]?.exercises[1]?.targetLoadKg).toBeNull();

    const onAHold = defaultDays().map((day) =>
      day.isRest
        ? day
        : { ...day, exercises: [repExercise(), holdExercise({ targetLoadKg: 20 })] },
    );

    expect(gatesOf(validateFirstCycle(draft(onAHold), context()))).toEqual([7]);
  });

  it("rejects wrong-day group references and incompatible individual targets", () => {
    const days = defaultDays();
    days[0]!.exercises = [repExercise({ groupId: "elsewhere" })];
    expect(gatesOf(validateFirstCycle(draft(days), context()))).toContain(8);
    days[0]!.exercises = [
      holdExercise({
        sets: 1,
        progressionStrategy: "manual",
        plannedSets: {
          version: 1,
          items: [
            {
              setNumber: 1,
              role: "working",
              reps: 8,
              durationSeconds: null,
              tempo: null,
            },
          ],
        },
      }),
    ];
    expect(gatesOf(validateFirstCycle(draft(days), context()))).toContain(7);
  });
  it("does not let empty non-rest days satisfy an explicit workout count", () => {
    const days = defaultDays();
    for (const offset of [2, 9]) days[offset] = { ...days[offset]!, isRest: false };
    const result = validateFirstCycle(
      draft(days),
      context({ profile: { ...PROFILE, availableDays: [1, 3], workoutsPerWeek: 2 } }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.filter((error) => error.gate === 2)).toHaveLength(2);
      expect(
        result.errors.every((error) => error.message.includes("at least one exercise")),
      ).toBe(true);
    }
  });

  it("rejects unequal week counts even when the fortnight total matches", () => {
    const input = context({
      profile: { ...PROFILE, availableDays: [1, 2, 3], workoutsPerWeek: 2 },
    });
    const days = defaultDays();
    for (const offset of [1, 2])
      days[offset] = {
        ...days[offset]!,
        isRest: false,
        name: "Training",
        exercises: [repExercise()],
      };
    const result = validateFirstCycle(draft(days), input);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(
        result.errors.filter((error) => error.gate === 2).map((error) => error.message),
      ).toEqual([
        expect.stringContaining("Week 1 has 3 workouts"),
        expect.stringContaining("Week 2 has 1 workouts"),
      ]);
    }
  });

  it("rechecks current frequency when approving a saved legacy draft", () => {
    const accepted = validateFirstCycle(draft(), context());
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    for (const workoutsPerWeek of [null, undefined]) {
      expect(
        revalidateStoredCycle(
          accepted.plan,
          context({
            profile: { ...PROFILE, availableDays: [1, 3, 5], workoutsPerWeek },
          }),
        ),
      ).toEqual([]);
    }
    const changed = revalidateStoredCycle(
      accepted.plan,
      context({
        profile: { ...PROFILE, availableDays: [1, 3, 5], workoutsPerWeek: 2 },
      }),
    );
    expect(changed).toHaveLength(2);
    expect(changed.every((error) => error.gate === 2)).toBe(true);
  });

  it("rejects an impossible explicit frequency even if the days match its count", () => {
    const result = validateFirstCycle(
      draft(),
      context({ profile: { ...PROFILE, workoutsPerWeek: 2 } }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.errors).toContainEqual(
        expect.objectContaining({
          gate: 2,
          message: "Workouts per week cannot exceed your available days.",
        }),
      );
  });

  it("accepts a clean draft and returns a storable cycle", () => {
    const result = validateFirstCycle(draft(), context());

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.plan.days).toHaveLength(CYCLE_DAY_COUNT);
    expect(result.plan.startsOn).toBe(STARTS_ON);
    expect(result.plan.goal).toBe("First cycle");

    const day = result.plan.days[0];
    expect(day?.exercises).toHaveLength(2);
    expect(day?.estimatedMinutes).toBeGreaterThan(0);
    // Every planned exercise carries a fresh id and no invented load.
    expect(new Set(day?.exercises.map((exercise) => exercise.id)).size).toBe(2);
    expect(day?.exercises.every((exercise) => exercise.targetLoadKg === null)).toBe(
      true,
    );
    expect(result.plan.days[1]?.estimatedMinutes).toBeNull();
  });

  it("passes the draft's warnings through to the caller", () => {
    const withWarning = draft();
    withWarning.warnings = ["No carry equipment, so no loaded carries."];

    const result = validateFirstCycle(withWarning, context());

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.warnings).toEqual(withWarning.warnings);
  });

  it("gate 1 rejects a cycle that is not fourteen distinct days", () => {
    const short = draft(defaultDays().slice(0, 13));
    expect(gatesOf(validateFirstCycle(short, context()))).toContain(1);

    // A duplicate offset trips gate 8 as well: `cyclePlanSchema` carries its own
    // distinct-day rule, and the two agreeing is the point of gate 8 existing.
    const duplicated = defaultDays();
    duplicated[13] = { ...(duplicated[12] as PlanDraftDay) };
    expect(gatesOf(validateFirstCycle(draft(duplicated), context()))).toEqual([1, 8]);
  });

  it("gate 2 rejects training on a weekday the user did not offer", () => {
    const days = defaultDays();
    // Offset 1 is a Tuesday, and the profile offers Mondays only.
    days[1] = {
      ...(days[1] as PlanDraftDay),
      isRest: false,
      exercises: [repExercise()],
    };

    const result = validateFirstCycle(draft(days), context());

    expect(gatesOf(result)).toEqual([2]);
  });

  it("gate 3 rejects an exercise that was never in the pool", () => {
    const days = defaultDays();
    days[0] = {
      ...(days[0] as PlanDraftDay),
      exercises: [repExercise({ exerciseId: "00000000-0000-4000-8000-00000000dead" })],
    };

    const result = validateFirstCycle(draft(days), context());

    expect(gatesOf(result)).toEqual([3]);
    if (!result.ok) {
      expect(result.errors[0]?.path).toBe("days[0].exercises[0].exerciseId");
    }
  });

  it("gate 4 rejects equipment the user does not have", () => {
    const result = validateFirstCycle(
      draft(),
      context({ userEquipmentSlugs: new Set(["bodyweight"]) }),
    );

    expect(gatesOf(result)).toEqual([4]);
  });

  it("gate 5 rejects a restricted pattern", () => {
    const result = validateFirstCycle(
      draft(),
      context({ restrictedPatternSlugs: new Set(["horizontal-push"]) }),
    );

    expect(gatesOf(result)).toEqual([5]);
  });

  it("gate 5 rejects a restricted exercise", () => {
    const result = validateFirstCycle(
      draft(),
      context({ restrictedExerciseIds: new Set([PLANK.exerciseId]) }),
    );

    expect(gatesOf(result)).toEqual([5]);
  });

  it("gate 7 rejects a target the exercise could never record", () => {
    const days = defaultDays();
    // A plank has no effort field: RIR on a hold is a number nothing can log.
    days[0] = {
      ...(days[0] as PlanDraftDay),
      exercises: [repExercise(), holdExercise({ targetRir: 2 })],
    };

    const result = validateFirstCycle(draft(days), context());

    expect(gatesOf(result)).toEqual([7]);
  });

  it("gate 7 rejects a percentage rule the exercise logs no weight for", () => {
    const days = defaultDays();
    days[0] = {
      ...(days[0] as PlanDraftDay),
      exercises: [
        repExercise({
          exerciseId: PUSH_UP.exerciseId,
          progressionStrategy: "training_max",
        }),
      ],
    };

    const result = validateFirstCycle(
      draft(days),
      context({ candidatesById: CATALOG }),
    );

    expect(gatesOf(result)).toEqual([7]);
    expect(result.ok ? [] : result.errors.map((error) => error.path)).toContain(
      "days[0].exercises[0].progressionStrategy",
    );
  });

  it("gate 7 names the refused rule the way the plan screen does, and what it needs", () => {
    const days = defaultDays();
    days[0] = {
      ...(days[0] as PlanDraftDay),
      exercises: [
        repExercise({
          exerciseId: PUSH_UP.exerciseId,
          progressionStrategy: "percentage_based",
        }),
        repExercise({
          exerciseId: ASSISTED_PULL_UP.exerciseId,
          progressionStrategy: "training_max",
        }),
        repExercise({
          exerciseId: PUSH_UP.exerciseId,
          progressionStrategy: "volume_progression",
        }),
      ],
    };

    const result = validateFirstCycle(
      draft(days),
      context({ candidatesById: CATALOG }),
    );

    const messages = result.ok
      ? []
      : result.errors
          .filter((error) => error.path.endsWith(".progressionStrategy"))
          .map((error) => error.message);
    expect(messages).toEqual([
      `${PUSH_UP.name} is a bodyweight exercise, so it cannot use the "Share of your max" rule, which needs an exercise logged with a weight and reps.`,
      `${ASSISTED_PULL_UP.name} is an assisted exercise, so it cannot use the "Training max" rule, which needs an exercise logged with a weight and reps.`,
      // More sets reads no maximum; it is held back for the same reason as the rest.
      `${PUSH_UP.name} is a bodyweight exercise, so it cannot use the "More sets" rule, which needs an exercise logged with a weight and reps.`,
    ]);
  });

  it("gate 7 rejects a training-max rule on an assisted exercise", () => {
    const days = defaultDays();
    days[0] = {
      ...(days[0] as PlanDraftDay),
      exercises: [
        repExercise({
          exerciseId: ASSISTED_PULL_UP.exerciseId,
          progressionStrategy: "training_max",
        }),
      ],
    };

    const result = validateFirstCycle(
      draft(days),
      context({ candidatesById: CATALOG }),
    );

    expect(gatesOf(result)).toEqual([7]);
    expect(result.ok ? [] : result.errors.map((error) => error.path)).toContain(
      "days[0].exercises[0].progressionStrategy",
    );
  });

  it("gate 7 leaves an assisted exercise on a rule it can carry", () => {
    const days = defaultDays();
    days[0] = {
      ...(days[0] as PlanDraftDay),
      exercises: [repExercise({ exerciseId: ASSISTED_PULL_UP.exerciseId })],
    };

    const result = validateFirstCycle(
      draft(days),
      context({ candidatesById: CATALOG }),
    );

    expect(gatesOf(result)).toEqual([]);
  });

  it("gate 7 leaves the same exercise on a rule it can carry", () => {
    const days = defaultDays();
    days[0] = {
      ...(days[0] as PlanDraftDay),
      exercises: [repExercise({ exerciseId: PUSH_UP.exerciseId })],
    };

    const result = validateFirstCycle(
      draft(days),
      context({ candidatesById: CATALOG }),
    );

    expect(gatesOf(result)).toEqual([]);
  });

  it("gate 7 rejects both effort scales at once", () => {
    const days = defaultDays();
    days[0] = {
      ...(days[0] as PlanDraftDay),
      exercises: [repExercise({ targetRir: 2, targetRpe: 8 })],
    };

    const result = validateFirstCycle(draft(days), context());

    expect(gatesOf(result)).toEqual([7]);
  });

  it("gate 8 rejects a plan the stored shape would refuse", () => {
    const days = defaultDays();
    // A rep range running backwards is caught by `cyclePlanSchema`, not by any
    // check written here — which is exactly why gate 8 delegates to it.
    days[0] = {
      ...(days[0] as PlanDraftDay),
      exercises: [repExercise({ repMin: 12, repMax: 8 })],
    };

    const result = validateFirstCycle(draft(days), context());

    expect(gatesOf(result)).toEqual([8]);
  });

  it("gate 9 rejects a day longer than the user has", () => {
    const result = validateFirstCycle(
      draft(),
      context({ profile: { ...PROFILE, maxWorkoutMinutes: 5 } }),
    );

    expect(gatesOf(result)).toEqual([9]);
  });

  it("reports every broken gate rather than only the first", () => {
    const days = defaultDays();
    days[1] = {
      ...(days[1] as PlanDraftDay),
      isRest: false,
      exercises: [repExercise()],
    };

    const result = validateFirstCycle(
      days ? draft(days) : draft(),
      context({ userEquipmentSlugs: new Set(["bodyweight"]) }),
    );

    expect(gatesOf(result)).toEqual([2, 4]);
  });
});

describe("a first cycle that ends on a Sunday", () => {
  const MON_WED: PlannerProfile = {
    ...PROFILE,
    availableDays: [1, 3],
    workoutsPerWeek: 2,
  };

  /** A cycle of `dayCount` days training on `weekdays`, from `startsOn`. */
  function weekdayDays(
    startsOn: string,
    dayCount: number,
    weekdays: readonly number[],
  ): PlanDraftDay[] {
    return Array.from({ length: dayCount }, (_unused, dayOffset) => {
      const training = weekdays.includes(weekdayForOffset(startsOn, dayOffset));
      return {
        dayOffset,
        name: training ? "Full body" : "Rest",
        isRest: !training,
        exercises: training ? [repExercise(), holdExercise()] : [],
      };
    });
  }

  it.each([
    ["a Tuesday", "2026-09-08", 13],
    ["a Wednesday", "2026-09-09", 19],
    ["a Thursday", "2026-09-10", 18],
    ["a Friday", "2026-09-11", 17],
    // Cycles written under the earlier nearest-Sunday rule.
    ["an earlier-rule Wednesday", "2026-09-09", 12],
    ["an earlier-rule Thursday", "2026-09-10", 11],
  ])("passes %s start whose lead-in week holds fewer workouts", (_day, startsOn, n) => {
    const result = validateFirstCycle(
      draft(weekdayDays(startsOn, n, [1, 3])),
      context({ startsOn, dayCount: n, profile: MON_WED }),
    );

    expect(gatesOf(result)).toEqual([]);
    expect(result.ok && result.plan.days).toHaveLength(n);
  });

  it("refuses a full week short of the requested count", () => {
    const days = weekdayDays("2026-09-09", 12, [1, 3]);
    // Offset 7 is the Wednesday of the full Monday-to-Sunday week.
    days[7] = { ...days[7]!, name: "Rest", isRest: true, exercises: [] };

    const result = validateFirstCycle(
      draft(days),
      context({ startsOn: "2026-09-09", dayCount: 12, profile: MON_WED }),
    );

    expect(gatesOf(result)).toEqual([2]);
    expect(!result.ok && result.errors[0]?.message).toContain("Week 2 has 1 workouts");
  });

  it("refuses a lead-in workout on a weekday the user did not offer", () => {
    const days = weekdayDays("2026-09-09", 12, [1, 3]);
    // Offset 1 is the Thursday of the lead-in week.
    days[1] = { ...days[0]!, dayOffset: 1 };

    const result = validateFirstCycle(
      draft(days),
      context({ startsOn: "2026-09-09", dayCount: 12, profile: MON_WED }),
    );

    expect(gatesOf(result)).toEqual([2]);
    expect(!result.ok && result.errors.map((error) => error.message)).toEqual([
      "Day 1 falls on a weekday the user did not offer.",
    ]);
  });

  it("refuses a draft whose length is not the cycle's", () => {
    const result = validateFirstCycle(
      draft(weekdayDays("2026-09-09", 14, [1, 3])),
      context({ startsOn: "2026-09-09", dayCount: 12, profile: MON_WED }),
    );

    expect(gatesOf(result)).toContain(1);
  });

  it("re-checks a stored first cycle against its own length", () => {
    const result = validateFirstCycle(
      draft(weekdayDays("2026-09-09", 12, [1, 3])),
      context({ startsOn: "2026-09-09", dayCount: 12, profile: MON_WED }),
    );
    if (!result.ok) throw new Error("the draft should have passed");

    const {
      startsOn: _startsOn,
      newId: _newId,
      ...stored
    } = context({
      profile: MON_WED,
    });
    expect(revalidateStoredCycle(result.plan, stored)).toEqual([]);
  });
});
