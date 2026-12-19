import { describe, expect, it } from "vitest";

import {
  HEAVY_TARGET_GROUPS,
  groupHistory,
  isUpperBody,
  loggedWeightKg,
  readIncrement,
  sessionModeFor,
  toExerciseConfig,
  toLoggedEntry,
  toPrescriptionInput,
  type ExerciseFacts,
  type HistorySetRow,
  type HistorySession,
  type PlannedTargets,
} from "@/domain/progression/from-cyclefit";
import { nextPrescription } from "@/domain/progression/next-prescription";
import {
  PAIN_HOLD_WHY,
  chosenWeightBeatsPainHold,
  isPainHold,
  prescribe,
} from "@/domain/progression/from-cyclefit";
import type { ExerciseTargetSnapshot } from "@/domain/workouts/exercise-target-snapshot";

const EXERCISE = "11111111-1111-4111-8111-111111111111";

/** A completed working set of a barbell lift, as the history query returns it. */
function row(overrides: Partial<HistorySetRow> = {}): HistorySetRow {
  return {
    exerciseId: EXERCISE,
    sessionId: "s1",
    startedAt: "2026-02-01T10:00:00.000Z",
    setNumber: 1,
    isWarmup: false,
    completed: true,
    loadKg: "60.00",
    addedLoadKg: null,
    assistedLoadKg: null,
    reps: 5,
    durationSeconds: null,
    painFlag: false,
    ...overrides,
  };
}

/** One session of `weight` kg for the given reps per set, oldest-first order. */
function session(
  id: string,
  startedAt: string,
  weightKg: string,
  reps: number[],
): HistorySession {
  return {
    sessionId: id,
    performedAt: startedAt,
    painFlag: false,
    sets: reps.map((r, i) =>
      row({ sessionId: id, startedAt, setNumber: i + 1, loadKg: weightKg, reps: r }),
    ),
  };
}

const barbell: ExerciseFacts = { modality: "strength", targetMuscleSlugs: ["chest"] };

const plan: PlannedTargets = {
  sets: 3,
  repMin: 5,
  repMax: 5,
  targetDurationSeconds: null,
  progressionStrategy: "linear",
  progressionConfig: null,
};

describe("loggedWeightKg", () => {
  it("reads the bar load of a strength lift", () => {
    expect(loggedWeightKg(row({ loadKg: "62.50" }))).toBe(62.5);
  });

  it("counts a belt for and a machine's assistance against bodyweight work", () => {
    expect(loggedWeightKg(row({ loadKg: null, addedLoadKg: "10.00" }))).toBe(10);
    expect(loggedWeightKg(row({ loadKg: null, assistedLoadKg: "20.00" }))).toBe(-20);
    expect(loggedWeightKg(row({ loadKg: null }))).toBe(0);
  });

  it("ignores text a numeric column could never hold", () => {
    expect(loggedWeightKg(row({ loadKg: "not a number" }))).toBe(0);
  });

  it('treats "0.00" the same as null for all load components', () => {
    expect(
      loggedWeightKg(row({ loadKg: "0.00", addedLoadKg: null, assistedLoadKg: null })),
    ).toBe(0);
    expect(
      loggedWeightKg(
        row({ loadKg: "0.00", addedLoadKg: "0.00", assistedLoadKg: "0.00" }),
      ),
    ).toBe(0);
  });

  it("returns 0 for NaN or Infinity strings", () => {
    expect(loggedWeightKg(row({ loadKg: "NaN" }))).toBe(0);
    expect(loggedWeightKg(row({ loadKg: "Infinity" }))).toBe(0);
    expect(loggedWeightKg(row({ loadKg: "-Infinity" }))).toBe(0);
  });
});

