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
import { templateFirstCycle, weekShape } from "@/domain/planning/template-first-cycle";
import { UnsupportedScheduleError } from "@/domain/planning/workout-schedule";
import {
  validateFirstCycle,
  weekdayForOffset,
  type FirstCycleContext,
} from "@/domain/planning/validate-first-cycle";
import { CYCLE_DAY_COUNT } from "@/lib/cycles/plan-input";
import { planDraftSchema } from "@/server/ai/schemas/plan-draft";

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

    for (let dayOffset = 0; dayOffset < 7; dayOffset += 1) {
      const first = draft.days[dayOffset];
      const second = draft.days[dayOffset + 7];

      expect(second?.dayOffset).toBe(dayOffset + 7);
      expect({ ...second, dayOffset }).toEqual(first);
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

  it("fills each slot from the bucket the template asked for", () => {
    const draft = templateFirstCycle(
      profile({ availableDays: WEEKDAYS.slice(0, 6) }),
      POOL,
      STARTS_ON,
    );
    const byId = new Map(POOL.map((candidate) => [candidate.exerciseId, candidate]));
    const pushDay = draft.days.find((day) => day.name === "Push");

    expect(pushDay).toBeDefined();
    const buckets = (pushDay?.exercises ?? []).map((exercise) =>
      bucketFor(byId.get(exercise.exerciseId)?.patternSlug ?? ""),
    );
    expect(buckets).toEqual(["push", "push", "push", "arms", "core"]);
  });

  it("holds a core slot for time and presses a push slot for reps", () => {
    const draft = templateFirstCycle(profile(), POOL, STARTS_ON);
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

    expect(push?.repMin).toBe(8);
    expect(push?.repMax).toBe(12);
    expect(push?.targetRir).toBe(2);
    expect(push?.targetDurationSeconds).toBeNull();
  });

  it("uses the effort scale the user chose", () => {
    const draft = templateFirstCycle(profile({ effortScale: "rpe" }), POOL, STARTS_ON);
    const push = draft.days[0]?.exercises[0];

    expect(push?.targetRpe).toBe(8);
    expect(push?.targetRir).toBeNull();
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
      "No exercises matched the equipment on hand, so no sessions were planned.",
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

describe("templateFirstCycle for a first cycle through the nearest Sunday", () => {
  it.each([
    ["2026-09-09", 12],
    ["2026-09-10", 11],
    ["2026-09-11", 17],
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
