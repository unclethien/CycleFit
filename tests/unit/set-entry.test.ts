import { describe, expect, it } from "vitest";

import { newOperationId } from "@/lib/offline/uuid";
import type {
  TargetSet,
  TargetValues,
} from "@/domain/workouts/exercise-target-snapshot";
import {
  carriedLoadFor,
  carryAfterFor,
  emptyEntry,
  entryIsBlank,
  resolveDisplayedTargets,
  setEntryFor,
} from "@/lib/workouts/set-entry";
import { fromKilograms } from "@/lib/workouts/load-units";
import { setVariantFor } from "@/lib/workouts/modality";
import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";

type SetLog = SnapshotActiveSessionPayload["exerciseLogs"][number]["setLogs"][number];
type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];
type PreviousSet = NonNullable<PlannedExercise["previousPerformance"]>["sets"][number];

/**
 * What a set row starts out showing.
 *
 * The order of authority is the whole of it: what was recorded on this set,
 * then what was performed last time, then what the plan asked for. Getting it
 * wrong is not a cosmetic bug — a prefill that preferred the plan would put a
 * target on top of a set the user had already logged, and "never overwrite
 * history" is a product rule.
 */

function setLog(overrides: Partial<SetLog> = {}): SetLog {
  return {
    id: newOperationId(),
    exerciseLogId: newOperationId(),
    setNumber: 1,
    isWarmup: false,
    completed: false,
    side: "both",
    loadKg: null,
    addedLoadKg: null,
    assistedLoadKg: null,
    bodyweightKg: null,
    reps: null,
    durationSeconds: null,
    distanceM: null,
    speedKmh: null,
    inclinePct: null,
    rir: null,
    rpe: null,
    effortScale: null,
    entryUnit: null,
    completedAt: null,
    ...overrides,
  };
}

function previousSet(overrides: Partial<PreviousSet> = {}): PreviousSet {
  return {
    setNumber: 1,
    side: "both",
    isWarmup: false,
    loadKg: null,
    addedLoadKg: null,
    assistedLoadKg: null,
    bodyweightKg: null,
    reps: null,
    durationSeconds: null,
    distanceM: null,
    speedKmh: null,
    inclinePct: null,
    rir: null,
    rpe: null,
    effortScale: null,
    entryUnit: null,
    ...overrides,
  };
}

function plannedExercise(overrides: Partial<PlannedExercise> = {}): PlannedExercise {
  return {
    id: newOperationId(),
    exerciseId: newOperationId(),
    position: 0,
    groupId: null,
    groupPosition: null,
    sets: 3,
    repMin: 5,
    repMax: 8,
    targetLoadKg: null,
    targetRir: null,
    targetRpe: null,
    targetDurationSeconds: null,
    targetDistanceM: null,
    targetAssistedLoadKg: null,
    restSeconds: 120,
    progressionStrategy: "linear",
    note: null,
    previousPerformance: null,
    prescription: null,
    ...overrides,
  };
}

function withPrevious(sets: PreviousSet[]): PlannedExercise {
  return plannedExercise({
    previousPerformance: {
      exerciseId: newOperationId(),
      sessionId: newOperationId(),
      performedAt: "2026-08-22T15:00:00.000Z",
      sets,
    },
  });
}

/** A captured target holding only a load, in kilograms; every other value unknown. */
function targetSet(
  setNumber: number,
  side: SetLog["side"],
  loadKg: number | null,
): TargetSet {
  const values: TargetValues = {
    loadKg,
    addedLoadKg: null,
    assistedLoadKg: null,
    reps: 10,
    durationSeconds: null,
    distanceM: null,
    speedKmh: null,
    inclinePct: null,
    rir: null,
    rpe: null,
  };
  const sources = Object.fromEntries(
    Object.entries(values).map(([field, value]) => [
      field,
      value === null ? "unknown" : "plan",
    ]),
  ) as TargetSet["sources"];
  return { setNumber, side, isWarmup: false, values, sources };
}

it("preserves each planned target above history without overriding recorded values", () => {
  const planned = withPrevious([previousSet({ reps: 99 })]);
  planned.plannedSets = {
    version: 1,
    items: [
      { setNumber: 1, role: "warmup", reps: 12, durationSeconds: null, tempo: null },
      { setNumber: 2, role: "working", reps: 8, durationSeconds: null, tempo: "3010" },
    ],
  };
  planned.prescription = {
    policy: "linear",
    kind: "up",
    unit: "kg",
    weight: 100,
    reps: 20,
    sets: 2,
    seconds: null,
    why: null,
  };
  const input = { planned, unit: "kg" as const };
  expect(setEntryFor({ ...input, set: setLog({ setNumber: 2 }) }).reps).toBe(8);
  expect(setEntryFor({ ...input, set: setLog({ setNumber: 2, reps: 0 }) }).reps).toBe(
    0,
  );
  expect(setEntryFor({ ...input, set: setLog({ setNumber: 1 }) }).load).toBeNull();
});