describe("groupHistory", () => {
  it("groups rows into sessions per exercise, oldest first, sets in order", () => {
    const other = "22222222-2222-4222-8222-222222222222";
    const rows = [
      row({ sessionId: "late", startedAt: "2026-02-08T10:00:00.000Z", setNumber: 2 }),
      row({ sessionId: "early", startedAt: "2026-02-01T10:00:00.000Z", setNumber: 1 }),
      row({ sessionId: "late", startedAt: "2026-02-08T10:00:00.000Z", setNumber: 1 }),
      row({
        exerciseId: other,
        sessionId: "early",
        startedAt: "2026-02-01T10:00:00.000Z",
      }),
    ];
    const grouped = groupHistory(rows);

    expect([...grouped.keys()].sort()).toEqual([EXERCISE, other].sort());
    const mine = grouped.get(EXERCISE)!;
    expect(mine.map((s) => s.sessionId)).toEqual(["early", "late"]);
    expect(mine[1]!.sets.map((s) => s.setNumber)).toEqual([1, 2]);
    expect(grouped.get(other)!).toHaveLength(1);
  });

  it("carries a Date start as an ISO instant", () => {
    const grouped = groupHistory([
      row({ startedAt: new Date("2026-02-01T10:00:00Z") }),
    ]);
    expect(grouped.get(EXERCISE)![0]!.performedAt).toBe("2026-02-01T10:00:00.000Z");
  });

  it("breaks a tie on start time by session id so the order is stable", () => {
    const at = "2026-02-01T10:00:00.000Z";
    const grouped = groupHistory([
      row({ sessionId: "b", startedAt: at }),
      row({ sessionId: "a", startedAt: at }),
    ]);
    expect(grouped.get(EXERCISE)!.map((s) => s.sessionId)).toEqual(["a", "b"]);
  });

  it("handles complex interleaving with many exercises and sessions", () => {
    const ex1 = "11111111-1111-4111-8111-111111111111";
    const ex2 = "22222222-2222-4222-8222-222222222222";
    const ex3 = "33333333-3333-4333-8333-333333333333";
    const rows = [
      // Ex1 session 2, set 2
      row({
        exerciseId: ex1,
        sessionId: "s2",
        startedAt: "2026-02-03T10:00:00.000Z",
        setNumber: 2,
      }),
      // Ex2 session 1, set 1
      row({
        exerciseId: ex2,
        sessionId: "s1",
        startedAt: "2026-02-01T10:00:00.000Z",
        setNumber: 1,
      }),
      // Ex3 session 2, set 1
      row({
        exerciseId: ex3,
        sessionId: "s2",
        startedAt: "2026-02-03T10:00:00.000Z",
        setNumber: 1,
      }),
      // Ex1 session 1, set 1
      row({
        exerciseId: ex1,
        sessionId: "s1",
        startedAt: "2026-02-01T10:00:00.000Z",
        setNumber: 1,
      }),
      // Ex1 session 2, set 1
      row({
        exerciseId: ex1,
        sessionId: "s2",
        startedAt: "2026-02-03T10:00:00.000Z",
        setNumber: 1,
      }),
      // Ex1 session 1, set 2
      row({
        exerciseId: ex1,
        sessionId: "s1",
        startedAt: "2026-02-01T10:00:00.000Z",
        setNumber: 2,
      }),
      // Ex2 session 2, set 1
      row({
        exerciseId: ex2,
        sessionId: "s2",
        startedAt: "2026-02-03T10:00:00.000Z",
        setNumber: 1,
      }),
    ];
    const grouped = groupHistory(rows);

    expect([...grouped.keys()].sort()).toEqual([ex1, ex2, ex3].sort());

    const ex1Sessions = grouped.get(ex1)!;
    expect(ex1Sessions).toHaveLength(2);
    expect(ex1Sessions[0]!.sessionId).toBe("s1");
    expect(ex1Sessions[0]!.sets.map((s) => s.setNumber)).toEqual([1, 2]);
    expect(ex1Sessions[1]!.sessionId).toBe("s2");
    expect(ex1Sessions[1]!.sets.map((s) => s.setNumber)).toEqual([1, 2]);

    const ex2Sessions = grouped.get(ex2)!;
    expect(ex2Sessions).toHaveLength(2);
    expect(ex2Sessions.map((s) => s.sessionId)).toEqual(["s1", "s2"]);
  });
});

describe("toLoggedEntry", () => {
  it("drops warm-ups and keeps unticked working sets as misses", () => {
    const s: HistorySession = {
      sessionId: "s1",
      performedAt: "2026-02-01T10:00:00.000Z",
      painFlag: false,
      sets: [
        row({ setNumber: 1, isWarmup: true, loadKg: "40.00", reps: 8 }),
        row({ setNumber: 2, reps: 5 }),
        row({ setNumber: 3, completed: false, reps: null }),
      ],
    };
    const entry = toLoggedEntry(s, "kg");
    expect(entry.date).toBe("2026-02-01T10:00:00.000Z");
    expect(entry.sets).toEqual([
      { done: true, weight: 60, reps: 5, seconds: null },
      { done: false, weight: 60, reps: null, seconds: null },
    ]);
    // Nothing recorded the prescription at the time, so the engine judges
    // against the current plan.
    expect(entry.target).toBeUndefined();
  });

  it("converts the stored kilograms into the user's pounds", () => {
    const entry = toLoggedEntry(
      session("s1", "2026-02-01T10:00:00.000Z", "100.00", [5]),
      "lb",
    );
    expect(entry.sets[0]!.weight).toBe(220.45);
  });

  it("carries a held duration through for timed work", () => {
    const s: HistorySession = {
      sessionId: "s1",
      performedAt: "2026-02-01T10:00:00.000Z",
      painFlag: false,
      sets: [row({ loadKg: null, reps: null, durationSeconds: 45 })],
    };
    expect(toLoggedEntry(s, "kg").sets[0]).toEqual({
      done: true,
      weight: 0,
      reps: null,
      seconds: 45,
    });
  });

  it("produces an empty sets array when all sets are warm-ups", () => {
    const s: HistorySession = {
      sessionId: "s1",
      performedAt: "2026-02-01T10:00:00.000Z",
      painFlag: false,
      sets: [
        row({ setNumber: 1, isWarmup: true, loadKg: "40.00", reps: 8 }),
        row({ setNumber: 2, isWarmup: true, loadKg: "50.00", reps: 6 }),
        row({ setNumber: 3, isWarmup: true, loadKg: "60.00", reps: 3 }),
      ],
    };
    const entry = toLoggedEntry(s, "kg");
    expect(entry.date).toBe("2026-02-01T10:00:00.000Z");
    expect(entry.sets).toEqual([]);
  });

  it("handles lb rounding that doesn't round-trip cleanly", () => {
    // 82.5 kg = 181.89 lb; when rounded back to kg via 0.05 quantum it becomes 82.55 kg
    const entry = toLoggedEntry(
      session("s1", "2026-02-01T10:00:00.000Z", "82.50", [5]),
      "lb",
    );
    // The weight should be snapped to POUND_QUANTUM (0.05 lb)
    expect(entry.sets[0]!.weight).toBe(181.9);
  });
});

