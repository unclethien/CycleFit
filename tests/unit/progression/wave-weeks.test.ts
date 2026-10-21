import { describe, expect, it } from "vitest";

import {
  PAIN_HOLD_WHY,
  prescribe,
  type ExerciseFacts,
  type HistorySession,
  type PlannedTargets,
} from "@/domain/progression/from-cyclefit";
import type { Prescription } from "@/domain/progression/next-prescription";
import {
  exerciseTargetSnapshotSchema,
  type ExerciseTargetSnapshot,
} from "@/domain/workouts/exercise-target-snapshot";

/**
 * Where a wave stands is read off the weeks the workouts froze, over the same
 * window of recent sessions the logger is given. Every case here runs the real
 * `prescribe` and feeds each answer back as the next session's frozen target,
 * which is the only way to tell a wave that keeps advancing from one that
 * happens to be right for a few sessions.
 */

const EXERCISE = "11111111-1111-4111-8111-111111111111";
/** The window `getPrescriptions` hands the engine. */
const WINDOW = 8;

const plan: PlannedTargets = {
  sets: 3,
  repMin: 5,
  repMax: 5,
  targetDurationSeconds: null,
  progressionStrategy: "wave_531",
  progressionConfig: null,
  trainingMaxKg: 100,
};
const facts: ExerciseFacts = { modality: "strength", targetMuscleSlugs: ["back"] };

/** What the workout froze for the exercise: the target sets and what was shown. */
function frozen(shown: Prescription | null, reps: number): ExerciseTargetSnapshot {
  const snapshot: ExerciseTargetSnapshot = {
    version: 1,
    exerciseId: EXERCISE,
    plannedExerciseId: null,
    modality: "strength",
    manual: false,
    reason: null,
    previousSessionId: null,
    displayPrescription: shown && {
      policy: shown.policy,
      kind: shown.kind,
      unit: "kg",
      weight: shown.weight ?? null,
      reps: shown.reps ?? null,
      sets: shown.sets ?? null,
      seconds: null,
      why: shown.why ? [...shown.why] : null,
    },
    sets: [1, 2, 3].map((setNumber) => ({
      setNumber,
      side: "both" as const,
      isWarmup: false,
      values: {
        loadKg: shown?.weight ?? 85,
        addedLoadKg: null,
        assistedLoadKg: null,
        reps,
        durationSeconds: null,
        distanceM: null,
        speedKmh: null,
        inclinePct: null,
        rir: null,
        rpe: null,
      },
      sources: {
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
      },
    })),
  };
  // The fixture must be something the app could actually have stored.
  return exerciseTargetSnapshotSchema.parse(snapshot);
}

let counter = 0;

/**
 * One finished session that was shown `shown` and did `done` reps in each of
 * three sets (the target the session captured is `target` reps).
 */
function session(
  shown: Prescription | null,
  done: number,
  options: { pain?: boolean; target?: number } = {},
): HistorySession {
  counter += 1;
  const id = `session-${String(counter).padStart(4, "0")}`;
  const startedAt = new Date(Date.UTC(2026, 0, 1 + counter, 10)).toISOString();
  const snapshot = frozen(shown, options.target ?? shown?.reps ?? 5);
  return {
    sessionId: id,
    performedAt: startedAt,
    painFlag: options.pain ?? false,
    sets: [1, 2, 3].map((setNumber) => ({
      exerciseId: EXERCISE,
      exerciseLogId: `log-${id}`,
      targetSnapshot: snapshot,
      sessionId: id,
      startedAt,
      setNumber,
      isWarmup: false,
      completed: true,
      loadKg: String(shown?.weight ?? 85),
      addedLoadKg: null,
      assistedLoadKg: null,
      reps: done,
      durationSeconds: null,
      painFlag: options.pain ?? false,
    })),
  };
}

/** The window the logger would hand the engine for `all`. */
const windowed = (all: readonly HistorySession[]) => all.slice(-WINDOW);

const ask = (all: readonly HistorySession[]): Prescription =>
  prescribe({ planned: plan, facts, sessions: windowed(all), unit: "kg" });

/** The wave week a prescription names, which is always its why's first argument. */
const weekNamed = (prescription: Prescription): number | null => {
  const week = prescription.why?.[1];
  return typeof week === "number" ? week : null;
};

const weekOf = (prescription: Prescription): number => {
  const week = weekNamed(prescription);
  if (week === null) throw new Error(`no week in ${String(prescription.why)}`);
  return week;
};

/** Runs `outcomes` in order: "hit" does the target, "miss" falls a rep short. */
function run(outcomes: readonly ("hit" | "miss" | "pain")[]): {
  /** The week each session was shown; null for a hold that names none. */
  weeks: (number | null)[];
  next: Prescription;
  all: HistorySession[];
} {
  const all: HistorySession[] = [];
  const weeks: (number | null)[] = [];
  for (const outcome of outcomes) {
    const shown = ask(all);
    weeks.push(weekNamed(shown));
    const reps = shown.reps ?? 5;
    all.push(
      session(shown, outcome === "miss" ? reps - 1 : reps, {
        pain: outcome === "pain",
      }),
    );
  }
  return { weeks, next: ask(all), all };
}

