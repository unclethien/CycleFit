import { describe, expect, it } from "vitest";

import type {
  PlanCandidate,
  PlanDraftDay,
  PlanDraftPayload,
  PlannerProfile,
} from "@/domain/planning/contract";
import { cardioReserveMinutes } from "@/domain/planning/day-kind";
import { estimateDayMinutes } from "@/domain/planning/estimate-duration";
import {
  budgetCeilingMinutes,
  budgetFloorMinutes,
  growthUnits,
  timedDay,
  withoutUnit,
} from "@/domain/planning/fill-to-budget";
import {
  classifyDay,
  coreOnUpperSplit,
  type DayKind,
  GROUP_LABEL,
  groupsMissingFrom,
  isSplitWeek,
  KIND_LABEL,
  missingGroups,
  REQUIRED_GROUPS,
} from "@/domain/planning/muscle-coverage";
import { REST_PREFERENCES } from "@/domain/planning/rest-preference";
import {
  coverageFeasible,
  templateFirstCycle,
} from "@/domain/planning/template-first-cycle";
import {
  validateFirstCycle,
  type FirstCycleContext,
} from "@/domain/planning/validate-first-cycle";

import { catalogPool } from "../fixtures/catalog-pool";
import { lookupOf } from "../fixtures/plan-candidate";

/**
 * Push, pull and legs days cover the muscles they are named for, whatever the
 * session length, rest preference or experience, and the template never writes
 * a day its own gate would refuse.
 */

/** A Monday, so the first week is Monday to Sunday. */
const STARTS_ON = "2026-09-07";
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 0];

function profile(overrides: Partial<PlannerProfile> = {}): PlannerProfile {
  return {
    goal: "Build strength",
    experience: "intermediate",
    availableDays: EVERY_DAY,
    workoutsPerWeek: 5,
    maxWorkoutMinutes: 90,
    effortScale: "rir",
    noveltyPreference: "balanced",
    unitSystem: "metric",
    restrictions: [],
    includeCardio: true,
    restPreference: "standard",
    ...overrides,
  };
}

