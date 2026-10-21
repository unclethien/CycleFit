import { describe, expect, it } from "vitest";
import {
  prescribe,
  type ExerciseFacts,
  type HistorySession,
  type PlannedTargets,
} from "@/domain/progression/from-cyclefit";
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

function snapshot(targetReps: number, sets: number): ExerciseTargetSnapshot {
  return {
    version: 1,
    exerciseId,
    plannedExerciseId: null,
    modality: "strength",
    manual: false,
    reason: null,
    previousSessionId: null,
    sets: Array.from({ length: sets }, (_, index) => ({
      setNumber: index + 1,
      side: "both" as const,
      isWarmup: false,
      values: {
        loadKg: null,
        addedLoadKg: null,
        assistedLoadKg: null,
        reps: targetReps,
        durationSeconds: null,
        distanceM: null,
        speedKmh: null,
        inclinePct: null,
        rir: null,
        rpe: null,
      },
      sources: {
        loadKg: "unknown" as const,
        addedLoadKg: "unknown" as const,
        assistedLoadKg: "unknown" as const,
        reps: "plan" as const,
        durationSeconds: "unknown" as const,
        distanceM: "unknown" as const,
        speedKmh: "unknown" as const,
        inclinePct: "unknown" as const,
        rir: "unknown" as const,
        rpe: "unknown" as const,
      },
    })),
  };
}

function session(
  id: string,
  day: number,
  loadKg: number,
  reps: number[],
  targetReps: number | null,
): HistorySession {
  const targetSnapshot =
    targetReps === null ? undefined : snapshot(targetReps, reps.length);
  const performedAt = `2026-10-${String(day).padStart(2, "0")}T10:00:00.000Z`;
  return {
    sessionId: id,
    performedAt,
    painFlag: false,
    sets: reps.map((count, index) => ({
      exerciseId,
      exerciseLogId: `log-${id}`,
      sessionId: id,
      startedAt: performedAt,
      setNumber: index + 1,
      side: "both",
      isWarmup: false,
      completed: true,
      loadKg: String(loadKg),
      addedLoadKg: null,
      assistedLoadKg: null,
      reps: count,
      durationSeconds: null,
      painFlag: false,
      rir: null,
      rpe: null,
      targetSnapshot,
    })),
  };
}

const next = (sessions: HistorySession[]) =>
  prescribe({ planned: plan, facts, sessions, unit: "kg" });

describe("double progression with captured targets", () => {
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

  it("does not add weight when only some sets reach the top", () => {
    const result = next([session("s1", 1, 20, [15, 15, 13], 12)]);

    expect(result.kind).toBe("hold");
    expect(result.weight).toBe(20);
  });

  it("never counts a met-but-not-top session as a stall", () => {
    const result = next([
      session("s1", 1, 20, [10, 10, 10], 10),
      session("s2", 3, 20, [11, 11, 11], 11),
      session("s3", 5, 20, [12, 12, 12], 12),
    ]);

    expect(result.kind).toBe("hold");
    expect(result.weight).toBe(20);
    expect(result.reps).toBe(13);
  });

  it("grades legacy history without a captured target against the top, as before", () => {
    expect(next([session("s1", 1, 20, [10, 10, 10], null)]).kind).toBe("hold");
    expect(next([session("s1", 1, 20, [15, 15, 15], null)]).weight).toBe(22.5);
  });
});