describe("sessionModeFor", () => {
  it("logs strength and bodyweight work as reps", () => {
    expect(sessionModeFor("strength")).toBe("reps");
    expect(sessionModeFor("bodyweight")).toBe("reps");
  });

  it("logs holds as time and distance work as cardio", () => {
    expect(sessionModeFor("timed")).toBe("time");
    expect(sessionModeFor("isometric")).toBe("time");
    expect(sessionModeFor("distance")).toBe("cardio");
    expect(sessionModeFor("cardio")).toBe("cardio");
  });
});

describe("isUpperBody", () => {
  it("puts back on the heavy list, as openGym does", () => {
    expect(HEAVY_TARGET_GROUPS).toContain("back");
    expect(isUpperBody(["back"])).toBe(false);
    expect(isUpperBody(["quadriceps"])).toBe(false);
    expect(isUpperBody(["quadriceps", "glutes"])).toBe(false);
  });

  it("reads everything else — and an exercise with no group — as upper body", () => {
    expect(isUpperBody(["chest"])).toBe(true);
    expect(isUpperBody(["abdominals", "shoulders"])).toBe(true);
    expect(isUpperBody([])).toBe(true);
  });

  it("is case-sensitive: wrong case does not match the heavy list", () => {
    // "Back" with capital B is not in HEAVY_TARGET_GROUPS, so it is treated as upper body
    expect(isUpperBody(["Back"])).toBe(true);
    expect(isUpperBody(["LEGS"])).toBe(true);
    expect(isUpperBody(["back"])).toBe(false); // but lowercase "back" is in the list
  });
});

describe("readIncrement", () => {
  it("takes the step in the user's own unit when the plan states it", () => {
    expect(readIncrement({ incrementKg: 1.25 }, "kg", "reps")).toBe(1.25);
    expect(readIncrement({ incrementLb: 2.5 }, "lb", "reps")).toBe(2.5);
  });

  it("converts a step stated only in the other unit", () => {
    expect(readIncrement({ incrementLb: 5 }, "kg", "reps")).toBe(2.27);
    expect(readIncrement({ incrementKg: 2.5 }, "lb", "reps")).toBe(5.5);
  });

  it("prefers the user's unit when both are stated", () => {
    expect(readIncrement({ incrementKg: 2, incrementLb: 10 }, "kg", "reps")).toBe(2);
  });

  it("reads seconds for timed work and nothing else", () => {
    expect(readIncrement({ incrementSeconds: 10, incrementKg: 5 }, "kg", "time")).toBe(
      10,
    );
    expect(readIncrement({ incrementKg: 5 }, "kg", "time")).toBeUndefined();
  });

  it("leaves the default in place for anything it cannot use", () => {
    expect(readIncrement(null, "kg", "reps")).toBeUndefined();
    expect(readIncrement("2.5", "kg", "reps")).toBeUndefined();
    expect(readIncrement([2.5], "kg", "reps")).toBeUndefined();
    expect(readIncrement({ incrementKg: 0 }, "kg", "reps")).toBeUndefined();
    expect(readIncrement({ incrementKg: -2.5 }, "kg", "reps")).toBeUndefined();
    expect(readIncrement({ incrementKg: "2.5" }, "kg", "reps")).toBeUndefined();
  });

  it("rejects NaN and Infinity values", () => {
    expect(readIncrement({ incrementKg: NaN }, "kg", "reps")).toBeUndefined();
    expect(readIncrement({ incrementKg: Infinity }, "kg", "reps")).toBeUndefined();
    expect(readIncrement({ incrementKg: -Infinity }, "kg", "reps")).toBeUndefined();
    expect(readIncrement({ incrementSeconds: NaN }, "kg", "time")).toBeUndefined();
    expect(readIncrement({ incrementSeconds: Infinity }, "kg", "time")).toBeUndefined();
  });

  it("rejects non-object jsonb values gracefully", () => {
    // Arrays are explicitly not objects for this purpose
    expect(readIncrement([], "kg", "reps")).toBeUndefined();
    // Numbers treated as non-objects
    expect(readIncrement(42, "kg", "reps")).toBeUndefined();
    // Strings treated as non-objects
    expect(readIncrement("{ incrementKg: 2.5 }", "kg", "reps")).toBeUndefined();
    // null explicitly handled
    expect(readIncrement(null, "kg", "reps")).toBeUndefined();
  });
});