function contextFor(
  input: PlannerProfile,
  pool: readonly PlanCandidate[],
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

const firstWeek = (draft: PlanDraftPayload) =>
  draft.days.filter((day) => day.dayOffset < 7 && !day.isRest);

const namesOf = (day: PlanDraftDay, pool: readonly PlanCandidate[]) => {
  const lookup = lookupOf(pool);
  return day.exercises.map((exercise) => lookup(exercise.exerciseId)?.name ?? "");
};

/** The day without the app's cardio block, as the lifting's share of the session is measured. */
function liftingOf(day: PlanDraftDay, pool: readonly PlanCandidate[]): PlanDraftDay {
  const lookup = lookupOf(pool);
  return {
    ...day,
    exercises: day.exercises.filter(
      (exercise) => lookup(exercise.exerciseId)?.modality !== "cardio",
    ),
  };
}

const liftingMinutes = (day: PlanDraftDay, pool: readonly PlanCandidate[]) =>
  estimateDayMinutes(timedDay(liftingOf(day, pool), pool));

const dayNamed = (draft: PlanDraftPayload, name: string, nth = 0) =>
  firstWeek(draft).filter((day) => day.name === name)[nth] as PlanDraftDay;

/** The kind of day the template named a day for. */
const KIND_OF_DAY: Readonly<Record<string, DayKind>> = {
  Push: "push",
  Pull: "pull",
  Legs: "legs",
};

describe("a push, pull and legs week from a gym's catalog", () => {
  const pool = catalogPool();
  const draft = templateFirstCycle(profile(), pool, STARTS_ON);
  const lookup = lookupOf(pool);

  it("trains push, pull and legs, then push and pull again", () => {
    expect(firstWeek(draft).map((day) => day.name)).toEqual([
      "Push",
      "Pull",
      "Legs",
      "Push",
      "Pull",
    ]);
  });

  it("covers every group its day is named for", () => {
    for (const day of firstWeek(draft)) {
      expect(missingGroups(day, lookup)).toEqual([]);
    }
  });

  it("gives push and pull days no core circuit, and a leg day one", () => {
    for (const day of firstWeek(draft)) {
      const kind = classifyDay(day.exercises, lookup);
      if (kind === "push" || kind === "pull") {
        expect(coreOnUpperSplit(day, lookup)).toBe(false);
        expect(day.groups?.some((group) => group.kind === "circuit") ?? false).toBe(
          false,
        );
      } else {
        expect(day.groups?.map((group) => group.label)).toContain("Core");
      }
    }
  });

  it("reads the shoulder press and the shrug by name, not the lift that shares a pattern", () => {
    const push = namesOf(dayNamed(draft, "Push"), pool);
    const pull = namesOf(dayNamed(draft, "Pull"), pool);

    expect(push).toContain("Barbell Overhead Press");
    expect(push).not.toContain("Barbell Half Kneeling Overhead Press");
    expect(push).not.toContain("Bodyweight Standing Wall Angels");
    expect(pull).toContain("Barbell Shrug");
    expect(pull).not.toContain("Double Dumbbell Tall Kneeling Shrug");
  });

  it("takes the next shoulder press and shrug on the second push and pull days", () => {
    const names = (name: string, nth: number) =>
      namesOf(dayNamed(draft, name, nth), pool);

    expect(names("Push", 1)).not.toContain("Barbell Overhead Press");
    expect(names("Push", 1)).toContain("Double Dumbbell Arnold Press");
    expect(names("Pull", 1)).not.toContain("Barbell Shrug");
    expect(names("Pull", 1)).toContain("Double Dumbbell Shrug");
  });

  it("is a plan the gates accept", () => {
    expect(validateFirstCycle(draft, contextFor(profile(), pool)).ok).toBe(true);
  });
});

describe("what a short session gives up", () => {
  const pool = catalogPool();
  const input = (maxWorkoutMinutes: number) =>
    profile({ maxWorkoutMinutes, includeCardio: false });

  it("drops the extras in rank order and keeps a lateral raise longest", () => {
    const push = (minutes: number) =>
      namesOf(
        dayNamed(templateFirstCycle(input(minutes), pool, STARTS_ON), "Push"),
        pool,
      );

    const long = push(120);
    expect(long).toContain("Double Dumbbell Lateral Raise");
    expect(long).toContain("Double Cable Chest Fly");
    expect(long).toContain("Barbell Decline Bench Press");

    const medium = push(60);
    expect(medium).toContain("Double Dumbbell Lateral Raise");
    expect(medium).not.toContain("Double Cable Chest Fly");
    expect(medium).not.toContain("Barbell Decline Bench Press");
  });

  it("drops a second lift for a group before a group's only lift", () => {
    const draft = templateFirstCycle(input(45), pool, STARTS_ON);
    const lookup = lookupOf(pool);
    const push = dayNamed(draft, "Push");

    expect(missingGroups(push, lookup)).toEqual([]);
    expect(namesOf(push, pool)).not.toContain("Barbell Incline Bench Press");
    expect(draft.warnings.some((warning) => warning.includes("no room for"))).toBe(
      false,
    );
  });

  it("keeps a push day's chest, shoulders and triceps on the shortest session it can", () => {
    const draft = templateFirstCycle(input(45), pool, STARTS_ON);

    expect(namesOf(dayNamed(draft, "Push"), pool)).toEqual([
      expect.stringMatching(/Bench Press/),
      "Barbell Overhead Press",
      expect.stringMatching(/Skull Crusher/),
      expect.stringMatching(/Skull Crusher/),
    ]);
  });
});

describe("a session too short for a group", () => {
  const pool = catalogPool();
  const input = profile({ maxWorkoutMinutes: 25, includeCardio: false });
  const draft = templateFirstCycle(input, pool, STARTS_ON);
  const lookup = lookupOf(pool);

  it("cuts the groups from the end of the day and says which", () => {
    const push = dayNamed(draft, "Push");

    expect(missingGroups(push, lookup)).toEqual(["triceps"]);
    expect(draft.warnings).toContain(
      "A 25-minute session leaves no room for triceps on push days.",
    );
  });

  it("only ever cuts a group coverageFeasible says the session cannot hold", () => {
    for (const day of firstWeek(draft)) {
      const kind = KIND_OF_DAY[day.name] as DayKind;
      const feasible = coverageFeasible(kind, input, pool);

      expect(
        groupsMissingFrom(kind, day.exercises, lookup).filter((group) =>
          feasible.includes(group),
        ),
      ).toEqual([]);
    }
  });

  it("fits the budget", () => {
    for (const day of firstWeek(draft)) {
      expect(estimateDayMinutes(timedDay(day, pool))).toBeLessThanOrEqual(25);
    }
  });
});

describe("a pool missing a group's lifts", () => {
  it("covers shoulders with a lateral raise when no press is on hand", () => {
    const pool = catalogPool({ without: /Overhead Press|Arnold Press/ });
    const draft = templateFirstCycle(profile(), pool, STARTS_ON);

    expect(missingGroups(dayNamed(draft, "Push"), lookupOf(pool))).toEqual([]);
    expect(namesOf(dayNamed(draft, "Push"), pool)).toContain(
      "Double Dumbbell Lateral Raise",
    );
  });

  it("says so, and does not call the group feasible, when nothing trains it", () => {
    const pool = catalogPool({ without: /Shrug/ });
    const draft = templateFirstCycle(profile(), pool, STARTS_ON);

    expect(coverageFeasible("pull", profile(), pool)).toEqual(["back", "biceps"]);
    expect(draft.warnings).toContain(
      "No traps exercises are available with the equipment on hand.",
    );
    expect(missingGroups(dayNamed(draft, "Pull"), lookupOf(pool))).toEqual(["traps"]);
  });

  it("does not hand a curl to the triceps slot", () => {
    const pool = catalogPool({ without: /Skull Crusher/ });
    const push = dayNamed(templateFirstCycle(profile(), pool, STARTS_ON), "Push");

    expect(coverageFeasible("push", profile(), pool)).toEqual(["chest", "shoulders"]);
    expect(missingGroups(push, lookupOf(pool))).toEqual(["triceps"]);
  });
});

describe("coverageFeasible", () => {
  const pool = catalogPool();

  it("holds every group at 60, 90 and 120 minutes for every rest and experience", () => {
    for (const experience of ["beginner", "intermediate", "advanced"] as const) {
      for (const restPreference of REST_PREFERENCES) {
        for (const maxWorkoutMinutes of [60, 90, 120]) {
          for (const includeCardio of [false, true]) {
            const input = profile({
              experience,
              restPreference,
              maxWorkoutMinutes,
              includeCardio,
            });

            for (const kind of ["push", "pull", "legs"] as const) {
              expect(coverageFeasible(kind, input, pool)).toEqual(
                REQUIRED_GROUPS[kind],
              );
            }
          }
        }
      }
    }
  });

  it("gives up the groups at the end of a day first when the session is short", () => {
    const short = profile({ maxWorkoutMinutes: 25, includeCardio: false });

    expect(coverageFeasible("push", short, pool)).toEqual(["chest", "shoulders"]);
    expect(coverageFeasible("pull", short, pool)).toEqual(["back", "traps"]);
  });

  it("is empty for a pool with nothing to train", () => {
    expect(coverageFeasible("push", profile(), [])).toEqual([]);
  });
});

describe("the template grid", () => {
  const pool = catalogPool();
  const lookup = lookupOf(pool);

  for (const experience of ["beginner", "intermediate", "advanced"] as const) {
    for (const maxWorkoutMinutes of [45, 60, 90, 120]) {
      for (const includeCardio of [false, true]) {
        for (const restPreference of REST_PREFERENCES) {
          const label = `${experience}, ${String(maxWorkoutMinutes)} min, cardio ${includeCardio ? "on" : "off"}, ${restPreference} rests`;

          it(`writes covered, banded days that pass the gates: ${label}`, () => {
            const input = profile({
              experience,
              maxWorkoutMinutes,
              includeCardio,
              restPreference,
            });
            const draft = templateFirstCycle(input, pool, STARTS_ON);

            // What a gate in error mode would refuse: a group the template could
            // have fitted and did not.
            for (const day of firstWeek(draft)) {
              const kind = KIND_OF_DAY[day.name] as DayKind;
              const feasible = coverageFeasible(kind, input, pool);
              const missing = groupsMissingFrom(kind, day.exercises, lookup);

              expect(classifyDay(day.exercises, lookup)).toBe(kind);

              expect(missing.filter((group) => feasible.includes(group))).toEqual([]);
              // A group left out is one the warnings name.
              for (const group of missing) {
                expect(
                  draft.warnings.some(
                    (warning) =>
                      warning.includes("leaves no room for") &&
                      warning.includes(GROUP_LABEL[group]) &&
                      warning.includes(`on ${KIND_LABEL[kind]} days`),
                  ),
                ).toBe(true);
              }
              if (kind === "push" || kind === "pull") {
                expect(coreOnUpperSplit(day, lookup)).toBe(false);
              }
            }

            expect(validateFirstCycle(draft, contextFor(input, pool)).ok).toBe(true);
          });

          it(`fills the lifting's share of the session, or says it cannot: ${label}`, () => {
            const input = profile({
              experience,
              maxWorkoutMinutes,
              includeCardio,
              restPreference,
            });
            const draft = templateFirstCycle(input, pool, STARTS_ON);
            const reserve = cardioReserveMinutes(input);
            const floor = budgetFloorMinutes(maxWorkoutMinutes, reserve);
            const ceiling = budgetCeilingMinutes(maxWorkoutMinutes, reserve);

            for (const day of firstWeek(draft)) {
              const lifting = liftingMinutes(day, pool);

              expect(lifting).toBeLessThanOrEqual(maxWorkoutMinutes - reserve);

              if (lifting < floor) {
                expect(
                  draft.warnings.some((warning) =>
                    warning.startsWith(`${day.name} plans`),
                  ),
                ).toBe(true);
              }

              // Over the band only when every block left is a group's only lift.
              if (lifting > ceiling) {
                const bare = liftingOf(day, pool);
                const kind = KIND_OF_DAY[day.name] as DayKind;
                for (const unit of growthUnits(bare)) {
                  expect(
                    groupsMissingFrom(kind, withoutUnit(bare, unit).exercises, lookup),
                  ).not.toEqual([]);
                }
              }
            }
          });
        }
      }
    }
  }

  it("adds the extras at 120 minutes", () => {
    for (const restPreference of REST_PREFERENCES) {
      const draft = templateFirstCycle(
        profile({ maxWorkoutMinutes: 120, restPreference }),
        pool,
        STARTS_ON,
      );
      const push = namesOf(dayNamed(draft, "Push"), pool);

      expect(push).toContain("Double Dumbbell Lateral Raise");
      expect(push.length).toBeGreaterThan(6);
    }
  });

  it("adds every extra at 120 minutes when rests are short or standard", () => {
    for (const restPreference of ["short", "standard"] as const) {
      const push = namesOf(
        dayNamed(
          templateFirstCycle(
            profile({ maxWorkoutMinutes: 120, restPreference }),
            pool,
            STARTS_ON,
          ),
          "Push",
        ),
        pool,
      );

      expect(push).toContain("Double Dumbbell Lateral Raise");
      expect(push).toContain("Double Cable Chest Fly");
      expect(push).toContain("Barbell Decline Bench Press");
    }
  });
});

describe("the template against its own gate, for every week shape", () => {
  const pool = catalogPool();
  const lookup = lookupOf(pool);
  const cells: PlannerProfile[] = [];

  for (const workoutsPerWeek of [2, 3, 4, 5, 6]) {
    for (const experience of ["beginner", "intermediate", "advanced"] as const) {
      for (const maxWorkoutMinutes of [30, 45, 60, 75, 90, 105, 120]) {
        for (const includeCardio of [false, true]) {
          for (const restPreference of REST_PREFERENCES) {
            cells.push(
              profile({
                workoutsPerWeek,
                experience,
                maxWorkoutMinutes,
                includeCardio,
                restPreference,
              }),
            );
          }
        }
      }
    }
  }

  const labelOf = (input: PlannerProfile) =>
    `${String(input.workoutsPerWeek)}/wk, ${input.experience}, ${String(input.maxWorkoutMinutes)} min, cardio ${input.includeCardio ? "on" : "off"}, ${String(input.restPreference)} rests`;

  it("covers the grid: every shape, session length, cardio choice and rest", () => {
    expect(cells).toHaveLength(5 * 3 * 7 * 2 * REST_PREFERENCES.length);
  });

  it("writes a week its own gate in error mode accepts, never one it refuses", () => {
    const refused: string[] = [];

    for (const input of cells) {
      const draft = templateFirstCycle(input, pool, STARTS_ON);
      const gated = validateFirstCycle(draft, {
        ...contextFor(input, pool),
        coverage: "error",
      });
      if (!gated.ok) {
        refused.push(
          `${labelOf(input)}: ${gated.errors.map((error) => error.message).join(" ")}`,
        );
      }
    }

    expect(refused).toEqual([]);
  });

  it("checks a week only when it is push, pull and legs, and then holds every feasible group", () => {
    for (const input of cells) {
      const draft = templateFirstCycle(input, pool, STARTS_ON);
      const split = isSplitWeek(draft.days, lookup);

      // Five and six workouts are the split; fewer are full-body or upper/lower.
      expect([labelOf(input), split]).toEqual([
        labelOf(input),
        (input.workoutsPerWeek ?? 0) >= 5,
      ]);
      if (!split) continue;

      for (const day of firstWeek(draft)) {
        const kind = KIND_OF_DAY[day.name] as DayKind;
        const feasible = coverageFeasible(kind, input, pool);

        expect([
          labelOf(input),
          day.name,
          groupsMissingFrom(kind, day.exercises, lookup).filter((group) =>
            feasible.includes(group),
          ),
        ]).toEqual([labelOf(input), day.name, []]);
      }
    }
  });
});

describe("a day the picker would have cost a group", () => {
  /**
   * The picker hands the second pull day each slot's next lift. Making those
   * next lifts single-sided doubles what they cost, which puts the day over a
   * 25-minute session where the first pull day's cheaper picks fit.
   */
  const pool = catalogPool({ cardio: false }).map((candidate) =>
    /^(Bar Pull Up|Double Dumbbell Shrug|Cable Guillotine Curl|Double Dumbbell Bent Over Row|Cable Reverse Grip Lat Pulldown)$/.test(
      candidate.name,
    )
      ? { ...candidate, laterality: "unilateral" }
      : candidate,
  );
  const input = profile({
    maxWorkoutMinutes: 25,
    includeCardio: false,
  });

  it("is written again from the check's own picks rather than left without lifts", () => {
    const draft = templateFirstCycle(input, pool, STARTS_ON);
    const feasible = coverageFeasible("pull", input, pool);

    expect(feasible).toContain("back");
    for (const day of firstWeek(draft).filter((entry) => entry.name === "Pull")) {
      expect(day.exercises.length).toBeGreaterThan(0);
      expect(
        groupsMissingFrom("pull", day.exercises, lookupOf(pool)).filter((group) =>
          feasible.includes(group),
        ),
      ).toEqual([]);
    }
  });
});
