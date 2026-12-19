import { describe, expect, it } from "vitest";

import {
  checkAddedExercise,
  checkLoad,
  checkNewRow,
  checkRemoval,
  checkTargets,
  checkVolume,
  COACH_EDIT_LIMITS,
  COACH_EDIT_MESSAGES,
  coachLoadAnchor,
  loadRange,
  numbersWithinLimits,
  painFlaggedExerciseIds,
  painFlaggedLast,
  workingSetsOf,
  type EditableRow,
  type PainFlagLog,
  type VolumeRow,
} from "@/domain/planning/coach-edit-bounds";
import type {
  ExerciseFacts,
  HistorySession,
  HistorySetRow,
} from "@/domain/progression/from-cyclefit";
import type { PlannerProfile } from "@/domain/planning/contract";
import { planExercise } from "@/domain/planning/prescribe-exercise";
import { plannedTargetProblem } from "@/domain/workouts/planned-targets";
import { setVariantFor, variantHasField } from "@/lib/workouts/modality";

import { catalogModality } from "../fixtures/catalog-hold";

/**
 * What Kai may set, decided without the model: each limit at its edge, the
 * weight band around the engine's own number, and the cases where there is no
 * number to anchor to.
 */

const EXERCISE = "0192f2c2-9f3a-7000-8000-000000000a01";

const row = (overrides: Partial<EditableRow> = {}): EditableRow => ({
  sets: 3,
  repMin: 5,
  repMax: 8,
  hasSetSequence: false,
  grouped: false,
  repBased: true,
  painHold: false,
  ...overrides,
});