describe("toExerciseConfig", () => {
  it("reads the plan as the engine's config", () => {
    expect(toExerciseConfig(plan, barbell, "kg")).toEqual({
      mode: "reps",
      policy: "linear",
      sets: 3,
      reps: 5,
      repsMin: 5,
      repsMax: 5,
      seconds: null,
      maxSeconds: null,
      increment: undefined,
      isUpper: true,
      repsOnly: false,
      // A plan that states no reference carries none; the percentage rules
      // then have nothing to work from and say so.
      trainingMaxKg: null,
      referenceMaxKg: null,
      percentOfMax: null,
    });
  });

  it("takes the top of a rep range as the target", () => {
    const config = toExerciseConfig(
      { ...plan, repMin: 8, repMax: 12, progressionStrategy: "double_progression" },
      barbell,
      "kg",
    );
    expect(config.policy).toBe("double");
    expect(config.reps).toBe(12);
    expect(config.repsMin).toBe(8);
  });

  it("falls back to the floor when the plan states only a floor", () => {
    expect(
      toExerciseConfig({ ...plan, repMin: 8, repMax: null }, barbell, "kg").reps,
    ).toBe(8);
  });

  it("takes the floor of a rep range as the target for a single-target policy", () => {
    // Linear work has one goal; a range in the plan is a ceiling, not the goal,
    // or a clean 3 × 10 on an 8–12 plan would be scored as a miss.
    for (const progressionStrategy of ["linear", "amrap_based", "manual"]) {
      const config = toExerciseConfig(
        { ...plan, repMin: 8, repMax: 12, progressionStrategy },
        barbell,
        "kg",
      );
      expect(config.reps).toBe(8);
      expect(config.repsMax).toBe(12);
    }
    // ...and when the plan states only a ceiling, that is all there is.
    expect(
      toExerciseConfig({ ...plan, repMin: null, repMax: 12 }, barbell, "kg").reps,
    ).toBe(12);
  });

  it("starts a fixed-load accessory at the bottom of its range", () => {
    // Repetition progression climbs the reps; it begins at the floor and the
    // ceiling is where a set gets added.
    const config = toExerciseConfig(
      { ...plan, repMin: 8, repMax: 12, progressionStrategy: "repetition_progression" },
      barbell,
      "kg",
    );
    expect(config.reps).toBe(8);
    expect(config.repsMax).toBe(12);
  });

  it("flags a fixed-load accessory and passes the plan's own step through", () => {
    const config = toExerciseConfig(
      {
        ...plan,
        progressionStrategy: "repetition_progression",
        progressionConfig: { incrementKg: 1 },
      },
      barbell,
      "kg",
    );
    expect(config.repsOnly).toBe(true);
    expect(config.increment).toBe(1);
  });

  it("gives a squat the heavy default and a timed hold the time mode", () => {
    const squat = toExerciseConfig(
      plan,
      { modality: "strength", targetMuscleSlugs: ["quadriceps"] },
      "kg",
    );
    expect(squat.isUpper).toBe(false);

    const plank = toExerciseConfig(
      {
        ...plan,
        repMin: null,
        repMax: null,
        targetDurationSeconds: 60,
        progressionStrategy: "time_progression",
      },
      { modality: "isometric", targetMuscleSlugs: ["abdominals"] },
      "kg",
    );
    expect(plank).toMatchObject({ mode: "time", policy: "time", seconds: 60 });
  });

  it("maps a null repMax and repMin to null for reps", () => {
    const config = toExerciseConfig(
      { ...plan, repMin: null, repMax: null },
      barbell,
      "kg",
    );
    expect(config.reps).toBeNull();
    expect(config.repsMin).toBeNull();
  });

  it("passes the cycle policy through unchanged", () => {
    const input1 = toPrescriptionInput({
      planned: plan,
      facts: barbell,
      sessions: [],
      unit: "kg",
      cyclePolicy: "linear",
    });
    expect(input1.cyclePolicy).toBe("linear");

    const input2 = toPrescriptionInput({
      planned: plan,
      facts: barbell,
      sessions: [],
      unit: "kg",
      cyclePolicy: null,
    });
    expect(input2.cyclePolicy).toBeNull();

    const input3 = toPrescriptionInput({
      planned: plan,
      facts: barbell,
      sessions: [],
      unit: "kg",
      // cyclePolicy omitted
    });
    expect(input3.cyclePolicy).toBeUndefined();
  });
});