describe("a wave that repeats a week it missed", () => {
  it("stays on week one after a second miss", () => {
    const { next } = run(["miss", "miss"]);

    expect(weekOf(next)).toBe(1);
    expect(next).toMatchObject({ kind: "hold", weight: 85, reps: 5 });
    expect(next.why?.[0]).toMatch(/run it again/);
  });

  it("stays on week one for as long as it keeps missing", () => {
    const { weeks } = run(["miss", "miss", "miss", "miss"]);

    expect(weeks).toEqual([1, 1, 1, 1]);
  });

  it("goes to week two, not three, once the repeat is a hit", () => {
    const { weeks, next } = run(["miss", "hit"]);

    expect(weeks).toEqual([1, 1]);
    expect(weekOf(next)).toBe(2);
    expect(next).toMatchObject({ kind: "up", weight: 90, reps: 3 });
  });

  it("repeats a later week the same way", () => {
    const { weeks } = run(["hit", "hit", "miss", "miss", "hit"]);

    expect(weeks).toEqual([1, 2, 3, 3, 3]);
  });
});

describe("a wave that is trained for longer than the window", () => {
  it("keeps cycling the four weeks past the eighth session", () => {
    const { weeks, next } = run(Array.from({ length: 12 }, () => "hit" as const));

    expect(weeks).toEqual([1, 2, 3, 4, 1, 2, 3, 4, 1, 2, 3, 4]);
    expect(weekOf(next)).toBe(1);
  });

  it("names the ninth and tenth sessions' weeks", () => {
    const { weeks } = run(Array.from({ length: 10 }, () => "hit" as const));

    expect(weeks.slice(8)).toEqual([1, 2]);
  });

  it("stays right when misses are spread through a long run", () => {
    const outcomes = [
      "hit",
      "hit",
      "miss",
      "hit",
      "hit",
      "miss",
      "miss",
      "hit",
      "hit",
      "hit",
      "hit",
      "hit",
    ] as const;
    const { weeks, next } = run(outcomes);

    // Each hit advances and each miss repeats: 1, 2, 3, 3, 4, 1, 1, 1, 2, 3, 4, 1.
    expect(weeks).toEqual([1, 2, 3, 3, 4, 1, 1, 1, 2, 3, 4, 1]);
    expect(weekOf(next)).toBe(2);
  });
});

describe("a wave and pain", () => {
  it("does not advance the week after a painful session", () => {
    const { weeks, next } = run(["hit", "pain"]);

    expect(weeks).toEqual([1, 2]);
    // The painful week-two session is left out, so week two is held.
    expect(next).toMatchObject({ kind: "hold", reps: 3 });
    expect(next.why).toEqual([PAIN_HOLD_WHY]);
  });

  it("carries on from the week pain held once a session is a hit", () => {
    const { weeks, next } = run(["hit", "pain", "hit", "hit"]);

    // The third session was shown the pain hold, which names no week but stands
    // in for week two; it was a hit, so the fourth is week three.
    expect(weeks).toEqual([1, 2, null, 3]);
    expect(weekOf(next)).toBe(4);
  });

  it("holds the week through a run of painful sessions", () => {
    const { weeks, next } = run(["hit", "pain", "pain", "pain", "hit"]);

    expect(weeks).toEqual([1, 2, null, null, null]);
    // One hit in all of it after the first, so week three.
    expect(weekOf(next)).toBe(3);
  });
});

/** A session from before the target carried a week: no snapshot at all. */
function plain(done: number): HistorySession {
  counter += 1;
  const id = `legacy-${String(counter)}`;
  const startedAt = new Date(Date.UTC(2026, 0, 1 + counter, 10)).toISOString();
  return {
    sessionId: id,
    performedAt: startedAt,
    painFlag: false,
    sets: [1, 2, 3].map((setNumber) => ({
      exerciseId: EXERCISE,
      sessionId: id,
      startedAt,
      setNumber,
      isWarmup: false,
      completed: true,
      loadKg: "85.00",
      addedLoadKg: null,
      assistedLoadKg: null,
      reps: done,
      durationSeconds: null,
      painFlag: false,
    })),
  };
}

describe("a wave with no week frozen into its history", () => {
  it("counts the sessions that went well", () => {
    expect(weekOf(ask([plain(5), plain(5)]))).toBe(3);
    // A miss counts for nothing: one hit, so week two.
    expect(weekOf(ask([plain(4), plain(5)]))).toBe(2);
    expect(weekOf(ask([plain(4), plain(4)]))).toBe(1);
  });

  it("takes the week from the newest session that carries one", () => {
    // The session after two weeks of hits was shown week three and was hit:
    // week four is next, whatever the sessions before it were.
    const week3 = ask(run(["hit", "hit"]).all);
    expect(weekOf(week3)).toBe(3);

    const next = ask([plain(5), plain(5), plain(5), session(week3, week3.reps ?? 1)]);

    expect(weekOf(next)).toBe(4);
  });
});