describe("sets and reps", () => {
  it("accepts the edges and refuses one past them", () => {
    for (const sets of [1, 6]) expect(checkTargets(row(), { sets })).toBeNull();
    for (const sets of [0, 7, 2.5])
      expect(checkTargets(row(), { sets })?.reason).toBe("sets_range");

    for (const [repMin, repMax] of [
      [1, 30],
      [30, 30],
    ] as const)
      expect(checkTargets(row(), { repMin, repMax })).toBeNull();
    for (const [repMin, repMax] of [
      [0, 8],
      [5, 31],
      [9, 8],
    ] as const)
      expect(checkTargets(row(), { repMin, repMax })?.reason).toBe("reps_range");
  });

  it("judges a one-sided rep edit against the other bound the row already has", () => {
    expect(checkTargets(row({ repMax: 8 }), { repMin: 9 })?.reason).toBe("reps_range");
    expect(checkTargets(row({ repMin: 5 }), { repMax: 4 })?.reason).toBe("reps_range");
    expect(checkTargets(row({ repMax: 8 }), { repMin: 8 })).toBeNull();
  });

  it("checks the numbers a proposal names before any plan is read", () => {
    expect(numbersWithinLimits({ sets: 6, repMin: 1, repMax: 30 })).toBeNull();
    expect(numbersWithinLimits({})).toBeNull();
    expect(numbersWithinLimits({ sets: 7 })?.reason).toBe("sets_range");
    expect(numbersWithinLimits({ repMax: 31 })?.reason).toBe("reps_range");
  });

  it("judges the sets of a row only when the edit names them", () => {
    const heavy = row({ sets: 8 });
    expect(checkTargets(heavy, { repMax: 10 })).toBeNull();
    expect(checkTargets(heavy, { sets: 6 })).toBeNull();
    expect(checkTargets(heavy, { sets: 7 })?.reason).toBe("sets_range");
  });

  it("refuses sets on a grouped row, and sets or reps on one with written sets", () => {
    expect(checkTargets(row({ grouped: true }), { sets: 4 })?.reason).toBe(
      "grouped_row",
    );
    // Reps and weight on a grouped row are allowed.
    expect(checkTargets(row({ grouped: true }), { repMin: 6 })).toBeNull();

    const written = row({ hasSetSequence: true });
    expect(checkTargets(written, { sets: 4 })?.reason).toBe("set_sequence");
    expect(checkTargets(written, { repMin: 6 })?.reason).toBe("set_sequence");
  });

  it("gives a timed exercise no reps", () => {
    expect(checkTargets(row({ repBased: false }), { repMin: 6 })?.reason).toBe(
      "reps_not_applicable",
    );
    expect(checkTargets(row({ repBased: false }), { sets: 4 })).toBeNull();
  });

  it("holds sets and reps of a row pain was flagged on: they may stay or go down, never up", () => {
    const sore = row({ painHold: true });
    expect(checkTargets(sore, { sets: 4 })?.reason).toBe("pain_volume");
    expect(checkTargets(sore, { repMax: 9 })?.reason).toBe("pain_volume");
    expect(checkTargets(sore, { repMin: 6 })?.reason).toBe("pain_volume");
    expect(checkTargets(sore, { sets: 4, repMax: 6 })?.reason).toBe("pain_volume");
    expect(checkTargets(sore, { sets: 3, repMin: 5, repMax: 8 })).toBeNull();
    expect(checkTargets(sore, { sets: 2 })).toBeNull();
    expect(checkTargets(sore, { repMin: 4, repMax: 6 })).toBeNull();
    // A weight-only edit names neither, and the weight has its own hold.
    expect(checkTargets(sore, {})).toBeNull();
    expect(checkTargets(sore, { targetLoad: 50 })).toBeNull();
    // The same raise on a row nothing was flagged on is fine.
    expect(checkTargets(row(), { sets: 4, repMax: 9 })).toBeNull();
  });

  it("counts any number as a raise for a row that held none", () => {
    expect(checkTargets(row({ painHold: true, sets: null }), { sets: 1 })?.reason).toBe(
      "pain_volume",
    );
  });

  it("refuses an exercise that pain was flagged on as an addition", () => {
    expect(checkAddedExercise({ name: "Bench Press", painFlagged: false })).toBeNull();
    const refused = checkAddedExercise({ name: "Bench Press", painFlagged: true });
    expect(refused?.reason).toBe("pain_exercise");
    expect(refused?.message).toContain("Bench Press");
  });

  it("counts the working sets of a written sequence, not its warm-ups", () => {
    const plannedSets = {
      version: 1,
      items: [
        { setNumber: 1, role: "warmup", reps: 10, durationSeconds: null, tempo: null },
        { setNumber: 2, role: "working", reps: 5, durationSeconds: null, tempo: null },
        { setNumber: 3, role: "working", reps: 5, durationSeconds: null, tempo: null },
      ],
    };
    expect(workingSetsOf({ sets: 3, plannedSets })).toBe(2);
    expect(workingSetsOf({ sets: 4, plannedSets: null })).toBe(4);
    expect(workingSetsOf({ sets: null })).toBe(0);
  });
});

describe("a new row", () => {
  it("needs sets in range, and reps for a rep-based exercise only", () => {
    const base = { sets: 3, repMin: 8, repMax: 12, repBased: true };
    expect(checkNewRow(base)).toBeNull();
    expect(checkNewRow({ ...base, sets: 7 })?.reason).toBe("sets_range");
    expect(checkNewRow({ ...base, repMin: null })?.reason).toBe("reps_range");
    expect(checkNewRow({ ...base, repMax: 31 })?.reason).toBe("reps_range");

    const timed = { sets: 3, repMin: null, repMax: null, repBased: false };
    expect(checkNewRow(timed)).toBeNull();
    expect(checkNewRow({ ...timed, repMin: 8 })?.reason).toBe("reps_not_applicable");
  });
});

describe("removing a row", () => {
  it("keeps at least one exercise on the day and leaves a grouped row alone", () => {
    expect(checkRemoval({ grouped: false, dayExerciseCount: 2 })).toBeNull();
    expect(checkRemoval({ grouped: false, dayExerciseCount: 1 })?.reason).toBe(
      "empty_day",
    );
    expect(checkRemoval({ grouped: true, dayExerciseCount: 4 })?.reason).toBe(
      "grouped_row",
    );
  });
});

