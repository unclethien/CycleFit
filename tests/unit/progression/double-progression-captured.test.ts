import { describe, expect, it } from "vitest";
import {
  prescribe,
  type ExerciseFacts,
  type HistorySession,
  type PlannedTargets,
} from "@/domain/progression/from-cyclefit";
import { REP_CLIMB_HOLD_WHY } from "@/domain/progression/next-prescription";
import type { ExerciseTargetSnapshot } from "@/domain/workouts/exercise-target-snapshot";

/*
 * Double progression with the targets a workout actually captures. The logger
 * freezes the day's rep target at start — the bottom of the range on a fresh
 * weight, the hold aim after that — so reaching it is a hit but not, by
 * itself, the top of the range. Load is earned only when every set reaches the
 * top.
 */

const exerciseId = "11111111-1111-4111-8111-111111111111";
const facts: ExerciseFacts = { modality: "strength", targetMuscleSlugs: ["chest"] };
const plan: PlannedTargets = {
  sets: 3,
  repMin: 10,
  repMax: 15,
  targetDurationSeconds: null,
  progressionStrategy: "double_progression",
};
const eightToTwelve: PlannedTargets = { ...plan, repMin: 8, repMax: 12 };

/** The hold wording the engine wrote before the rep-climb hold had its own. */
const MISS_HOLD_WHY = "Same weight — aim for {0} reps this time.";

/** One logged set row: `side` is "both" unless the exercise is unilateral. */
type Row = { setNumber: number; side: "both" | "left" | "right"; reps: number };

const both = (reps: number[]): Row[] =>
  reps.map((count, index) => ({ setNumber: index + 1, side: "both", reps: count }));

/** Each pair is [left, right] reps of one logical set. */
const sided = (pairs: [number, number][]): Row[] =>
  pairs.flatMap(([left, right], index) => [
    { setNumber: index + 1, side: "left" as const, reps: left },
    { setNumber: index + 1, side: "right" as const, reps: right },
  ]);

/**
 * The snapshot a workout freezes for a weight it is already holding: the load
 * came from progression and so did the rep aim. Every working row carries the
 * same values, which is what makes the cohort gradable together.
 */
function snapshot(
  loadKg: number,
  targetReps: number,
  rows: Row[],
  warmup: boolean,
): ExerciseTargetSnapshot {
  const values = (load: number, reps: number) => ({
    loadKg: load,
    addedLoadKg: null,
    assistedLoadKg: null,
    reps,
    durationSeconds: null,
    distanceM: null,
    speedKmh: null,
    inclinePct: null,
    rir: null,
    rpe: null,
  });
  const sources = {
    loadKg: "progression" as const,
    addedLoadKg: "unknown" as const,
    assistedLoadKg: "unknown" as const,
    reps: "progression" as const,
    durationSeconds: "unknown" as const,
    distanceM: "unknown" as const,
    speedKmh: "unknown" as const,
    inclinePct: "unknown" as const,
    rir: "unknown" as const,
    rpe: "unknown" as const,
  };
  const working = rows.map((row) => ({
    setNumber: row.setNumber + (warmup ? 1 : 0),
    side: row.side,
    isWarmup: false,
    values: values(loadKg, targetReps),
    sources,
  }));
  return {
    version: 1,
    exerciseId,
    plannedExerciseId: null,
    modality: "strength",
    manual: false,
    reason: null,
    previousSessionId: null,
    sets: warmup
      ? [
          {
            setNumber: 1,
            side: "both" as const,
            isWarmup: true,
            values: values(loadKg / 2, 12),
            sources,
          },
          ...working,
        ]
      : working,
  };
}

type Options = { warmup?: boolean };

