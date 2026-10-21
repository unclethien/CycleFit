import { describe, expect, it } from "vitest";

import { missesIfFinished, type FinishLog } from "@/domain/progression/finish-misses";
import {
  COACH_TARGET_WHY,
  OWN_TARGET_WHY,
  groupHistory,
  prescribe,
  toGradingEntry,
  type ExerciseFacts,
  type HistorySetRow,
  type PlannedTargets,
} from "@/domain/progression/from-cyclefit";
import { WAVE_REPEAT_WHY, sessionsFor } from "@/domain/progression/next-prescription";
import type { ExerciseTargetSnapshot } from "@/domain/workouts/exercise-target-snapshot";

const SQUAT = "11111111-1111-4111-8111-111111111111";
const PLANK = "22222222-2222-4222-8222-222222222222";
const PUSHUP = "33333333-3333-4333-8333-333333333333";

type Fixture = {
  exerciseId?: string;
  modality?: string;
  targetSets?: number;
  reps?: number | null;
  seconds?: number | null;
  /** One flag per working set: true is ticked. */
  ticked: boolean[];
  loadKg?: string | null;
  loggedReps?: number | null;
  loggedSeconds?: number | null;
  manual?: boolean;
  captured?: boolean;
  painFlag?: boolean;
  position?: number;
  id?: string;
  /** The first line of the reason frozen into the log's displayed prescription. */
  shownWhy?: string;
};

function snapshotFor(options: Fixture): ExerciseTargetSnapshot {
  const exerciseId = options.exerciseId ?? SQUAT;
  const sets = options.targetSets ?? options.ticked.length;
  return {
    version: 1,
    exerciseId,
    plannedExerciseId: null,
    modality: options.modality ?? "strength",
    manual: options.manual ?? false,
    reason: null,
    previousSessionId: null,
    ...(options.shownWhy === undefined
      ? {}
      : {
          displayPrescription: {
            policy: "linear" as const,
            kind: "hold" as const,
            unit: "kg" as const,
            weight: 60,
            reps: null,
            sets: null,
            seconds: null,
            why: [options.shownWhy],
          },
        }),
    sets: Array.from({ length: sets }, (_, index) => ({
      setNumber: index + 1,
      side: "both" as const,
      isWarmup: false,
      values: {
        loadKg: null,
        addedLoadKg: null,
        assistedLoadKg: null,
        reps: options.reps === undefined ? 8 : options.reps,
        durationSeconds: options.seconds ?? null,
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
        reps: options.reps === null ? ("unknown" as const) : ("plan" as const),
        durationSeconds:
          options.seconds == null ? ("unknown" as const) : ("plan" as const),
        distanceM: "unknown" as const,
        speedKmh: "unknown" as const,
        inclinePct: "unknown" as const,
        rir: "unknown" as const,
        rpe: "unknown" as const,
      },
    })),
  };
}

function log(options: Fixture): FinishLog {
  const exerciseId = options.exerciseId ?? SQUAT;
  const timed = options.seconds != null;
  return {
    id: options.id ?? `log-${exerciseId}`,
    plannedExerciseId: null,
    exerciseId,
    position: options.position ?? 0,
    painFlag: options.painFlag ?? false,
    targetSnapshot: options.captured === false ? null : snapshotFor(options),
    setLogs: options.ticked.map((completed, index) => ({
      setNumber: index + 1,
      isWarmup: false,
      completed,
      side: "both" as const,
      loadKg: options.loadKg === undefined ? "60" : options.loadKg,
      addedLoadKg: null,
      assistedLoadKg: null,
      reps: timed
        ? null
        : (options.loggedReps ?? (options.reps === undefined ? 8 : options.reps)),
      durationSeconds: timed
        ? (options.loggedSeconds ?? options.seconds ?? null)
        : null,
    })),
  };
}

const strategies =
  (map: Record<string, string>) =>
  (value: FinishLog): string | null =>
    map[value.exerciseId] ?? null;

const linear = strategies({ [SQUAT]: "linear" });

/** The common case: the lifter has done the exercise before. */
const run = (
  input: Omit<Parameters<typeof missesIfFinished>[0], "performedBefore"> &
    Partial<Pick<Parameters<typeof missesIfFinished>[0], "performedBefore">>,
) => missesIfFinished({ performedBefore: () => true, ...input });

