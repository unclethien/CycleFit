import { describe, expect, it } from "vitest";

import type { PlanDraftExercise } from "@/domain/planning/contract";
import {
  DEFAULT_REST_SECONDS,
  SECONDS_PER_REP,
  SETUP_SECONDS,
  WARM_UP_MINUTES,
  estimateDayMinutes,
  estimateDayMinutesV1,
  estimateExerciseMinutes,
  type TimedExercise,
} from "@/domain/planning/estimate-duration";
import type { TemplateBucket } from "@/domain/planning/pattern-slugs";

/**
 * The estimate is a gate, not a nicety: a day that overruns the user's stated
 * budget is rejected by `validateFirstCycle`, and the template trims slots
 * against this same number. So the arithmetic is asserted against hand-computed
 * values rather than against itself.
 */

function exercise(
  overrides: Partial<PlanDraftExercise> & {
    patternBucket?: TemplateBucket | null;
  } = {},
): PlanDraftExercise & { patternBucket: TemplateBucket | null } {
  return {
    exerciseId: "exercise-1",
    allowedActionId: null,
    sets: 3,
    repMin: 8,
    repMax: 12,
    targetDurationSeconds: null,
    targetRir: 2,
    targetRpe: null,
    restSeconds: 120,
    progressionStrategy: "double_progression",
    sourceType: "established",
    explanation: "Opening compound.",
    patternBucket: null,
    ...overrides,
  };
}

/** Three sets of ten at the default three seconds a rep, ninety seconds of rest. */
function lift(
  patternBucket: TemplateBucket | null,
  overrides: Partial<TimedExercise> = {},
): TimedExercise {
  return {
    sets: 3,
    repMin: 10,
    repMax: 10,
    targetDurationSeconds: null,
    restSeconds: 90,
    patternBucket,
    ...overrides,
  };
}

describe("estimateExerciseMinutes", () => {
  it("prices a rep-based set at the top of its range, plus the time to set up", () => {
    // 3 sets × (12 reps × 3 s + 120 s rest) + 90 s setup = 558 s = 9.3 min.
    expect(estimateExerciseMinutes(exercise())).toBeCloseTo(9.3, 5);
  });

  it("prices an isometric set by its hold", () => {
    // 3 sets × (45 s hold + 60 s rest) + 90 s setup = 405 s = 6.75 min.
    const hold = exercise({
      repMin: null,
      repMax: null,
      targetDurationSeconds: 45,
      restSeconds: 60,
      progressionStrategy: "time_progression",
    });

    expect(estimateExerciseMinutes(hold)).toBeCloseTo(6.75, 5);
  });

  it("falls back to a fixed rep count when there is no range", () => {
    const fixed = exercise({ repMin: 5, repMax: null, sets: 1, restSeconds: 0 });

    expect(estimateExerciseMinutes(fixed)).toBeCloseTo(
      (5 * SECONDS_PER_REP + SETUP_SECONDS) / 60,
      5,
    );
  });

  it("counts the default rest when rest is null", () => {
    const blank = lift(null, { restSeconds: null });
    const stated = lift(null, { restSeconds: DEFAULT_REST_SECONDS });
    const none = lift(null, { restSeconds: 0 });

    expect(estimateExerciseMinutes(blank)).toBeCloseTo(
      estimateExerciseMinutes(stated),
      5,
    );
    expect(estimateExerciseMinutes(blank)).toBeGreaterThan(
      estimateExerciseMinutes(none),
    );
    // 3 sets × (30 s + 90 s) + 90 s setup = 450 s.
    expect(estimateExerciseMinutes(blank)).toBeCloseTo(7.5, 5);
  });

  it("charges a row with no sets nothing, so a blank row invents no time", () => {
    expect(estimateExerciseMinutes(lift(null, { sets: null }))).toBe(0);
    expect(estimateExerciseMinutes(lift(null, { sets: 0 }))).toBe(0);
  });

  it("sets up once for a unilateral exercise but works and rests twice", () => {
    // 2 sides × 3 sets × (30 s + 90 s) + 90 s setup = 810 s.
    expect(
      estimateExerciseMinutes(lift(null, { laterality: "unilateral" })),
    ).toBeCloseTo(13.5, 5);
  });
});

