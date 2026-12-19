import { describe, expect, it } from "vitest";

import { FEEL_DROP_WHY } from "@/domain/progression/effort";
import { PAIN_HOLD_WHY } from "@/domain/progression/from-cyclefit";
import {
  HEAVIER_HOLD_WHY,
  HOLD_CEILING_WHY,
  type Prescription,
} from "@/domain/progression/next-prescription";
import { assembleAllowedActions } from "@/domain/review/allowed-actions";
import type {
  ReviewCycleDay,
  ReviewCycleStructure,
  ReviewPlannedExercise,
} from "@/domain/review/inputs";
import {
  buildDeterministicDraft,
  reviewWindow,
  rotatePreviousCycle,
} from "@/domain/review/next-cycle";
import { toCyclePlan } from "@/domain/planning/validate-first-cycle";
import type { PlanDraftExercise, PlanDraftPayload } from "@/domain/planning/contract";
import { cyclePlanSchema } from "@/lib/cycles/plan-input";
import {
  REVIEW_METRICS_SCHEMA_VERSION,
  UNREAD_REFRESH_SIGNALS,
  type AllowedActionView,
  type ReviewExerciseMetrics,
  type ReviewMetrics,
} from "@/lib/reviews/contract";
import {
  MAX_CYCLE_TITLE_LENGTH,
  storedPlanDraftSchema,
} from "@/server/ai/schemas/plan-draft";

/**
 * The draft is checked against the two schemas a real draft has to survive:
 * the wire shape it is stored as (`storedPlanDraftSchema` — the app's own
 * draft shape, which unlike the one that reads model output may name a load)
 * and the plan tree the gates convert it to before anything is written
 * (`cyclePlanSchema`, through `toCyclePlan` — gate 8 of the safety chain,
 * which is what `first-cycle-generation` runs before `insertDraft`).
 *
 * A payload that reads well and fails those is not a plan; it is a draft the
 * user waits for and then cannot approve.
 */

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const BENCH = uuid(1);
const PUSHUP = uuid(2);
const CURL = uuid(3);
const SQUAT = uuid(4);
const PLANK = uuid(5);
const CARRY = uuid(6);
const ROW = uuid(7);
const SUPERSET = uuid(50);
const dayId = (dayIndex: number) => uuid(100 + dayIndex);
const STARTS_ON = "2026-09-07";
const TRAINING_DAYS = [0, 2, 4];

const PRESCRIPTIONS: ReadonlyMap<string, Prescription> = new Map([
  [BENCH, { policy: "linear", kind: "up", weight: 62.5 }],
  [PUSHUP, { policy: "double", kind: "up", weight: 0, reps: 12, sets: 4 }],
  [CURL, { policy: "greyskull", kind: "hold", weight: 15, why: [PAIN_HOLD_WHY] }],
  [SQUAT, { policy: "linear", kind: "deload", weight: 90 }],
  [PLANK, { policy: "time", kind: "up", seconds: 50 }],
  [CARRY, { policy: "off", kind: "off" }],
  [ROW, { policy: "linear", kind: "first" }],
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
    restSeconds: 90,
    progressionStrategy: "linear",
    ...overrides,
  };
}

const BY_DAY: Record<number, ReviewPlannedExercise[]> = {
  0: [
    planned({
      exerciseId: BENCH,
      name: "Barbell Bench Press",
      repMin: 5,
      repMax: 5,
      targetLoad: 60,
      restSeconds: 120,
    }),
    planned({
      exerciseId: PUSHUP,
      name: "Push-up",
      repMin: 12,
      repMax: 12,
      progressionStrategy: "bodyweight_progression",
      // A uniform sequence: the same working target written out per set.
      plannedSets: {
        version: 1,
        items: [1, 2, 3].map((setNumber) => ({
          setNumber,
          role: "working" as const,
          reps: 12,
          durationSeconds: null,
          tempo: null,
        })),
      },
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
      groupId: SUPERSET,
    }),
    planned({
      exerciseId: CARRY,
      name: "Farmer Carry",
      repMin: 10,
      repMax: 10,
      targetLoad: 20,
      progressionStrategy: "manual",
      groupId: SUPERSET,
      // Warm-up plus working sets: a sequence the engine cannot progress.
      plannedSets: {
        version: 1,
        items: [
          {
            setNumber: 1,
            role: "warmup" as const,
            reps: 5,
            durationSeconds: null,
            tempo: null,
          },
          {
            setNumber: 2,
            role: "working" as const,
            reps: 10,
            durationSeconds: null,
            tempo: null,
          },
          {
            setNumber: 3,
            role: "working" as const,
            reps: 10,
            durationSeconds: null,
            tempo: null,
          },
        ],
      },
    }),
  ],
  4: [planned({ exerciseId: ROW, name: "Seated Row", repMax: 12, targetLoad: 40 })],
};

