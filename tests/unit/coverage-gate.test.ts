import { describe, expect, it } from "vitest";

import type {
  PlanCandidate,
  PlanDraftDay,
  PlanDraftExercise,
  PlanDraftPayload,
  PlannerProfile,
} from "@/domain/planning/contract";
import {
  coverageProblems,
  revalidateStoredCycle,
  validateFirstCycle,
  type CoverageMode,
  type FirstCycleContext,
} from "@/domain/planning/validate-first-cycle";
import { CYCLE_DAY_COUNT } from "@/lib/cycles/plan-input";
import { PLAN_DRAFT_SCHEMA_VERSION } from "@/server/ai/schemas/plan-draft";
import { catalogPool } from "../fixtures/catalog-pool";

/**
 * Gate 15: a push, pull or leg day has to work the groups it is named for.
 *
 * What matters is when it refuses. A model's or the template's first draft is
 * held to it, because the template can always answer with a day that passes. A
 * plan somebody already has, or one they edited, is never refused for it: the
 * gate only says so in a warning. And a group the session has no room for is
 * never refused either, because no draft could satisfy it.
 */

const STARTS_ON = "2026-09-07";
const MONDAY = 1;

const POOL = catalogPool();
const byName = (name: string): PlanCandidate => {
  const found = POOL.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`pool has no ${name}`);
  return found;
};

const BENCH = byName("Barbell Bench Press");
const INCLINE = byName("Barbell Incline Bench Press");
const PRESS = byName("Barbell Overhead Press");
const SKULL_CRUSHER = byName("Barbell Floor Skull Crusher");
const ROW = byName("Barbell Bent Over Row");
const PULL_UP = byName("Bar Pull Up");
const CURL = byName("Barbell Bicep Curl");
const SHRUG = byName("Barbell Shrug");
const SQUAT = byName("Barbell High Bar Back Squat");
const HINGE = byName("Barbell Romanian Deadlift");
const PLANK = byName("Bodyweight Plank");
const DECLINE = byName("Barbell Decline Bench Press");
const FLY = byName("Double Cable Chest Fly");
const SECOND_ROW = byName("Double Dumbbell Bent Over Row");
const RACK_PULL = byName("Barbell Rack Pull");

function profile(overrides: Partial<PlannerProfile> = {}): PlannerProfile {
  return {
    goal: "Get stronger",
    experience: "intermediate",
    availableDays: [MONDAY],
    maxWorkoutMinutes: 120,
    effortScale: "rir",
    noveltyPreference: "balanced",
    unitSystem: "metric",
    restrictions: [],
    ...overrides,
  };
}

function row(candidate: PlanCandidate): PlanDraftExercise {
  const held = candidate.modality === "isometric";
  return {
    exerciseId: candidate.exerciseId,
    allowedActionId: null,
    sets: 3,
    repMin: held ? null : 8,
    repMax: held ? null : 12,
    targetDurationSeconds: held ? 30 : null,
    targetRir: held ? null : 2,
    targetRpe: null,
    restSeconds: 90,
    progressionStrategy: held ? "time_progression" : "double_progression",
    sourceType: "established",
    explanation: "Work for the day.",
  };
}

function day(
  dayOffset: number,
  name: string,
  candidates: readonly PlanCandidate[],
): PlanDraftDay {
  return {
    dayOffset,
    name,
    isRest: false,
    exercises: candidates.map(row),
  };
}

function context(
  coverage: CoverageMode | undefined,
  overrides: Partial<FirstCycleContext> = {},
): FirstCycleContext {
  let counter = 0;
  return {
    startsOn: STARTS_ON,
    profile: profile(),
    candidatesById: new Map(POOL.map((candidate) => [candidate.exerciseId, candidate])),
    userEquipmentSlugs: new Set(POOL.map((candidate) => candidate.equipmentSlug)),
    restrictedPatternSlugs: new Set(),
    restrictedExerciseIds: new Set(),
    newId: () => {
      counter += 1;
      return `00000000-0000-4000-9000-${String(counter).padStart(12, "0")}`;
    },
    ...(coverage === undefined ? {} : { coverage }),
    ...overrides,
  };
}

/** A push day that works chest and nothing else it is named for. */
const CHEST_ONLY = day(0, "Push A", [BENCH, INCLINE]);
/** A whole push day. */
const WHOLE_PUSH = day(0, "Push A", [BENCH, PRESS, SKULL_CRUSHER]);

/**
 * Whole days that make a draft a push, pull and legs week, which is the only
 * kind of week the gate looks at. They work every group, so they say nothing.
 */
