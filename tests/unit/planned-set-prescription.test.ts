import { describe, expect, it } from "vitest";
import {
  plannedSetsSchema,
  plannedSetsIssue,
  readPlannedSets,
  needsManualSetProgression,
  resolveSetTarget,
  type PlannedSets,
} from "@/domain/workouts/planned-set-prescription";
import { estimateDayMinutes } from "@/domain/planning/estimate-duration";

const sequence: PlannedSets = {
  version: 1,
  items: [
    { setNumber: 1, role: "warmup", reps: 12, durationSeconds: null, tempo: "3010" },
    { setNumber: 2, role: "working", reps: 8, durationSeconds: null, tempo: null },
  ],
};

describe("individual planned sets", () => {
  it("validates explicit ordered roles and targets without nested loads", () => {
    expect(plannedSetsSchema.safeParse(sequence).success).toBe(true);
    expect(
      plannedSetsSchema.safeParse({
        ...sequence,
        items: [{ ...sequence.items[0], loadKg: 20 }],
      }).success,
    ).toBe(false);
    expect(
      plannedSetsSchema.safeParse({
        ...sequence,
        items: [{ ...sequence.items[0], setNumber: 2 }],
      }).success,
    ).toBe(false);
    expect(
      plannedSetsSchema.safeParse({
        ...sequence,
        items: [{ ...sequence.items[0], durationSeconds: 20 }],
      }).success,
    ).toBe(false);
    expect(
      plannedSetsSchema.safeParse({
        ...sequence,
        items: [{ ...sequence.items[0], tempo: "fast" }],
      }).success,
    ).toBe(false);
    expect(
      plannedSetsSchema.safeParse({
        ...sequence,
        items: Array.from({ length: 21 }, (_, index) => ({
          ...sequence.items[0],
          setNumber: index + 1,
        })),
      }).success,
    ).toBe(false);
  });
  it("requires matching counts and manual progression for a nonuniform sequence", () => {
    expect(needsManualSetProgression(sequence)).toBe(true);
    expect(
      plannedSetsIssue({
        plannedSets: sequence,
        sets: 3,
        progressionStrategy: "manual",
      }),
    ).toMatch(/count/);
    expect(
      plannedSetsIssue({
        plannedSets: sequence,
        sets: 2,
        progressionStrategy: "linear",
      }),
    ).toMatch(/You set each one yourself/);
    expect(
      plannedSetsIssue({
        plannedSets: sequence,
        sets: 2,
        progressionStrategy: "manual",
      }),
    ).toBeNull();
  });
  it("falls back safely for missing or unsupported cached versions", () => {
    expect(readPlannedSets(undefined)).toBeNull();
    expect(readPlannedSets({ ...sequence, version: 99 })).toBeNull();
    expect(readPlannedSets(sequence)).toEqual(sequence);
  });
  it("keeps recorded zero above progression and planned targets above history", () => {
    expect(resolveSetTarget(0, 9, 8, 7, 6)).toBe(0);
    expect(resolveSetTarget(null, 9, 8, 7, 6)).toBe(9);
    expect(resolveSetTarget(null, null, 8, 7, 6)).toBe(8);
    expect(resolveSetTarget(null, null, null, 7, 6)).toBe(7);
  });
  it("uses each tempo and both sides, then the existing group rest boundary", () => {
    const exercise = {
      sets: 2,
      plannedSets: sequence,
      repMin: null,
      repMax: null,
      targetDurationSeconds: null,
      restSeconds: 60,
      laterality: "unilateral",
      groupId: "a",
      patternBucket: null,
    };
    // Each exercise: (12*4 + 8*3)*2 =144 seconds. Only last partner rests:2*2*60.
    // Each also costs its 90 seconds of setup: 3 + (144 + 384 + 180) / 60 = 14.8.
    expect(
      estimateDayMinutes({
        exercises: [exercise, exercise],
        groups: [{ id: "a", kind: "superset", restSecondsAfter: 60 }],
      }),
    ).toBe(15);
  });
});