describe("volume", () => {
  const rows = (
    dayOffset: number,
    count: number,
    workingSets: number,
    muscles = ["chest"],
  ): VolumeRow[] =>
    Array.from({ length: count }, () => ({ dayOffset, workingSets, muscles }));

  it("refuses a day pushed past its working sets", () => {
    // No muscle is named, so only the day's own limit is in play.
    const before = rows(1, 5, 6, []);
    expect(COACH_EDIT_LIMITS.setsPerDay).toBe(30);
    expect(
      checkVolume({
        before,
        after: [...before, ...rows(1, 1, 1, [])],
        touchedDays: [1],
        dayCount: 14,
      })?.reason,
    ).toBe("day_sets");
    expect(
      checkVolume({
        before: rows(1, 5, 5, []),
        after: [...rows(1, 5, 5, []), ...rows(1, 1, 5, [])],
        touchedDays: [1],
        dayCount: 14,
      }),
    ).toBeNull();
  });

  it("refuses a muscle pushed past its sets in one plan week, and counts the weeks apart", () => {
    const before = [...rows(0, 4, 6), ...rows(2, 0, 0)];
    const after = [...before, ...rows(2, 1, 2)];
    // 24 sets, then 26 in the same week.
    const refused = checkVolume({ before, after, touchedDays: [2], dayCount: 14 });
    expect(refused?.reason).toBe("weekly_muscle_sets");
    expect(refused?.message).toMatch(/would go from 24 to 26 working sets this week/);
    // The same two sets a week later start a fresh count.
    expect(
      checkVolume({
        before,
        after: [...before, ...rows(8, 1, 2)],
        touchedDays: [8],
        dayCount: 14,
      }),
    ).toBeNull();
    // Exactly the limit is allowed.
    expect(
      checkVolume({
        before,
        after: [...before, ...rows(2, 1, 1)],
        touchedDays: [2],
        dayCount: 14,
      }),
    ).toBeNull();
  });

  it("never blames an edit for a limit the plan already broke", () => {
    const over = rows(1, 6, 6);
    // 36 sets before: trimming, or leaving the day alone, is fine.
    expect(
      checkVolume({
        before: over,
        after: over.slice(1),
        touchedDays: [1],
        dayCount: 14,
      }),
    ).toBeNull();
    expect(
      checkVolume({ before: over, after: over, touchedDays: [1], dayCount: 14 }),
    ).toBeNull();
    // Adding to it is not.
    expect(
      checkVolume({
        before: over,
        after: [...over, ...rows(1, 1, 1)],
        touchedDays: [1],
        dayCount: 14,
      })?.reason,
    ).toBe("day_sets");
  });
});

