import { describe, expect, it } from "vitest";

import {
  PAIN_HOLD_WHY,
  prescribe,
  type ExerciseFacts,
  type HistorySession,
  type PlannedTargets,
} from "@/domain/progression/from-cyclefit";
import {
  NEEDS_REFERENCE_WHY,
  NON_EVALUABLE_WHY,
  WAVE_FIRST_WHY,
  WAVE_LIGHT_WHY,
  WAVE_REPEAT_WHY,
  WAVE_UP_WHY,
  nextPrescription,
  waveWeekShown,
  type Prescription,
} from "@/domain/progression/next-prescription";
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

/** A prescription another rule gave: what a session shows before a wave begins. */
const linearHit: Prescription = {
  policy: "linear",
  kind: "up",
  weight: 85,
  reps: 5,
  why: ["Every set hit, so the weight goes up by {0}.", 2.5],
};

/** What a wave row shows when the lifter or Kai chose the weight: no week named. */
const ownTarget: Prescription = {
  policy: "wave",
  kind: "hold",
  weight: 85,
  reps: 5,
  why: ["Your own target"],
};

describe("a wave that follows another rule", () => {
  it("starts on week one however many sessions the other rule had", () => {
    const sevenLinear = Array.from({ length: 7 }, () => session(linearHit, 5));

    expect(weekOf(ask(sevenLinear))).toBe(1);
  });

  it("advances from week one on the wave's own sessions", () => {
    const all = Array.from({ length: 3 }, () => session(linearHit, 5));
    const weeks: number[] = [];
    for (let i = 0; i < 3; i++) {
      const shown = ask(all);
      weeks.push(weekOf(shown));
      all.push(session(shown, shown.reps ?? 5));
    }

    expect(weeks).toEqual([1, 2, 3]);
  });

  it("does not count legacy sessions that came before the other rule", () => {
    expect(weekOf(ask([plain(5), plain(5), plain(5), session(linearHit, 5)]))).toBe(1);
  });

  it("counts a wave session whose target named no week, back to the other rule", () => {
    // Two linear hits, then a wave session at a weight the lifter chose that hit.
    const all = [session(linearHit, 5), session(linearHit, 5), session(ownTarget, 5)];

    expect(weekOf(ask(all))).toBe(2);
  });

  it("does not end the scan at a pain, own-target or non-evaluable wave hold", () => {
    const all = [
      session(linearHit, 5),
      session(ownTarget, 5),
      session({ policy: "wave", kind: "hold", why: [NON_EVALUABLE_WHY] }, 5),
      session({ policy: "wave", kind: "hold", why: [PAIN_HOLD_WHY] }, 5),
    ];

    // The three wave sessions went well; the linear one before them is not the
    // wave's. Three done is week four.
    expect(weekOf(ask(all))).toBe(4);
  });
});

describe("how a frozen wave week is recognised", () => {
  it("pins the four wave templates, so a reword fails here first", () => {
    expect(WAVE_FIRST_WHY).toBe(
      "Wave week {0}: ramp {1} of a {2} {3} training max, then {4} {3} for {5}+ reps.",
    );
    expect(WAVE_UP_WHY).toBe(
      "Wave week {0}: ramp {1} of the training max, then {2} {3} for {4}+ reps.",
    );
    expect(WAVE_REPEAT_WHY).toBe(
      "Week {0} came up short \u2014 run it again: {1} {2} for {3}+ reps.",
    );
    expect(WAVE_LIGHT_WHY).toBe(
      "Week {0} is the light week \u2014 {1} {2} for {3} reps, then the wave starts again.",
    );
  });

  it("has the engine name the week as the first argument of every wave answer", () => {
    const answers = [
      [WAVE_FIRST_WHY, run([]).next],
      [WAVE_UP_WHY, run(["hit"]).next],
      [WAVE_REPEAT_WHY, run(["miss"]).next],
      [WAVE_LIGHT_WHY, run(["hit", "hit", "hit"]).next],
    ] as const;

    for (const [template, answer] of answers) {
      expect(answer.policy).toBe("wave");
      expect(answer.why?.[0]).toBe(template);
      expect(waveWeekShown(answer)).toBe(answer.why?.[1]);
      expect(typeof answer.why?.[1]).toBe("number");
    }
  });

  it("names no week for the holds that stand in for a wave answer", () => {
    const noReference = nextPrescription({
      entries: [],
      config: { policy: "wave", mode: "reps", sets: 3, reps: 5 },
    });
    const standIns: Prescription[] = [
      run(["hit", "pain"]).next,
      ownTarget,
      { policy: "wave", kind: "hold", why: [NON_EVALUABLE_WHY] },
      noReference,
    ];

    expect(noReference.why).toBe(NEEDS_REFERENCE_WHY);
    for (const shown of standIns) {
      expect(shown.policy).toBe("wave");
      expect(shown.why).toHaveLength(1);
      expect(waveWeekShown(shown)).toBeNull();
    }
  });

  it("takes only an integer week from 1 to 4, under the wave policy or a wave template", () => {
    const wave = (week: unknown) =>
      waveWeekShown({ policy: "wave", why: ["Some wording {0}", week as number] });

    expect(wave(1)).toBe(1);
    expect(wave(4)).toBe(4);
    for (const bad of [0, 5, 2.5, -1, "3", Number.NaN]) expect(wave(bad)).toBeNull();
    // Another rule's numeric argument is not a week.
    expect(
      waveWeekShown({ policy: "linear", why: ["Some wording {0}", 3] }),
    ).toBeNull();
    // The template alone is enough, as a second check.
    expect(waveWeekShown({ policy: "linear", why: [WAVE_UP_WHY, 3] })).toBe(3);
    expect(waveWeekShown(null)).toBeNull();
    expect(waveWeekShown({ policy: "wave", why: null })).toBeNull();
  });

  it("still anchors on a week frozen under a wording the engine no longer says", () => {
    const reworded: Prescription = {
      policy: "wave",
      kind: "up",
      weight: 95,
      reps: 5,
      why: ["A wave session from an older wording, week {0}.", 2],
    };
    // Seven sessions of padding the anchor must not be confused by.
    const all = [
      ...Array.from({ length: 7 }, () => session(linearHit, 5)),
      session(reworded, 5),
    ];

    // Week two was shown and went well, so week three is next.
    expect(weekOf(ask(all))).toBe(3);
  });
});