const prescribed = {
  policy: "linear" as const,
  kind: "up" as const,
  unit: "kg" as const,
  weight: 65,
  reps: null,
  sets: null,
  seconds: null,
  why: null,
};

describe("setEntryFor", () => {
  it("never prefills a warm-up from working-set history", () => {
    const input = {
      set: setLog({ isWarmup: true }),
      unit: "kg" as const,
    };
    expect(
      setEntryFor({ ...input, planned: withPrevious([previousSet({ loadKg: "80" })]) })
        .load,
    ).toBeNull();
    expect(
      setEntryFor({
        ...input,
        planned: withPrevious([
          previousSet({ loadKg: "80" }),
          previousSet({ loadKg: "20", isWarmup: true }),
        ]),
      }).load,
    ).toBe(20);
  });
  it("prefers what is recorded on the set itself", () => {
    const entry = setEntryFor({
      set: setLog({ loadKg: "61.23", reps: 5, rir: 2 }),
      planned: withPrevious([previousSet({ loadKg: "50.00", reps: 8, rir: 4 })]),
      unit: "lb",
    });

    expect(entry).toMatchObject({ load: 135, reps: 5 });
  });

  it("falls back to last time when the set holds nothing", () => {
    const entry = setEntryFor({
      set: setLog(),
      planned: withPrevious([previousSet({ loadKg: "61.23", reps: 5, rir: 2 })]),
      unit: "lb",
    });

    expect(entry).toMatchObject({ load: 135, reps: 5 });
  });

  it("falls back to the plan's targets when there is no history", () => {
    const entry = setEntryFor({
      set: setLog(),
      planned: plannedExercise({ targetLoadKg: "61.23", targetRir: 3 }),
      unit: "lb",
    });

    expect(entry).toMatchObject({ load: 135, reps: 5 });
  });

  it("is empty when nothing anywhere says what to do", () => {
    const entry = setEntryFor({
      set: setLog(),
      planned: null,
      unit: "lb",
    });

    expect(entry).toMatchObject({ load: null, reps: null });
  });

  it("shows last time's load in the unit the user works in now", () => {
    // `entryUnit` records how a number was typed, not how it must be read back.
    const planned = withPrevious([previousSet({ loadKg: "61.23", entryUnit: "lb" })]);

    expect(setEntryFor({ set: setLog(), planned, unit: "kg" }).load).toBe(61.23);
  });

  it("matches last time's set by number", () => {
    const planned = withPrevious([
      previousSet({ setNumber: 1, reps: 5 }),
      previousSet({ setNumber: 2, reps: 7 }),
    ]);

    expect(
      setEntryFor({
        set: setLog({ setNumber: 2 }),
        planned,
        unit: "lb",
      }).reps,
    ).toBe(7);
  });

  it("uses the last set performed when this session goes further than the last", () => {
    // An empty box precisely when the user is deepest into the work is the
    // wrong answer; the third set of a session that previously ran to two is
    // better served by the second than by nothing.
    const planned = withPrevious([
      previousSet({ setNumber: 1, reps: 5 }),
      previousSet({ setNumber: 2, reps: 7 }),
    ]);

    expect(
      setEntryFor({
        set: setLog({ setNumber: 3 }),
        planned,
        unit: "lb",
      }).reps,
    ).toBe(7);
  });

  it("never prefills a working set from a warm-up", () => {
    const planned = withPrevious([
      previousSet({ setNumber: 1, isWarmup: true, loadKg: "20.00", reps: 10 }),
      previousSet({ setNumber: 2, isWarmup: false, loadKg: "61.23", reps: 5 }),
    ]);

    const entry = setEntryFor({
      set: setLog({ setNumber: 1 }),
      planned,
      unit: "lb",
    });

    expect(entry.load).toBe(135);
    expect(entry.reps).toBe(5);
  });

  /**
   * A rating is tapped after the set, so no row starts out holding one: not last
   * time's (a carried-over number would pass as one nobody gave), not the
   * plan's target.
   */
  describe("effort", () => {
    it("has no effort in an entry, whatever the set or last time held", () => {
      const entry = setEntryFor({
        set: setLog({ rir: 0, rpe: "9" }),
        planned: withPrevious([previousSet({ rpe: "8.5", rir: 2 })]),
        unit: "lb",
      });

      expect(entry).not.toHaveProperty("effort");
    });

    it("does not offer last time's effort as a target", () => {
      const planned = withPrevious([previousSet({ rpe: "8.5", rir: 2 })]);
      const { values, sources } = resolveDisplayedTargets({
        planned,
        setNumber: 1,
        side: "both",
        isWarmup: false,
      });

      expect(values.rir).toBeNull();
      expect(values.rpe).toBeNull();
      expect(sources.rir).toBe("unknown");
      expect(sources.rpe).toBe("unknown");
    });
  });

  /**
   * PRODUCT_SPEC §9: never assume weight×reps. A prefill that only ever filled
   * load and reps would leave every timed, distance and cardio row blank while
   * the data to fill it sat in the same snapshot.
   */
  describe("beyond weight and reps", () => {
    it("prefills a held or timed set from its own duration", () => {
      expect(
        setEntryFor({
          set: setLog({ durationSeconds: 45 }),
          planned: null,
          unit: "lb",
        }).duration,
      ).toBe(45);
    });

    it("prefills duration and distance from the plan's targets", () => {
      const planned = plannedExercise({
        targetDurationSeconds: 1200,
        targetDistanceM: "5000.00",
      });
      const entry = setEntryFor({
        set: setLog(),
        planned,
        unit: "lb",
      });

      expect(entry.duration).toBe(1200);
      expect(entry.distance).toBe(5000);
    });

    it("prefills speed and incline from last time, which the plan has no target for", () => {
      const planned = withPrevious([
        previousSet({ speedKmh: "11.50", inclinePct: "2.5" }),
      ]);
      const entry = setEntryFor({
        set: setLog(),
        planned,
        unit: "lb",
      });

      expect(entry.speed).toBe(11.5);
      expect(entry.incline).toBe(2.5);
    });

    it("reads added and assisted load in the user's own unit, as a load", () => {
      const entry = setEntryFor({
        set: setLog({ addedLoadKg: "61.23", assistedLoadKg: "61.23" }),
        planned: null,
        unit: "lb",
      });

      expect(entry.addedLoad).toBe(135);
      expect(entry.assistedLoad).toBe(135);
    });

    it("prefills the assisted load from the plan target that made the row assisted", () => {
      expect(
        setEntryFor({
          set: setLog(),
          planned: plannedExercise({ targetAssistedLoadKg: "61.23" }),
          unit: "lb",
        }).assistedLoad,
      ).toBe(135);
    });
  });

  /**
   * A unilateral exercise is two rows sharing a set number (DATA_MODEL.md), and
   * prefilling the weak side from the strong side's history would paper over
   * exactly the asymmetry the two rows exist to keep visible.
   */
  describe("sides", () => {
    const planned = withPrevious([
      previousSet({ setNumber: 1, side: "left", reps: 6 }),
      previousSet({ setNumber: 1, side: "right", reps: 8 }),
    ]);

    it("prefills each side from its own history", () => {
      for (const [side, reps] of [
        ["left", 6],
        ["right", 8],
      ] as const) {
        expect(
          setEntryFor({
            set: setLog({ setNumber: 1, side }),
            planned,
            unit: "lb",
          }).reps,
        ).toBe(reps);
      }
    });

    it("falls back to any side when the exercise was not logged per-side before", () => {
      expect(
        setEntryFor({
          set: setLog({ setNumber: 1, side: "left" }),
          planned: withPrevious([previousSet({ setNumber: 1, side: "both", reps: 7 })]),
          unit: "lb",
        }).reps,
      ).toBe(7);
    });
  });

  /**
   * The weight just lifted is the best guess for the next empty set. It is a
   * draft only: it sits below anything recorded and above the plan and last
   * session, which describe the user's intent rather than what they just did.
   */
  describe("carrying the last weight forward", () => {
    const input = { unit: "lb" as const };

    it("carries the last checked weight to the next empty set", () => {
      const done = setLog({ setNumber: 3, completed: true, loadKg: "61.23", reps: 6 });
      const next = setLog({ setNumber: 4 });
      const entry = setEntryFor({
        ...input,
        set: next,
        siblings: [done, next],
        planned: withPrevious([
          previousSet({ setNumber: 4, loadKg: "50.00", reps: 8 }),
        ]),
      });

      expect(entry.load).toBe(135);
      // Reps keep their own chain: only the weight carries.
      expect(entry.reps).toBe(8);
      expect(carriedLoadFor([done, next], next)).toMatchObject({ loadKg: "61.23" });
    });

    it("beats a captured target only when it equals the target of the set it carries from", () => {
      const done = setLog({ setNumber: 1, completed: true, loadKg: "61.23" });
      const next = setLog({ setNumber: 2 });
      const planned = {
        ...plannedExercise(),
        prescription: { ...prescribed, unit: "lb" as const, weight: 100 },
      };
      const same = setEntryFor({
        ...input,
        set: next,
        siblings: [done, next],
        planned,
        target: targetSet(2, "both", 40),
        siblingTargets: [targetSet(1, "both", 40), targetSet(2, "both", 40)],
      });
      const differs = setEntryFor({
        ...input,
        set: next,
        siblings: [done, next],
        planned,
        target: targetSet(2, "both", 40),
        siblingTargets: [targetSet(1, "both", 35), targetSet(2, "both", 40)],
      });

      expect(same.load).toBe(135);
      expect(differs.load).toBe(fromKilograms(40, "lb"));
    });

    it("lets a recorded value beat the carried one", () => {
      const done = setLog({ setNumber: 1, completed: true, loadKg: "61.23" });
      const recorded = setLog({ setNumber: 2, loadKg: "45.36" });
      const entry = setEntryFor({
        ...input,
        set: recorded,
        siblings: [done, recorded],
        planned: null,
      });

      expect(entry.load).toBe(100);
      expect(carriedLoadFor([done, recorded], recorded)).toBeNull();
    });

    it("never carries a warm-up weight into a working set, or the reverse", () => {
      const warmup = setLog({
        setNumber: 1,
        isWarmup: true,
        completed: true,
        loadKg: "20.41",
      });
      const working = setLog({ setNumber: 2 });
      expect(
        setEntryFor({
          ...input,
          set: working,
          siblings: [warmup, working],
          planned: null,
        }).load,
      ).toBeNull();

      const heavy = setLog({ setNumber: 1, completed: true, loadKg: "61.23" });
      const nextWarmup = setLog({ setNumber: 2, isWarmup: true });
      expect(
        setEntryFor({
          ...input,
          set: nextWarmup,
          siblings: [heavy, nextWarmup],
          planned: null,
        }).load,
      ).toBeNull();
    });

    it("takes the nearest earlier checked set, and ignores unchecked and later ones", () => {
      const first = setLog({ setNumber: 1, completed: true, loadKg: "45.36" });
      const second = setLog({ setNumber: 2, completed: true, loadKg: "61.23" });
      const skipped = setLog({ setNumber: 3 });
      const target = setLog({ setNumber: 4 });
      const later = setLog({ setNumber: 5, completed: true, loadKg: "90.72" });
      const sets = [first, second, skipped, target, later];

      expect(
        setEntryFor({ ...input, set: target, siblings: sets, planned: null }).load,
      ).toBe(135);
      // An unchecked set before it never supplies a weight.
      expect(carriedLoadFor([skipped, target], target)).toBeNull();
    });

    it("carries each side from its own side", () => {
      const left = setLog({
        setNumber: 1,
        side: "left",
        completed: true,
        loadKg: "27.22",
      });
      const right = setLog({
        setNumber: 1,
        side: "right",
        completed: true,
        loadKg: "31.75",
      });
      const nextLeft = setLog({ setNumber: 2, side: "left" });
      const nextRight = setLog({ setNumber: 2, side: "right" });
      const sets = [left, right, nextLeft, nextRight];

      expect(
        setEntryFor({ ...input, set: nextLeft, siblings: sets, planned: null }).load,
      ).toBe(60);
      expect(
        setEntryFor({ ...input, set: nextRight, siblings: sets, planned: null }).load,
      ).toBe(70);
    });

    it("takes another side's weight only when the set has no target load of its own", () => {
      const both = setLog({
        setNumber: 1,
        side: "both",
        completed: true,
        loadKg: "27.22",
      });
      const left = setLog({ setNumber: 2, side: "left" });

      expect(
        setEntryFor({ ...input, set: left, siblings: [both, left], planned: null })
          .load,
      ).toBe(60);
      expect(
        setEntryFor({
          unit: "kg",
          set: left,
          siblings: [both, left],
          planned: null,
          target: targetSet(2, "left", 25),
        }).load,
      ).toBe(25);
    });

    it("leaves a side's first set to its own history rather than the other side's same-numbered set", () => {
      const left = setLog({
        setNumber: 1,
        side: "left",
        completed: true,
        loadKg: "27.22",
      });
      const right = setLog({ setNumber: 1, side: "right" });
      const planned = withPrevious([previousSet({ side: "right", loadKg: "31.75" })]);

      expect(
        setEntryFor({ ...input, set: right, siblings: [left, right], planned }).load,
      ).toBe(70);
    });

    it("falls back to last session when no set has been checked yet", () => {
      const first = setLog({ setNumber: 1 });
      const entry = setEntryFor({
        ...input,
        set: first,
        siblings: [first, setLog({ setNumber: 2 })],
        planned: withPrevious([previousSet({ loadKg: "61.23" })]),
      });

      expect(entry.load).toBe(135);
    });

    it("carries added and assisted loads the same way", () => {
      const done = setLog({
        setNumber: 1,
        completed: true,
        addedLoadKg: "11.34",
        assistedLoadKg: "22.68",
      });
      const next = setLog({ setNumber: 2 });
      const entry = setEntryFor({
        ...input,
        set: next,
        siblings: [done, next],
        planned: null,
      });

      expect(entry.addedLoad).toBe(25);
      expect(entry.assistedLoad).toBe(50);
    });

    it("does not carry onto a set that is already recorded", () => {
      const done = setLog({ setNumber: 1, completed: true, loadKg: "61.23" });
      const bodyweight = setLog({ setNumber: 2, completed: true, reps: 10 });

      expect(
        setEntryFor({
          ...input,
          set: bodyweight,
          siblings: [done, bodyweight],
          planned: null,
        }).load,
      ).toBeNull();
    });
  });

  /**
   * A ticked set vouches for what was recorded and nothing else: a target or a
   * weight carried from the set above would pass for a result under its check.
   */
  describe("a completed set", () => {
    it("shows only its stored values, never a target in an empty cell", () => {
      const done = setLog({ completed: true, reps: 10 });
      const entry = setEntryFor({
        set: done,
        planned: plannedExercise({
          targetLoadKg: "55",
          targetDurationSeconds: 30,
          targetDistanceM: "400",
          targetAssistedLoadKg: "20",
        }),
        unit: "kg",
        target: targetSet(1, "both", 55),
      });

      expect(entry).toEqual({ ...emptyEntry(), reps: 10 });
    });

    it("shows no carried weight from the set above", () => {
      const first = setLog({ setNumber: 1, completed: true, loadKg: "60" });
      const second = setLog({ setNumber: 2, completed: true, reps: 8 });

      expect(
        setEntryFor({
          set: second,
          siblings: [first, second],
          planned: null,
          unit: "kg",
        }).load,
      ).toBeNull();
    });

    it("shows no reps, time or distance from last time when none were recorded", () => {
      const done = setLog({ completed: true, loadKg: "60" });
      const entry = setEntryFor({
        set: done,
        planned: withPrevious([
          previousSet({
            loadKg: "50",
            addedLoadKg: "5",
            reps: 8,
            durationSeconds: 40,
            distanceM: "300",
            speedKmh: "9",
            inclinePct: "2",
          }),
        ]),
        unit: "kg",
      });

      expect(entry).toEqual({ ...emptyEntry(), load: 60 });
    });

    it("shows every value it stored, in the unit on screen", () => {
      const done = setLog({
        completed: true,
        loadKg: "61.23",
        reps: 6,
        durationSeconds: 20,
      });

      expect(
        setEntryFor({
          set: done,
          planned: null,
          unit: "lb",
          target: targetSet(1, "both", 40),
        }),
      ).toMatchObject({ load: 135, reps: 6, duration: 20 });
    });

    it("suggests on an unchecked row once the tick is taken back", () => {
      const unchecked = setLog({ completed: false });

      expect(
        setEntryFor({
          set: unchecked,
          planned: null,
          unit: "kg",
          target: targetSet(1, "both", 55),
        }).load,
      ).toBe(55);
    });
  });

  /**
   * The weight just ticked carries to later sets while they were planned at the
   * same weight. A set planned at a different weight (a ladder, a pyramid) keeps
   * its own, and a weight crosses to the other side only into a set that has no
   * target of its own.
   */
  describe("the carry rule", () => {
    type Side = SetLog["side"];
    const row = (
      setNumber: number,
      side: Side = "both",
      loadKg: string | null = null,
    ) => setLog({ setNumber, side, completed: loadKg !== null, loadKg });
    const shown = (
      sets: SetLog[],
      targets: TargetSet[],
      set: SetLog,
      unit: "kg" | "lb" = "kg",
    ) =>
      setEntryFor({
        set,
        siblings: sets,
        planned: null,
        unit,
        target: targets.find(
          (target) => target.setNumber === set.setNumber && target.side === set.side,
        ),
        siblingTargets: targets,
      }).load;

    it("carries a straight set's new weight to the sets planned at the same weight", () => {
      const sets = [row(1, "both", "62.5"), row(2), row(3)];
      const targets = [1, 2, 3].map((n) => targetSet(n, "both", 60));

      expect(shown(sets, targets, sets[1]!)).toBe(62.5);
      expect(shown(sets, targets, sets[2]!)).toBe(62.5);
    });

    it("keeps a ladder's own targets when the first rung is ticked at its target", () => {
      const sets = [row(1, "both", "60"), row(2), row(3), row(4)];
      const targets = [60, 62.5, 67.5, 67.5].map((kg, i) =>
        targetSet(i + 1, "both", kg),
      );

      expect(sets.slice(1).map((set) => shown(sets, targets, set))).toEqual([
        62.5, 67.5, 67.5,
      ]);
    });

    it("keeps a later set's own target when it differs from the ticked set's target", () => {
      const sets = [row(1, "both", "65"), row(2), row(3), row(4)];
      const targets = [60, 62.5, 67.5, 67.5].map((kg, i) =>
        targetSet(i + 1, "both", kg),
      );

      expect(shown(sets, targets, sets[1]!)).toBe(62.5);
      expect(shown(sets, targets, sets[3]!)).toBe(67.5);
    });

    it("carries the ticked weight when no set has a target", () => {
      const sets = [row(1, "both", "40"), row(2), row(3)];
      const targets = [1, 2, 3].map((n) => targetSet(n, "both", null));

      expect(shown(sets, targets, sets[1]!)).toBe(40);
      expect(shown(sets, targets, sets[2]!)).toBe(40);
      // Without any captured target at all the rule reads the same.
      expect(shown(sets, [], sets[2]!)).toBe(40);
    });

    it("carries along one side and leaves the other side's targets alone", () => {
      const sets = [
        row(1, "left", "20"),
        row(1, "right"),
        row(2, "left"),
        row(2, "right"),
      ];
      const targets = sets.map((set) => targetSet(set.setNumber, set.side, 18));

      expect(shown(sets, targets, sets[2]!)).toBe(20);
      expect(shown(sets, targets, sets[1]!)).toBe(18);
      expect(shown(sets, targets, sets[3]!)).toBe(18);
    });

    it("crosses sides only into a set with no target and nothing of its own", () => {
      const sets = [
        row(1, "left", "20"),
        row(1, "right"),
        row(2, "left"),
        row(2, "right"),
      ];
      const targets = sets.map((set) => targetSet(set.setNumber, set.side, null));

      // A side's first set never takes the other side's same-numbered set.
      expect(shown(sets, targets, sets[1]!)).toBeNull();
      expect(shown(sets, targets, sets[3]!)).toBe(20);
    });

    it("never crosses sides into a set that has a target", () => {
      const sets = [
        row(1, "left", "20"),
        row(1, "right"),
        row(2, "left"),
        row(2, "right"),
      ];
      const targets = sets.map((set) =>
        targetSet(set.setNumber, set.side, set.side === "right" ? 18 : null),
      );

      expect(shown(sets, targets, sets[3]!)).toBe(18);
    });

    it("treats a target of zero as a target, not as a missing one", () => {
      const sets = [row(1, "both", "40"), row(2)];

      expect(
        shown(sets, [targetSet(1, "both", null), targetSet(2, "both", 0)], sets[1]!),
      ).toBe(0);
      expect(
        shown(sets, [targetSet(1, "both", 0), targetSet(2, "both", 0)], sets[1]!),
      ).toBe(40);

      const sides = [row(1, "left", "20"), row(2, "right")];
      expect(
        shown(sides, [targetSet(1, "left", null), targetSet(2, "right", 0)], sides[1]!),
      ).toBe(0);
    });

    it("compares targets in kilograms at stored precision, whatever the unit on screen", () => {
      // 135 lb stored as 61.23 kg, with targets that differ below the stored precision.
      const sets = [row(1, "both", "61.23"), row(2)];
      const near = [targetSet(1, "both", 60.001), targetSet(2, "both", 60.004)];
      const ladder = [targetSet(1, "both", 60), targetSet(2, "both", 62.5)];

      expect(shown(sets, near, sets[1]!, "lb")).toBe(135);
      expect(shown(sets, ladder, sets[1]!, "lb")).toBe(fromKilograms(62.5, "lb"));
      expect(shown(sets, ladder, sets[1]!, "kg")).toBe(62.5);
    });

    it("never overwrites a value stored on the unchecked set", () => {
      const sets = [row(1, "both", "60"), setLog({ setNumber: 2, loadKg: "57.5" })];
      const targets = [1, 2].map((n) => targetSet(n, "both", 60));

      expect(shown(sets, targets, sets[1]!)).toBe(57.5);
    });

    it("reads a set's target from the plan when none was captured for it", () => {
      const sets = [row(1, "both", "65"), row(2)];

      expect(
        setEntryFor({
          set: sets[1]!,
          siblings: sets,
          planned: plannedExercise({ targetLoadKg: "60" }),
          unit: "kg",
        }).load,
      ).toBe(65);
      expect(
        setEntryFor({
          set: sets[1]!,
          siblings: sets,
          planned: plannedExercise({ targetLoadKg: "60" }),
          unit: "kg",
          target: targetSet(2, "both", 62.5),
        }).load,
      ).toBe(62.5);
    });
  });

  describe("carry after a swap", () => {
    const SWAP = "2026-12-13T15:10:00.000Z";
    const at = (minutes: number) =>
      new Date(Date.parse(SWAP) + minutes * 60_000).toISOString();
    const ticked = (setNumber: number, loadKg: string, completedAt: string | null) =>
      setLog({ setNumber, completed: true, loadKg, completedAt });
    const open = (setNumber: number) => setLog({ setNumber });
    const shown = (sets: SetLog[], set: SetLog, carryAfterMs: number | null) =>
      setEntryFor({
        set,
        siblings: sets,
        planned: null,
        unit: "kg",
        siblingTargets: [],
        carryAfterMs,
      }).load;
    const swappedAt = (substitutedAt: string | null | undefined) =>
      carryAfterFor({ substituted: true, substitutedAt });

    it("reads no cutoff for a log that was never swapped", () => {
      expect(carryAfterFor({ substituted: false, substitutedAt: null })).toBeNull();
      expect(carryAfterFor({ substituted: false })).toBeNull();
      expect(swappedAt(SWAP)).toBe(Date.parse(SWAP));
    });

    it("carries nothing ticked on the exercise swapped out", () => {
      // Bench Press set 1 at 60 kg, then a swap to Dumbbell Bench Press.
      const sets = [ticked(1, "60.00", at(-3)), open(2), open(3)];

      expect(shown(sets, sets[1]!, swappedAt(SWAP))).toBeNull();
      expect(shown(sets, sets[2]!, swappedAt(SWAP))).toBeNull();
      // Unswapped, the same log carries as it always did.
      expect(shown(sets, sets[2]!, null)).toBe(60);
    });

    it("carries a weight ticked after the swap under the usual rule", () => {
      const sets = [ticked(1, "60.00", at(-3)), ticked(2, "24.00", at(2)), open(3)];

      expect(shown(sets, sets[2]!, swappedAt(SWAP))).toBe(24);
    });

    it("skips a set ticked before the swap for an earlier one ticked after it", () => {
      // Set 3 was ticked on the old exercise, set 1 on the new one.
      const sets = [
        ticked(1, "22.00", at(1)),
        open(2),
        ticked(3, "60.00", at(-1)),
        open(4),
      ];

      expect(shown(sets, sets[3]!, swappedAt(SWAP))).toBe(22);
    });

    it("counts a set unticked and ticked again after the swap as ticked after it", () => {
      // Its completion time is the latest tick's: the untick cleared the first.
      const sets = [ticked(1, "26.00", at(4)), open(2)];

      expect(shown(sets, sets[1]!, swappedAt(SWAP))).toBe(26);
    });

    it("lets a second swap move the cutoff forward", () => {
      const second = at(5);
      const sets = [
        ticked(1, "24.00", at(2)),
        ticked(2, "30.00", at(6)),
        open(3),
        open(4),
      ];

      // Ticked between the two swaps: it belongs to the middle exercise.
      expect(shown([sets[0]!, open(2)], open(2), swappedAt(second))).toBeNull();
      expect(shown(sets, sets[2]!, swappedAt(second))).toBe(30);
    });

    it("reads a swap with no stored moment as before every tick", () => {
      const sets = [ticked(1, "60.00", at(30)), open(2)];

      expect(swappedAt(null)).toBe(Number.POSITIVE_INFINITY);
      expect(swappedAt(undefined)).toBe(Number.POSITIVE_INFINITY);
      expect(shown(sets, sets[1]!, swappedAt(null))).toBeNull();
      expect(shown(sets, sets[1]!, swappedAt(undefined))).toBeNull();
    });

    it("carries nothing from a ticked set with no completion time after a swap", () => {
      const sets = [ticked(1, "60.00", null), open(2)];

      expect(shown(sets, sets[1]!, swappedAt(SWAP))).toBeNull();
    });

    it("carries nothing from a set ticked at the very moment of the swap", () => {
      const sets = [ticked(1, "60.00", SWAP), open(2)];

      expect(shown(sets, sets[1]!, swappedAt(SWAP))).toBeNull();
    });

    it("applies the same cutoff to carriedLoadFor", () => {
      const sets = [ticked(1, "60.00", at(-3)), open(2)];

      expect(carriedLoadFor(sets, sets[1]!, swappedAt(SWAP))).toBeNull();
      expect(carriedLoadFor(sets, sets[1]!)).toMatchObject({ loadKg: "60.00" });
    });
  });

  describe("the prescription", () => {
    it("outranks last time, because it was computed from last time", () => {
      const entry = setEntryFor({
        set: setLog(),
        planned: {
          ...withPrevious([previousSet({ loadKg: "60.00", reps: 5 })]),
          prescription: { ...prescribed, reps: 6 },
        },
        unit: "kg",
      });

      expect(entry).toMatchObject({ load: 65, reps: 6 });
    });

    it("never outranks what was recorded on the set", () => {
      const entry = setEntryFor({
        set: setLog({ loadKg: "60.00", reps: 5 }),
        planned: plannedExercise({ prescription: { ...prescribed, reps: 6 } }),
        unit: "kg",
      });

      expect(entry).toMatchObject({ load: 60, reps: 5 });
    });

    it("fills only the fields it names, leaving the rest to last time", () => {
      // Linear progression says nothing about reps; last time's 5 stays.
      const entry = setEntryFor({
        set: setLog(),
        planned: {
          ...withPrevious([previousSet({ loadKg: "60.00", reps: 5 })]),
          prescription: prescribed,
        },
        unit: "kg",
      });

      expect(entry).toMatchObject({ load: 65, reps: 5 });
    });

    it("is converted when the profile's unit changed since the snapshot", () => {
      const entry = setEntryFor({
        set: setLog(),
        planned: plannedExercise({
          prescription: { ...prescribed, unit: "lb", weight: 135 },
        }),
        unit: "kg",
      });

      expect(entry.load).toBeCloseTo(61.23, 2);
    });

    it("says nothing about load for bodyweight work", () => {
      // The engine's zero is "no load to add", not "lift zero".
      const entry = setEntryFor({
        set: setLog(),
        planned: {
          ...withPrevious([previousSet({ loadKg: null, reps: 8 })]),
          prescription: { ...prescribed, policy: "double", weight: 0, reps: 9 },
        },
        unit: "kg",
      });

      expect(entry).toMatchObject({ load: null, addedLoad: null, reps: 9 });
    });

    it("seeds a hold's duration from the prescribed seconds", () => {
      const entry = setEntryFor({
        set: setLog(),
        planned: plannedExercise({
          targetDurationSeconds: 45,
          prescription: { ...prescribed, policy: "time", weight: null, seconds: 50 },
        }),
        unit: "kg",
      });

      expect(entry.duration).toBe(50);
    });

    it("fills the load for a unilateral set from the prescription", () => {
      // A left-side set still takes the prescription's load; sides differ on
      // history, not on the plan. The two rows share one set number.
      const entry = setEntryFor({
        set: setLog({ side: "left" }),
        planned: plannedExercise({ prescription: prescribed }),
        unit: "kg",
      });

      expect(entry.load).toBe(65);
    });

    it("seeds the added load of bodyweight work done with a belt", () => {
      // The engine reads the belt as the load to move, and a dip's row has an
      // added-load box where a bench's has a load box; the answer lands there.
      const entry = setEntryFor({
        set: setLog(),
        planned: {
          ...withPrevious([
            previousSet({ loadKg: null, addedLoadKg: "20.00", reps: 12 }),
          ]),
          prescription: { ...prescribed, policy: "double", weight: 22.5, reps: 8 },
        },
        unit: "kg",
      });

      expect(entry).toMatchObject({ addedLoad: 22.5, reps: 8 });
    });
  });
});