describe("estimateDayMinutes", () => {
  it("adds one warm-up to a rep-based day", () => {
    const day = { exercises: [exercise(), exercise()] };

    // 3 + 9.3 + 9.3 = 21.6 → 22.
    expect(estimateDayMinutes(day)).toBe(22);
  });

  it("adds one warm-up to an isometric day", () => {
    const hold = exercise({
      repMin: null,
      repMax: null,
      targetDurationSeconds: 60,
      restSeconds: 60,
      sets: 3,
    });

    // 3 sets × 120 s + 90 s setup = 7.5 min, twice, plus the warm-up.
    expect(estimateDayMinutes({ exercises: [hold, hold] })).toBe(WARM_UP_MINUTES + 15);
  });

  it("charges nothing for a rest day", () => {
    expect(estimateDayMinutes({ exercises: [] })).toBe(0);
  });

  it("grows with every slot, which is what lets the template trim", () => {
    const one = estimateDayMinutes({ exercises: [exercise()] });
    const two = estimateDayMinutes({ exercises: [exercise(), exercise()] });

    expect(two).toBeGreaterThan(one);
  });

  it("a seven-lift day with thirty minutes of cardio estimates over ninety minutes", () => {
    const cardio: TimedExercise = {
      sets: 1,
      repMin: null,
      repMax: null,
      targetDurationSeconds: 30 * 60,
      restSeconds: 0,
      patternBucket: "carry",
    };
    const day = {
      exercises: [
        lift("knee"),
        lift("push"),
        lift("hinge"),
        lift("pull"),
        lift("push"),
        lift("pull"),
        lift("arms"),
        cardio,
      ],
    };

    // Counting only work and rest, the same day looks like it fits.
    expect(estimateDayMinutesV1(day)).toBeLessThan(90);
    // 3 warm-up + 7 × 7.5 setup-inclusive + 4 protected patterns × 3 warm-up
    // + (1800 s + 90 s setup) cardio = 3 + 52.5 + 12 + 31.5 = 99.
    expect(estimateDayMinutes(day)).toBe(99);
    expect(estimateDayMinutes(day)).toBeGreaterThan(90);
  });

  describe("warm-up sets", () => {
    it("go only on the first compound of a pattern", () => {
      const noWarmUps = estimateDayMinutes({
        exercises: [lift(null), lift(null)],
      });
      const oneFirst = estimateDayMinutes({ exercises: [lift("push"), lift(null)] });
      const twoPush = estimateDayMinutes({ exercises: [lift("push"), lift("push")] });

      // Two warm-up sets of (30 s work + 60 s rest) = 3 min, charged once.
      expect(oneFirst - noWarmUps).toBe(3);
      expect(twoPush).toBe(oneFirst);
    });

    it("go once per protected pattern, each on its own first row", () => {
      const day = estimateDayMinutes({
        exercises: [lift("push"), lift("pull"), lift("push"), lift("pull")],
      });
      const bare = estimateDayMinutes({
        exercises: [lift(null), lift(null), lift(null), lift(null)],
      });

      expect(day - bare).toBe(6);
    });

    it("are not charged for an unclassified or unprotected pattern", () => {
      const bare = estimateDayMinutes({ exercises: [lift(null)] });

      for (const bucket of ["other", "core", "carry", "arms"] as const) {
        expect(estimateDayMinutes({ exercises: [lift(bucket)] }), bucket).toBe(bare);
      }
    });

    it("are skipped when the row already prescribes a warm-up set", () => {
      const prescribed = lift("push", {
        plannedSets: {
          version: 1,
          items: [
            {
              setNumber: 1,
              role: "warmup",
              reps: 8,
              durationSeconds: null,
              tempo: null,
            },
            {
              setNumber: 2,
              role: "working",
              reps: 10,
              durationSeconds: null,
              tempo: null,
            },
            {
              setNumber: 3,
              role: "working",
              reps: 10,
              durationSeconds: null,
              tempo: null,
            },
            {
              setNumber: 4,
              role: "working",
              reps: 10,
              durationSeconds: null,
              tempo: null,
            },
          ],
        },
      });
      const same = { ...prescribed, patternBucket: null };

      expect(estimateDayMinutes({ exercises: [prescribed] })).toBe(
        estimateDayMinutes({ exercises: [same] }),
      );
    });

    it("are paced at three seconds a rep, whatever tempo the working sets use", () => {
      const slow = (patternBucket: TemplateBucket | null) =>
        lift(patternBucket, {
          sets: 2,
          plannedSets: {
            version: 1,
            items: [1, 2].map((setNumber) => ({
              setNumber,
              role: "working" as const,
              reps: 10,
              durationSeconds: null,
              tempo: "5050",
            })),
          },
        });

      // Two warm-up sets of 10 reps × 3 s + 60 s of rest = 3 min, not 10 s a rep.
      expect(
        estimateDayMinutes({ exercises: [slow("push")] }) -
          estimateDayMinutes({ exercises: [slow(null)] }),
      ).toBe(3);
    });

    it("are skipped on a timed row", () => {
      const hold = lift("push", {
        repMin: null,
        repMax: null,
        targetDurationSeconds: 45,
      });

      expect(estimateDayMinutes({ exercises: [hold] })).toBe(
        estimateDayMinutes({ exercises: [{ ...hold, patternBucket: null }] }),
      );
    });
  });
});

describe("estimateDayMinutesV1", () => {
  it("stays the arithmetic a queued workout was proved with", () => {
    const day = { exercises: [exercise(), exercise()] };

    // 3 + 7.8 + 7.8 = 18.6 → 19: no setup, no warm-up sets, a blank rest is zero.
    expect(estimateDayMinutesV1(day)).toBe(19);
    expect(
      estimateDayMinutesV1({
        exercises: [{ ...lift("push"), restSeconds: null }],
      }),
    ).toBe(Math.round(WARM_UP_MINUTES + (3 * 30) / 60));
    expect(estimateDayMinutesV1({ exercises: [] })).toBe(0);
  });
});