describe("end to end", () => {
  it("prescribes the next linear jump from two clean kilogram sessions", () => {
    const input = toPrescriptionInput({
      planned: plan,
      facts: barbell,
      sessions: [
        session("s1", "2026-02-01T10:00:00.000Z", "57.50", [5, 5, 5]),
        session("s2", "2026-02-03T10:00:00.000Z", "60.00", [5, 5, 5]),
      ],
      unit: "kg",
    });
    const p = nextPrescription(input);
    expect(p).toMatchObject({ policy: "linear", kind: "up", weight: 62.5 });
    // Linear has no opinion on reps; the plan's 5 stays as it is.
    expect(p.reps).toBeUndefined();
  });

  it("jumps in pounds for an imperial user and in fives for a lower-body lift", () => {
    const input = toPrescriptionInput({
      planned: plan,
      facts: { modality: "strength", targetMuscleSlugs: ["quadriceps"] },
      // 100 kg stored → 220.45 lb shown; a clean session moves it by 10 lb.
      sessions: [session("s1", "2026-02-01T10:00:00.000Z", "100.00", [5, 5, 5])],
      unit: "lb",
    });
    const p = nextPrescription(input);
    expect(p.kind).toBe("up");
    expect(p.weight).toBe(230);
  });

  it("jumps 5 kg for a leg or back target and 2.5 kg for any other", () => {
    const next = (targetMuscleSlugs: string[]) =>
      nextPrescription(
        toPrescriptionInput({
          planned: plan,
          facts: { modality: "strength", targetMuscleSlugs },
          sessions: [session("s1", "2026-02-01T10:00:00.000Z", "60.00", [5, 5, 5])],
          unit: "kg",
        }),
      );

    // The broad group is the target, whatever specific muscle rides with it.
    for (const target of [
      ["quadriceps"],
      ["hamstrings"],
      ["glutes"],
      ["back"],
      ["back", "latissimus-dorsi"],
    ]) {
      expect(next(target), target.join(",")).toMatchObject({ kind: "up", weight: 65 });
    }
    expect(next(["chest"])).toMatchObject({ kind: "up", weight: 62.5 });
  });

  it("reads a session with an unticked set as a miss", () => {
    const missed: HistorySession = {
      sessionId: "s1",
      performedAt: "2026-02-01T10:00:00.000Z",
      painFlag: false,
      sets: [
        row({ setNumber: 1 }),
        row({ setNumber: 2 }),
        row({ setNumber: 3, completed: false, reps: null }),
      ],
    };
    const p = nextPrescription(
      toPrescriptionInput({
        planned: plan,
        facts: barbell,
        sessions: [missed],
        unit: "kg",
      }),
    );
    expect(p).toMatchObject({ kind: "hold", weight: 60 });
  });

  it("moves a manual exercise nowhere", () => {
    const p = nextPrescription(
      toPrescriptionInput({
        planned: { ...plan, progressionStrategy: "manual" },
        facts: barbell,
        sessions: [session("s1", "2026-02-01T10:00:00.000Z", "60.00", [5, 5, 5])],
        unit: "kg",
      }),
    );
    expect(p).toEqual({ policy: "off", kind: "off" });
  });

  it("spans cycles without noticing: history is windowed by exercise", () => {
    // Three misses across what would be two cycles still count as one stall run.
    const sessions = ["2026-01-20", "2026-02-03", "2026-02-17"].map((d, i) =>
      session(`s${i}`, `${d}T10:00:00.000Z`, "60.00", [5, 5, 4]),
    );
    const p = nextPrescription(
      toPrescriptionInput({ planned: plan, facts: barbell, sessions, unit: "kg" }),
    );
    expect(p.kind).toBe("deload");
    expect(p.weight).toBe(55);
  });
});

describe("an assisted exercise left on a rule that reads a maximum", () => {
  const assistedPullUp: ExerciseFacts = {
    modality: "strength",
    assisted: true,
    targetMuscleSlugs: ["back"],
  };

  it.each([
    ["training_max", { trainingMaxKg: 100 }],
    ["percentage_based", { referenceMaxKg: 100 }],
    ["wave_531", { trainingMaxKg: 100 }],
    ["volume_progression", {}],
  ])("prescribes no load under %s, with or without history", (strategy, reference) => {
    const planned: PlannedTargets = {
      ...plan,
      progressionStrategy: strategy,
      ...reference,
    };
    for (const sessions of [
      [],
      [session("s1", "2026-02-01T10:00:00.000Z", "0.00", [5, 5, 5])],
    ]) {
      const result = prescribe({
        planned,
        facts: assistedPullUp,
        sessions,
        unit: "kg",
      });
      expect(result).toEqual({ policy: "off", kind: "off" });
    }
  });

  it("still reads the same rule on a loaded lift", () => {
    const result = prescribe({
      planned: { ...plan, progressionStrategy: "training_max", trainingMaxKg: 100 },
      facts: barbell,
      sessions: [],
      unit: "kg",
    });
    expect(result.weight).toBe(90);
  });

  it("leaves a rule an assisted exercise may carry to the engine", () => {
    const config = toExerciseConfig(
      { ...plan, progressionStrategy: "double_progression" },
      assistedPullUp,
      "kg",
    );
    expect(config.policy).toBe("double");
  });
});