it("records field-specific canonical sources without conflating effort scales", async () => {
  const planned = {
    ...withPrevious([
      previousSet({
        loadKg: "40",
        addedLoadKg: "10",
        assistedLoadKg: "20",
        reps: 8,
        rir: 2,
        rpe: "8.5",
      }),
    ]),
    targetAssistedLoadKg: "30",
    targetRir: 4,
    targetRpe: "7",
    prescription: { ...prescribed, unit: "lb" as const, weight: 110, reps: 6 },
  };
  const target = resolveDisplayedTargets({
    planned,
    setNumber: 1,
    side: "both",
    isWarmup: false,
  });
  expect(target.values.loadKg).toBeCloseTo(49.895, 2);
  expect(target.values).toMatchObject({
    assistedLoadKg: 20,
    reps: 6,
    rir: 4,
    rpe: 7,
  });
  expect(target.sources).toMatchObject({
    loadKg: "progression",
    addedLoadKg: "progression",
    assistedLoadKg: "previous",
    reps: "progression",
    rir: "plan",
    rpe: "plan",
  });
});

describe("entryIsBlank", () => {
  const strength = setVariantFor({ modality: "strength" });

  it("is true when nothing the variant shows is filled in", () => {
    expect(entryIsBlank(emptyEntry(), strength)).toBe(true);
  });

  it("is false once any cell the variant shows has a value", () => {
    expect(entryIsBlank({ ...emptyEntry(), reps: 5 }, strength)).toBe(false);
    expect(entryIsBlank({ ...emptyEntry(), load: 60 }, strength)).toBe(false);
  });

  it("ignores a value in a cell the variant does not show", () => {
    expect(entryIsBlank({ ...emptyEntry(), duration: 30 }, strength)).toBe(true);
    expect(
      entryIsBlank(
        { ...emptyEntry(), duration: 30 },
        setVariantFor({ modality: "isometric" }),
      ),
    ).toBe(false);
  });
});
