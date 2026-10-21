import { describe, expect, it } from "vitest";

import { inCyclePrescription } from "@/domain/progression/in-cycle";
import {
  BODYWEIGHT_ADD_SET_WHY,
  nextPrescription,
  type ExerciseConfig,
  type LoggedEntry,
} from "@/domain/progression/next-prescription";
import { prescribedBundle } from "@/domain/review/allowed-actions";
import { renderWhy } from "@/lib/progression/why-copy";

/**
 * Two rules answer a clean session with one more set. Only the cycle review
 * enacts a set (a workout keeps the plan's count), so the workout must not
 * promise one while the review keeps offering it.
 */

const entry = (weight: number, reps: number, sets = 3): LoggedEntry => ({
  date: "2026-01-01",
  target: { sets: 3, reps },
  sets: Array.from({ length: sets }, () => ({ weight, reps, done: true })),
});

const volume: ExerciseConfig = {
  policy: "volume",
  mode: "reps",
  sets: 3,
  reps: 10,
  isUpper: true,
};

const pushUps: ExerciseConfig = {
  policy: "double",
  mode: "reps",
  sets: 3,
  reps: 12,
  repsMin: 8,
  repsMax: 12,
  isUpper: true,
};

describe("volume work that earned another set", () => {
  const engine = nextPrescription({
    entries: [entry(40, 10)],
    config: volume,
    unit: "kg",
  });

  it("is still the engine's answer for the review: four sets", () => {
    expect(engine).toMatchObject({ kind: "up", sets: 4, weight: 40 });
    // The review's bundle reads that answer, so it still proposes the set.
    const bundle = prescribedBundle(
      engine,
      { sets: 3, repMin: 10, repMax: 10, targetLoad: 40, targetDurationSeconds: null },
      "kg",
    );
    expect(bundle.sets).toBe(4);
  });

  it("holds in the workout, with no set promised", () => {
    const shown = inCyclePrescription(engine);

    expect(shown).toMatchObject({ policy: "volume", kind: "hold", weight: 40 });
    expect(shown.sets).toBeUndefined();
    expect(renderWhy(shown.why as never)).not.toMatch(/\d sets? this time/);
    expect(renderWhy(shown.why as never)).toMatch(/cycle review/);
  });
});

describe("bodyweight work at the top of its range", () => {
  const engine = nextPrescription({
    entries: [entry(0, 12)],
    config: pushUps,
    unit: "kg",
  });

  it("is still the engine's answer for the review: a set, and back to eight", () => {
    expect(engine).toMatchObject({ kind: "up", sets: 4, reps: 8 });
    expect(engine.why?.[0]).toBe(BODYWEIGHT_ADD_SET_WHY);
    const bundle = prescribedBundle(
      engine,
      { sets: 3, repMin: 8, repMax: 12, targetLoad: null, targetDurationSeconds: null },
      "kg",
    );
    expect(bundle.sets).toBe(4);
  });

  it("holds at the reps just reached in the workout, with no set promised", () => {
    const shown = inCyclePrescription(engine);

    expect(shown).toMatchObject({ kind: "hold", reps: 12 });
    expect(shown.sets).toBeUndefined();
    expect(renderWhy(shown.why as never)).toBe(
      "12 reps in every set. Same target again; the cycle review offers an extra set.",
    );
  });
});

describe("everything else", () => {
  it("leaves the weight step at the volume ceiling alone", () => {
    const atCeiling = nextPrescription({
      entries: [entry(40, 10, 6)],
      config: volume,
      unit: "kg",
    });

    expect(atCeiling.kind).toBe("up");
    expect(inCyclePrescription(atCeiling)).toBe(atCeiling);
  });

  it("leaves a rep climb, a hold and a first session as they are", () => {
    const climb = nextPrescription({
      entries: [entry(0, 10)],
      config: pushUps,
      unit: "kg",
    });
    const first = nextPrescription({ entries: [], config: volume, unit: "kg" });

    expect(inCyclePrescription(climb)).toBe(climb);
    expect(inCyclePrescription(first)).toBe(first);
  });

  it("writes no em-dash into the copy it adds", () => {
    const shown = [
      inCyclePrescription(
        nextPrescription({ entries: [entry(40, 10)], config: volume, unit: "kg" }),
      ),
      inCyclePrescription(
        nextPrescription({ entries: [entry(0, 12)], config: pushUps, unit: "kg" }),
      ),
    ];

    for (const prescription of shown) {
      expect(prescription.why?.[0]).not.toContain("—");
    }
  });
});
