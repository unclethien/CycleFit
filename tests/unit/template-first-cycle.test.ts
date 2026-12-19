import { describe, expect, it } from "vitest";

import type {
  PlanCandidate,
  PlanDraftPayload,
  PlannerProfile,
} from "@/domain/planning/contract";
import {
  TEMPLATE_BUCKETS,
  bucketFor,
  slugsForBucket,
  type TemplateBucket,
} from "@/domain/planning/pattern-slugs";
import {
  LOW_IMPACT_CARDIO_EXPLANATION,
  cardioRow,
} from "@/domain/planning/cardio-block";
import { estimateDayMinutes } from "@/domain/planning/estimate-duration";
import {
  budgetCeilingMinutes,
  budgetFloorMinutes,
  timedDay,
} from "@/domain/planning/fill-to-budget";
import { templateFirstCycle, weekShape } from "@/domain/planning/template-first-cycle";
import { UnsupportedScheduleError } from "@/domain/planning/workout-schedule";
import {
  validateFirstCycle,
  weekdayForOffset,
  type FirstCycleContext,
} from "@/domain/planning/validate-first-cycle";
import { CYCLE_DAY_COUNT } from "@/lib/cycles/plan-input";
import { planDraftSchema } from "@/server/ai/schemas/plan-draft";
import { plannedTargetProblem } from "@/domain/workouts/planned-targets";

import { catalogModality } from "../fixtures/catalog-hold";

/**
 * The template is the plan the app can always produce, so the claim under test
 * is not "it looks reasonable" but "the gates accept it". Every shape below is
 * run through `validateFirstCycle` as well as inspected, because a template the
 * validator rejects fails after the user has already waited for it.
 */

/** A Monday, so the available-day lists below start the week on day one. */
const STARTS_ON = "2026-09-07";
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0];

/** Core is held rather than repped, so the fixture exercises both branches. */
const MODALITY_BY_BUCKET: Record<string, string> = { core: "isometric" };

/** Sequential but well-formed, since both schemas insist on real uuids. */
let poolCounter = 0;
const nextExerciseId = () => {
  poolCounter += 1;
  return `00000000-0000-4000-8000-${String(poolCounter).padStart(12, "0")}`;
};

const POOL: PlanCandidate[] = TEMPLATE_BUCKETS.filter(
  (bucket): bucket is Exclude<TemplateBucket, "other"> => bucket !== "other",
).flatMap((bucket) =>
  slugsForBucket(bucket)
    .slice(0, 2)
    .flatMap((patternSlug) =>
      Array.from({ length: 3 }, (_unused, n) => ({
        exerciseId: nextExerciseId(),
        name: `${patternSlug} ${String(n)}`,
        modality: MODALITY_BY_BUCKET[bucket] ?? "strength",
        laterality: "bilateral",
        difficulty: "beginner",
        patternSlug,
        equipmentSlug: "barbell",
      })),
    ),
);

function profile(overrides: Partial<PlannerProfile> = {}): PlannerProfile {
  return {
    goal: "Build strength",
    experience: "beginner",
    availableDays: WEEKDAYS.slice(0, 3),
    maxWorkoutMinutes: 60,
    effortScale: "rir",
    noveltyPreference: "balanced",
    unitSystem: "metric",
    restrictions: [],
    ...overrides,
  };
}

function contextFor(
  input: PlannerProfile,
  pool: readonly PlanCandidate[] = POOL,
): FirstCycleContext {
  let counter = 0;

  return {
    startsOn: STARTS_ON,
    profile: input,
    candidatesById: new Map(pool.map((candidate) => [candidate.exerciseId, candidate])),
    userEquipmentSlugs: new Set(pool.map((candidate) => candidate.equipmentSlug)),
    restrictedPatternSlugs: new Set(),
    restrictedExerciseIds: new Set(),
    newId: () => {
      counter += 1;
      return `00000000-0000-4000-9000-${String(counter).padStart(12, "0")}`;
    },
  };
}

const trainingDays = (draft: PlanDraftPayload) =>
  draft.days.filter((day) => !day.isRest);

describe("templateFirstCycle with the catalog's planks in the core slots", () => {
  /** Real hold names from the catalog, given the modality the hold list gives them. */
  const HOLD_NAMES = [
    "Bodyweight Forearm Plank",
    "Bodyweight Side Plank",
    "Bodyweight Hollow Body Hold",
    "Bodyweight Reverse Plank",
    "Bodyweight Kneeling Forearm Plank",
    "Bodyweight Kneeling Side Plank",
  ];
  let held = 0;
  const pool: PlanCandidate[] = POOL.map((candidate) => {
    if (bucketFor(candidate.patternSlug) !== "core") return candidate;
    const name = HOLD_NAMES[held % HOLD_NAMES.length]!;
    held += 1;
    return {
      ...candidate,
      name,
      modality: catalogModality(name),
      equipmentSlug: "bodyweight",
    };
  });
  const byId = new Map(pool.map((candidate) => [candidate.exerciseId, candidate]));

  for (const [experience, seconds] of [
    ["beginner", 30],
    ["intermediate", 45],
  ] as const) {
    it(`holds a ${experience}'s planks for ${String(seconds)} s, and the gates and activation accept them`, () => {
      const input = profile({ experience, maxWorkoutMinutes: 90 });
      const draft = templateFirstCycle(input, pool, STARTS_ON);

      const planks = draft.days
        .flatMap((day) => day.exercises)
        .filter((row) => HOLD_NAMES.includes(byId.get(row.exerciseId)?.name ?? ""));
      expect(planks.length).toBeGreaterThan(0);
      for (const row of planks) {
        expect(row).toMatchObject({
          repMin: null,
          repMax: null,
          targetDurationSeconds: seconds,
          targetRir: null,
          progressionStrategy: "time_progression",
        });
        // The rule activation asks of every stored row.
        expect(
          plannedTargetProblem(
            { modality: byId.get(row.exerciseId)!.modality, laterality: "bilateral" },
            {
              plannedSets: row.plannedSets,
              repMin: row.repMin,
              repMax: row.repMax,
              targetLoadKg: row.targetLoadKg,
              targetRir: row.targetRir,
              targetRpe: row.targetRpe,
              targetDurationSeconds: row.targetDurationSeconds,
            },
          ),
        ).toBeNull();
      }

      expect(planDraftSchema.safeParse(draft).success).toBe(true);
      const result = validateFirstCycle(draft, contextFor(input, pool));
      if (!result.ok) expect(result.errors).toEqual([]);
      expect(result.ok).toBe(true);
    });
  }
});

