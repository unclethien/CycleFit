import { describe, expect, it } from "vitest";

import {
  NEEDS_REFERENCE_WHY,
  type ExerciseConfig,
} from "@/domain/progression/next-prescription";
import { WAVE_DELOAD_WEEK, WAVE_SCHEDULE } from "@/domain/progression/policies";
import { PLANNED_TARGET_BOUNDS } from "@/lib/cycles/plan-input";

import { ask, clean, hist, missed } from "./progression/reference-fixtures";

/**
 * 5/3/1 waves: four weeks that repeat, chosen by how many sessions of this
 * exercise have been logged rather than by whether the last one went well.
 */

const deadlift = (overrides: Partial<ExerciseConfig> = {}): ExerciseConfig => ({
  policy: "wave",
  mode: "reps",
  sets: 3,
  reps: 5,
  isUpper: false,
  trainingMaxKg: 100,
  ...overrides,
});

/** `sessionIndex` clean sessions, so the wave's week is the one under test. */
const logged = (count: number, weight = 85) =>
  hist(
    Array.from({ length: count }, () => clean(weight)),
    { sets: 3, reps: 5 },
  );

describe("wave: the four weeks", () => {
  const table = [
    { week: 1, sessions: 0, kind: "first", weight: 85, reps: 5 },
    { week: 2, sessions: 1, kind: "up", weight: 90, reps: 3 },
    { week: 3, sessions: 2, kind: "up", weight: 95, reps: 1 },
    { week: 4, sessions: 3, kind: "deload", weight: 60, reps: 5 },
    { week: 1, sessions: 4, kind: "up", weight: 85, reps: 5 },
  ] as const;

  for (const row of table) {
    it(`prescribes week ${String(row.week)} after ${String(row.sessions)} sessions`, () => {
      const p = ask(logged(row.sessions), deadlift());

      expect(p.policy).toBe("wave");
      expect(p.kind).toBe(row.kind);
      // 5 kg steps for a lower-body lift, so every percentage of a 100 kg
      // training max lands on a loadable number of its own.
      expect(p.weight).toBe(row.weight);
      expect(p.reps).toBe(row.reps);
      expect(p.why?.[0]).toBeTruthy();
    });
  }

  it("takes each week's top set from the schedule", () => {
    expect(WAVE_SCHEDULE.map((week) => week.ramp[week.ramp.length - 1])).toEqual([
      0.85, 0.9, 0.95, 0.6,
    ]);
    expect(WAVE_DELOAD_WEEK).toBe(3);
  });
});

describe("wave: a week that came up short", () => {
  it("runs the same week again rather than advancing", () => {
    const entries = [...logged(1), ...hist([missed(90, 3)], { sets: 3, reps: 3 })];
    const p = ask(entries, deadlift());

    // Two sessions logged, so week three would be next; the second one fell
    // short, so week two comes round again.
    expect(p).toMatchObject({ kind: "hold", weight: 90, reps: 3 });
  });

  it("repeats the opening week when the first session falls short", () => {
    const p = ask(hist([missed(85)]), deadlift());

    expect(p).toMatchObject({ kind: "hold", weight: 85, reps: 5 });
  });

  it("stays on the opening week when the repeat falls short too", () => {
    const p = ask(hist([missed(85), missed(85)]), deadlift());

    // Two sessions logged, neither a hit: still week one, not week two.
    expect(p).toMatchObject({ kind: "hold", weight: 85, reps: 5 });
    expect(p.why?.[1]).toBe(1);
  });

  it("goes to week two, not three, when a miss is followed by a hit", () => {
    const p = ask(hist([missed(85), clean(85)]), deadlift());

    expect(p).toMatchObject({ kind: "up", weight: 90, reps: 3 });
    expect(p.why?.[1]).toBe(2);
  });

  it("counts only the sessions that were a hit, however many were logged", () => {
    const entries = hist([clean(85), missed(90), missed(90), clean(90), missed(95)], {
      sets: 3,
      reps: 5,
    });
    // Three of the five fell short of the five reps the target asks for, so
    // two hits: week three.
    const p = ask(entries, deadlift());

    expect(p.why?.[1]).toBe(3);
  });
});

describe("wave: the reference it works from", () => {
  it("derives a training max from the estimate when none is set", () => {
    // 90 % of a 105 kg estimate is a 94.5 kg training max; 85 % of that is
    // 80.3, and 80 is the nearest 5 kg.
    const p = ask([], deadlift({ trainingMaxKg: null, referenceMaxKg: 105 }));

    expect(p).toMatchObject({ kind: "first", weight: 80, reps: 5 });
  });

  it("says a reference is needed when there is neither", () => {
    expect(ask([], deadlift({ trainingMaxKg: null }))).toEqual({
      policy: "wave",
      kind: "first",
      why: NEEDS_REFERENCE_WHY,
    });
  });

  it("counts the sessions the caller states, not the ones it was shown", () => {
    // The workout screen shows the engine a window of recent sessions; a
    // caller that knows the cycle's own count says so.
    const p = ask(logged(1), deadlift({ sessionIndex: 3 }));

    expect(p).toMatchObject({ kind: "deload", weight: 60 });
  });
});

describe("wave: units and bounds", () => {
  it("snaps each week to the plate step of the unit being worked in", () => {
    // A 100 kg training max is 220.45 lb; 85 % is 187.4, and the nearest
    // 10 lb step for a lower-body lift is 190.
    expect(ask([], deadlift(), "lb").weight).toBe(190);
  });

  it("never leaves the bounds a plan row may store", () => {
    for (let sessions = 0; sessions <= 8; sessions += 1) {
      const p = ask(logged(sessions), deadlift());

      expect(p.weight ?? 1).toBeGreaterThan(0);
      expect(p.reps ?? 1).toBeGreaterThanOrEqual(PLANNED_TARGET_BOUNDS.reps.min);
      expect(p.reps ?? 1).toBeLessThanOrEqual(PLANNED_TARGET_BOUNDS.reps.max);
      expect(p.sets).toBeUndefined();
    }
  });

  it("runs a timed exercise as time progression and leaves cardio alone", () => {
    expect(ask([], deadlift({ mode: "time", seconds: 60 }))).toMatchObject({
      policy: "time",
      kind: "first",
    });
    expect(ask([], deadlift({ mode: "cardio" })).kind).toBe("off");
  });
});