function session(
  id: string,
  day: number,
  loadKg: number,
  rows: Row[] | number[],
  targetReps: number | null,
  { warmup = false }: Options = {},
): HistorySession {
  const logged =
    rows.length > 0 && typeof rows[0] === "number"
      ? both(rows as number[])
      : (rows as Row[]);
  const targetSnapshot =
    targetReps === null ? undefined : snapshot(loadKg, targetReps, logged, warmup);
  const performedAt = `2026-10-${String(day).padStart(2, "0")}T10:00:00.000Z`;
  const row = (
    setNumber: number,
    side: Row["side"],
    reps: number,
    isWarmup: boolean,
  ) => ({
    exerciseId,
    exerciseLogId: `log-${id}`,
    sessionId: id,
    startedAt: performedAt,
    setNumber,
    side,
    isWarmup,
    completed: true,
    loadKg: String(isWarmup ? loadKg / 2 : loadKg),
    addedLoadKg: null,
    assistedLoadKg: null,
    reps,
    durationSeconds: null,
    painFlag: false,
    rir: null,
    rpe: null,
    targetSnapshot,
  });
  const working = logged.map((entry) =>
    row(entry.setNumber + (warmup ? 1 : 0), entry.side, entry.reps, false),
  );
  return {
    sessionId: id,
    performedAt,
    painFlag: false,
    sets: warmup ? [row(1, "both", 12, true), ...working] : working,
  };
}

const next = (sessions: HistorySession[], planned: PlannedTargets = plan) =>
  prescribe({ planned, facts, sessions, unit: "kg" });

