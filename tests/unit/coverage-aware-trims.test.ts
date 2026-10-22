import { describe, expect, it } from "vitest";

import type {
  PlanCandidate,
  PlanDraftDay,
  PlanDraftExercise,
  PlannerProfile,
} from "@/domain/planning/contract";
import { estimateDayMinutes } from "@/domain/planning/estimate-duration";
import {
  poolLookup,
  timedDay,
  trimDayToBudget,
} from "@/domain/planning/fill-to-budget";
import { bucketForSlug } from "@/domain/planning/pattern-slugs";
import { finishDraft } from "@/domain/planning/finish-draft";
import {
  groupsMissingFrom,
  rowsKeepingGroups,
  unitToDrop,
} from "@/domain/planning/muscle-coverage";
import {
  trimDayToSession,
  type TrimmableExercise,
} from "@/domain/planning/trim-day-to-session";
import { catalogPool } from "../fixtures/catalog-pool";

/**
 * A short day gives up an extra before it gives up a group's only work.
 *
 * Dropping from the end of the day takes the arm superset and the closing core
 * circuit first, and those are the only triceps, biceps and abs some days have.
 * Every trim that fits a day to a session shares one rule: a unit whose required
 * groups another unit still covers goes before a unit that is a group's last.
 */

const POOL = catalogPool();
const lookup = poolLookup(POOL);
const named = (name: string): PlanCandidate => {
  const found = POOL.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`pool has no ${name}`);
  return found;
};

const BENCH = named("Barbell Bench Press");
const INCLINE = named("Barbell Incline Bench Press");
const FLY = named("Double Cable Chest Fly");
const PRESS = named("Barbell Overhead Press");
const RAISE = named("Double Dumbbell Lateral Raise");
const SKULL_CRUSHER = named("Barbell Floor Skull Crusher");
const SQUAT = named("Barbell High Bar Back Squat");
const LUNGE = named("Barbell Lunge");
const PLANK = named("Bodyweight Plank");
const TREADMILL = named("Treadmill Walk");

function exercise(
  candidate: PlanCandidate,
  overrides: Partial<PlanDraftExercise> = {},
) {
  const held = candidate.modality === "isometric";
  return {
    exerciseId: candidate.exerciseId,
    allowedActionId: null,
    sets: 4,
    repMin: held ? null : 8,
    repMax: held ? null : 10,
    targetDurationSeconds: held ? 30 : null,
    targetRir: held ? null : 2,
    targetRpe: null,
    restSeconds: 90,
    groupId: null,
    plannedSets: null,
    progressionStrategy: "double_progression",
    sourceType: "established",
    explanation: "Work.",
    ...overrides,
  } satisfies PlanDraftExercise;
}

function dayOf(candidates: readonly PlanCandidate[], name = "Push A"): PlanDraftDay {
  return {
    dayOffset: 0,
    name,
    isRest: false,
    exercises: candidates.map((candidate) => exercise(candidate)),
  };
}

const minutesOf = (day: PlanDraftDay) => estimateDayMinutes(timedDay(day, POOL));
const idsOf = (day: PlanDraftDay) => day.exercises.map((row) => row.exerciseId);

describe("unitToDrop", () => {
  const rows = (...candidates: PlanCandidate[]) =>
    candidates.map((candidate) => ({ exerciseId: candidate.exerciseId }));
  const units = (count: number) =>
    Array.from({ length: count }, (_unused, index) => ({ groupId: null, index }));

  it("drops the last unit when the day is none of the three kinds", () => {
    const day = { exercises: rows(BENCH, INCLINE) };

    expect(unitToDrop(day, units(2), null, lookup)).toEqual({
      groupId: null,
      index: 1,
    });
  });

  it("passes over a group's only work for an extra that another unit covers", () => {
    // Chest, shoulders, then triceps last: the extra chest lift goes first.
    const day = { exercises: rows(BENCH, INCLINE, PRESS, SKULL_CRUSHER) };

    expect(unitToDrop(day, units(4), "push", lookup)).toEqual({
      groupId: null,
      index: 1,
    });
  });

  it("takes the last extra when several are redundant", () => {
    const day = { exercises: rows(BENCH, PRESS, SKULL_CRUSHER, INCLINE, FLY) };

    expect(unitToDrop(day, units(5), "push", lookup)).toEqual({
      groupId: null,
      index: 4,
    });
  });

  it("falls back to the last unit once every unit is a group's only work", () => {
    const day = { exercises: rows(BENCH, PRESS, SKULL_CRUSHER) };

    expect(unitToDrop(day, units(3), "push", lookup)).toEqual({
      groupId: null,
      index: 2,
    });
  });

  it("treats a superset as one unit whose groups are those of all its rows", () => {
    const day = {
      exercises: [
        { exerciseId: BENCH.exerciseId, groupId: null },
        { exerciseId: INCLINE.exerciseId, groupId: null },
        { exerciseId: SKULL_CRUSHER.exerciseId, groupId: "arms" },
        { exerciseId: RAISE.exerciseId, groupId: "arms" },
      ],
    };
    const grouped = [
      { groupId: null, index: 0 },
      { groupId: null, index: 1 },
      { groupId: "arms", index: 2 },
    ];

    // The arm superset is the day's only triceps and shoulder work, so the
    // second chest lift goes and the superset stays whole.
    expect(unitToDrop(day, grouped, "push", lookup)).toEqual({
      groupId: null,
      index: 1,
    });
  });

  it("returns nothing for a day with no units", () => {
    expect(unitToDrop({ exercises: [] }, [], "push", lookup)).toBeUndefined();
  });
});