describe("the weight band", () => {
  const facts: ExerciseFacts = { modality: "strength", targetMuscleSlugs: ["legs"] };
  const planned = {
    sets: 3,
    repMin: 5,
    repMax: 8,
    targetDurationSeconds: null,
    progressionStrategy: "double_progression",
    plannedSets: null,
  };

  const session = (
    index: number,
    loadKg: number,
    options: { pain?: boolean; reps?: number } = {},
  ): HistorySession => {
    const sessionId = `${EXERCISE}-s${String(index)}`;
    const startedAt = `2026-09-0${String(index + 1)}T10:00:00.000Z`;
    return {
      sessionId,
      performedAt: startedAt,
      painFlag: options.pain === true,
      sets: Array.from({ length: 4 }, (_unused, setIndex): HistorySetRow => ({
        exerciseId: EXERCISE,
        sessionId,
        startedAt,
        setNumber: setIndex + 1,
        isWarmup: false,
        completed: true,
        loadKg: loadKg.toFixed(2),
        addedLoadKg: null,
        assistedLoadKg: null,
        reps: options.reps ?? 8,
        durationSeconds: null,
        painFlag: options.pain === true,
      })),
    };
  };
  const trained = (loadKg: number) => [0, 1, 2].map((i) => session(i, loadKg));

  const anchorFor = (
    sessions: HistorySession[],
    overrides = {},
    chosenLoad: number | null = null,
  ) =>
    coachLoadAnchor({
      row: { ...planned, ...overrides },
      facts,
      sessions,
      unit: "kg",
      chosenLoad,
    });

  it("anchors to the engine's own next weight, not the row's", () => {
    const result = anchorFor(trained(60));
    expect(result).toEqual({ ok: true, anchor: { weight: 62.5, painHold: false } });
    expect(loadRange({ weight: 62.5, painHold: false })).toEqual({ min: 50, max: 75 });
  });

  it("moves with what the lifter has actually trained", () => {
    const heavier = anchorFor(trained(70));
    expect(heavier.ok && heavier.anchor.weight).toBeGreaterThan(62.5);
  });

  it("states no weight when nothing was logged", () => {
    expect(anchorFor([])).toEqual({ ok: false, reason: "load_without_history" });
  });

  it("states no weight for an exercise that carries none, or one read from a max", () => {
    expect(
      coachLoadAnchor({
        row: planned,
        facts: { modality: "cardio", targetMuscleSlugs: [] },
        sessions: trained(60),
        unit: "kg",
      }),
    ).toEqual({ ok: false, reason: "load_not_applicable" });
    for (const progressionStrategy of ["percentage_based", "training_max", "wave_531"])
      expect(anchorFor(trained(60), { progressionStrategy })).toEqual({
        ok: false,
        reason: "load_not_applicable",
      });
  });

  it("holds the row for pain: the band ends at the anchor", () => {
    const sessions = [session(0, 60), session(1, 60), session(2, 60, { pain: true })];
    const result = anchorFor(sessions);
    expect(result.ok && result.anchor.painHold).toBe(true);
    if (!result.ok) throw new Error("expected an anchor");
    const range = loadRange(result.anchor);
    expect(range.max).toBe(result.anchor.weight);
    expect(range.min).toBeLessThan(range.max);

    expect(checkLoad(result.anchor.weight, result, "kg")).toBeNull();
    expect(checkLoad(range.min, result, "kg")).toBeNull();
    expect(checkLoad(result.anchor.weight + 2.5, result, "kg")?.reason).toBe(
      "pain_hold",
    );
  });

  describe("a weight the lifter or Kai chose, under a pain hold", () => {
    const hurt = [session(0, 60), session(1, 60), session(2, 60, { pain: true })];

    it("caps Kai at the chosen weight when it is below the engine's hold", () => {
      const result = anchorFor(hurt, {}, 52.5);
      if (!result.ok) throw new Error("expected an anchor");
      expect(result.anchor).toEqual({ weight: 62.5, painHold: true, chosenLoad: 52.5 });
      expect(loadRange(result.anchor)).toEqual({ min: 50, max: 52.5 });
      expect(checkLoad(52.5, result, "kg")).toBeNull();
      expect(checkLoad(55, result, "kg")?.reason).toBe("pain_hold");
      expect(checkLoad(62.5, result, "kg")?.reason).toBe("pain_hold");
    });

    it("pulls the floor down to a chosen weight that sits below the band", () => {
      const result = anchorFor(hurt, {}, 40);
      if (!result.ok) throw new Error("expected an anchor");
      expect(loadRange(result.anchor)).toEqual({ min: 40, max: 40 });
      expect(checkLoad(40, result, "kg")).toBeNull();
      expect(checkLoad(42.5, result, "kg")?.reason).toBe("pain_hold");
    });

    it("ignores a chosen weight at or above the hold, and one without pain", () => {
      for (const chosenLoad of [62.5, 70]) {
        const result = anchorFor(hurt, {}, chosenLoad);
        expect(result).toEqual({ ok: true, anchor: { weight: 62.5, painHold: true } });
      }
      expect(anchorFor(trained(60), {}, 52.5)).toEqual({
        ok: true,
        anchor: { weight: 62.5, painHold: false },
      });
    });
  });

  it("reads pain from the newest session alone, so an older flag holds nothing", () => {
    expect(painFlaggedLast([])).toBe(false);
    expect(painFlaggedLast([session(0, 60), session(1, 60, { pain: true })])).toBe(
      true,
    );
    expect(painFlaggedLast([session(0, 60, { pain: true }), session(1, 60)])).toBe(
      false,
    );
  });

  describe("exercises held for pain", () => {
    const OTHER = "0192f2c2-9f3a-7000-8000-000000000a02";
    const log = (
      day: number,
      painFlag: boolean,
      overrides: Partial<PainFlagLog> = {},
    ): PainFlagLog => ({
      exerciseId: EXERCISE,
      sessionId: `0192f2c2-9f3a-7000-8000-0000000b00${String(day).padStart(2, "0")}`,
      startedAt: new Date(Date.UTC(2026, 8, day, 17)),
      painFlag,
      ...overrides,
    });

    it("holds an exercise whose newest session flagged pain, with no set performed", () => {
      // The log carries no sets at all: a flagged session the user stopped is
      // still the newest word on that exercise.
      expect(painFlaggedExerciseIds([log(1, false), log(5, true)])).toEqual(
        new Set([EXERCISE]),
      );
      expect(painFlaggedExerciseIds([log(5, true)])).toEqual(new Set([EXERCISE]));
    });

    it("reads the newest session alone, whatever order the logs arrive in", () => {
      expect(painFlaggedExerciseIds([log(5, false), log(1, true)])).toEqual(new Set());
      expect(painFlaggedExerciseIds([log(1, true), log(5, false)])).toEqual(new Set());
    });

    it("breaks a start-time tie by session id, and keeps each exercise apart", () => {
      const tied = { startedAt: new Date(Date.UTC(2026, 8, 5, 17)) };
      expect(
        painFlaggedExerciseIds([
          log(5, true, tied),
          log(6, false, { ...tied, sessionId: "0192f2c2-9f3a-7000-8000-0000000b0099" }),
        ]),
      ).toEqual(new Set());
      expect(
        painFlaggedExerciseIds([log(5, true), log(2, true, { exerciseId: OTHER })]),
      ).toEqual(new Set([EXERCISE, OTHER]));
    });

    it("holds an exercise logged twice in the newest session when either log flagged pain", () => {
      expect(painFlaggedExerciseIds([log(5, false), log(5, true)])).toEqual(
        new Set([EXERCISE]),
      );
    });

    it("holds nothing for no logs", () => {
      expect(painFlaggedExerciseIds([])).toEqual(new Set());
    });
  });

  it("holds the weight to twenty percent either side, edges included", () => {
    const anchor = { ok: true as const, anchor: { weight: 62.5, painHold: false } };
    expect(checkLoad(50, anchor, "kg")).toBeNull();
    expect(checkLoad(75, anchor, "kg")).toBeNull();
    expect(checkLoad(49.99, anchor, "kg")?.reason).toBe("load_range");
    expect(checkLoad(75.01, anchor, "kg")?.reason).toBe("load_range");
    expect(checkLoad(62.5, anchor, "kg")).toBeNull();
  });

  it("rounds the band inward so what is printed is what is allowed", () => {
    // 0.8 × 185 is 148.00000000000003 in floating point.
    expect(loadRange({ weight: 185, painHold: false })).toEqual({ min: 148, max: 222 });
    expect(loadRange({ weight: 61.1, painHold: false })).toEqual({
      min: 48.88,
      max: 73.32,
    });
  });

  it("refuses a weight where there is no anchor, with the reason", () => {
    expect(
      checkLoad(60, { ok: false, reason: "load_without_history" }, "kg")?.reason,
    ).toBe("load_without_history");
    expect(
      checkLoad(60, { ok: false, reason: "load_not_applicable" }, "kg")?.reason,
    ).toBe("load_not_applicable");
  });

  it("reads the anchor in the user's unit", () => {
    const result = coachLoadAnchor({
      row: planned,
      facts,
      sessions: trained(60),
      unit: "lb",
    });
    expect(result.ok && result.anchor.weight).toBeGreaterThan(130);
  });
});