/** A log's sets as the flat history rows the server reads, in a session of its own. */
function rowsOf(
  logs: readonly FinishLog[],
  sessionId: string,
  startedAt: string,
): HistorySetRow[] {
  return logs.flatMap((entry) =>
    entry.setLogs.map((set) => ({
      exerciseId: entry.exerciseId,
      exerciseLogId: entry.id,
      targetSnapshot: entry.targetSnapshot,
      sessionId,
      startedAt,
      painFlag: false,
      ...set,
    })),
  );
}

describe("missesIfFinished", () => {
  it("names a graded exercise with every set left unticked", () => {
    const misses = run({
      logs: [log({ ticked: [false, false, false], loadKg: null })],
      strategyOf: linear,
    });

    expect(misses).toEqual([
      { exerciseId: SQUAT, policy: "linear", effect: "target-holds" },
    ]);
  });

  it("names a partly ticked loaded lift and says the weight does not go up", () => {
    const misses = run({
      logs: [log({ ticked: [true, true, false] })],
      strategyOf: linear,
    });

    expect(misses).toEqual([
      { exerciseId: SQUAT, policy: "linear", effect: "weight-holds" },
    ]);
  });

  it("uses the same verdict the engine gives the finished workout", () => {
    const logs = [log({ ticked: [true, false, false] })];
    const graded = sessionsFor([
      toGradingEntry(
        groupHistory(rowsOf(logs, "s", "2026-10-01T10:00:00Z")).get(SQUAT)![0]!,
        "kg",
      ),
    ]);

    expect(graded[0]?.ok).toBe(false);
    expect(run({ logs, strategyOf: linear })).toHaveLength(1);
  });

  it("does not list an exercise with every set ticked", () => {
    expect(
      run({
        logs: [log({ ticked: [true, true, true] })],
        strategyOf: linear,
      }),
    ).toEqual([]);
  });

  it("leaves out a fully ticked exercise even when its reps fell short", () => {
    // Short reps are a miss whenever the workout ends; finishing early adds nothing.
    expect(
      run({
        logs: [log({ ticked: [true, true, true], loggedReps: 5 })],
        strategyOf: linear,
      }),
    ).toEqual([]);
  });

  it("does not list an exercise whose target cannot be graded", () => {
    const strategyOf = strategies({ [SQUAT]: "linear" });

    // A set-by-set sequence written by hand: the captured target is not
    // evidence of an intention.
    expect(
      run({
        logs: [log({ ticked: [false, false], manual: true })],
        strategyOf,
      }),
    ).toEqual([]);
    // Nothing captured at all (a workout from before targets were captured).
    expect(
      run({
        logs: [log({ ticked: [false, false], captured: false })],
        strategyOf,
      }),
    ).toEqual([]);
    // No rep or time aim to grade against.
    expect(
      run({
        logs: [log({ ticked: [false, false], reps: null })],
        strategyOf,
      }),
    ).toEqual([]);
    // Cardio is never graded.
    expect(
      run({
        logs: [log({ ticked: [false], modality: "cardio", seconds: 600 })],
        strategyOf,
      }),
    ).toEqual([]);
  });

  it("does not list an exercise with no automatic progression", () => {
    expect(
      run({
        logs: [log({ ticked: [false, false] })],
        strategyOf: strategies({ [SQUAT]: "manual" }),
      }),
    ).toEqual([]);
  });

  it("does not list an exercise with pain flagged", () => {
    expect(
      run({
        logs: [log({ ticked: [true, false], painFlag: true })],
        strategyOf: linear,
      }),
    ).toEqual([]);
  });

  it("says a double progression lift's weight does not go up", () => {
    expect(
      run({
        logs: [log({ ticked: [true, false] })],
        strategyOf: strategies({ [SQUAT]: "double_progression" }),
      }),
    ).toEqual([{ exerciseId: SQUAT, policy: "double", effect: "weight-holds" }]);
  });

  it("says a greyskull lift's weight comes down, since its first miss resets it", () => {
    expect(
      run({
        logs: [log({ ticked: [true, true, false] })],
        strategyOf: strategies({ [SQUAT]: "amrap_based" }),
      }),
    ).toEqual([{ exerciseId: SQUAT, policy: "greyskull", effect: "weight-down" }]);
  });

  it("says a bodyweight exercise's target does not go up", () => {
    expect(
      run({
        logs: [
          log({
            exerciseId: PUSHUP,
            modality: "bodyweight",
            ticked: [true, false],
            loadKg: null,
          }),
        ],
        strategyOf: strategies({ [PUSHUP]: "bodyweight_progression" }),
      }),
    ).toEqual([{ exerciseId: PUSHUP, policy: "double", effect: "target-holds" }]);
  });

  it("treats a fixed-load repetition plan like bodyweight work", () => {
    expect(
      run({
        logs: [log({ ticked: [true, false] })],
        strategyOf: strategies({ [SQUAT]: "repetition_progression" }),
      }),
    ).toEqual([{ exerciseId: SQUAT, policy: "double", effect: "target-holds" }]);
  });

  it("says a timed hold's time does not go up", () => {
    expect(
      run({
        logs: [
          log({
            exerciseId: PLANK,
            modality: "timed",
            reps: null,
            seconds: 45,
            ticked: [true, false],
            loadKg: null,
          }),
        ],
        strategyOf: strategies({ [PLANK]: "time_progression" }),
      }),
    ).toEqual([{ exerciseId: PLANK, policy: "time", effect: "time-holds" }]);
  });

  it("says a wave week is repeated", () => {
    expect(
      run({
        logs: [log({ ticked: [true, false, false] })],
        strategyOf: strategies({ [SQUAT]: "wave_531" }),
      }),
    ).toEqual([{ exerciseId: SQUAT, policy: "wave", effect: "repeat-week" }]);
  });

  it("holds the weight for a share-of-a-maximum plan even with nothing ticked", () => {
    expect(
      run({
        logs: [log({ ticked: [false, false], loadKg: null })],
        strategyOf: strategies({ [SQUAT]: "training_max" }),
      }),
    ).toEqual([{ exerciseId: SQUAT, policy: "tm", effect: "weight-holds" }]);
  });

  it("falls back to the policy frozen into the log when the plan row is gone", () => {
    const withFrozen = log({ ticked: [true, false] });
    const target = withFrozen.targetSnapshot as ExerciseTargetSnapshot;
    const frozen: FinishLog = {
      ...withFrozen,
      targetSnapshot: {
        ...target,
        displayPrescription: {
          policy: "wave",
          kind: "hold",
          unit: "kg",
          weight: null,
          reps: null,
          sets: null,
          seconds: null,
          why: null,
        },
      },
    };

    expect(run({ logs: [frozen], strategyOf: () => null })).toEqual([
      { exerciseId: SQUAT, policy: "wave", effect: "repeat-week" },
    ]);
    expect(run({ logs: [withFrozen], strategyOf: () => null })).toEqual([]);
  });

  it("lists exercises in the order of the workout and once each", () => {
    const misses = run({
      logs: [
        log({
          exerciseId: PUSHUP,
          modality: "bodyweight",
          ticked: [false],
          loadKg: null,
          position: 2,
          id: "c",
        }),
        log({ ticked: [true, false], position: 0, id: "a" }),
        log({ ticked: [false], position: 1, id: "b" }),
      ],
      strategyOf: strategies({ [SQUAT]: "linear", [PUSHUP]: "bodyweight_progression" }),
    });

    expect(misses.map((miss) => miss.exerciseId)).toEqual([SQUAT, PUSHUP]);
  });

  it("says a chosen own weight holds, though the plan would lower or repeat it", () => {
    const own = log({ ticked: [true, true, false], shownWhy: OWN_TARGET_WHY });

    expect(
      run({ logs: [own], strategyOf: strategies({ [SQUAT]: "amrap_based" }) }),
    ).toEqual([{ exerciseId: SQUAT, policy: "greyskull", effect: "weight-holds" }]);
    expect(
      run({ logs: [own], strategyOf: strategies({ [SQUAT]: "wave_531" }) }),
    ).toEqual([{ exerciseId: SQUAT, policy: "wave", effect: "weight-holds" }]);
  });

  it("says a weight Kai set holds the same way", () => {
    const kai = log({ ticked: [true, false, false], shownWhy: COACH_TARGET_WHY });

    expect(
      run({ logs: [kai], strategyOf: strategies({ [SQUAT]: "wave_531" }) }),
    ).toEqual([{ exerciseId: SQUAT, policy: "wave", effect: "weight-holds" }]);
    expect(
      run({ logs: [kai], strategyOf: strategies({ [SQUAT]: "amrap_based" }) }),
    ).toEqual([{ exerciseId: SQUAT, policy: "greyskull", effect: "weight-holds" }]);
  });

  it("keeps the plan's own consequence when the frozen reason is the engine's", () => {
    const computed = log({
      ticked: [true, false, false],
      shownWhy: "Add 2.5 kg, last time was clean.",
    });

    expect(
      run({ logs: [computed], strategyOf: strategies({ [SQUAT]: "amrap_based" }) }),
    ).toEqual([{ exerciseId: SQUAT, policy: "greyskull", effect: "weight-down" }]);
  });

  describe("an exercise never performed before", () => {
    const never = { performedBefore: () => false };

    it("is not a miss when nothing at all was ticked", () => {
      expect(
        run({ logs: [log({ ticked: [false, false] })], strategyOf: linear, ...never }),
      ).toEqual([]);
    });

    it("is a miss once a set is ticked", () => {
      expect(
        run({ logs: [log({ ticked: [true, false] })], strategyOf: linear, ...never }),
      ).toEqual([{ exerciseId: SQUAT, policy: "linear", effect: "weight-holds" }]);
    });

    it("is a miss when it was performed before and nothing is ticked now", () => {
      expect(
        run({ logs: [log({ ticked: [false, false] })], strategyOf: linear }),
      ).toHaveLength(1);
    });

    it("asks about the log of the exercise being finished", () => {
      const asked: string[] = [];
      run({
        logs: [log({ ticked: [false], id: "the-log" })],
        strategyOf: linear,
        performedBefore: (entry) => {
          asked.push(entry.id);
          return false;
        },
      });

      expect(asked).toEqual(["the-log"]);
    });
  });

  it("grades a log with no set rows as every set unticked, like the server's left join", () => {
    const empty: FinishLog = { ...log({ ticked: [false, false, false] }), setLogs: [] };

    expect(run({ logs: [empty], strategyOf: linear })).toEqual([
      { exerciseId: SQUAT, policy: "linear", effect: "target-holds" },
    ]);
    expect(
      run({ logs: [empty], strategyOf: linear, performedBefore: () => false }),
    ).toEqual([]);
  });
});