describe("prescribe", () => {
  const clean = (id: string, day: string, weight: string) =>
    session(id, day, weight, [5, 5, 5]);

  it("is the engine's answer when nothing hurt", () => {
    const sessions = [clean("s1", "2026-02-01T10:00:00.000Z", "60.00")];
    expect(prescribe({ planned: plan, facts: barbell, sessions, unit: "kg" })).toEqual(
      nextPrescription(
        toPrescriptionInput({ planned: plan, facts: barbell, sessions, unit: "kg" }),
      ),
    );
  });

  it("holds the target that was set before a session with pain flagged", () => {
    // s1 earned the jump to 62.5; s2 was done at 62.5 but hurt. Nothing goes up
    // for s3 — and nothing comes down either, a pain flag is not a miss.
    const sessions = [
      clean("s1", "2026-02-01T10:00:00.000Z", "60.00"),
      { ...clean("s2", "2026-02-03T10:00:00.000Z", "62.50"), painFlag: true },
    ];
    const p = prescribe({ planned: plan, facts: barbell, sessions, unit: "kg" });
    expect(p).toMatchObject({ policy: "linear", kind: "hold", weight: 62.5 });
    expect(p.why).toEqual([PAIN_HOLD_WHY]);
  });

  it("names no numbers when the painful session was the first", () => {
    const sessions = [
      { ...clean("s1", "2026-02-01T10:00:00.000Z", "60.00"), painFlag: true },
    ];
    const p = prescribe({ planned: plan, facts: barbell, sessions, unit: "kg" });
    expect(p.kind).toBe("hold");
    expect(p.weight).toBeUndefined();
    expect(p.why).toEqual([PAIN_HOLD_WHY]);
  });

  it("does not read pain in an earlier session as still binding", () => {
    const sessions = [
      { ...clean("s1", "2026-02-01T10:00:00.000Z", "60.00"), painFlag: true },
      clean("s2", "2026-02-03T10:00:00.000Z", "60.00"),
    ];
    expect(
      prescribe({ planned: plan, facts: barbell, sessions, unit: "kg" }),
    ).toMatchObject({
      kind: "up",
      weight: 62.5,
    });
  });

  it("holds the deload weight when the session after a deload hurt", () => {
    // 62.5 was missed three times running, so the app showed 57.5. s5 was done
    // at 57.5 and hurt. Nothing goes up for s6, and nothing goes below 57.5.
    const missed = (id: string, day: string) => session(id, day, "62.50", [5, 5, 4]);
    const history = [
      clean("s1", "2026-02-01T10:00:00.000Z", "60.00"),
      missed("s2", "2026-02-03T10:00:00.000Z"),
      missed("s3", "2026-02-05T10:00:00.000Z"),
      missed("s4", "2026-02-07T10:00:00.000Z"),
    ];
    expect(
      prescribe({ planned: plan, facts: barbell, sessions: history, unit: "kg" }),
    ).toMatchObject({ kind: "deload", weight: 57.5 });

    const sessions = [
      ...history,
      { ...clean("s5", "2026-02-09T10:00:00.000Z", "57.50"), painFlag: true },
    ];
    const p = prescribe({ planned: plan, facts: barbell, sessions, unit: "kg" });
    expect(p).toMatchObject({ policy: "linear", kind: "hold", weight: 57.5 });
    expect(p.why).toEqual([PAIN_HOLD_WHY]);
  });

  it("keeps the same weight through three painful sessions in a row", () => {
    const sessions = [
      clean("s1", "2026-02-01T10:00:00.000Z", "60.00"),
      { ...clean("s2", "2026-02-03T10:00:00.000Z", "62.50"), painFlag: true },
      { ...clean("s3", "2026-02-05T10:00:00.000Z", "62.50"), painFlag: true },
      { ...clean("s4", "2026-02-07T10:00:00.000Z", "62.50"), painFlag: true },
    ];
    for (const count of [2, 3, 4]) {
      expect(
        prescribe({
          planned: plan,
          facts: barbell,
          sessions: sessions.slice(0, count),
          unit: "kg",
        }),
      ).toMatchObject({ kind: "hold", weight: 62.5 });
    }
  });

  it("leaves a manual exercise off, pain or no pain", () => {
    const sessions = [
      { ...clean("s1", "2026-02-01T10:00:00.000Z", "60.00"), painFlag: true },
    ];
    expect(
      prescribe({
        planned: { ...plan, progressionStrategy: "manual" },
        facts: barbell,
        sessions,
        unit: "kg",
      }),
    ).toEqual({ policy: "off", kind: "off" });
  });
});

describe("groupHistory pain flag", () => {
  it("marks a session when any of its rows carries the flag", () => {
    const rows = [
      row({ sessionId: "s1", setNumber: 1 }),
      row({ sessionId: "s1", setNumber: 2, painFlag: true }),
      row({ sessionId: "s2", startedAt: "2026-02-03T10:00:00.000Z", setNumber: 1 }),
    ];
    const sessions = groupHistory(rows).get(EXERCISE)!;
    expect(sessions.map((s) => s.painFlag)).toEqual([true, false]);
  });
});

