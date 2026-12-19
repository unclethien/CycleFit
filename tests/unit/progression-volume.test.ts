import { describe, expect, it } from "vitest";

import type { ExerciseConfig } from "@/domain/progression/next-prescription";
import { DELOAD_AFTER, MAX_SETS } from "@/domain/progression/policies";
import { PLANNED_TARGET_BOUNDS } from "@/lib/cycles/plan-input";

import { ask, hist } from "./progression/reference-fixtures";

/**
 * Volume progression: a clean session buys a set, not a plate. Only at the set
 * ceiling does the weight move, and the sets drop back to where the plan
 * started them.
 */

const row = (overrides: Partial<ExerciseConfig> = {}): ExerciseConfig => ({
  policy: "volume",
  mode: "reps",
  sets: 3,
  reps: 8,
  isUpper: true,
  ...overrides,
});

const target = { sets: 3, reps: 8 };
const sets = (weight: number, count: number, reps = 8): (number | null)[] => [
  weight,
  ...Array.from({ length: count }, () => reps),
];

describe("volume: the first session", () => {
  it("has nothing to grow from until something is logged", () => {
    const p = ask([], row());

    expect(p).toMatchObject({ policy: "volume", kind: "first" });
    expect(p.weight).toBeUndefined();
    expect(p.sets).toBeUndefined();
    expect(p.why?.[0]).toBeTruthy();
  });
});

describe("volume: up, hold and deload", () => {
  const table = [
    {
      name: "adds a set at the same weight after a clean session",
      entries: hist([sets(50, 3)], target),
      kind: "up",
      weight: 50,
      sets: 4,
    },
    {
      name: "keeps adding sets up to the ceiling",
      entries: hist([sets(50, 5)], target),
      kind: "up",
      weight: 50,
      sets: MAX_SETS,
    },
    {
      name: "adds load and returns to the plan's sets at the ceiling",
      entries: hist([sets(50, MAX_SETS)], target),
      kind: "up",
      weight: 52.5,
      sets: 3,
    },
    {
      name: "repeats the session that was not clean",
      entries: hist([sets(50, 4), [50, 8, 8, 8, 7]], target),
      kind: "hold",
      weight: 50,
      sets: 4,
    },
    {
      name: "deloads the weight and the sets after three short sessions",
      entries: hist(
        [
          [50, 8, 8, 7],
          [50, 8, 8, 7],
          [50, 8, 8, 7],
        ],
        target,
      ),
      kind: "deload",
      weight: 45,
      sets: 3,
    },
  ] as const;

  for (const testCase of table) {
    it(testCase.name, () => {
      const p = ask([...testCase.entries], row());

      expect(p.kind).toBe(testCase.kind);
      expect(p.weight).toBe(testCase.weight);
      expect(p.sets).toBe(testCase.sets);
      expect(p.reps).toBe(8);
    });
  }

  it("deloads after three misses, like the other load policies", () => {
    expect(DELOAD_AFTER.volume).toBe(3);
    expect(ask(hist([[50, 8, 8, 7]], target), row()).kind).toBe("hold");
  });
});

describe("volume: bounds and edges", () => {
  it("never prescribes more sets than the ceiling, whatever was logged", () => {
    const overshot = ask(hist([sets(50, 9)], target), row());

    expect(overshot.sets).toBeLessThanOrEqual(MAX_SETS);
    expect(overshot.sets).toBeLessThanOrEqual(PLANNED_TARGET_BOUNDS.sets.max);
    expect(overshot.weight).toBe(52.5);
  });

  it("keeps a plan that already starts at the ceiling moving by load", () => {
    const p = ask([...hist([sets(50, MAX_SETS)], target)], row({ sets: MAX_SETS }));

    expect(p).toMatchObject({ kind: "up", weight: 52.5, sets: MAX_SETS });
  });

  it("climbs reps for work carrying no external load", () => {
    // The engine's bodyweight rule runs ahead of every policy: there is no
    // plate to add to a push-up, so the reps move instead.
    const p = ask([...hist([sets(0, 3)], target)], row({ repsMax: 12 }));

    expect(p).toMatchObject({ policy: "volume", kind: "up", weight: 0, reps: 9 });
  });

  it("takes the exercise's own increment when the plan states one", () => {
    const p = ask([...hist([sets(50, MAX_SETS)], target)], row({ increment: 5 }));

    expect(p.weight).toBe(55);
  });

  it("runs a timed exercise as time progression", () => {
    expect(ask([], row({ mode: "time", seconds: 45 }))).toMatchObject({
      policy: "time",
      kind: "first",
    });
  });
});