describe("double progression with captured targets", () => {
  describe("owner acceptance cases on an 8 to 12 range", () => {
    it("holds 40 kg and aims for 9 after 8, 8, 8 at an aim of 8", () => {
      const result = next([session("s1", 1, 40, [8, 8, 8], 8)], eightToTwelve);

      expect(result.kind).toBe("hold");
      expect(result.weight).toBe(40);
      expect(result.reps).toBe(9);
      expect(result.why).toEqual([REP_CLIMB_HOLD_WHY, 9]);
    });

    it("goes up to 42.5 kg and back to 8 after 12, 12, 12 at an aim of 12", () => {
      const result = next([session("s1", 1, 40, [12, 12, 12], 12)], eightToTwelve);

      expect(result.kind).toBe("up");
      expect(result.weight).toBe(42.5);
      expect(result.reps).toBe(8);
    });
  });

  it("keeps the weight when every set only reached the bottom of the range", () => {
    const result = next([session("s1", 1, 20, [10, 10, 10], 10)]);

    expect(result.kind).toBe("hold");
    expect(result.weight).toBe(20);
    expect(result.reps).toBe(11);
    expect(result.why?.[0]).not.toContain("Top of the rep range");
  });

  it("keeps the weight when a mid-range hold aim was met", () => {
    const result = next([
      session("s1", 1, 20, [10, 10, 10], 10),
      session("s2", 3, 20, [12, 12, 12], 11),
    ]);

    expect(result.kind).toBe("hold");
    expect(result.weight).toBe(20);
    expect(result.reps).toBe(13);
  });

  it("adds weight and drops to the bottom once every set reaches the top", () => {
    const result = next([
      session("s1", 1, 20, [14, 14, 14], 14),
      session("s2", 3, 20, [15, 15, 15], 15),
    ]);

    expect(result.kind).toBe("up");
    expect(result.weight).toBe(22.5);
    expect(result.reps).toBe(10);
    expect(result.why?.[0]).toContain("Top of the rep range");
  });

  it("adds weight when the aim was overshot all the way to the top", () => {
    const result = next([session("s1", 1, 20, [15, 15, 15], 11)]);

    expect(result.kind).toBe("up");
    expect(result.weight).toBe(22.5);
  });

  it("does not add weight when only some sets reach the top", () => {
    const result = next([session("s1", 1, 20, [15, 15, 13], 12)]);

    expect(result.kind).toBe("hold");
    expect(result.weight).toBe(20);
    expect(result.reps).toBe(14);
    expect(result.why?.[0]).toBe(REP_CLIMB_HOLD_WHY);
  });

  describe("tells a met aim from a miss in the words of the hold", () => {
    it("holds a met aim on the rep-climb wording", () => {
      expect(next([session("s1", 1, 20, [10, 10, 10], 10)]).why).toEqual([
        REP_CLIMB_HOLD_WHY,
        11,
      ]);
    });

    it("holds a miss on the older wording", () => {
      const result = next([session("s1", 1, 20, [11, 11, 10], 12)]);

      expect(result.kind).toBe("hold");
      expect(result.reps).toBe(11);
      expect(result.why).toEqual([MISS_HOLD_WHY, 11]);
    });

    it("keeps the aim at the top, on the miss wording, when one set at the top falls short", () => {
      const result = next([session("s1", 1, 20, [15, 15, 14], 15)]);

      expect(result.kind).toBe("hold");
      expect(result.weight).toBe(20);
      expect(result.reps).toBe(15);
      expect(result.why).toEqual([MISS_HOLD_WHY, 15]);
    });
  });

  describe("stalls", () => {
    const miss = (id: string, day: number) => session(id, day, 20, [10, 10, 10], 12);

    it("deloads after three misses in a row, so the fixtures below can see a stall", () => {
      const result = next([miss("s1", 1), miss("s2", 3), miss("s3", 5)]);

      expect(result.kind).toBe("deload");
      expect(result.weight).toBeLessThan(20);
    });

    it("never counts a met-but-not-top session as a stall", () => {
      // The two misses plus a met aim would be three stalls, and a deload, if
      // a hit below the top counted against the lifter.
      const result = next([
        miss("s1", 1),
        miss("s2", 3),
        session("s3", 5, 20, [10, 10, 10], 10),
      ]);

      expect(result.kind).toBe("hold");
      expect(result.weight).toBe(20);
      expect(result.reps).toBe(11);
      expect(result.why?.[0]).toBe(REP_CLIMB_HOLD_WHY);
    });

    it("restarts the stall count after a met aim", () => {
      const result = next([
        miss("s1", 1),
        miss("s2", 3),
        session("s3", 5, 20, [10, 10, 10], 10),
        miss("s4", 7),
      ]);

      expect(result.kind).toBe("hold");
      expect(result.weight).toBe(20);
    });
  });

  describe("unilateral work", () => {
    it("grades each set on its weaker side: a short side is a miss", () => {
      const result = next(
        [
          session(
            "s1",
            1,
            40,
            sided([
              [12, 12],
              [12, 12],
              [12, 11],
            ]),
            12,
          ),
        ],
        eightToTwelve,
      );

      expect(result.kind).toBe("hold");
      expect(result.weight).toBe(40);
      expect(result.reps).toBe(12);
      expect(result.why).toEqual([MISS_HOLD_WHY, 12]);
    });

    it("holds on a met aim when the weaker side stops short of the top", () => {
      const result = next(
        [
          session(
            "s1",
            1,
            40,
            sided([
              [12, 10],
              [12, 10],
              [12, 10],
            ]),
            10,
          ),
        ],
        eightToTwelve,
      );

      expect(result.kind).toBe("hold");
      expect(result.reps).toBe(11);
      expect(result.why).toEqual([REP_CLIMB_HOLD_WHY, 11]);
    });

    it("adds weight once both sides of every set reach the top", () => {
      const result = next(
        [
          session(
            "s1",
            1,
            40,
            sided([
              [12, 12],
              [12, 12],
              [12, 12],
            ]),
            12,
          ),
        ],
        eightToTwelve,
      );

      expect(result.kind).toBe("up");
      expect(result.weight).toBe(42.5);
    });
  });

  it("ignores a captured warm-up row when it looks for the top", () => {
    const warmed = { warmup: true };

    expect(next([session("s1", 1, 20, [10, 10, 10], 10, warmed)]).why?.[0]).toBe(
      REP_CLIMB_HOLD_WHY,
    );
    expect(next([session("s1", 1, 20, [15, 15, 15], 15, warmed)]).weight).toBe(22.5);
  });

  it("grades legacy history without a captured target against the top, as before", () => {
    expect(next([session("s1", 1, 20, [10, 10, 10], null)]).kind).toBe("hold");
    expect(next([session("s1", 1, 20, [15, 15, 15], null)]).weight).toBe(22.5);
  });
});