function days(): ReviewCycleDay[] {
  return Array.from({ length: 14 }, (_unused, dayIndex) => {
    const training = TRAINING_DAYS.includes(dayIndex);
    return {
      workoutDayId: dayId(dayIndex),
      dayIndex,
      name: training ? `Workout ${String(dayIndex)}` : "Rest",
      isRest: !training,
      estimatedMinutes: training ? 45 : null,
      groups:
        dayIndex === 2
          ? [
              {
                id: SUPERSET,
                kind: "superset",
                label: "A",
                rounds: 3,
                restSecondsAfter: 120,
              },
            ]
          : [],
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
    completedWorkouts: 3,
    abandonedWorkouts: 0,
    plannedSets: 48,
    completedSets: 44,
    exercises: [
      exerciseMetrics({ exerciseId: BENCH, name: "Barbell Bench Press" }),
      exerciseMetrics({ exerciseId: PUSHUP, name: "Push-up" }),
      exerciseMetrics({
        exerciseId: CURL,
        name: "Biceps Curl",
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
      exerciseMetrics({ exerciseId: CARRY, name: "Farmer Carry", status: "off" }),
      exerciseMetrics({
        exerciseId: ROW,
        name: "Seated Row",
        sessions: 1,
        status: "first",
      }),
    ],
    stalls: [SQUAT],
    painExercises: [CURL],
    records: 0,
    missingData: [],
  };
}

function minter(start: number): () => string {
  let next = start;
  return () => {
    next += 1;
    return uuid(next);
  };
}

function previousCycle(
  overrides: Partial<ReviewCycleStructure> = {},
): ReviewCycleStructure {
  return {
    cycleId: uuid(99),
    title: "Strength block",
    startsOn: "2026-08-24",
    unit: "kg",
    days: days(),
    ...overrides,
  };
}

function review(
  previous: ReviewCycleStructure,
  prescriptions: ReadonlyMap<string, Prescription> = PRESCRIPTIONS,
): AllowedActionView[] {
  return assembleAllowedActions({
    metrics: metrics(),
    cycle: previous,
    prescriptions,
    dayCompletions: previous.days
      .filter((day) => !day.isRest)
      .map((day) => ({
        workoutDayId: day.workoutDayId,
        completedSessions: 2,
        averageActualMinutes: 40,
        timeBudgetSessions: 0,
      })),
    sorenessAverage: 2,
    newId: minter(1000),
  });
}

function draft(
  previous = previousCycle(),
  prescriptions: ReadonlyMap<string, Prescription> = PRESCRIPTIONS,
): {
  payload: PlanDraftPayload;
  actions: AllowedActionView[];
} {
  const actions = review(previous, prescriptions);
  return {
    payload: buildDeterministicDraft({ previous, actions, startsOn: STARTS_ON }),
    actions,
  };
}

function rowFor(payload: PlanDraftPayload, exerciseId: string): PlanDraftExercise {
  const found = payload.days
    .flatMap((day) => day.exercises)
    .find((exercise) => exercise.exerciseId === exerciseId);
  if (!found) throw new Error(`No draft row for ${exerciseId}`);
  return found;
}

function actionId(
  actions: readonly AllowedActionView[],
  exerciseId: string,
  kind: AllowedActionView["action"],
): string {
  const found = actions.find(
    (action) => action.exerciseId === exerciseId && action.action === kind,
  );
  if (!found) throw new Error(`No ${kind} for ${exerciseId}`);
  return found.id;
}

describe("buildDeterministicDraft", () => {
  it("repeats the previous cycle day for day", () => {
    const { payload } = draft();

    expect(payload.days.map((day) => day.dayOffset)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13,
    ]);
    expect(
      payload.days.filter((day) => !day.isRest).map((day) => day.dayOffset),
    ).toEqual(TRAINING_DAYS);
    expect(payload.days.map((day) => day.name)).toEqual(days().map((day) => day.name));
    expect(
      payload.days.flatMap((day) => day.exercises.map((row) => row.exerciseId)),
    ).toEqual([BENCH, PUSHUP, CURL, SQUAT, PLANK, CARRY, ROW]);
    expect(
      payload.days.flatMap((day) =>
        day.exercises.map((row) => row.progressionStrategy),
      ),
    ).toEqual([
      "linear",
      "bodyweight_progression",
      "amrap_based",
      "linear",
      "time_progression",
      "manual",
      "linear",
    ]);
  });

  it("starts at once after a late review, keeping every day on its weekday", () => {
    // Three days past the fortnight boundary: day 3 of the old cycle is the
    // day that falls today, so it opens the new one and the rest follow in
    // order, the first three days wrapping to the end.
    const previous = previousCycle();
    const payload = buildDeterministicDraft({
      previous,
      actions: review(previous),
      startsOn: "2026-09-10",
    });

    expect(payload.days.map((day) => day.dayOffset)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13,
    ]);
    const rotated = [...days()].sort(
      (a, b) => ((a.dayIndex - 3 + 14) % 14) - ((b.dayIndex - 3 + 14) % 14),
    );
    expect(payload.days.map((day) => day.name)).toEqual(rotated.map((day) => day.name));
    expect(
      payload.days.filter((day) => !day.isRest).map((day) => day.dayOffset),
    ).toEqual(
      TRAINING_DAYS.map((offset) => (offset - 3 + 14) % 14).sort((a, b) => a - b),
    );
  });

  it("passes the schemas a stored draft has to survive", () => {
    const { payload } = draft();

    expect(storedPlanDraftSchema.safeParse(payload).success).toBe(true);

    const plan = cyclePlanSchema.safeParse(
      toCyclePlan(payload, { startsOn: STARTS_ON, newId: minter(5000) }),
    );
    expect(plan.error?.message ?? "ok").toBe("ok");
    expect(plan.success).toBe(true);
  });

  it("turns a draft's RPE target into an RIR when it becomes a plan row", () => {
    const { payload } = draft();
    const withRpe: PlanDraftPayload = {
      ...payload,
      days: payload.days.map((day) => ({
        ...day,
        exercises: day.exercises.map((exercise) => ({
          ...exercise,
          targetRir: exercise.exerciseId === BENCH ? null : exercise.targetRir,
          targetRpe: exercise.exerciseId === BENCH ? 8.5 : null,
        })),
      })),
    };
    const plan = cyclePlanSchema.safeParse(
      toCyclePlan(withRpe, { startsOn: STARTS_ON, newId: minter(5000) }),
    );

    expect(plan.error?.message ?? "ok").toBe("ok");
    const rows = plan.data?.days.flatMap((day) => day.exercises) ?? [];
    const bench = rows.filter((row) => row.exerciseId === BENCH);
    expect(bench.length).toBeGreaterThan(0);
    for (const row of bench)
      expect(row).toMatchObject({ targetRir: 2, targetRpe: null });
    for (const row of rows) expect(row.targetRpe).toBeNull();
  });

  it("carries an old RPE target forward as the RIR it is, and never an RPE", () => {
    const previous = previousCycle({
      days: days().map((day) => ({
        ...day,
        exercises: day.exercises.map((exercise) =>
          exercise.exerciseId === BENCH
            ? { ...exercise, targetRir: null, targetRpe: 8 }
            : exercise.exerciseId === SQUAT
              ? { ...exercise, targetRir: 3, targetRpe: 9 }
              : exercise,
        ),
      })),
    });
    const { payload } = draft(previous);

    // RPE 8 is RIR 2.
    expect(rowFor(payload, BENCH)).toMatchObject({ targetRir: 2, targetRpe: null });
    // A row's own RIR wins over a stray RPE beside it.
    expect(rowFor(payload, SQUAT)).toMatchObject({ targetRir: 3, targetRpe: null });
    for (const exercise of payload.days.flatMap((day) => day.exercises))
      expect(exercise.targetRpe).toBeNull();
    expect(storedPlanDraftSchema.safeParse(payload).success).toBe(true);
  });

  it("keeps its own title cap in step with the draft schema", () => {
    const longTitle = "x".repeat(MAX_CYCLE_TITLE_LENGTH + 20);
    const { payload } = draft(previousCycle({ title: longTitle }));

    expect(payload.cycleTitle).toHaveLength(MAX_CYCLE_TITLE_LENGTH);
    expect(storedPlanDraftSchema.safeParse(payload).success).toBe(true);
  });

  it("carries a weight increase as the action that authorised it", () => {
    const { payload, actions } = draft();
    const bench = rowFor(payload, BENCH);

    expect(bench.allowedActionId).toBe(actionId(actions, BENCH, "increase_weight"));
    expect(bench.sourceType).toBe("progression");
    expect(bench.explanation).toContain("62.5 kg");
    // 60 kg last cycle, 62.5 prescribed: the number the row carries is the
    // number the sentence promises, not the old one.
    expect(bench).toMatchObject({
      sets: 3,
      repMin: 5,
      repMax: 5,
      restSeconds: 120,
      targetLoadKg: 62.5,
    });
  });

  it("states loads in kilograms however the review was framed", () => {
    const { payload } = draft(
      previousCycle({
        unit: "lb",
        days: days().map((day) => ({
          ...day,
          exercises: day.exercises.map((exercise) =>
            exercise.exerciseId === BENCH
              ? { ...exercise, targetLoad: 132.5 }
              : exercise,
          ),
        })),
      }),
    );

    // The engine prescribed 62.5 kg; a pound review reads that as 137.80 lb
    // (snapped to the quarter-plate quantum) and the column stores 62.51 —
    // the honest cost of showing a lifter their own numbers.
    expect(rowFor(payload, BENCH).targetLoadKg).toBe(62.51);
    expect(storedPlanDraftSchema.safeParse(payload).success).toBe(true);
  });

  it("never puts a weight on a movement the body is the load for", () => {
    const { payload } = draft(
      previousCycle({
        days: days().map((day) => ({
          ...day,
          exercises: day.exercises.map((exercise) =>
            exercise.exerciseId === BENCH
              ? { ...exercise, modality: "bodyweight" }
              : exercise,
          ),
        })),
      }),
    );

    // The engine prescribed 62.5 kg for it either way — for a bodyweight
    // movement that is what would hang from a belt, and a plan row has no
    // column for that. Written into the load it would claim the movement
    // itself weighs 62.5 kg, which the target validator refuses outright.
    expect(rowFor(payload, BENCH).targetLoadKg).toBeNull();
    expect(storedPlanDraftSchema.safeParse(payload).success).toBe(true);
  });

  it("carries an assisted row's maximum-based rule forward as manual", () => {
    const { payload } = draft(
      previousCycle({
        days: days().map((day) => ({
          ...day,
          exercises: day.exercises.map((exercise) => {
            if (exercise.exerciseId === BENCH)
              return {
                ...exercise,
                assisted: true,
                progressionStrategy: "training_max",
              };
            if (exercise.exerciseId === SQUAT)
              return { ...exercise, progressionStrategy: "percentage_based" };
            return exercise;
          }),
        })),
      }),
    );

    // The set row of an assisted exercise has no load box, so the rule that
    // reads a maximum has nothing to read and the next plan's own checks would
    // refuse it. Only that row changes; a lift that does carry a load keeps
    // the rule it had.
    expect(rowFor(payload, BENCH).progressionStrategy).toBe("manual");
    expect(rowFor(payload, SQUAT).progressionStrategy).toBe("percentage_based");
    expect(storedPlanDraftSchema.safeParse(payload).success).toBe(true);
  });

  it("applies an added set to the row and to its individual set targets", () => {
    const { payload, actions } = draft();
    const pushup = rowFor(payload, PUSHUP);

    expect(pushup.sets).toBe(4);
    expect(pushup.allowedActionId).toBe(actionId(actions, PUSHUP, "increase_sets"));
    expect(pushup.plannedSets?.items).toHaveLength(4);
    expect(pushup.plannedSets?.items.map((item) => item.reps)).toEqual([
      12, 12, 12, 12,
    ]);
    expect(pushup.plannedSets?.items.map((item) => item.role)).toEqual([
      "working",
      "working",
      "working",
      "working",
    ]);
  });

  it("moves a hold and a deload exactly as prescribed", () => {
    const { payload } = draft();

    expect(rowFor(payload, PLANK).targetDurationSeconds).toBe(50);
    // The deload moves the weight and nothing else: 100 kg down to 90.
    expect(rowFor(payload, SQUAT)).toMatchObject({
      sets: 5,
      repMin: 5,
      repMax: 5,
      targetLoadKg: 90,
      sourceType: "progression",
    });
  });

  describe("a hold that keeps or resets its time", () => {
    const withPlank = (prescription: Prescription) =>
      new Map([...PRESCRIPTIONS, [PLANK, prescription]]);
    const heavier = withPlank({
      policy: "time",
      kind: "hold",
      seconds: 40,
      why: [HEAVIER_HOLD_WHY, 40],
    });
    const plankRows = (payload: PlanDraftPayload) =>
      payload.days.flatMap((day) =>
        day.exercises.filter((exercise) => exercise.exerciseId === PLANK),
      );

    it("carries a heavier hold's new time into the draft under its keep", () => {
      const { payload, actions } = draft(previousCycle(), heavier);
      const row = rowFor(payload, PLANK);

      expect(row).toMatchObject({
        targetDurationSeconds: 40,
        sets: 3,
        allowedActionId: actionId(actions, PLANK, "keep"),
        sourceType: "progression",
      });
      expect(row.explanation).toContain("held with more weight");
      expect(row.explanation).not.toMatch(/short|deload|backing off|lighter/i);
      // The superset still shares its set count, so it stays.
      expect(
        payload.days.find((day) => day.exercises.includes(row))?.groups,
      ).toHaveLength(1);
      // Counted as held, like any keep; only the squat's stall is a deload.
      expect(payload.summary).toContain("2 up, 3 held, 1 deloaded");
      expect(() => storedPlanDraftSchema.parse(payload)).not.toThrow();
    });

    it("moves every day's hold to the new time and keeps each day's own sets", () => {
      const twice = previousCycle({
        days: days().map((day) =>
          day.dayIndex === 4
            ? {
                ...day,
                exercises: [
                  ...day.exercises,
                  planned({
                    exerciseId: PLANK,
                    name: "Front Plank",
                    plannedExerciseId: uuid(299),
                    sets: 2,
                    repMin: null,
                    repMax: null,
                    targetDurationSeconds: 30,
                    targetRir: null,
                    progressionStrategy: "time_progression",
                  }),
                ],
              }
            : day,
        ),
      });
      const rows = plankRows(draft(twice, heavier).payload);

      expect(rows.map((row) => [row.sets, row.targetDurationSeconds])).toEqual([
        [3, 40],
        [2, 40],
      ]);
    });

    it("leaves a hold at its ceiling exactly where it was", () => {
      const { payload, actions } = draft(
        previousCycle(),
        withPlank({
          policy: "time",
          kind: "hold",
          seconds: 45,
          why: [HOLD_CEILING_WHY, 45],
        }),
      );

      expect(rowFor(payload, PLANK)).toMatchObject({
        targetDurationSeconds: 45,
        allowedActionId: actionId(actions, PLANK, "keep"),
        sourceType: "established",
      });
      expect(rowFor(payload, PLANK).explanation).not.toMatch(/short/i);
    });

    it("carries a ceiling reached during the cycle beyond the original 45 s plan", () => {
      const { payload, actions } = draft(
        previousCycle(),
        withPlank({
          policy: "time",
          kind: "hold",
          seconds: 60,
          why: [HOLD_CEILING_WHY, 60],
        }),
      );
      const row = rowFor(payload, PLANK);
      expect(row).toMatchObject({
        targetDurationSeconds: 60,
        allowedActionId: actionId(actions, PLANK, "keep"),
        sourceType: "progression",
      });
      expect(row.explanation).toContain("60");
    });

    it("keeps the original plan after a miss", () => {
      const { payload } = draft(
        previousCycle(),
        withPlank({
          policy: "time",
          kind: "hold",
          seconds: 50,
          why: ["Last time came up short. Same target again."],
        }),
      );

      expect(rowFor(payload, PLANK)).toMatchObject({
        targetDurationSeconds: 45,
        sourceType: "established",
      });
    });

    it("leaves every other exercise as the review left it", () => {
      const before = draft().payload;
      const after = draft(previousCycle(), heavier).payload;
      const others = (payload: PlanDraftPayload) =>
        payload.days.map((day) =>
          day.exercises.filter((exercise) => exercise.exerciseId !== PLANK),
        );

      expect(others(after)).toEqual(others(before));
    });
  });

  it("holds a painful exercise and says why", () => {
    const { payload, actions } = draft();
    const curl = rowFor(payload, CURL);

    // Last cycle's 15 kg, held: nothing is added until the pain is clear.
    expect(curl).toMatchObject({
      sets: 3,
      repMin: 8,
      repMax: 8,
      targetLoadKg: 15,
      sourceType: "established",
    });
    expect(curl.allowedActionId).toBe(actionId(actions, CURL, "no_change"));
    expect(curl.explanation).toContain("Pain was flagged on Biceps Curl");
  });

  it("warns about a sequence that only a person can progress", () => {
    const { payload } = draft();

    expect(payload.warnings).toEqual([
      "Farmer Carry has warm-up or varying set targets, so its targets stay exactly as they are.",
    ]);
    expect(rowFor(payload, CARRY).plannedSets?.items).toHaveLength(3);
    expect(rowFor(payload, CARRY).sourceType).toBe("established");
  });

  it("keeps a superset whose members still share a set count", () => {
    const { payload } = draft();
    const day = payload.days.find((row) => row.dayOffset === 2);

    expect(day?.groups).toEqual([
      { id: SUPERSET, kind: "superset", label: "A", rounds: 3, restSecondsAfter: 120 },
    ]);
    expect(rowFor(payload, PLANK).groupId).toBe(SUPERSET);
    expect(rowFor(payload, CARRY).groupId).toBe(SUPERSET);
  });

  it("counts what moved in the summary", () => {
    const { payload } = draft();

    expect(payload.summary).toBe(
      "The same 14 days, order and exercises as last cycle. Targets: 3 up, 2 held, 1 deloaded, 1 held while pain settles.",
    );
  });

  it("counts a step down for two Hard workouts apart from a stalled deload", () => {
    const stepped = new Map(PRESCRIPTIONS).set(SQUAT, {
      policy: "linear",
      kind: "deload",
      weight: 90,
      why: [FEEL_DROP_WHY, 10, "kg"],
    });
    const { payload } = draft(previousCycle(), stepped);

    // The weight still comes down; only the words differ.
    expect(rowFor(payload, SQUAT).targetLoadKg).toBe(90);
    expect(payload.summary).toBe(
      "The same 14 days, order and exercises as last cycle. Targets: 3 up, 2 held, 0 deloaded, 1 stepped down, 1 held while pain settles.",
    );
  });

  it("drops a pairing a progression broke, rather than the progression", () => {
    const paired = previousCycle({
      days: days().map((day) =>
        day.dayIndex === 0
          ? {
              ...day,
              groups: [
                {
                  id: SUPERSET,
                  kind: "superset",
                  label: "B",
                  rounds: 3,
                  restSecondsAfter: 90,
                },
              ],
              exercises: day.exercises.map((exercise) =>
                exercise.exerciseId === BENCH || exercise.exerciseId === PUSHUP
                  ? { ...exercise, groupId: SUPERSET }
                  : exercise,
              ),
            }
          : day,
      ),
    });
    const { payload } = draft(paired);
    const day = payload.days.find((row) => row.dayOffset === 0);

    expect(rowFor(payload, PUSHUP).sets).toBe(4);
    expect(day?.groups).toEqual([]);
    expect(rowFor(payload, BENCH).groupId).toBeNull();
    expect(rowFor(payload, PUSHUP).groupId).toBeNull();
    expect(payload.warnings).toContain(
      "Day 1 drops its superset because its exercises no longer share a set count.",
    );
    expect(storedPlanDraftSchema.safeParse(payload).success).toBe(true);
  });

  describe("an exercise trained on two days at different set counts", () => {
    /** The previous cycle with `extra` added to the end of one day. */
    function withExtra(dayIndex: number, extra: ReviewPlannedExercise) {
      return previousCycle({
        days: days().map((day) =>
          day.dayIndex === dayIndex
            ? { ...day, exercises: [...day.exercises, extra] }
            : day,
        ),
      });
    }

    function setsOn(payload: PlanDraftPayload, dayOffset: number, exerciseId: string) {
      const row = payload.days
        .find((day) => day.dayOffset === dayOffset)
        ?.exercises.find((exercise) => exercise.exerciseId === exerciseId);
      if (!row) throw new Error(`No ${exerciseId} on day ${String(dayOffset)}`);
      return row;
    }

    it("holds each day's own count when the review keeps it", () => {
      // Five sets on day 0 is what the review's one decision is written
      // against, being the first day the row appears on; day 4 trained it at
      // three.
      const previous = withExtra(
        0,
        planned({ exerciseId: ROW, name: "Seated Row", sets: 5, repMax: 12 }),
      );
      const actions = review(previous);
      const payload = buildDeterministicDraft({
        previous,
        actions,
        startsOn: STARTS_ON,
      });

      const first = setsOn(payload, 0, ROW);
      const second = setsOn(payload, 4, ROW);
      expect([first.sets, second.sets]).toEqual([5, 3]);
      expect(first.allowedActionId).toBe(actionId(actions, ROW, "keep"));
      expect(second.allowedActionId).toBe(first.allowedActionId);
      expect([first.sourceType, second.sourceType]).toEqual([
        "established",
        "established",
      ]);
    });

    it("moves the weight on every day and still leaves each day's count", () => {
      const previous = withExtra(
        4,
        planned({
          exerciseId: BENCH,
          name: "Barbell Bench Press",
          sets: 4,
          repMin: 5,
          repMax: 5,
          targetLoad: 60,
        }),
      );
      const payload = buildDeterministicDraft({
        previous,
        actions: review(previous),
        startsOn: STARTS_ON,
      });

      const first = setsOn(payload, 0, BENCH);
      const second = setsOn(payload, 4, BENCH);
      expect([first.targetLoadKg, second.targetLoadKg]).toEqual([62.5, 62.5]);
      expect([first.sets, second.sets]).toEqual([3, 4]);
      expect([first.sourceType, second.sourceType]).toEqual([
        "progression",
        "progression",
      ]);
    });
  });

  it("refuses a review that offers one exercise two contradictory moves", () => {
    const previous = previousCycle();
    const actions = review(previous).map((action) =>
      action.exerciseId === BENCH && action.action === "increase_repetitions"
        ? { ...action, blocked: false, blockingReasons: [] }
        : action,
    );

    expect(() =>
      buildDeterministicDraft({ previous, actions, startsOn: STARTS_ON }),
    ).toThrow(/two|2 unblocked progression actions/i);
  });
});

describe("a refresh the review offered", () => {
  it("puts the top candidate where the stale accessory stood", () => {
    const { payload, actions } = refreshedDraft();
    const row = rowFor(payload, SUITCASE);

    expect(
      payload.days
        .flatMap((day) => day.exercises)
        .map((exercise) => exercise.exerciseId),
    ).not.toContain(CARRY);
    expect(row.allowedActionId).toBe(actionId(actions, CARRY, "refresh_exercise"));
    expect(row.sourceType).toBe("refresh");
    expect(row).toMatchObject({ sets: 3, repMin: 10, repMax: 10 });
    // A rotation is not a progression: the replacement has no history to carry
    // a weight over from, and nothing timed it.
    expect(row.targetLoadKg ?? null).toBeNull();
    expect(row.targetDurationSeconds).toBeNull();
    expect(row.targetRir).toBeNull();
    expect(row.targetRpe).toBeNull();
    expect(row.plannedSets).toBeNull();
  });

  it("keeps the slot's own pairing, rest and a strategy the movement allows", () => {
    const { payload } = refreshedDraft();
    const row = rowFor(payload, SUITCASE);
    const day = payload.days.find((entry) => entry.exercises.includes(row));

    expect(row.groupId).toBe(SUPERSET);
    expect(row.restSeconds).toBe(90);
    // Inheriting `manual` or a percentage strategy would put a strategy on a
    // movement that may have no weight to compute one from.
    expect(row.progressionStrategy).toBe("double_progression");
    expect(day?.groups).toEqual([
      { id: SUPERSET, kind: "superset", label: "A", rounds: 3, restSecondsAfter: 120 },
    ]);
  });

  it("says which exercise left and which arrived, and counts it in the summary", () => {
    const { payload } = refreshedDraft();

    expect(rowFor(payload, SUITCASE).explanation).toContain("Farmer Carry");
    expect(rowFor(payload, SUITCASE).explanation).toContain("Suitcase Carry");
    expect(payload.summary).toContain("1 exercise swapped for variety");
  });

  it("passes the schemas a stored draft has to survive", () => {
    const { payload } = refreshedDraft();

    expect(storedPlanDraftSchema.safeParse(payload).success).toBe(true);

    const plan = cyclePlanSchema.safeParse(
      toCyclePlan(payload, { startsOn: STARTS_ON, newId: minter(5000) }),
    );
    expect(plan.error?.message ?? "ok").toBe("ok");
    expect(plan.success).toBe(true);
  });

  it("keeps the exercise when the review blocked the refresh", () => {
    const previous = previousCycle();
    const actions = refreshActions(previous).map((action) =>
      action.action === "refresh_exercise"
        ? {
            ...action,
            blocked: true,
            proposed: null,
            blockingReasons: [
              {
                reasonCode: "novelty_consistent" as const,
                explanation: "Not asked for.",
              },
            ],
          }
        : action,
    );
    const payload = buildDeterministicDraft({ previous, actions, startsOn: STARTS_ON });

    expect(rowFor(payload, CARRY).sourceType).not.toBe("refresh");
    expect(
      payload.days
        .flatMap((day) => day.exercises)
        .map((exercise) => exercise.exerciseId),
    ).not.toContain(SUITCASE);
  });
});

/** The replacement the review ranked first for the carry. */
const SUITCASE = uuid(11);

/** The same review, with the carry disliked and one candidate ranked for it. */
function refreshActions(previous: ReviewCycleStructure): AllowedActionView[] {
  const base = metrics();

  return assembleAllowedActions({
    metrics: {
      ...base,
      exercises: base.exercises.map((exercise) =>
        exercise.exerciseId === CARRY
          ? { ...exercise, role: "accessory", disliked: true }
          : exercise,
      ),
    },
    cycle: previous,
    prescriptions: PRESCRIPTIONS,
    dayCompletions: previous.days
      .filter((day) => !day.isRest)
      .map((day) => ({
        workoutDayId: day.workoutDayId,
        completedSessions: 2,
        averageActualMinutes: 40,
        timeBudgetSessions: 0,
      })),
    sorenessAverage: 2,
    noveltyPreference: "fresh",
    refreshCandidates: new Map([
      [
        CARRY,
        [
          {
            exerciseId: SUITCASE,
            name: "Suitcase Carry",
            sets: 3,
            repMin: 10,
            repMax: 10,
            source: "catalog",
          },
        ],
      ],
    ]),
    newId: minter(1000),
  });
}

function refreshedDraft(): {
  payload: PlanDraftPayload;
  actions: AllowedActionView[];
} {
  const previous = previousCycle();
  const actions = refreshActions(previous);

  return {
    payload: buildDeterministicDraft({ previous, actions, startsOn: STARTS_ON }),
    actions,
  };
}

describe("the next cycle after a first cycle of another length", () => {
  /*
   * Both first cycles end on Sunday 2026-09-06, the day before STARTS_ON, as
   * the first-cycle rule makes them. The training weekdays are the fixture's:
   * Monday, Wednesday and Friday. Each stored day has its own group row, as
   * the database gives it.
   */
  const WEEKDAY_TEMPLATE: Record<number, number> = { 1: 0, 3: 2, 5: 4 };

  function firstCycle(startsOn: string, length: number): ReviewCycleStructure {
    const start = new Date(`${startsOn}T00:00:00.000Z`).getUTCDay();
    return previousCycle({
      startsOn,
      days: Array.from({ length }, (_unused, dayIndex) => {
        const template = WEEKDAY_TEMPLATE[(start + dayIndex) % 7];
        const training = template !== undefined;
        const groupId = uuid(50 + dayIndex);
        return {
          workoutDayId: dayId(dayIndex),
          dayIndex,
          name: training ? `Workout ${String(template)}` : "Rest",
          isRest: !training,
          estimatedMinutes: training ? 45 : null,
          groups:
            template === 2
              ? [
                  {
                    id: groupId,
                    kind: "superset",
                    label: "A",
                    rounds: 3,
                    restSecondsAfter: 120,
                  },
                ]
              : [],
          exercises: training
            ? (BY_DAY[template] ?? []).map((exercise) =>
                exercise.groupId === null ? exercise : { ...exercise, groupId },
              )
            : [],
        };
      }),
    });
  }

  // Friday 2026-08-21 to Sunday 2026-09-06, and Wednesday 2026-08-26 to it. A
  // plan extended by whole weeks ends on the same Sunday and runs longer: a
  // Thursday's eighteen, a Friday's twenty-four, a Thursday's twenty-five and
  // the longest a plan may be, twenty-eight.
  const cases = [
    { label: "seventeen", previous: () => firstCycle("2026-08-21", 17) },
    { label: "twelve", previous: () => firstCycle("2026-08-26", 12) },
    { label: "eighteen", previous: () => firstCycle("2026-08-20", 18) },
    { label: "twenty-four", previous: () => firstCycle("2026-08-14", 24) },
    { label: "twenty-five", previous: () => firstCycle("2026-08-13", 25) },
    { label: "twenty-eight", previous: () => firstCycle("2026-08-10", 28) },
  ];

  it.each(cases)(
    "reads a $label-day cycle as a fourteen-day window ending on its last day",
    ({ previous }) => {
      const window = reviewWindow(previous());
      expect(window.startsOn).toBe("2026-08-24");
      expect(window.days.map((day) => day.dayIndex)).toEqual([
        0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13,
      ]);
      // Monday, Wednesday and Friday of both weeks.
      expect(
        window.days.filter((day) => !day.isRest).map((day) => day.dayIndex),
      ).toEqual([0, 2, 4, 7, 9, 11]);
      const groupIds = window.days.flatMap((day) =>
        day.groups.map((group) => group.id),
      );
      expect(new Set(groupIds).size).toBe(groupIds.length);
    },
  );

  it("takes a seventeen-day cycle's last fourteen days as they were trained", () => {
    const previous = firstCycle("2026-08-21", 17);
    expect(reviewWindow(previous).days.map((day) => day.workoutDayId)).toEqual(
      previous.days.slice(3).map((day) => day.workoutDayId),
    );
  });

  it("repeats a twelve-day cycle's last full week, re-keying the copy's groups", () => {
    const previous = firstCycle("2026-08-26", 12);
    const window = reviewWindow(previous);
    const lastWeek = previous.days.slice(5).map((day) => day.workoutDayId);
    expect(window.days.map((day) => day.workoutDayId)).toEqual([
      ...lastWeek,
      ...lastWeek,
    ]);

    const wednesday = window.days[2]!;
    const again = window.days[9]!;
    expect(again.groups[0]!.id).toBe(`${wednesday.groups[0]!.id}~2`);
    expect(
      again.exercises.filter((row) => row.groupId !== null).map((row) => row.groupId),
    ).toEqual([`${wednesday.groups[0]!.id}~2`, `${wednesday.groups[0]!.id}~2`]);
  });

  it("leaves a fourteen-day cycle exactly as it is", () => {
    const previous = previousCycle();
    expect(reviewWindow(previous)).toBe(previous);
  });

  it.each(cases)(
    "rotates a $label-day cycle onto a Monday start by weekday",
    ({ previous }) => {
      const rotated = rotatePreviousCycle(previous(), STARTS_ON);
      expect(rotated.days.map((day) => day.dayOffset)).toEqual([
        0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13,
      ]);
      expect(
        rotated.days.filter((day) => !day.isRest).map((day) => day.dayOffset),
      ).toEqual([0, 2, 4, 7, 9, 11]);
    },
  );

  it.each(cases)(
    "builds a fourteen-day draft that survives both schemas ($label days)",
    ({ previous }) => {
      const cycle = previous();
      const payload = buildDeterministicDraft({
        previous: cycle,
        actions: review(cycle),
        startsOn: STARTS_ON,
      });

      expect(payload.days.map((day) => day.dayOffset)).toEqual([
        0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13,
      ]);
      expect(payload.days.map((day) => day.name)).toEqual(
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map((offset) =>
          [0, 2, 4].includes(offset % 7) ? `Workout ${String(offset % 7)}` : "Rest",
        ),
      );
      expect(storedPlanDraftSchema.safeParse(payload).success).toBe(true);
      const plan = cyclePlanSchema.safeParse(
        toCyclePlan(payload, { startsOn: STARTS_ON, newId: minter(5000) }),
      );
      expect(plan.error?.message ?? "ok").toBe("ok");
    },
  );
});