describe("rowsKeepingGroups", () => {
  it("keeps, for each required group, the first row in day order that works it", () => {
    const day = rows(BENCH, INCLINE, PRESS, SKULL_CRUSHER);

    expect([...rowsKeepingGroups(day, lookup)]).toEqual([day[0], day[2], day[3]]);
  });

  it("keeps nothing on a day that is none of the three kinds", () => {
    expect(
      rowsKeepingGroups(rows(BENCH, named("Barbell Bent Over Row")), lookup).size,
    ).toBe(0);
  });

  it("keeps one row for two groups it covers", () => {
    const day = rows(SQUAT, LUNGE, PLANK);

    expect([...rowsKeepingGroups(day, lookup)]).toEqual([day[0], day[2]]);
  });

  function rows(...candidates: PlanCandidate[]) {
    return candidates.map((candidate) => ({ exerciseId: candidate.exerciseId }));
  }
});

describe("trimDayToBudget on a push, pull or leg day", () => {
  it("drops an extra chest lift before the triceps work that closes the day", () => {
    const day = dayOf([BENCH, INCLINE, PRESS, SKULL_CRUSHER]);
    const withoutIncline = dayOf([BENCH, PRESS, SKULL_CRUSHER]);

    const trimmed = trimDayToBudget(day, minutesOf(withoutIncline), POOL);

    expect(idsOf(trimmed)).toEqual(idsOf(withoutIncline));
  });

  it("keeps trimming extras while any remain, then the last unit", () => {
    const day = dayOf([BENCH, INCLINE, FLY, PRESS, SKULL_CRUSHER]);

    const trimmed = trimDayToBudget(
      day,
      minutesOf(dayOf([BENCH, PRESS, SKULL_CRUSHER])),
      POOL,
    );
    expect(idsOf(trimmed)).toEqual(
      [BENCH, PRESS, SKULL_CRUSHER].map((c) => c.exerciseId),
    );

    const tighter = trimDayToBudget(day, minutesOf(dayOf([BENCH, PRESS])), POOL);
    expect(idsOf(tighter)).toEqual([BENCH, PRESS].map((c) => c.exerciseId));
  });

  it("trims from the end as it always did on a day that is none of the three kinds", () => {
    const row = named("Barbell Bent Over Row");
    const day = dayOf([BENCH, row, INCLINE]);

    const trimmed = trimDayToBudget(day, minutesOf(dayOf([BENCH, row])), POOL);

    expect(idsOf(trimmed)).toEqual([BENCH, row].map((c) => c.exerciseId));
  });

  it("leaves cardio on a day it trims", () => {
    const day = dayOf([BENCH, INCLINE, PRESS, SKULL_CRUSHER, TREADMILL]);

    const trimmed = trimDayToBudget(
      day,
      minutesOf(dayOf([BENCH, PRESS, SKULL_CRUSHER, TREADMILL])),
      POOL,
    );

    expect(idsOf(trimmed)).toEqual(
      [BENCH, PRESS, SKULL_CRUSHER, TREADMILL].map((c) => c.exerciseId),
    );
  });
});

