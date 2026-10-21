import { describe, expect, it } from "vitest";

import { editPermissionsFor } from "@/domain/planning/edit-permissions";
import {
  PAIN_HOLD_WHY,
  prescribe,
  type ExerciseFacts,
  type HistorySession,
  type PlannedTargets,
} from "@/domain/progression/from-cyclefit";
import { inCyclePrescription } from "@/domain/progression/in-cycle";
import {
  BODYWEIGHT_ADD_SET_WHY,
  BODYWEIGHT_NEW_SET_WHY,
  nextPrescription,
  type ExerciseConfig,
  type LoggedEntry,
} from "@/domain/progression/next-prescription";
import { prescribedBundle } from "@/domain/review/allowed-actions";
import {
  exerciseTargetSnapshotSchema,
  type ExerciseTargetSnapshot,
} from "@/domain/workouts/exercise-target-snapshot";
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

/**
 * The bodyweight cases below run the real `prescribe` over sessions that froze
 * their target, which is what the logger and the review hand the engine.
 */

const EXERCISE = "11111111-1111-4111-8111-111111111111";
const facts: ExerciseFacts = { modality: "bodyweight", targetMuscleSlugs: ["chest"] };

const planOf = (sets: number): PlannedTargets => ({
  sets,
  repMin: 8,
  repMax: 12,
  targetDurationSeconds: null,
  progressionStrategy: "bodyweight_progression",
  progressionConfig: null,
});

let counter = 0;

/** A finished push-up session: `sets` sets aimed at `goal` reps, each done `done` times. */
function pushUpSession(options: {
  sets: number;
  goal: number;
  done: number;
  pain?: boolean;
}): HistorySession {
  counter += 1;
  const id = `push-up-${String(counter).padStart(3, "0")}`;
  const startedAt = new Date(Date.UTC(2026, 0, 1 + counter, 10)).toISOString();
  const numbers = Array.from({ length: options.sets }, (_, i) => i + 1);
  const snapshot: ExerciseTargetSnapshot = exerciseTargetSnapshotSchema.parse({
    version: 1,
    exerciseId: EXERCISE,
    plannedExerciseId: null,
    modality: "bodyweight",
    manual: false,
    reason: null,
    previousSessionId: null,
    displayPrescription: null,
    sets: numbers.map((setNumber) => ({
      setNumber,
      side: "both",
      isWarmup: false,
      values: {
        loadKg: null,
        addedLoadKg: null,
        assistedLoadKg: null,
        reps: options.goal,
        durationSeconds: null,
        distanceM: null,
        speedKmh: null,
        inclinePct: null,
        rir: null,
        rpe: null,
      },
      sources: {
        loadKg: "unknown",
        addedLoadKg: "unknown",
        assistedLoadKg: "unknown",
        reps: "progression",
        durationSeconds: "unknown",
        distanceM: "unknown",
        speedKmh: "unknown",
        inclinePct: "unknown",
        rir: "unknown",
        rpe: "unknown",
      },
    })),
  });
  return {
    sessionId: id,
    performedAt: startedAt,
    painFlag: options.pain ?? false,
    sets: numbers.map((setNumber) => ({
      exerciseId: EXERCISE,
      exerciseLogId: `log-${id}`,
      targetSnapshot: snapshot,
      sessionId: id,
      startedAt,
      setNumber,
      isWarmup: false,
      completed: true,
      loadKg: null,
      addedLoadKg: null,
      assistedLoadKg: null,
      reps: options.done,
      durationSeconds: null,
      painFlag: options.pain ?? false,
    })),
  };
}

const cleanAtCeiling = () => pushUpSession({ sets: 3, goal: 12, done: 12 });