/**
 * The engine's real answer for the workout as finished, asked the way the
 * server asks it: the exercise's earlier session that performed it, then this
 * one, through `prescribe`. The helper's sentence has to be true of that answer.
 */
describe("missesIfFinished against the engine's own next target", () => {
  const facts: ExerciseFacts = { modality: "strength", targetMuscleSlugs: ["back"] };

  function nextTarget(
    open: FinishLog,
    planned: Partial<PlannedTargets> & { progressionStrategy: string },
    earlier: Partial<Fixture> = {},
    exerciseFacts: ExerciseFacts = facts,
  ) {
    const lastTime = log({
      ...earlier,
      exerciseId: open.exerciseId,
      ticked: open.setLogs.map(() => true),
      id: "earlier-log",
      ...(open.setLogs[0]?.durationSeconds != null
        ? { seconds: open.setLogs[0].durationSeconds, reps: null }
        : {}),
    });
    const rows = [
      ...rowsOf([lastTime], "earlier", "2026-10-01T10:00:00.000Z"),
      ...rowsOf([open], "open", "2026-10-08T10:00:00.000Z"),
    ];
    const sessions = groupHistory(rows).get(open.exerciseId) ?? [];
    return prescribe({
      planned: {
        sets: open.setLogs.length,
        repMin: 8,
        repMax: 8,
        targetDurationSeconds: null,
        progressionConfig: null,
        trainingMaxKg: 100,
        ...planned,
      },
      facts: exerciseFacts,
      sessions,
      unit: "kg",
    });
  }

  it("greyskull: the next weight comes down", () => {
    const strategy = "amrap_based";
    const missed = log({ ticked: [true, true, false] });
    const answer = nextTarget(missed, { progressionStrategy: strategy });

    expect(answer.kind).toBe("deload");
    expect(answer.weight).toBeLessThan(60);
    expect(
      run({ logs: [missed], strategyOf: strategies({ [SQUAT]: strategy }) }),
    ).toEqual([{ exerciseId: SQUAT, policy: "greyskull", effect: "weight-down" }]);
    expect(
      nextTarget(log({ ticked: [true, true, true] }), { progressionStrategy: strategy })
        .kind,
    ).not.toBe("deload");
  });

  it("wave: the week is run again", () => {
    const strategy = "wave_531";
    const missed = log({ ticked: [true, false, false] });
    const answer = nextTarget(missed, {
      progressionStrategy: strategy,
      repMin: 5,
      repMax: 5,
    });

    expect(answer.why?.[0]).toBe(WAVE_REPEAT_WHY);
    expect(
      run({ logs: [missed], strategyOf: strategies({ [SQUAT]: strategy }) }),
    ).toEqual([{ exerciseId: SQUAT, policy: "wave", effect: "repeat-week" }]);
    expect(
      nextTarget(log({ ticked: [true, true, true] }), {
        progressionStrategy: strategy,
        repMin: 5,
        repMax: 5,
      }).why?.[0],
    ).not.toBe(WAVE_REPEAT_WHY);
  });

  it("timed hold: the time does not go up", () => {
    const strategy = "time_progression";
    const timed = {
      exerciseId: PLANK,
      modality: "timed",
      reps: null,
      seconds: 45,
      loadKg: null,
    };
    const timedFacts: ExerciseFacts = {
      modality: "timed",
      targetMuscleSlugs: ["abdominals"],
    };
    const planned = {
      progressionStrategy: strategy,
      repMin: null,
      repMax: null,
      targetDurationSeconds: 45,
    };
    const missed = log({ ...timed, ticked: [true, false] });
    const answer = nextTarget(missed, planned, timed, timedFacts);

    expect(answer.seconds).toBeLessThanOrEqual(45);
    expect(answer.kind).not.toBe("up");
    expect(
      run({ logs: [missed], strategyOf: strategies({ [PLANK]: strategy }) }),
    ).toEqual([{ exerciseId: PLANK, policy: "time", effect: "time-holds" }]);
    expect(
      nextTarget(log({ ...timed, ticked: [true, true] }), planned, timed, timedFacts)
        .seconds,
    ).toBeGreaterThan(45);
  });

  it.each([
    ["bodyweight", "bodyweight_progression", "bodyweight", PUSHUP, [true, false]],
    ["fixed load", "repetition_progression", "strength", SQUAT, [true, false]],
    ["nothing ticked", "linear", "strength", SQUAT, [false, false]],
  ])(
    "%s: the target does not go up",
    (_name, strategy, modality, exerciseId, ticked) => {
      const fixture = { exerciseId, modality, ticked, loadKg: null };
      const missed = log(fixture);
      const answer = nextTarget(
        missed,
        { progressionStrategy: strategy },
        { modality, loadKg: null },
        {
          modality: modality as ExerciseFacts["modality"],
          targetMuscleSlugs: ["chest"],
        },
      );

      expect(answer.kind).toBe("hold");
      expect(
        run({ logs: [missed], strategyOf: strategies({ [exerciseId]: strategy }) }),
      ).toEqual([expect.objectContaining({ exerciseId, effect: "target-holds" })]);
    },
  );

  it.each([
    ["linear", "linear", "linear"],
    ["double progression", "double_progression", "double"],
    ["training max", "training_max", "tm"],
  ])("%s: the weight does not go up", (_name, strategy, policy) => {
    const missed = log({ ticked: [true, true, false] });
    const answer = nextTarget(missed, { progressionStrategy: strategy });

    const clean = nextTarget(log({ ticked: [true, true, true] }), {
      progressionStrategy: strategy,
    });

    // The same history, finished clean, goes up: the miss is what holds it.
    expect(clean.kind).toBe("up");
    expect(answer.kind).not.toBe("up");
    expect(answer.weight ?? 0).toBeLessThan(clean.weight ?? 0);
    expect(
      run({ logs: [missed], strategyOf: strategies({ [SQUAT]: strategy }) }),
    ).toEqual([{ exerciseId: SQUAT, policy, effect: "weight-holds" }]);
  });
});