describe("trimDayToSession with rows to keep", () => {
  type Row = TrimmableExercise & { name: string };
  let counter = 0;
  function row(candidate: PlanCandidate): Row {
    counter += 1;
    return {
      id: `row-${String(counter)}`,
      name: candidate.name,
      groupId: null,
      laterality: "bilateral",
      modality: candidate.modality,
      sets: 4,
      repMin: 8,
      repMax: 10,
      targetDurationSeconds: null,
      restSeconds: 90,
      plannedSets: null,
      primaryPatternSlug: candidate.patternSlug,
    };
  }
  const minutes = (rows: readonly Row[]) =>
    estimateDayMinutes({
      exercises: rows.map((entry) => ({
        ...entry,
        patternBucket: bucketForSlug(entry.primaryPatternSlug),
      })),
      groups: [],
    });
  const named_ = (rows: readonly Row[]) => rows.map((entry) => entry.name);

  it("ends the day with the arm work by default, and with the extra when the arm work is kept", () => {
    const bench = row(BENCH);
    const press = row(PRESS);
    const raise = row(RAISE);
    const crusher = row(SKULL_CRUSHER);
    const all = [bench, press, raise, crusher];
    const budget = minutes([bench, press, raise]) + 1;

    const plain = trimDayToSession(
      { isRest: false, exercises: all, groups: [] },
      budget,
    );
    expect(plain.status).toBe("trimmed");
    expect(named_(plain.exercises)).toEqual(named_([bench, press, raise]));

    const held = trimDayToSession(
      { isRest: false, exercises: all, groups: [] },
      budget,
      new Set([crusher]),
    );
    expect(held.status).toBe("trimmed");
    expect(named_(held.exercises)).toContain(crusher.name);
    expect(named_(held.exercises)).not.toContain(raise.name);
    expect(minutes(held.exercises)).toBeLessThanOrEqual(budget);
  });

  it("lets the session win when the kept rows alone cannot fit", () => {
    const bench = row(BENCH);
    const raise = row(RAISE);
    const crusher = row(SKULL_CRUSHER);
    const budget = minutes([bench]) + 1;

    const result = trimDayToSession(
      { isRest: false, exercises: [bench, raise, crusher], groups: [] },
      budget,
      new Set([raise, crusher]),
    );

    expect(result.status).toBe("trimmed");
    expect(named_(result.exercises)).toEqual(named_([bench]));
    expect(minutes(result.exercises)).toBeLessThanOrEqual(budget);
  });
});

describe("a push day with two pulling rows among its pressing", () => {
  const PROFILE: PlannerProfile = {
    goal: "Build strength",
    experience: "intermediate",
    availableDays: [1, 2, 3, 4, 5],
    workoutsPerWeek: 5,
    maxWorkoutMinutes: 75,
    effortScale: "rir",
    noveltyPreference: "balanced",
    unitSystem: "metric",
    restrictions: [],
    includeCardio: true,
  };

  const rows = [
    BENCH,
    INCLINE,
    PRESS,
    RAISE,
    SKULL_CRUSHER,
    named("Cable Rope Floor Skull Crusher"),
    named("Cable Rope Seated Row"),
    named("Barbell Bent Over Row"),
  ];

  function finished(name: string): PlanDraftDay {
    const draft = {
      schemaVersion: 1,
      cycleTitle: "Push",
      summary: "A push day.",
      warnings: [],
      days: [{ ...dayOf(rows, name), dayOffset: 0 }],
    } as const;
    return finishDraft(draft as never, PROFILE, POOL, 20, { fill: true })
      .days[0] as PlanDraftDay;
  }

  it("keeps the triceps, the shoulders and the chest when the cardio makes it shorter", () => {
    const trimmed = finished("Push");

    expect(idsOf(trimmed)).toContain(TREADMILL.exerciseId);
    expect(idsOf(trimmed).length).toBeLessThan(rows.length + 1);
    expect(groupsMissingFrom("push", trimmed.exercises, lookup)).toEqual([]);
    // The second chest press, which another lift covers, goes before any group's last lift.
    expect(idsOf(trimmed)).toContain(PRESS.exerciseId);
    expect(idsOf(trimmed)).toContain(BENCH.exerciseId);
  });
});

describe("a mixed day whose name claims no kind", () => {
  it("is read again as it loses rows, so the triceps outlast the second chest press", () => {
    const CURL = named("Barbell Bicep Curl");
    const ROW = named("Barbell Bent Over Row");
    const mixed = dayOf([BENCH, INCLINE, PRESS, SKULL_CRUSHER, ROW, CURL], "Day 1");
    const wanted = dayOf([BENCH, PRESS, SKULL_CRUSHER], "Day 1");

    const trimmed = trimDayToBudget(mixed, minutesOf(wanted), POOL);

    expect(idsOf(trimmed)).toEqual(idsOf(wanted));
  });
});