describe("weekShape", () => {
  it("gives a short week full-body days and a long one a split", () => {
    expect(weekShape(2).label).toBe("full body");
    expect(weekShape(3).label).toBe("full body");
    expect(weekShape(4).label).toBe("upper / lower");
    expect(weekShape(5).label).toBe("push, pull, legs");
    expect(weekShape(7).label).toBe("push, pull, legs");
  });
});

describe("templateFirstCycle", () => {
  for (const availableCount of [2, 3, 4, 5, 6, 7]) {
    for (
      let workoutsPerWeek = 2;
      workoutsPerWeek <= availableCount;
      workoutsPerWeek += 1
    ) {
      it(`plans exactly ${String(workoutsPerWeek)} workouts from ${String(availableCount)} available weekdays in each week`, () => {
        const input = profile({
          availableDays: WEEKDAYS.slice(0, availableCount),
          workoutsPerWeek,
        });
        const draft = templateFirstCycle(input, POOL, STARTS_ON);
        expect(trainingDays(draft).filter((day) => day.dayOffset < 7)).toHaveLength(
          workoutsPerWeek,
        );
        expect(trainingDays(draft).filter((day) => day.dayOffset >= 7)).toHaveLength(
          workoutsPerWeek,
        );
        expect(draft.cycleTitle).toBe(
          `First cycle: ${weekShape(workoutsPerWeek).label}`,
        );
        expect(validateFirstCycle(draft, contextFor(input)).ok).toBe(true);
      });
    }
  }

  it("reports unsupported requested sessions rather than silently making them rest", () => {
    const input = profile({ workoutsPerWeek: 3 });
    expect(() => templateFirstCycle(input, [], STARTS_ON)).toThrow(
      UnsupportedScheduleError,
    );
    expect(() =>
      templateFirstCycle({ ...input, maxWorkoutMinutes: 5 }, POOL, STARTS_ON),
    ).toThrow("Settings");
    const pushOnly = POOL.filter(
      (candidate) => bucketFor(candidate.patternSlug) === "push",
    );
    expect(() =>
      templateFirstCycle(
        { ...input, availableDays: WEEKDAYS, workoutsPerWeek: 5 },
        pushOnly,
        STARTS_ON,
      ),
    ).toThrow(UnsupportedScheduleError);
  });

  for (const dayCount of [2, 3, 4, 5, 6, 7]) {
    it(`builds a cycle the gates accept for ${String(dayCount)} available days`, () => {
      const input = profile({ availableDays: WEEKDAYS.slice(0, dayCount) });
      const draft = templateFirstCycle(input, POOL, STARTS_ON);

      expect(draft.days).toHaveLength(CYCLE_DAY_COUNT);
      expect(trainingDays(draft)).toHaveLength(dayCount * 2);

      // The wire schema and the gates, in the order production runs them.
      expect(planDraftSchema.safeParse(draft).success).toBe(true);
      const result = validateFirstCycle(draft, contextFor(input));
      if (!result.ok) expect(result.errors).toEqual([]);
      expect(result.ok).toBe(true);
    });
  }

  it("names the days after the shape it chose", () => {
    const upperLower = templateFirstCycle(
      profile({ availableDays: WEEKDAYS.slice(0, 4) }),
      POOL,
      STARTS_ON,
    );
    expect(
      trainingDays(upperLower)
        .slice(0, 4)
        .map((day) => day.name),
    ).toEqual(["Upper", "Lower", "Upper", "Lower"]);

    const split = templateFirstCycle(
      profile({ availableDays: WEEKDAYS.slice(0, 6) }),
      POOL,
      STARTS_ON,
    );
    expect(
      trainingDays(split)
        .slice(0, 3)
        .map((day) => day.name),
    ).toEqual(["Push", "Pull", "Legs"]);
  });

  it("trains only on the weekdays the user offered", () => {
    const available = WEEKDAYS.slice(0, 3);
    const draft = templateFirstCycle(
      profile({ availableDays: available }),
      POOL,
      STARTS_ON,
    );

    for (const day of draft.days) {
      const weekday = weekdayForOffset(STARTS_ON, day.dayOffset);
      expect(day.isRest).toBe(!available.includes(weekday));
    }
  });

  it("repeats week one in week two", () => {
    const draft = templateFirstCycle(profile(), POOL, STARTS_ON);
    // Week two's groups are re-keyed so ids stay unique across the cycle.
    const unmarked = (id: string | null | undefined) => id?.replace(/~2$/, "") ?? id;

    for (let dayOffset = 0; dayOffset < 7; dayOffset += 1) {
      const first = draft.days[dayOffset];
      const second = draft.days[dayOffset + 7];

      expect(second?.dayOffset).toBe(dayOffset + 7);
      expect({
        ...second,
        dayOffset,
        exercises: second?.exercises.map((exercise) => ({
          ...exercise,
          groupId: unmarked(exercise.groupId),
        })),
        ...(second?.groups
          ? {
              groups: second.groups.map((group) => ({
                ...group,
                id: unmarked(group.id) as string,
              })),
            }
          : {}),
      }).toEqual(first);
    }
  });

  it("names only exercises that were in the pool", () => {
    const draft = templateFirstCycle(profile(), POOL, STARTS_ON);
    const poolIds = new Set(POOL.map((candidate) => candidate.exerciseId));

    for (const day of draft.days) {
      for (const exercise of day.exercises) {
        expect(poolIds.has(exercise.exerciseId)).toBe(true);
      }
    }
  });

  it("never repeats an exercise within one day", () => {
    const draft = templateFirstCycle(profile(), POOL, STARTS_ON);

    for (const day of draft.days) {
      const ids = day.exercises.map((exercise) => exercise.exerciseId);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it("fills a push day from push and triceps work and gives it no core", () => {
    // A budget wide enough for every slot: which slots survive a trim is a
    // different question from what each one is filled with.
    const draft = templateFirstCycle(
      profile({ availableDays: WEEKDAYS.slice(0, 6), maxWorkoutMinutes: 80 }),
      POOL,
      STARTS_ON,
    );
    const byId = new Map(POOL.map((candidate) => [candidate.exerciseId, candidate]));
    const pushDay = draft.days.find((day) => day.name === "Push");

    expect(pushDay).toBeDefined();
    const patterns = (pushDay?.exercises ?? []).map(
      (exercise) => byId.get(exercise.exerciseId)?.patternSlug ?? "",
    );
    const buckets = patterns.map((pattern) => bucketFor(pattern));

    expect(buckets.slice(0, 4)).toEqual(["push", "push", "push", "push"]);
    expect(buckets).not.toContain("core");

    const triceps = (pushDay?.exercises ?? []).filter(
      (exercise) => exercise.groupId === pushDay?.groups?.[0]?.id,
    );
    expect(
      triceps.map((exercise) => byId.get(exercise.exerciseId)?.patternSlug),
    ).toEqual(["elbow-extension", "elbow-extension"]);
  });

  it("orders a push day overall chest, upper chest, lower chest, then a fly", () => {
    const chest: PlanCandidate[] = [
      ["Barbell Decline Bench Press", "horizontal-push"],
      ["Double Cable Chest Fly", "horizontal-adduction"],
      ["Barbell Incline Bench Press", "horizontal-push"],
      ["Barbell Bench Press", "horizontal-push"],
    ].map(([name, patternSlug]) => ({
      exerciseId: nextExerciseId(),
      name: name as string,
      modality: "strength",
      laterality: "bilateral",
      difficulty: "beginner",
      patternSlug: patternSlug as string,
      equipmentSlug: "barbell",
    }));
    const pool = [...chest, ...POOL];
    const input = profile({ availableDays: WEEKDAYS.slice(0, 6) });
    const draft = templateFirstCycle(input, pool, STARTS_ON);
    const byId = new Map(pool.map((candidate) => [candidate.exerciseId, candidate]));
    const pushDay = draft.days.find((day) => day.name === "Push");

    expect(
      (pushDay?.exercises ?? [])
        .slice(0, 4)
        .map((exercise) => byId.get(exercise.exerciseId)?.name),
    ).toEqual([
      "Barbell Bench Press",
      "Barbell Incline Bench Press",
      "Barbell Decline Bench Press",
      "Double Cable Chest Fly",
    ]);
    expect(validateFirstCycle(draft, contextFor(input, pool)).ok).toBe(true);
  });

  it("opens with a 15, 12, 10, 10 pyramid the user loads by hand", () => {
    const draft = templateFirstCycle(profile(), POOL, STARTS_ON);
    const [first, second] = draft.days[0]?.exercises ?? [];

    for (const main of [first, second]) {
      const reps = main?.plannedSets?.items.map((item) => item.reps) ?? [];
      expect(reps.slice(0, 4)).toEqual([15, 12, 10, 10]);
      // A set added to fill the session repeats the last one.
      expect(reps.slice(4).every((rep) => rep === 10)).toBe(true);
      expect(main?.sets).toBe(reps.length);
      expect(main?.progressionStrategy).toBe("manual");
      expect(main?.groupId ?? null).toBeNull();
    }
  });

  it("pairs the triceps as a superset on a push day and finishes a leg day on a core circuit", () => {
    const draft = templateFirstCycle(
      profile({ availableDays: WEEKDAYS.slice(0, 6), maxWorkoutMinutes: 120 }),
      POOL,
      STARTS_ON,
    );
    const pushDay = draft.days.find((day) => day.name === "Push");
    const legsDay = draft.days.find((day) => day.name === "Legs");

    expect(pushDay?.groups?.map((group) => [group.kind, group.label])).toEqual([
      ["superset", "Triceps"],
    ]);
    expect(legsDay?.groups?.at(-1)).toMatchObject({ kind: "circuit", label: "Core" });

    for (const day of [pushDay, legsDay]) {
      for (const group of day?.groups ?? []) {
        const members = (day?.exercises ?? []).filter(
          (exercise) => exercise.groupId === group.id,
        );
        expect(members.length).toBeGreaterThanOrEqual(2);
        for (const member of members) {
          expect(member.sets).toBe(group.rounds);
          expect(member.restSeconds).toBe(0);
        }
      }
    }
    expect(pushDay?.exercises.at(-1)?.groupId).toBe(pushDay?.groups?.at(-1)?.id);
    expect(legsDay?.exercises.at(-1)?.groupId).toBe(legsDay?.groups?.at(-1)?.id);
  });

  it("never hands cardio a carry slot", () => {
    const treadmill: PlanCandidate = {
      exerciseId: nextExerciseId(),
      name: "Treadmill Walk",
      modality: "cardio",
      laterality: "bilateral",
      difficulty: "beginner",
      patternSlug: "locomotion",
      equipmentSlug: "treadmill",
    };
    const pool = [
      treadmill,
      ...POOL.filter((candidate) => bucketFor(candidate.patternSlug) !== "carry"),
    ];
    const draft = templateFirstCycle(
      profile({ availableDays: WEEKDAYS.slice(0, 4) }),
      pool,
      STARTS_ON,
    );

    expect(
      draft.days.flatMap((day) => day.exercises.map((exercise) => exercise.exerciseId)),
    ).not.toContain(treadmill.exerciseId);
    expect(draft.warnings).toContain(
      "No carry exercises are available with the equipment on hand.",
    );
  });

  for (const budget of [45, 60, 90, 120]) {
    for (let workoutsPerWeek = 2; workoutsPerWeek <= 6; workoutsPerWeek += 1) {
      it(`fills ${String(workoutsPerWeek)} workouts into the 80-90% band of a ${String(budget)}-minute session`, () => {
        const input = profile({
          availableDays: WEEKDAYS.slice(0, 6),
          workoutsPerWeek,
          maxWorkoutMinutes: budget,
        });
        const draft = templateFirstCycle(input, POOL, STARTS_ON);

        for (const day of trainingDays(draft)) {
          const minutes = estimateDayMinutes(timedDay(day, POOL));
          expect(minutes).toBeLessThanOrEqual(budgetCeilingMinutes(budget));
          if (minutes < budgetFloorMinutes(budget)) {
            expect(draft.warnings.some((warning) => warning.startsWith(day.name))).toBe(
              true,
            );
          }
        }
        expect(validateFirstCycle(draft, contextFor(input)).ok).toBe(true);
      });
    }
  }

  it("fills a 90-minute full-body day into the 80-90% band", () => {
    const draft = templateFirstCycle(
      profile({ maxWorkoutMinutes: 90 }),
      POOL,
      STARTS_ON,
    );

    for (const day of trainingDays(draft)) {
      const minutes = estimateDayMinutes(timedDay(day, POOL));
      expect(minutes).toBeGreaterThanOrEqual(72);
      expect(minutes).toBeLessThanOrEqual(81);
    }
    expect(draft.warnings).toEqual([]);
  });

  for (const experience of ["beginner", "intermediate", "advanced"] as const) {
    for (const dayCount of [3, 4, 6]) {
      it(`builds a ${experience} ${String(dayCount)}-day week the gates accept at 90 minutes`, () => {
        const input = profile({
          experience,
          availableDays: WEEKDAYS.slice(0, dayCount),
          maxWorkoutMinutes: 90,
        });
        const draft = templateFirstCycle(input, POOL, STARTS_ON);

        expect(planDraftSchema.safeParse(draft).success).toBe(true);
        const result = validateFirstCycle(draft, contextFor(input));
        if (!result.ok) expect(result.errors).toEqual([]);
        expect(result.ok).toBe(true);
      });
    }
  }

  it("holds a core slot for time and presses a push slot for reps", () => {
    const draft = templateFirstCycle(
      profile({ maxWorkoutMinutes: 120 }),
      POOL,
      STARTS_ON,
    );
    const byId = new Map(POOL.map((candidate) => [candidate.exerciseId, candidate]));
    const day = draft.days[0];

    const core = day?.exercises.find(
      (exercise) =>
        bucketFor(byId.get(exercise.exerciseId)?.patternSlug ?? "") === "core",
    );
    const push = day?.exercises.find(
      (exercise) =>
        bucketFor(byId.get(exercise.exerciseId)?.patternSlug ?? "") === "push",
    );

    expect(core?.targetDurationSeconds).toBe(30);
    expect(core?.repMax).toBeNull();
    // A timed variant records no effort, so a held slot carries neither scale.
    expect(core?.targetRir).toBeNull();
    expect(core?.progressionStrategy).toBe("time_progression");

    expect(push?.repMin).toBe(10);
    expect(push?.repMax).toBe(15);
    expect(push?.targetRir).toBe(2);
    expect(push?.targetDurationSeconds).toBeNull();
  });

  it("targets a RIR whatever scale the profile still stores", () => {
    const draft = templateFirstCycle(profile({ effortScale: "rpe" }), POOL, STARTS_ON);
    const push = draft.days[0]?.exercises[0];

    expect(push?.targetRir).toBe(2);
    expect(push?.targetRpe).toBeNull();
  });

  it("warns about an empty bucket instead of failing", () => {
    const withoutCarries = POOL.filter(
      (candidate) => bucketFor(candidate.patternSlug) !== "carry",
    );
    const input = profile({ availableDays: WEEKDAYS.slice(0, 4) });
    const draft = templateFirstCycle(input, withoutCarries, STARTS_ON);

    expect(draft.warnings).toContain(
      "No carry exercises are available with the equipment on hand.",
    );
    expect(trainingDays(draft).length).toBeGreaterThan(0);
    expect(validateFirstCycle(draft, contextFor(input, withoutCarries)).ok).toBe(true);
  });

  it("says so rather than inventing a plan from an empty pool", () => {
    const input = profile();
    const draft = templateFirstCycle(input, [], STARTS_ON);

    expect(draft.warnings).toContain(
      "No exercises matched the equipment on hand, so no workouts were planned.",
    );
    expect(trainingDays(draft)).toHaveLength(0);
    expect(validateFirstCycle(draft, contextFor(input, [])).ok).toBe(true);
  });

  it("trims slots to fit a short session and still passes the gates", () => {
    const input = profile({ maxWorkoutMinutes: 20 });
    const draft = templateFirstCycle(input, POOL, STARTS_ON);
    const day = draft.days[0];

    expect(day?.isRest).toBe(false);
    expect(day?.exercises.length).toBeGreaterThan(0);
    expect(day?.exercises.length).toBeLessThan(6);
    expect(validateFirstCycle(draft, contextFor(input)).ok).toBe(true);
  });

  it("turns a day into rest when no single exercise would fit", () => {
    const input = profile({ maxWorkoutMinutes: 5 });
    const draft = templateFirstCycle(input, POOL, STARTS_ON);

    expect(trainingDays(draft)).toHaveLength(0);
    expect(draft.warnings.some((warning) => warning.includes("too short"))).toBe(true);
    expect(validateFirstCycle(draft, contextFor(input)).ok).toBe(true);
  });

  it("returns the same plan for the same input", () => {
    const input = profile({ availableDays: WEEKDAYS.slice(0, 5) });

    expect(templateFirstCycle(input, POOL, STARTS_ON)).toEqual(
      templateFirstCycle(input, POOL, STARTS_ON),
    );
  });

  it("honours a restriction by never seeing the exercise at all", () => {
    // The pool is the enforcement point; the template has no restriction logic
    // of its own, and this pins that division rather than assuming it.
    const input = profile();
    const pool = POOL.filter(
      (candidate) => bucketFor(candidate.patternSlug) !== "hinge",
    );
    const draft = templateFirstCycle(input, pool, STARTS_ON);
    const byId = new Map(pool.map((candidate) => [candidate.exerciseId, candidate]));

    for (const day of draft.days) {
      for (const exercise of day.exercises) {
        expect(bucketFor(byId.get(exercise.exerciseId)?.patternSlug ?? "")).not.toBe(
          "hinge",
        );
      }
    }
  });
});

describe("templateFirstCycle naming the exact lift", () => {
  const lift = (
    name: string,
    patternSlug: string,
    equipmentSlug = "barbell",
  ): PlanCandidate => ({
    exerciseId: nextExerciseId(),
    name,
    modality: "strength",
    laterality: "bilateral",
    difficulty: "beginner",
    patternSlug,
    equipmentSlug,
  });

  /**
   * The fixture's other days. Its generic lower-body names are shorter than
   * the real lifts below, and the template takes the shorter of two plain
   * names, so they are left out where a test names the lift it expects.
   */
  const OTHER_DAYS = POOL.filter(
    (candidate) => !["hinge", "knee"].includes(bucketFor(candidate.patternSlug)),
  );

  /** What a commercial gym's pool holds for the lower body, listed squat-first. */
  const lowerBody = () => [
    lift("Barbell Back Squat", "knee-dominant"),
    lift("Barbell Front Rack Squat", "knee-dominant"),
    lift("Dumbbell Goblet Squat", "knee-dominant", "dumbbell"),
    lift("Barbell Back Rack Cossack Squat", "knee-dominant"),
    lift("Barbell Back Rack Split Squat", "knee-dominant"),
    lift("Barbell Lunge", "knee-dominant"),
    lift("Dumbbell Step Up", "knee-dominant", "dumbbell"),
    lift("Barbell Good Morning", "hip-hinge"),
    lift("Barbell Sumo Deadlift", "hip-hinge"),
    lift("Barbell Conventional Deadlift", "hip-hinge"),
    lift("Barbell Romanian Deadlift", "hip-hinge"),
    lift("Barbell Rack Pull", "hip-hinge"),
    lift("Barbell Hip Thrust", "hip-extension"),
  ];

  const namesOn = (
    draft: PlanDraftPayload,
    pool: readonly PlanCandidate[],
    dayName: string,
  ) => {
    const byId = new Map(pool.map((candidate) => [candidate.exerciseId, candidate]));
    return (draft.days.find((day) => day.name === dayName)?.exercises ?? []).map(
      (exercise) => byId.get(exercise.exerciseId)?.name,
    );
  };

  /** Whether `expected` appears in `names` in that order; filling a day may add rows between. */
  const inOrder = (names: readonly (string | undefined)[], expected: string[]) => {
    let from = 0;
    return expected.every((name) => {
      const at = names.indexOf(name, from);
      from = at + 1;
      return at !== -1;
    });
  };

  const split = (days: number, maxWorkoutMinutes = 60) =>
    profile({ availableDays: WEEKDAYS.slice(0, days), maxWorkoutMinutes });

  it("runs a leg day sumo deadlift, squat, Romanian deadlift, hip extension, a split squat superset, then core", () => {
    const pool = [...lowerBody(), ...OTHER_DAYS];
    const input = split(6, 120);
    const draft = templateFirstCycle(input, pool, STARTS_ON);

    const names = namesOn(draft, pool, "Legs");
    expect(
      inOrder(names, [
        "Barbell Sumo Deadlift",
        "Barbell Back Squat",
        "Barbell Romanian Deadlift",
        "Barbell Hip Thrust",
        "Barbell Back Rack Split Squat",
        "Barbell Lunge",
      ]),
    ).toBe(true);
    // The superset comes before the core circuit that closes the day, split squat first.
    expect(names.slice(-5, -3)).toEqual([
      "Barbell Back Rack Split Squat",
      "Barbell Lunge",
    ]);
    const legs = draft.days.find((day) => day.name === "Legs");
    expect(legs?.groups?.map((group) => [group.kind, group.label])).toEqual([
      ["superset", "Legs"],
      ["circuit", "Core"],
    ]);
    expect(validateFirstCycle(draft, contextFor(input, pool)).ok).toBe(true);
  });

  it("lets a leg day's hamstring accessory be a leg curl", () => {
    const legCurl = lift("Lever Lying Leg Curl", "knee-flexion", "machine");
    const pool = [
      ...lowerBody().filter((candidate) => candidate.patternSlug !== "hip-extension"),
      legCurl,
      ...OTHER_DAYS,
    ];
    const input = split(6, 120);
    const draft = templateFirstCycle(input, pool, STARTS_ON);

    expect(
      inOrder(namesOn(draft, pool, "Legs"), [
        "Barbell Sumo Deadlift",
        "Barbell Back Squat",
        "Barbell Romanian Deadlift",
        "Lever Lying Leg Curl",
        "Barbell Back Rack Split Squat",
      ]),
    ).toBe(true);
    expect(validateFirstCycle(draft, contextFor(input, pool)).ok).toBe(true);
  });

  it("shares the hamstring accessory between a hip thrust and a leg curl across the week", () => {
    const legCurl = lift("Lever Lying Leg Curl", "knee-flexion", "machine");
    const pool = [...lowerBody(), legCurl, ...OTHER_DAYS];
    const byId = new Map(pool.map((candidate) => [candidate.exerciseId, candidate]));
    const draft = templateFirstCycle(split(6, 120), pool, STARTS_ON);
    const legDays = draft.days.filter((day) => day.name === "Legs");
    const accessories = legDays
      .slice(0, 2)
      .map((day) =>
        day.exercises
          .map((exercise) => byId.get(exercise.exerciseId)?.name)
          .find((name) => name === "Barbell Hip Thrust" || name === legCurl.name),
      );

    expect(legDays.length).toBeGreaterThanOrEqual(2);
    expect(new Set(accessories)).toEqual(new Set(["Barbell Hip Thrust", legCurl.name]));
  });

  it("never fills a squat slot with a leg curl", () => {
    const legCurl = lift("Lever Lying Leg Curl", "knee-flexion", "machine");
    const pool = [
      ...lowerBody().filter((candidate) => candidate.patternSlug !== "knee-dominant"),
      legCurl,
      ...POOL.filter((candidate) => bucketFor(candidate.patternSlug) !== "knee"),
    ];
    const input = split(4);
    const draft = templateFirstCycle(input, pool, STARTS_ON);

    // A curl in the knee bucket would have filled the squat and split squat
    // slots and kept this warning away.
    expect(draft.warnings).toContain(
      "No knee exercises are available with the equipment on hand.",
    );
    expect(bucketFor("knee-flexion")).toBe("hinge");
    expect(validateFirstCycle(draft, contextFor(input, pool)).ok).toBe(true);
  });

  it("keeps a leg day to knee, hinge and core work", () => {
    const pool = [...lowerBody(), ...OTHER_DAYS];
    const draft = templateFirstCycle(split(6), pool, STARTS_ON);
    const byId = new Map(pool.map((candidate) => [candidate.exerciseId, candidate]));
    const legs = draft.days.find((day) => day.name === "Legs");

    for (const exercise of legs?.exercises ?? []) {
      expect(["knee", "hinge", "core"]).toContain(
        bucketFor(byId.get(exercise.exerciseId)?.patternSlug ?? ""),
      );
    }
  });

  it("opens a leg day on a conventional deadlift when the pool has no sumo", () => {
    const pool = [
      ...lowerBody().filter((candidate) => !candidate.name.includes("Sumo")),
      ...OTHER_DAYS,
    ];
    const draft = templateFirstCycle(split(6), pool, STARTS_ON);

    expect(namesOn(draft, pool, "Legs").slice(0, 2)).toEqual([
      "Barbell Conventional Deadlift",
      "Barbell Back Squat",
    ]);
  });

  it("opens on a loaded lift rather than a bodyweight one listed first", () => {
    const pool = [
      {
        ...lift("Bodyweight Face the Wall Squat", "knee-dominant", "bodyweight"),
        modality: "bodyweight",
      },
      // Filed as strength by the importer, but it takes no weight either.
      lift("Bodyweight Squat to Bench", "knee-dominant", "bodyweight"),
      ...lowerBody(),
      ...OTHER_DAYS,
    ];
    const draft = templateFirstCycle(split(4), pool, STARTS_ON);
    const byId = new Map(pool.map((candidate) => [candidate.exerciseId, candidate]));
    const openers = draft.days
      .filter((day) => day.name === "Lower")
      .map((day) => byId.get(day.exercises[0]?.exerciseId ?? "")?.name);

    expect(openers.length).toBeGreaterThan(1);
    expect(openers).not.toContain("Bodyweight Face the Wall Squat");
    expect(openers).not.toContain("Bodyweight Squat to Bench");
  });

  it("still gives a leg day a hinge when no deadlift is on hand", () => {
    const pool = [
      ...lowerBody().filter((candidate) => !/Sumo|Conventional/.test(candidate.name)),
      ...OTHER_DAYS,
    ];
    const input = split(6);
    const draft = templateFirstCycle(input, pool, STARTS_ON);
    const names = namesOn(draft, pool, "Legs");

    expect(names.length).toBeGreaterThanOrEqual(6);
    expect(names).toContain("Barbell Romanian Deadlift");
    expect(new Set(names).size).toBe(names.length);
    expect(validateFirstCycle(draft, contextFor(input, pool)).ok).toBe(true);
  });

  it("closes a pull day's compounds on a rack pull, or a conventional deadlift without one", () => {
    const pool = [...lowerBody(), ...OTHER_DAYS];
    const withRackPull = templateFirstCycle(split(6), pool, STARTS_ON);
    expect(namesOn(withRackPull, pool, "Pull")[2]).toBe("Barbell Rack Pull");

    const noRackPull = [
      ...lowerBody().filter((candidate) => !candidate.name.includes("Rack Pull")),
      ...OTHER_DAYS,
    ];
    const draft = templateFirstCycle(split(6), noRackPull, STARTS_ON);
    expect(namesOn(draft, noRackPull, "Pull")[2]).toBe("Barbell Conventional Deadlift");
  });

  it("runs a lower day squat, deadlift, split squat, Romanian deadlift", () => {
    const pool = [...lowerBody(), ...OTHER_DAYS];
    const input = split(4);
    const draft = templateFirstCycle(input, pool, STARTS_ON);

    expect(namesOn(draft, pool, "Lower").slice(0, 4)).toEqual([
      "Barbell Back Squat",
      "Barbell Conventional Deadlift",
      "Barbell Back Rack Split Squat",
      "Barbell Romanian Deadlift",
    ]);
    expect(validateFirstCycle(draft, contextFor(input, pool)).ok).toBe(true);
  });

  it("opens push and pull days on the lift by name, whatever sorts first", () => {
    // Real openGym names. The dip, the rear-delt raise and the pullover share
    // the press's, the row's and the pulldown's patterns and sort first.
    const pool = [
      lift("Assisted Chest Dip (Kneeling)", "horizontal-push", "machine"),
      lift("Barbell Bench Press", "horizontal-push"),
      lift("Barbell Incline Bench Press", "horizontal-push"),
      lift("Barbell Incline Lying Rear Delt Raise", "horizontal-pull"),
      lift("Barbell Bent Over Row", "horizontal-pull"),
      lift("Barbell Pullover", "vertical-pull"),
      lift("Cable Pulldown", "vertical-pull", "cable"),
      ...lowerBody(),
      ...POOL.filter(
        (candidate) => !["push", "pull"].includes(bucketFor(candidate.patternSlug)),
      ),
    ];
    const draft = templateFirstCycle(split(5), pool, STARTS_ON);

    expect(namesOn(draft, pool, "Push").slice(0, 2)).toEqual([
      "Barbell Bench Press",
      "Barbell Incline Bench Press",
    ]);
    expect(namesOn(draft, pool, "Pull").slice(0, 2)).toEqual([
      "Cable Pulldown",
      "Barbell Bent Over Row",
    ]);
  });

  it("names a squat and a Romanian deadlift on a full-body day", () => {
    const pool = [...lowerBody(), ...OTHER_DAYS];
    const input = split(3);
    const draft = templateFirstCycle(input, pool, STARTS_ON);
    const names = namesOn(draft, pool, "Full body A");

    expect(names[0]).toBe("Barbell Back Squat");
    expect(names[2]).toBe("Barbell Romanian Deadlift");
    expect(validateFirstCycle(draft, contextFor(input, pool)).ok).toBe(true);
  });
});

describe("templateFirstCycle for a first cycle through a Sunday", () => {
  it.each([
    ["2026-09-08", 13],
    ["2026-09-09", 19],
    ["2026-09-10", 18],
    ["2026-09-11", 17],
    // Cycles written under the earlier nearest-Sunday rule.
    ["2026-09-09", 12],
    ["2026-09-10", 11],
  ])("lays a %s start across %i days by weekday", (startsOn, dayCount) => {
    const input = profile({ availableDays: [1, 3, 5], workoutsPerWeek: 3 });
    const draft = templateFirstCycle(input, POOL, startsOn, dayCount);

    expect(draft.days.map((day) => day.dayOffset)).toEqual(
      Array.from({ length: dayCount }, (_unused, offset) => offset),
    );
    // Every date carries the planned week's day for its own weekday.
    for (const day of draft.days) {
      const week = draft.days[day.dayOffset % 7]!;
      expect({ name: day.name, isRest: day.isRest }).toEqual({
        name: week.name,
        isRest: week.isRest,
      });
    }
    const gated = validateFirstCycle(draft, {
      ...contextFor(input),
      startsOn,
      dayCount,
    });
    expect(gated.ok).toBe(true);
  });

  it("describes the cycle without calling it two weeks", () => {
    const draft = templateFirstCycle(
      profile({ workoutsPerWeek: 2 }),
      POOL,
      STARTS_ON,
      12,
    );
    expect(draft.summary).toMatch(/^Your first cycle of /);
    expect(draft.summary).not.toContain("Two weeks");
  });
});

describe("templateFirstCycle with cardio after lifting", () => {
  const treadmill: PlanCandidate = {
    exerciseId: nextExerciseId(),
    name: "Treadmill Walk",
    modality: "cardio",
    laterality: "bilateral",
    difficulty: "beginner",
    patternSlug: "locomotion",
    equipmentSlug: "treadmill",
  };
  const inclineWalk: PlanCandidate = {
    ...treadmill,
    exerciseId: nextExerciseId(),
    name: "Incline Treadmill Walk (12-3-30)",
  };
  const withTreadmill = [...POOL, treadmill, inclineWalk];
  const byId = new Map(
    withTreadmill.map((candidate) => [candidate.exerciseId, candidate]),
  );
  const isCardio = (exerciseId: string) => byId.get(exerciseId)?.modality === "cardio";
  const minutes = (day: PlanDraftPayload["days"][number]) =>
    estimateDayMinutes(timedDay(day, withTreadmill));

  const sixDays = (overrides: Partial<PlannerProfile> = {}) =>
    profile({
      availableDays: WEEKDAYS.slice(0, 6),
      maxWorkoutMinutes: 90,
      includeCardio: true,
      ...overrides,
    });

  it("ends every training day with one cardio block, a low-impact one on the leg day", () => {
    expect(weekShape(6).label).toBe("push, pull, legs");
    const input = sixDays();
    const draft = templateFirstCycle(input, withTreadmill, STARTS_ON);
    expect(new Set(trainingDays(draft).map((day) => day.name))).toEqual(
      new Set(["Push", "Pull", "Legs"]),
    );

    for (const day of trainingDays(draft)) {
      const cardio = day.exercises.filter((exercise) => isCardio(exercise.exerciseId));
      const total = minutes(day);
      expect(total).toBeLessThanOrEqual(90);

      expect(cardio).toEqual([
        day.name === "Legs"
          ? cardioRow(inclineWalk, LOW_IMPACT_CARDIO_EXPLANATION)
          : cardioRow(treadmill),
      ]);
      // Last, after every lift and the leg day's core circuit.
      expect(day.exercises.at(-1)).toEqual(cardio[0]);
      const circuits = new Set(
        (day.groups ?? [])
          .filter((group) => group.kind === "circuit")
          .map((group) => group.id),
      );
      expect(
        day.exercises.some((exercise) => circuits.has(exercise.groupId ?? "")),
      ).toBe(day.name === "Legs");

      // The whole day, cardio included, sits in the session's band.
      expect(total).toBeLessThanOrEqual(budgetCeilingMinutes(90));
      if (total < budgetFloorMinutes(90)) {
        expect(draft.warnings.some((warning) => warning.startsWith(day.name))).toBe(
          true,
        );
      }
    }

    expect(planDraftSchema.safeParse(draft).success).toBe(true);
    const result = validateFirstCycle(draft, contextFor(input, withTreadmill));
    if (!result.ok) expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
  });

  for (const budget of [75, 90, 120]) {
    it(`keeps the whole day, cardio included, in the band of a ${String(budget)}-minute session`, () => {
      const input = sixDays({ maxWorkoutMinutes: budget });
      const draft = templateFirstCycle(input, withTreadmill, STARTS_ON);

      for (const day of trainingDays(draft)) {
        const total = minutes(day);
        expect(total).toBeLessThanOrEqual(budgetCeilingMinutes(budget));
        if (total < budgetFloorMinutes(budget)) {
          expect(draft.warnings.some((warning) => warning.startsWith(day.name))).toBe(
            true,
          );
        }
      }
    });
  }

  it("fits every day's lifting into the hour the cardio leaves", () => {
    const draft = templateFirstCycle(sixDays(), withTreadmill, STARTS_ON);

    for (const day of trainingDays(draft)) {
      const lifting = {
        ...day,
        exercises: day.exercises.filter((exercise) => !isCardio(exercise.exerciseId)),
      };
      expect(minutes(lifting)).toBeLessThanOrEqual(60);
    }
  });

  it("leaves a leg day without cardio, and says so, when nothing low-impact is on hand", () => {
    const pool = [...POOL, treadmill];
    const input = sixDays();
    const draft = templateFirstCycle(input, pool, STARTS_ON);
    const isRunning = (exerciseId: string) => exerciseId === treadmill.exerciseId;

    for (const day of trainingDays(draft)) {
      const count = day.exercises.filter((exercise) => isRunning(exercise.exerciseId));
      expect(count).toHaveLength(day.name === "Legs" ? 0 : 1);
    }
    expect(draft.warnings).toContain(
      "Cardio was left off Legs: no low-impact cardio suits your equipment.",
    );
    expect(validateFirstCycle(draft, contextFor(input, pool)).ok).toBe(true);
  });

  it("plans no cardio anywhere when the toggle is off", () => {
    for (const includeCardio of [false, undefined]) {
      const input = sixDays({ includeCardio });
      const draft = templateFirstCycle(input, withTreadmill, STARTS_ON);

      expect(
        draft.days.flatMap((day) =>
          day.exercises.filter((exercise) => isCardio(exercise.exerciseId)),
        ),
      ).toEqual([]);
      expect(validateFirstCycle(draft, contextFor(input, withTreadmill)).ok).toBe(true);
    }
  });

  it("leaves cardio off a session too short for it, and says so", () => {
    const input = sixDays({ maxWorkoutMinutes: 60 });
    const draft = templateFirstCycle(input, withTreadmill, STARTS_ON);

    expect(
      draft.days.flatMap((day) =>
        day.exercises.filter((exercise) => isCardio(exercise.exerciseId)),
      ),
    ).toEqual([]);
    expect(draft.warnings).toContain(
      "Cardio was left off: it needs a workout of at least 75 minutes, and yours is 60.",
    );
  });

  it("never draws cardio into a carry slot, only into the block", () => {
    const input = sixDays({ availableDays: WEEKDAYS.slice(0, 4) });
    const draft = templateFirstCycle(input, withTreadmill, STARTS_ON);

    expect(new Set(trainingDays(draft).map((day) => day.name))).toEqual(
      new Set(["Upper", "Lower"]),
    );
    for (const day of trainingDays(draft)) {
      const cardio = day.exercises.filter((exercise) => isCardio(exercise.exerciseId));
      // The lower day is a leg day, so its block is the low-impact one.
      expect(cardio).toEqual([
        day.name === "Upper"
          ? cardioRow(treadmill)
          : cardioRow(inclineWalk, LOW_IMPACT_CARDIO_EXPLANATION),
      ]);
    }
    expect(validateFirstCycle(draft, contextFor(input, withTreadmill)).ok).toBe(true);
  });
});

describe("rest preference", () => {
  const split = (restPreference?: PlannerProfile["restPreference"]) =>
    profile({
      availableDays: WEEKDAYS.slice(0, 6),
      maxWorkoutMinutes: 90,
      experience: "intermediate",
      ...(restPreference === undefined ? {} : { restPreference }),
    });

  /** The distinct rests the plan writes: on rows, and after a superset or circuit round. */
  function restsOf(input: PlannerProfile) {
    const draft = templateFirstCycle(input, POOL, STARTS_ON);
    const rows = new Set<number>();
    const groups = new Set<number>();

    for (const day of trainingDays(draft)) {
      for (const exercise of day.exercises) {
        if (exercise.groupId == null) rows.add(exercise.restSeconds);
      }
      for (const group of day.groups ?? []) {
        groups.add(group.restSecondsAfter ?? -1);
      }
    }

    return { rows: [...rows].sort((a, b) => a - b), groups: [...groups] };
  }

  it("plans an absent preference exactly as the standard one", () => {
    expect(templateFirstCycle(split(), POOL, STARTS_ON)).toEqual(
      templateFirstCycle(split("standard"), POOL, STARTS_ON),
    );
  });

  it("writes today's rests under standard, group rest included", () => {
    const { rows, groups } = restsOf(split("standard"));
    expect(rows.every((rest) => rest === 90 || rest === 60)).toBe(true);
    expect(rows).toContain(90);
    expect(rows).toContain(60);
    expect(groups).toEqual([60]);
  });

  it("writes thirty seconds everywhere under short", () => {
    expect(restsOf(split("short"))).toEqual({ rows: [30], groups: [30] });
  });

  it("writes the long rests, group rest included", () => {
    const { rows, groups } = restsOf(split("long"));
    expect(rows).toEqual([90, 150]);
    expect(groups).toEqual([90]);
  });

  it("gives a lone member of a superset the accessory rest of the preset", () => {
    // With one arm exercise in the pool the arm superset has a single member,
    // which rests like an accessory rather than as a group of one.
    const lone = POOL.find((candidate) => candidate.patternSlug === "elbow-extension");
    if (!lone) throw new Error("the fixture pool has no triceps exercise");
    const pool = [
      ...POOL.filter((candidate) => bucketFor(candidate.patternSlug) !== "arms"),
      lone,
    ];

    for (const [restPreference, accessory] of [
      ["short", 30],
      ["standard", 60],
      ["long", 90],
    ] as const) {
      const rows = trainingDays(
        templateFirstCycle(split(restPreference), pool, STARTS_ON),
      ).flatMap((day) =>
        day.exercises.filter((row) => row.exerciseId === lone.exerciseId),
      );

      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row.groupId ?? null).toBeNull();
        expect(row.restSeconds).toBe(accessory);
      }
    }
  });
});