const WHOLE_FILLERS = [
  day(3, "Whole push", [BENCH, PRESS, SKULL_CRUSHER]),
  day(4, "Whole pull", [ROW, CURL, SHRUG]),
  day(5, "Whole legs", [SQUAT, PLANK]),
];
const inSplitWeek = (...days: PlanDraftDay[]): PlanDraftDay[] => [
  ...days,
  ...WHOLE_FILLERS,
];

describe("coverageProblems", () => {
  it("refuses a push day with no shoulders or triceps in error mode, naming the day and the groups", () => {
    const { errors, warnings } = coverageProblems(
      inSplitWeek(CHEST_ONLY),
      context("error"),
    );

    expect(warnings).toEqual([]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      gate: 15,
      path: "days[0].exercises",
      message:
        "Push A is a push day with no shoulders or triceps, and push days train chest, shoulders and triceps.",
    });
  });

  it("only warns about the same day in warn mode", () => {
    const { errors, warnings } = coverageProblems(
      inSplitWeek(CHEST_ONLY),
      context("warn"),
    );

    expect(errors).toEqual([]);
    expect(warnings).toEqual([
      "Push A is a push day with no shoulders or triceps, and push days train chest, shoulders and triceps.",
    ]);
  });

  it("says nothing when the mode is off or absent", () => {
    for (const mode of ["off", undefined] as const) {
      expect(coverageProblems(inSplitWeek(CHEST_ONLY), context(mode))).toEqual({
        errors: [],
        warnings: [],
      });
    }
  });

  it("is silent on a push day that works all three groups", () => {
    expect(coverageProblems([WHOLE_PUSH], context("error"))).toEqual({
      errors: [],
      warnings: [],
    });
  });

  it("holds a pull day to back, biceps and traps, and a leg day to legs and abs", () => {
    const pull = coverageProblems(
      inSplitWeek(day(1, "Pull A", [ROW, PULL_UP])),
      context("error"),
    );
    const legs = coverageProblems(
      inSplitWeek(day(2, "Legs A", [SQUAT, HINGE])),
      context("error"),
    );

    expect(pull.errors[0]?.message).toBe(
      "Pull A is a pull day with no biceps or traps, and pull days train back, biceps and traps.",
    );
    expect(legs.errors[0]?.message).toBe(
      "Legs A is a leg day with no abs, and leg days train legs and abs.",
    );
    expect(
      coverageProblems(
        inSplitWeek(
          day(1, "Pull A", [ROW, CURL, SHRUG]),
          day(2, "Legs A", [SQUAT, PLANK]),
        ),
        context("error"),
      ),
    ).toEqual({ errors: [], warnings: [] });
  });

  it("leaves a full-body or upper day alone", () => {
    const fullBody = day(0, "Full body", [BENCH, ROW, SQUAT]);
    const upper = day(0, "Upper", [BENCH, ROW]);

    expect(coverageProblems([fullBody, upper], context("error"))).toEqual({
      errors: [],
      warnings: [],
    });
  });

  it("only warns for a group the session has no room for, even in error mode", () => {
    // Thirty minutes with standard rests fits chest and shoulders on a push
    // day but not triceps, so no draft could be asked for them.
    const tight = context("error", {
      profile: profile({ maxWorkoutMinutes: 30, restPreference: "standard" }),
    });
    const { errors, warnings } = coverageProblems(
      inSplitWeek(day(0, "Push A", [BENCH, PRESS])),
      tight,
    );

    expect(errors).toEqual([]);
    expect(warnings).toEqual([
      "A 30-minute session leaves no room for triceps on push days.",
    ]);
  });

  it("still refuses the groups the same short session does have room for", () => {
    const tight = context("error", {
      profile: profile({ maxWorkoutMinutes: 30, restPreference: "standard" }),
    });
    const { errors, warnings } = coverageProblems(inSplitWeek(CHEST_ONLY), tight);

    expect(errors.map((error) => error.message)).toEqual([
      "Push A is a push day with no shoulders, and push days train chest, shoulders and triceps.",
    ]);
    expect(warnings).toEqual([
      "A 30-minute session leaves no room for triceps on push days.",
    ]);
  });

  it("only warns for a group no candidate in the pool can supply", () => {
    const withoutShrugs = POOL.filter((candidate) => !/Shrug/.test(candidate.name));
    const thinned = context("error", {
      candidatesById: new Map(
        withoutShrugs.map((candidate) => [candidate.exerciseId, candidate]),
      ),
    });
    const { errors, warnings } = coverageProblems(
      inSplitWeek(day(1, "Pull A", [ROW, CURL])),
      thinned,
    );

    expect(errors).toEqual([]);
    expect(warnings).toEqual([
      "A 120-minute session leaves no room for traps on pull days.",
    ]);
  });

  it("warns about a core circuit on a push or pull day", () => {
    const { errors, warnings } = coverageProblems(
      inSplitWeek(day(0, "Push A", [BENCH, PRESS, SKULL_CRUSHER, PLANK])),
      context("error"),
    );

    expect(errors).toEqual([]);
    expect(warnings).toEqual([
      "Push A carries a core circuit; push and pull days leave core for the leg day.",
    ]);
  });

  it("refuses only the days in scope, and warns about the rest", () => {
    const week = inSplitWeek(
      { ...CHEST_ONLY, dayOffset: 0 },
      { ...CHEST_ONLY, dayOffset: 7, name: "Push B" },
    );
    const { errors, warnings } = coverageProblems(
      week,
      context("error", { coverageOffsets: [7] }),
    );

    expect(errors.map((error) => error.path)).toEqual(["days[1].exercises"]);
    expect(errors[0]?.message).toContain("Push B is a push day");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("Push A is a push day");
  });

  it("still refuses a day in scope when the same day out of scope warned in the same words first", () => {
    const week = inSplitWeek(
      { ...CHEST_ONLY, dayOffset: 0, name: "Push" },
      { ...CHEST_ONLY, dayOffset: 7, name: "Push" },
    );
    const { errors, warnings } = coverageProblems(
      week,
      context("error", { coverageOffsets: [7] }),
    );

    expect(errors.map((error) => error.path)).toEqual(["days[1].exercises"]);
    expect(errors[0]?.message).toContain("Push is a push day with no shoulders");
    // The out-of-scope day is still told as a warning.
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toBe(errors[0]?.message);
  });

  it("refuses the same words once, however many days in scope repeat them", () => {
    const week = inSplitWeek(
      { ...CHEST_ONLY, dayOffset: 7, name: "Push" },
      { ...CHEST_ONLY, dayOffset: 10, name: "Push" },
    );

    expect(
      coverageProblems(week, context("error", { coverageOffsets: [7, 10] })).errors,
    ).toHaveLength(1);
  });

  it("leaves an upper day, which mixes pressing and pulling, alone even in a push, pull and legs week", () => {
    const upper = day(1, "Upper", [BENCH, ROW, INCLINE, PULL_UP, SKULL_CRUSHER, CURL]);

    expect(coverageProblems(inSplitWeek(upper), context("error"))).toEqual({
      errors: [],
      warnings: [],
    });
  });

  it("says nothing of a week that is not push, pull and legs, its days weighted as they may be", () => {
    // An upper day of four pressing rows to three pulling ones, and a lower
    // day: the reported plan. Neither is held to shoulders, triceps or abs.
    const upper = day(0, "Upper", [BENCH, ROW, INCLINE, PULL_UP, SKULL_CRUSHER, CURL]);
    const lower = day(1, "Lower", [SQUAT, HINGE]);
    expect(coverageProblems([upper, lower], context("error"))).toEqual({
      errors: [],
      warnings: [],
    });

    // A push day and a pull day with no legs day is no split either.
    expect(
      coverageProblems(
        [day(0, "Push A", [BENCH, INCLINE]), day(1, "Pull A", [ROW, PULL_UP])],
        context("error"),
      ),
    ).toEqual({ errors: [], warnings: [] });
  });

  describe("a day named for its kind that is not plainly one", () => {
    const wholeLegs = day(2, "Legs", [SQUAT, PLANK]);
    const wholePull = day(1, "Pull", [ROW, CURL, SHRUG]);
    const wholePush = day(0, "Push", [BENCH, PRESS, SKULL_CRUSHER]);
    const messages = (days: PlanDraftDay[]) =>
      coverageProblems(days, context("error")).errors.map((error) => error.message);

    it("still holds the week to its gaps when a chest-only push carries two rows", () => {
      const ambiguous = day(0, "Push", [BENCH, INCLINE, DECLINE, FLY, ROW, SECOND_ROW]);
      const gappyPull = day(1, "Pull", [ROW, PULL_UP, SHRUG]);

      expect(messages([ambiguous, gappyPull, wholeLegs])).toEqual([
        "Push is a push day with no shoulders or triceps, and push days train chest, shoulders and triceps.",
        "Pull is a pull day with no biceps, and pull days train back, biceps and traps.",
      ]);
      // With one row the day is plainly a push day, and the same two gaps show.
      expect(
        messages([
          day(0, "Push", [BENCH, INCLINE, DECLINE, FLY, ROW]),
          gappyPull,
          wholeLegs,
        ]),
      ).toHaveLength(2);
    });

    it("counts a pull with a second hinge as a pull day, so the week's push gap is refused", () => {
      const pull = day(1, "Pull", [PULL_UP, ROW, RACK_PULL, HINGE, SHRUG, CURL, CURL]);

      expect(messages([CHEST_ONLY, pull, wholeLegs])).toEqual([
        "Push A is a push day with no shoulders or triceps, and push days train chest, shoulders and triceps.",
      ]);
    });

    it("counts a short pull of a pull-up, a hinge and a shrug as a pull day with no biceps", () => {
      const pull = day(1, "Pull", [PULL_UP, RACK_PULL, SHRUG]);

      expect(messages([CHEST_ONLY, pull, wholeLegs])).toEqual([
        "Push A is a push day with no shoulders or triceps, and push days train chest, shoulders and triceps.",
        "Pull is a pull day with no biceps, and pull days train back, biceps and traps.",
      ]);
    });

    it("does not read a day named for a kind its rows mostly are not", () => {
      const named = day(1, "Pull", [BENCH, INCLINE, ROW, CURL]);

      expect(messages([wholePush, named, wholeLegs])).toEqual([]);
    });

    it("takes no kind from an upper, lower or full-body name", () => {
      const upper = day(1, "Upper", [
        BENCH,
        ROW,
        INCLINE,
        PULL_UP,
        SKULL_CRUSHER,
        CURL,
      ]);
      const lower = day(2, "Lower", [SQUAT, HINGE, ROW]);

      expect(messages([wholePush, wholePull, upper, lower])).toEqual([]);
      expect(
        coverageProblems(
          [day(0, "Full body A", [BENCH, ROW, SQUAT]), wholePull],
          context("error"),
        ),
      ).toEqual({ errors: [], warnings: [] });
    });
  });

  it("says a message once when a week repeats across the cycle", () => {
    const week = inSplitWeek(
      { ...CHEST_ONLY, dayOffset: 0 },
      { ...CHEST_ONLY, dayOffset: 7 },
    );

    expect(coverageProblems(week, context("warn")).warnings).toHaveLength(1);
  });

  it("names a day with no name by its position", () => {
    const { warnings } = coverageProblems(
      inSplitWeek({ ...CHEST_ONLY, name: "" }),
      context("warn"),
    );

    expect(warnings[0]?.startsWith("Day 1 is a push day")).toBe(true);
  });
});