describe("Kai and a listed hold", () => {
  /**
   * The steps the coach proposal takes for a hold, without the database: an
   * addition is prescribed as the planner's accessory and judged by
   * `checkNewRow`, and a target edit on a row by `checkTargets`. Both learn
   * whether the row takes reps from the exercise's stored modality, which the
   * hold list sets for Side Plank.
   */
  const SIDE_PLANK = "Bodyweight Side Plank";
  const candidate = {
    exerciseId: EXERCISE,
    name: SIDE_PLANK,
    modality: catalogModality(SIDE_PLANK),
    laterality: "unilateral",
    difficulty: "beginner",
    patternSlug: "anti-lateral-flexion",
    equipmentSlug: "bodyweight",
  };
  const profile = (experience: PlannerProfile["experience"]): PlannerProfile => ({
    goal: "Build strength",
    experience,
    availableDays: [1, 3, 5],
    maxWorkoutMinutes: 60,
    effortScale: "rir",
    noveltyPreference: "balanced",
    unitSystem: "metric",
    restrictions: [],
  });
  const repBased = variantHasField(
    setVariantFor({ modality: candidate.modality }),
    "reps",
  );

  it("adds Side Plank at the default hold time, with no reps, effort or weight", () => {
    expect(candidate.modality).toBe("isometric");
    for (const [experience, seconds] of [
      ["beginner", 30],
      ["intermediate", 45],
      ["advanced", 45],
    ] as const) {
      const added = planExercise(candidate, profile(experience), "accessory");
      expect(added).toMatchObject({
        repMin: null,
        repMax: null,
        targetDurationSeconds: seconds,
        targetRir: null,
        progressionStrategy: "time_progression",
      });
      expect(
        checkNewRow({
          sets: 3,
          repMin: null,
          repMax: null,
          repBased: added!.repMin !== null,
        }),
      ).toBeNull();
      expect(
        plannedTargetProblem(
          { modality: candidate.modality, laterality: candidate.laterality },
          { ...added!, targetAssistedLoadKg: null, targetDistanceM: null },
        ),
      ).toBeNull();
    }
  });

  it("refuses reps on an added Side Plank with the existing reason", () => {
    const refused = checkNewRow({ sets: 3, repMin: 8, repMax: 10, repBased });
    expect(refused).toEqual({
      reason: "reps_not_applicable",
      message: COACH_EDIT_MESSAGES.reps_not_applicable,
    });
  });

  it("refuses a reps edit on a Side Plank row, and still lets its sets change", () => {
    const hold = row({ repMin: null, repMax: null, repBased });
    expect(checkTargets(hold, { repMin: 8, repMax: 10 })).toEqual({
      reason: "reps_not_applicable",
      message: COACH_EDIT_MESSAGES.reps_not_applicable,
    });
    expect(checkTargets(hold, { sets: 4 })).toBeNull();
  });

  it("gives Kai no weight to set on a hold, even one logged with added weight", () => {
    const sessionId = `${EXERCISE}-hold`;
    const performedAt = "2026-09-01T10:00:00.000Z";
    const sessions: HistorySession[] = [
      {
        sessionId,
        performedAt,
        painFlag: false,
        sets: [1, 2, 3].map((setNumber): HistorySetRow => ({
          exerciseId: EXERCISE,
          sessionId,
          startedAt: performedAt,
          setNumber,
          isWarmup: false,
          completed: true,
          loadKg: null,
          addedLoadKg: "10.00",
          assistedLoadKg: null,
          reps: null,
          durationSeconds: 45,
          painFlag: false,
        })),
      },
    ];
    expect(
      coachLoadAnchor({
        row: {
          sets: 3,
          repMin: null,
          repMax: null,
          targetDurationSeconds: 45,
          progressionStrategy: "time_progression",
          plannedSets: null,
        },
        facts: { modality: "isometric", targetMuscleSlugs: ["core"] },
        sessions,
        unit: "kg",
      }),
    ).toEqual({ ok: false, reason: "load_not_applicable" });
  });
});