describe("a pain hold after a clean session at the bodyweight ceiling", () => {
  const sessions = () => [
    cleanAtCeiling(),
    pushUpSession({ sets: 3, goal: 12, done: 12, pain: true }),
  ];

  it("keeps the reps the lifter was shown, with no extra set", () => {
    const held = prescribe({
      planned: planOf(3),
      facts,
      sessions: sessions(),
      unit: "kg",
    });

    expect(held).toMatchObject({ kind: "hold", reps: 12 });
    expect(held.sets).toBeUndefined();
    expect(held.why).toEqual([PAIN_HOLD_WHY]);
  });

  it("is still the engine's extra set for the review, before pain", () => {
    const clean = prescribe({
      planned: planOf(3),
      facts,
      sessions: [cleanAtCeiling()],
      unit: "kg",
    });

    expect(clean).toMatchObject({ kind: "up", sets: 4, reps: 8 });
    expect(clean.why?.[0]).toBe(BODYWEIGHT_ADD_SET_WHY);
  });

  it("never gives Kai's pain option the extra set or the bottom of the range", () => {
    const permission = editPermissionsFor({
      ownerId: "0198f000-0000-7000-8000-000000000001",
      cycleId: "0198f000-0000-7000-8000-000000000002",
      baseRevision: 1,
      dayOffset: 4,
      dayDate: "2026-09-11",
      today: "2026-09-07",
      dayStarted: false,
      planned: {
        id: "0198f000-0000-7000-8000-000000000003",
        exerciseId: EXERCISE,
        exerciseName: "Push-up",
        sets: 3,
        repMin: 8,
        repMax: 12,
        targetLoad: null,
        targetDurationSeconds: null,
        progressionStrategy: "bodyweight_progression",
        progressionConfig: null,
        plannedSets: null,
      },
      facts,
      sessions: sessions(),
      unit: "kg",
      restricted: false,
      profileHash: "profile",
      hash: (value) => JSON.stringify(value),
    });

    if (!permission.ok) throw new Error(`refused: ${permission.reason}`);
    const prescribedOption = permission.options.find((o) => o.mode === "prescribed");
    expect(prescribedOption?.prescription?.kind).toBe("hold");
    expect(prescribedOption?.bundle).toMatchObject({ sets: 3, repMin: 12, repMax: 12 });
  });
});

describe("bodyweight work after the review added the set", () => {
  it("starts the new set count at the bottom of the range, not at 4 x 12", () => {
    const first = prescribe({
      planned: planOf(4),
      facts,
      sessions: [cleanAtCeiling()],
      unit: "kg",
    });

    expect(first).toMatchObject({ kind: "up", reps: 8 });
    // The plan's four sets are kept: no `sets`, so no set is added on top.
    expect(first.sets).toBeUndefined();
    expect(first.why?.[0]).toBe(BODYWEIGHT_NEW_SET_WHY);
    expect(first.why).toEqual([BODYWEIGHT_NEW_SET_WHY, 4, 8]);

    const shown = inCyclePrescription(first);
    expect(shown).toBe(first);
    expect(renderWhy(shown.why as never)).toBe(
      "Extra set added. 4 sets this time, back to 8 reps.",
    );
    expect(renderWhy(shown.why as never)).not.toMatch(/cycle review|add a set/);
  });

  it("climbs again from the second session on", () => {
    const next = prescribe({
      planned: planOf(4),
      facts,
      sessions: [cleanAtCeiling(), pushUpSession({ sets: 4, goal: 8, done: 8 })],
      unit: "kg",
    });

    expect(next).toMatchObject({ kind: "up", reps: 9 });
    expect(next.why?.[0]).not.toBe(BODYWEIGHT_NEW_SET_WHY);
  });

  it("asks for a set only while the plan has not grown", () => {
    const stillThree = prescribe({
      planned: planOf(3),
      facts,
      sessions: [cleanAtCeiling()],
      unit: "kg",
    });

    expect(stillThree).toMatchObject({ kind: "up", sets: 4, reps: 8 });
  });

  it("writes no em-dash into the copy it adds", () => {
    expect(BODYWEIGHT_NEW_SET_WHY).not.toContain("\u2014");
  });
});