describe("pain and the target the session froze", () => {
  type Shown = { weight: number | null; seconds?: number; unit?: "kg" | "lb" };

  /** What a workout freezes for one exercise: its target sets and what was displayed. */
  function frozen(input: {
    modality: string;
    sets: number;
    values: {
      loadKg: number | null;
      reps: number | null;
      durationSeconds: number | null;
    };
    shown: Shown | null;
  }): ExerciseTargetSnapshot {
    const { values } = input;
    const known = (value: number | null) =>
      value === null ? ("unknown" as const) : ("progression" as const);
    return {
      version: 1,
      exerciseId: EXERCISE,
      plannedExerciseId: null,
      modality: input.modality,
      manual: false,
      reason: null,
      previousSessionId: null,
      displayPrescription: input.shown && {
        policy: input.modality === "isometric" ? "time" : "linear",
        kind: "hold",
        unit: input.shown.unit ?? "kg",
        weight: input.shown.weight,
        reps: null,
        sets: null,
        seconds: input.shown.seconds ?? null,
        why: null,
      },
      sets: Array.from({ length: input.sets }, (_unused, index) => ({
        setNumber: index + 1,
        side: "both" as const,
        isWarmup: false,
        values: {
          loadKg: values.loadKg,
          addedLoadKg: null,
          assistedLoadKg: null,
          reps: values.reps,
          durationSeconds: values.durationSeconds,
          distanceM: null,
          speedKmh: null,
          inclinePct: null,
          rir: null,
          rpe: null,
        },
        sources: {
          loadKg: known(values.loadKg),
          addedLoadKg: "unknown" as const,
          assistedLoadKg: "unknown" as const,
          reps: known(values.reps),
          durationSeconds: known(values.durationSeconds),
          distanceM: "unknown" as const,
          speedKmh: "unknown" as const,
          inclinePct: "unknown" as const,
          rir: "unknown" as const,
          rpe: "unknown" as const,
        },
      })),
    };
  }

  /** One finished session whose sets all carry the snapshot the workout froze. */
  function captured(
    id: string,
    day: string,
    done: {
      loadKg: string | null;
      reps: number | null;
      durationSeconds: number | null;
    }[],
    snapshot: ExerciseTargetSnapshot,
    painFlag = false,
  ): HistorySession {
    const startedAt = `2026-02-${day}T10:00:00.000Z`;
    return {
      sessionId: id,
      performedAt: startedAt,
      painFlag,
      sets: done.map((set, index) =>
        row({
          sessionId: id,
          exerciseLogId: `log-${id}`,
          startedAt,
          setNumber: index + 1,
          loadKg: set.loadKg,
          reps: set.reps,
          durationSeconds: set.durationSeconds,
          painFlag,
          targetSnapshot: snapshot,
        }),
      ),
    };
  }

  const loaded = (
    id: string,
    day: string,
    kg: number,
    shown: Shown | null,
    pain = false,
  ) =>
    captured(
      id,
      day,
      [5, 5, 5].map((reps) => ({ loadKg: kg.toFixed(2), reps, durationSeconds: null })),
      frozen({
        modality: "strength",
        sets: 3,
        values: { loadKg: kg, reps: 5, durationSeconds: null },
        shown,
      }),
      pain,
    );

  const run = (sessions: HistorySession[], planned: PlannedTargets = plan) =>
    prescribe({ planned, facts: barbell, sessions, unit: "kg" });

  it("holds what the graded painful session was shown", () => {
    const sessions = [
      loaded("s1", "01", 60, { weight: 60 }),
      loaded("s2", "03", 62.5, { weight: 62.5 }, true),
    ];
    const p = run(sessions);
    expect(p).toMatchObject({ kind: "hold", weight: 62.5 });
    expect(p.why).toEqual([PAIN_HOLD_WHY]);
  });

  it("never holds above what was shown when the increment was raised afterwards", () => {
    const sessions = [
      loaded("s1", "01", 60, { weight: 60 }),
      loaded("s2", "03", 62.5, { weight: 62.5 }, true),
    ];
    // Recomputed with the new 5 kg step the hold would read 65, not the 62.5 shown.
    const bigStep = { ...plan, progressionConfig: { incrementKg: 5 } };
    expect(run(sessions.slice(0, 1), bigStep)).toMatchObject({
      kind: "up",
      weight: 65,
    });
    expect(run(sessions, bigStep)).toMatchObject({ kind: "hold", weight: 62.5 });
  });

  it("does not lower the hold below what was shown", () => {
    const sessions = [
      loaded("s1", "01", 60, { weight: 60 }),
      loaded("s2", "03", 65, { weight: 65 }, true),
    ];
    // The engine alone would say 62.5; 65 is what the lifter saw.
    expect(run(sessions.slice(0, 1))).toMatchObject({ weight: 62.5 });
    expect(run(sessions)).toMatchObject({ kind: "hold", weight: 65 });
  });

  it("holds what was shown, not what the lifter typed", () => {
    const sessions = [
      loaded("s1", "01", 60, { weight: 60 }),
      loaded("s2", "03", 55, { weight: 62.5 }, true),
    ];
    expect(run(sessions)).toMatchObject({ kind: "hold", weight: 62.5 });
  });

  it("reads a weight frozen in the other unit", () => {
    const sessions = [
      loaded("s1", "01", 60, { weight: 60 }),
      loaded("s2", "03", 62.5, { weight: 135, unit: "lb" }, true),
    ];
    // 135 lb is 61.23 kg: that is what was on the screen.
    expect(run(sessions)).toMatchObject({ kind: "hold", weight: 61.23 });
  });

  it("falls back to the recomputed hold when the session froze no weight", () => {
    for (const shown of [null, { weight: null }]) {
      const sessions = [
        loaded("s1", "01", 60, { weight: 60 }),
        loaded("s2", "03", 62.5, shown, true),
      ];
      expect(run(sessions)).toMatchObject({ kind: "hold", weight: 62.5 });
    }
  });

  it("holds a reps-only row at its reps, with no weight", () => {
    const pushUps: PlannedTargets = {
      ...plan,
      repMin: 8,
      repMax: 12,
      progressionStrategy: "repetition_progression",
    };
    const bodyweight: ExerciseFacts = {
      modality: "bodyweight",
      targetMuscleSlugs: ["chest"],
    };
    const done = (reps: number[]) =>
      reps.map((count) => ({ loadKg: null, reps: count, durationSeconds: null }));
    const snapshot = frozen({
      modality: "bodyweight",
      sets: 3,
      values: { loadKg: null, reps: 8, durationSeconds: null },
      shown: null,
    });
    const sessions = [
      captured("s1", "01", done([8, 8, 8]), snapshot),
      captured("s2", "03", done([10, 10, 10]), snapshot, true),
    ];
    const p = prescribe({ planned: pushUps, facts: bodyweight, sessions, unit: "kg" });
    expect(p.kind).toBe("hold");
    expect(p.weight ?? 0).toBe(0);
    expect(p.why).toEqual([PAIN_HOLD_WHY]);
    // What s1 earned (9), not a step on from the 10 the painful s2 reached.
    expect(p.reps).toBe(9);
  });

  describe("a timed row", () => {
    const planked: PlannedTargets = {
      sets: 3,
      repMin: null,
      repMax: null,
      targetDurationSeconds: 45,
      progressionStrategy: "time_progression",
      progressionConfig: null,
    };
    const plank: ExerciseFacts = {
      modality: "isometric",
      targetMuscleSlugs: ["abdominals"],
    };
    const held = (
      id: string,
      day: string,
      seconds: number,
      shown: Shown | null,
      pain = false,
    ) =>
      captured(
        id,
        day,
        [seconds, seconds, seconds].map((value) => ({
          loadKg: null,
          reps: null,
          durationSeconds: value,
        })),
        frozen({
          modality: "isometric",
          sets: 3,
          values: { loadKg: null, reps: null, durationSeconds: seconds },
          shown,
        }),
        pain,
      );
    const runTimed = (sessions: HistorySession[]) =>
      prescribe({ planned: planked, facts: plank, sessions, unit: "kg" });

    it("holds the seconds that were shown, with no weight", () => {
      const sessions = [
        held("s1", "01", 45, { weight: null, seconds: 45 }),
        held("s2", "03", 50, { weight: null, seconds: 50 }, true),
      ];
      const p = runTimed(sessions);
      expect(p).toMatchObject({ policy: "time", kind: "hold", seconds: 50 });
      expect(p.weight).toBeUndefined();
      expect(p.why).toEqual([PAIN_HOLD_WHY]);
    });

    it("never holds above the seconds shown when the step was raised afterwards", () => {
      const sessions = [
        held("s1", "01", 45, { weight: null, seconds: 45 }),
        held("s2", "03", 50, { weight: null, seconds: 50 }, true),
      ];
      const longStep = { ...planked, progressionConfig: { incrementSeconds: 10 } };
      const timed = (list: HistorySession[]) =>
        prescribe({ planned: longStep, facts: plank, sessions: list, unit: "kg" });
      expect(timed(sessions.slice(0, 1))).toMatchObject({ kind: "up", seconds: 55 });
      expect(timed(sessions)).toMatchObject({ kind: "hold", seconds: 50 });
    });

    it("falls back to the recomputed seconds when none were frozen", () => {
      const sessions = [
        held("s1", "01", 45, { weight: null, seconds: 45 }),
        held("s2", "03", 50, null, true),
      ];
      expect(runTimed(sessions)).toMatchObject({
        kind: "hold",
        seconds: runTimed(sessions.slice(0, 1)).seconds,
      });
    });
  });
});

describe("the pain hold helpers", () => {
  it("recognises only the pain hold's own wording", () => {
    expect(isPainHold({ why: [PAIN_HOLD_WHY] })).toBe(true);
    expect(isPainHold({ why: ["Your own target"] })).toBe(false);
    expect(isPainHold({})).toBe(false);
  });

  it("lets a lower chosen weight win, and a higher or equal one give way", () => {
    expect(chosenWeightBeatsPainHold(62.5, 52.5)).toBe(true);
    expect(chosenWeightBeatsPainHold(62.5, 62.5)).toBe(false);
    expect(chosenWeightBeatsPainHold(62.5, 70)).toBe(false);
    expect(chosenWeightBeatsPainHold(undefined, 52.5)).toBe(true);
  });
});