function draftOf(days: PlanDraftDay[]): PlanDraftPayload {
  const rest = Array.from({ length: CYCLE_DAY_COUNT }, (_unused, dayOffset) => ({
    dayOffset,
    name: "Rest",
    isRest: true,
    exercises: [],
  }));
  for (const trained of days) rest[trained.dayOffset] = trained as never;
  return {
    schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
    cycleTitle: "First cycle",
    summary: "Push on Monday.",
    warnings: [],
    days: rest,
  };
}

describe("validateFirstCycle with the coverage gate", () => {
  const week = inSplitWeek(CHEST_ONLY);
  const gappy = draftOf([
    ...week,
    ...week.map((trained) => ({ ...trained, dayOffset: trained.dayOffset + 7 })),
  ]);
  const weekdays = { profile: profile({ availableDays: [1, 4, 5, 6] }) };

  it("refuses a chest-only push day as gate 15 in error mode", () => {
    const result = validateFirstCycle(gappy, context("error", weekdays));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect([...new Set(result.errors.map((error) => error.gate))]).toEqual([15]);
  });

  it("accepts it with a warning in warn mode, once, after the draft's own warnings", () => {
    const result = validateFirstCycle(
      { ...gappy, warnings: ["Take it easy."] },
      context("warn", weekdays),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.warnings).toEqual([
      "Take it easy.",
      "Push A is a push day with no shoulders or triceps, and push days train chest, shoulders and triceps.",
    ]);
  });

  it("accepts it without a word when the mode is off", () => {
    const result = validateFirstCycle(gappy, context("off", weekdays));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.warnings).toEqual([]);
  });

  it("never refuses a stored plan: the stored-plan check does not look at coverage", () => {
    const accepted = validateFirstCycle(gappy, context("off", weekdays));
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;

    expect(revalidateStoredCycle(accepted.plan, context("error", weekdays))).toEqual(
      [],
    );
  });
});
