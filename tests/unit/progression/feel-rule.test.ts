import { describe, expect, it } from "vitest";

import {
  FEEL_DROP_WHY,
  FEEL_HOLD_WHY,
  FEEL_TAPS_SINCE,
  rirForFeel,
} from "@/domain/progression/effort";
import {
  PAIN_HOLD_WHY,
  prescribe,
  type ExerciseFacts,
  type HistorySession,
  type HistorySetRow,
  type PlannedTargets,
} from "@/domain/progression/from-cyclefit";
import { NON_EVALUABLE_WHY } from "@/domain/progression/next-prescription";

const EXERCISE = "11111111-1111-4111-8111-111111111111";

/** Days after the cutover, so a set is read as a deliberate rating. */
const D1 = "2026-10-20T10:00:00.000Z";
const D2 = "2026-10-22T10:00:00.000Z";
const D3 = "2026-10-24T10:00:00.000Z";
/** Before the taps existed: effort there was prefilled by the old logger. */
const OLD1 = "2026-09-01T10:00:00.000Z";
const OLD2 = "2026-09-03T10:00:00.000Z";

const barbell: ExerciseFacts = { modality: "strength", targetMuscleSlugs: ["chest"] };

const linear: PlannedTargets = {
  sets: 3,
  repMin: 5,
  repMax: 5,
  targetDurationSeconds: null,
  progressionStrategy: "linear",
  progressionConfig: null,
};

const double: PlannedTargets = {
  ...linear,
  repMin: 8,
  repMax: 12,
  progressionStrategy: "double_progression",
};

function row(overrides: Partial<HistorySetRow> = {}): HistorySetRow {
  return {
    exerciseId: EXERCISE,
    sessionId: "s1",
    startedAt: D1,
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

/**
 * One session: a weight, reps per set, and an optional RIR per set (undefined
 * leaves the set unrated, which is not the same as rating it 0).
 */
function session(
  id: string,
  startedAt: string,
  weightKg: string,
  reps: number[],
  rirs: (number | null | undefined)[] = [],
): HistorySession {
  return {
    sessionId: id,
    performedAt: startedAt,
    painFlag: false,
    sets: reps.map((r, i) =>
      row({
        sessionId: id,
        startedAt,
        setNumber: i + 1,
        loadKg: weightKg,
        reps: r,
        rir: rirs[i] ?? null,
      }),
    ),
  };
}

const HARD = [null, null, 0];
const EASY = [null, null, 4];
const RIGHT = [null, null, 2];

function run(
  sessions: HistorySession[],
  planned: PlannedTargets = linear,
  facts: ExerciseFacts = barbell,
) {
  return prescribe({ planned, facts, sessions, unit: "kg" });
}

/** The same history with every rating removed: what the engine said before. */
function unrated(sessions: HistorySession[]): HistorySession[] {
  return sessions.map((s) => ({
    ...s,
    sets: s.sets.map((r) => ({ ...r, rir: null, rpe: null })),
  }));
}

describe("a Hard last set on a clean workout", () => {
  it("holds the weight where an unrated workout goes up", () => {
    const sessions = [session("s1", D1, "60.00", [5, 5, 5], HARD)];
    expect(run(unrated(sessions))).toMatchObject({ kind: "up", weight: 62.5 });

    const hold = run(sessions);
    expect(hold).toMatchObject({ policy: "linear", kind: "hold", weight: 60 });
    expect(hold.why).toEqual([FEEL_HOLD_WHY]);
  });

  it("drops one step after two clean Hard workouts at the same weight", () => {
    const sessions = [
      session("s1", D1, "60.00", [5, 5, 5], HARD),
      session("s2", D2, "60.00", [5, 5, 5], HARD),
    ];
    const drop = run(sessions);
    expect(drop).toMatchObject({ policy: "linear", kind: "deload", weight: 57.5 });
    expect(drop.why).toEqual([FEEL_DROP_WHY, 2.5, "kg"]);
  });

  it("treats weights within half a step as the same weight", () => {
    const sessions = [
      session("s1", D1, "61.00", [5, 5, 5], HARD),
      session("s2", D2, "60.00", [5, 5, 5], HARD),
    ];
    expect(run(sessions)).toMatchObject({ kind: "deload", weight: 57.5 });
  });

  it("counts weights exactly half a step apart as different weights", () => {
    const sessions = [
      session("s1", D1, "58.75", [5, 5, 5], HARD),
      session("s2", D2, "60.00", [5, 5, 5], HARD),
    ];
    expect(run(sessions)).toMatchObject({ kind: "hold", weight: 60 });
  });

  it("only holds when the two Hard workouts were at different weights", () => {
    const sessions = [
      session("s1", D1, "57.50", [5, 5, 5], HARD),
      session("s2", D2, "60.00", [5, 5, 5], HARD),
    ];
    expect(run(sessions)).toMatchObject({ kind: "hold", weight: 60 });
    expect(run(sessions).why).toEqual([FEEL_HOLD_WHY]);
  });

  it("only holds when the workout before missed a rep", () => {
    const sessions = [
      session("s1", D1, "60.00", [5, 5, 4], HARD),
      session("s2", D2, "60.00", [5, 5, 5], HARD),
    ];
    expect(run(sessions)).toMatchObject({ kind: "hold", weight: 60 });
    expect(run(sessions).why).toEqual([FEEL_HOLD_WHY]);
  });

  it("only holds when the workout before was not Hard", () => {
    for (const earlier of [EASY, RIGHT, [null, null, null]]) {
      const sessions = [
        session("s1", D1, "60.00", [5, 5, 5], earlier),
        session("s2", D2, "60.00", [5, 5, 5], HARD),
      ];
      expect(run(sessions).why).toEqual([FEEL_HOLD_WHY]);
    }
  });

  it("only holds when the workout before the last predates the taps", () => {
    const sessions = [
      session("s1", OLD1, "60.00", [5, 5, 5], HARD),
      session("s2", D1, "60.00", [5, 5, 5], HARD),
    ];
    expect(run(sessions).why).toEqual([FEEL_HOLD_WHY]);
  });

  it("holds instead of dropping when the weight is not above one step", () => {
    const sessions = [
      session("s1", D1, "2.50", [5, 5, 5], HARD),
      session("s2", D2, "2.50", [5, 5, 5], HARD),
    ];
    const p = run(sessions);
    expect(p).toMatchObject({ kind: "hold", weight: 2.5 });
    expect(p.why).toEqual([FEEL_HOLD_WHY]);
  });

  it("uses the lift's own step, and the default when none is configured", () => {
    const stepped = run(
      [
        session("s1", D1, "60.00", [5, 5, 5], HARD),
        session("s2", D2, "60.00", [5, 5, 5], HARD),
      ],
      { ...linear, progressionConfig: { incrementKg: 5 } },
    );
    expect(stepped).toMatchObject({ kind: "deload", weight: 55 });
    expect(stepped.why).toEqual([FEEL_DROP_WHY, 5, "kg"]);

    // A lower-body lift takes the engine's bigger default step.
    const legs = run(
      [
        session("s1", D1, "100.00", [5, 5, 5], HARD),
        session("s2", D2, "100.00", [5, 5, 5], HARD),
      ],
      linear,
      { modality: "strength", targetMuscleSlugs: ["quadriceps"] },
    );
    expect(legs).toMatchObject({ kind: "deload", weight: 95 });
  });

  it("works on double progression, aiming reps the way the engine's hold does", () => {
    const sessions = [session("s1", D1, "40.00", [12, 12, 12], HARD)];
    expect(run(unrated(sessions), double)).toMatchObject({ kind: "up", weight: 42.5 });
    expect(run(sessions, double)).toMatchObject({
      kind: "hold",
      weight: 40,
      reps: 12,
    });

    const twice = run(
      [
        session("s1", D1, "40.00", [12, 12, 12], HARD),
        session("s2", D2, "40.00", [12, 12, 12], HARD),
      ],
      double,
    );
    expect(twice).toMatchObject({ kind: "deload", weight: 37.5, reps: 12 });
    expect(twice.why).toEqual([FEEL_DROP_WHY, 2.5, "kg"]);
  });
});

describe("what the rule leaves to the engine", () => {
  it("changes nothing for Right, Easy or no tap", () => {
    for (const rirs of [RIGHT, EASY, [null, null, null]]) {
      const sessions = [
        session("s1", D1, "60.00", [5, 5, 5], rirs),
        session("s2", D2, "60.00", [5, 5, 5], rirs),
      ];
      expect(run(sessions)).toEqual(run(unrated(sessions)));
      expect(run(sessions)).toMatchObject({ kind: "up", weight: 62.5 });
    }
  });

  it("changes nothing when reps were missed, whatever the feel", () => {
    const sessions = [session("s1", D1, "60.00", [5, 5, 3], HARD)];
    const p = run(sessions);
    expect(p).toEqual(run(unrated(sessions)));
    expect(p.kind).toBe("hold");
    expect(p.why?.[0]).toMatch(/Missed reps last time/);
  });

  it("keeps a stall deload as the engine's, Hard or not", () => {
    const sessions = [
      session("s1", D1, "60.00", [5, 5, 3], HARD),
      session("s2", D2, "60.00", [5, 5, 3], HARD),
      session("s3", D3, "60.00", [5, 5, 3], HARD),
    ];
    const p = run(sessions);
    expect(p).toEqual(run(unrated(sessions)));
    expect(p.kind).toBe("deload");
    expect(p.why?.[0]).not.toBe(FEEL_DROP_WHY);
  });

  it("holds the weight that was shown before a painful workout", () => {
    // s1 was rated Hard, so the app showed 60 again, and s2 was lifted at 60.
    const sessions = [
      session("s1", D1, "60.00", [5, 5, 5], HARD),
      { ...session("s2", D2, "60.00", [5, 5, 5], HARD), painFlag: true },
    ];
    expect(run(sessions)).toMatchObject({ kind: "hold", weight: 60 });
    expect(run(sessions).why).toEqual([PAIN_HOLD_WHY]);
  });

  it("keeps the non-evaluable hold", () => {
    const sessions = [session("s1", D1, "60.00", [5, 5, 5], HARD)];
    sessions[0]!.sets[0] = { ...sessions[0]!.sets[0]!, targetSnapshot: { junk: true } };
    const p = run(sessions);
    expect(p.kind).toBe("hold");
    expect(p.why).toEqual([NON_EVALUABLE_WHY]);
  });

  it("ignores ratings from before the taps existed", () => {
    // The old logger prefilled effort and copied it forward: RIR 0 on every set.
    const sessions = [
      session("s1", OLD1, "60.00", [5, 5, 5], [0, 0, 0]),
      session("s2", OLD2, "60.00", [5, 5, 5], [0, 0, 0]),
    ];
    expect(run(sessions)).toEqual(run(unrated(sessions)));
    expect(run(sessions)).toMatchObject({ kind: "up", weight: 62.5 });
  });

  it("starts reading ratings at the instant the taps shipped", () => {
    const at = session("s1", FEEL_TAPS_SINCE, "60.00", [5, 5, 5], HARD);
    expect(run([at]).why).toEqual([FEEL_HOLD_WHY]);

    const justBefore = session(
      "s1",
      new Date(Date.parse(FEEL_TAPS_SINCE) - 1).toISOString(),
      "60.00",
      [5, 5, 5],
      HARD,
    );
    expect(run([justBefore])).toMatchObject({ kind: "up", weight: 62.5 });
  });

  it("does not let a workout with nothing ticked stand in for the last one", () => {
    // s3 was started and abandoned in effect: no set ticked, a stray rating.
    const empty = session("s3", D3, "60.00", [5, 5, 5], HARD);
    empty.sets = empty.sets.map((r) => ({ ...r, completed: false }));
    const sessions = [
      session("s1", D1, "60.00", [5, 5, 5], HARD),
      session("s2", D2, "60.00", [5, 5, 5], HARD),
      empty,
    ];
    expect(run(sessions)).toMatchObject({ kind: "deload", weight: 57.5 });
  });
});

describe("which set decides", () => {
  it("is the last rated working set when the final set carries no rating", () => {
    const hard = [null, 0, null];
    const sessions = [session("s1", D1, "60.00", [5, 5, 5], hard)];
    expect(run(sessions).why).toEqual([FEEL_HOLD_WHY]);

    const eased = [0, 4, null];
    expect(run([session("s1", D1, "60.00", [5, 5, 5], eased)])).toMatchObject({
      kind: "up",
    });
  });

  it("never lets a warm-up rating decide", () => {
    const s = session("s1", D1, "60.00", [5, 5, 5], EASY);
    s.sets.push(row({ sessionId: "s1", setNumber: 4, isWarmup: true, rir: 0 }));
    s.sets.push(row({ sessionId: "s1", setNumber: 0, isWarmup: true, rir: 0 }));
    expect(run([s])).toMatchObject({ kind: "up", weight: 62.5 });
  });

  it("ignores a rating on a set that was never ticked", () => {
    const s = session("s1", D1, "60.00", [5, 5, 5], [null, 4, 0]);
    s.sets[2] = { ...s.sets[2]!, completed: false };
    // Not every set was done, so the workout is a miss anyway — the Easy on set
    // 2 is the last rated set that counts, and neither changes the engine.
    expect(run([s])).toEqual(run(unrated([s])));
  });

  it("takes the harder side of a one-sided set", () => {
    const sided = (left: number, right: number): HistorySession => {
      const s = session("s1", D1, "60.00", [5, 5], [null, null]);
      s.sets.push(
        row({ sessionId: "s1", setNumber: 3, side: "left", rir: left }),
        row({ sessionId: "s1", setNumber: 3, side: "right", rir: right }),
      );
      return s;
    };
    expect(run([sided(0, 4)], { ...linear, sets: 3 }).why).toEqual([FEEL_HOLD_WHY]);
    expect(run([sided(4, 0)], { ...linear, sets: 3 }).why).toEqual([FEEL_HOLD_WHY]);
    expect(run([sided(4, 4)], { ...linear, sets: 3 })).toMatchObject({ kind: "up" });
  });

  it("reads RPE history through the same buckets", () => {
    const s = session("s1", D1, "60.00", [5, 5, 5]);
    s.sets[2] = { ...s.sets[2]!, rpe: 9 };
    expect(run([s]).why).toEqual([FEEL_HOLD_WHY]);
    s.sets[2] = { ...s.sets[2]!, rpe: 8 };
    expect(run([s])).toMatchObject({ kind: "up" });
  });

  it("reads the same Hard from each button's saved value", () => {
    expect(rirForFeel("hard")).toBe(0);
    const s = session("s1", D1, "60.00", [5, 5, 5], [null, null, rirForFeel("hard")]);
    expect(run([s]).why).toEqual([FEEL_HOLD_WHY]);
    const e = session("s1", D1, "60.00", [5, 5, 5], [null, null, rirForFeel("easy")]);
    expect(run([e]).kind).toBe("up");
  });
});

describe("what the rule never steers", () => {
  const twiceHard = (weight = "60.00", reps = [5, 5, 5]) => [
    session("s1", D1, weight, reps, HARD),
    session("s2", D2, weight, reps, HARD),
  ];

  it("leaves greyskull alone: its last set is taken to failure on purpose", () => {
    const sessions = twiceHard();
    const planned = { ...linear, progressionStrategy: "amrap_based" };
    expect(run(unrated(sessions), planned).kind).toBe("up");
    expect(run(sessions, planned)).toEqual(run(unrated(sessions), planned));
  });

  it("leaves bodyweight work alone", () => {
    const sessions = twiceHard("0.00");
    expect(run(unrated(sessions)).kind).toBe("up");
    expect(run(sessions)).toEqual(run(unrated(sessions)));
  });

  it("leaves a fixed-load reps-only plan alone", () => {
    const sessions = twiceHard();
    const planned = { ...linear, progressionStrategy: "repetition_progression" };
    expect(run(unrated(sessions), planned).kind).toBe("up");
    expect(run(sessions, planned)).toEqual(run(unrated(sessions), planned));
  });

  it("leaves assisted work alone", () => {
    const assisted = (id: string, day: string): HistorySession => {
      const s = session(id, day, "0.00", [5, 5, 5], HARD);
      s.sets = s.sets.map((r) => ({ ...r, loadKg: null, assistedLoadKg: "20.00" }));
      return s;
    };
    const sessions = [assisted("s1", D1), assisted("s2", D2)];
    expect(run(unrated(sessions)).kind).toBe("up");
    expect(run(sessions)).toEqual(run(unrated(sessions)));
  });

  it("leaves timed work alone", () => {
    const timed = (id: string, day: string): HistorySession => ({
      sessionId: id,
      performedAt: day,
      painFlag: false,
      sets: [1, 2, 3].map((n) =>
        row({
          sessionId: id,
          startedAt: day,
          setNumber: n,
          loadKg: null,
          reps: null,
          durationSeconds: 45,
          rir: n === 3 ? 0 : null,
        }),
      ),
    });
    const planned: PlannedTargets = {
      ...linear,
      repMin: null,
      repMax: null,
      targetDurationSeconds: 45,
      progressionStrategy: "time_progression",
    };
    const facts: ExerciseFacts = {
      modality: "isometric",
      targetMuscleSlugs: ["abdominals"],
    };
    const sessions = [timed("s1", D1), timed("s2", D2)];
    expect(run(sessions, planned, facts)).toEqual(
      run(unrated(sessions), planned, facts),
    );
  });

  it("leaves volume progression alone", () => {
    const sessions = twiceHard();
    const planned = { ...linear, progressionStrategy: "volume_progression" };
    expect(run(unrated(sessions), planned).kind).toBe("up");
    expect(run(sessions, planned)).toEqual(run(unrated(sessions), planned));
  });

  it("leaves a manual lift off", () => {
    expect(run(twiceHard(), { ...linear, progressionStrategy: "manual" })).toEqual({
      policy: "off",
      kind: "off",
    });
  });
});

describe("pain holds what the lifter was shown", () => {
  const hurt = (s: HistorySession): HistorySession => ({ ...s, painFlag: true });

  it("keeps the weight through a second painful workout in a row", () => {
    // s1 earned 62.5, s2 hurt at 62.5, s3 hurt at 62.5 again: still 62.5.
    const sessions = [
      session("s1", D1, "60.00", [5, 5, 5]),
      hurt(session("s2", D2, "62.50", [5, 5, 5])),
      hurt(session("s3", D3, "62.50", [5, 5, 5])),
    ];
    expect(run(sessions.slice(0, 2))).toMatchObject({ kind: "hold", weight: 62.5 });
    const p = run(sessions);
    expect(p).toMatchObject({ kind: "hold", weight: 62.5 });
    expect(p.why).toEqual([PAIN_HOLD_WHY]);
  });

  it("keeps a Hard hold through a second painful workout in a row", () => {
    const sessions = [
      session("s1", D1, "60.00", [5, 5, 5], HARD),
      hurt(session("s2", D2, "60.00", [5, 5, 5], HARD)),
      hurt(session("s3", D3, "60.00", [5, 5, 5], HARD)),
    ];
    expect(run(sessions)).toMatchObject({ kind: "hold", weight: 60 });
  });

  it("keeps the rep aim a Hard double-progression hold showed", () => {
    // s1 was rated Hard at the top of the range, so the app held 40 and aimed
    // for 12 again; s2 followed that and hurt. s3 shows the same, not 42.5.
    const sessions = [
      session("s1", D1, "40.00", [12, 12, 12], HARD),
      hurt(session("s2", D2, "40.00", [12, 12, 12], HARD)),
    ];
    expect(run(unrated(sessions.slice(0, 1)), double)).toMatchObject({
      kind: "up",
      weight: 42.5,
    });
    const p = run(sessions, double);
    expect(p).toMatchObject({ kind: "hold", weight: 40, reps: 12 });
    expect(p.why).toEqual([PAIN_HOLD_WHY]);
  });

  it("holds the lower weight after a two-Hard step down", () => {
    // Two Hard workouts at 60 stepped the weight down to 57.5; s3 was done at
    // 57.5 and hurt. The hold is the 57.5 that was shown, not the 60 before it.
    const stepped = [
      session("s1", D1, "60.00", [5, 5, 5], HARD),
      session("s2", D2, "60.00", [5, 5, 5], HARD),
    ];
    expect(run(stepped)).toMatchObject({ kind: "deload", weight: 57.5 });

    const p = run([...stepped, hurt(session("s3", D3, "57.50", [5, 5, 5]))]);
    expect(p).toMatchObject({ kind: "hold", weight: 57.5 });
    expect(p.why).toEqual([PAIN_HOLD_WHY]);
  });

  it("keeps the step up the lifter was shown after a plain successful workout", () => {
    const clean = [
      session("s1", D1, "60.00", [5, 5, 5]),
      session("s2", D2, "62.50", [5, 5, 5]),
    ];
    expect(run(clean)).toMatchObject({ kind: "up", weight: 65 });

    const p = run([...clean, hurt(session("s3", D3, "65.00", [5, 5, 5]))]);
    expect(p).toMatchObject({ kind: "hold", weight: 65 });
    expect(p.why).toEqual([PAIN_HOLD_WHY]);
  });

  it("names no numbers when the painful workout was the first", () => {
    const p = run([hurt(session("s1", D1, "60.00", [5, 5, 5]))]);
    expect(p.kind).toBe("hold");
    expect(p.weight).toBeUndefined();
    expect(p.reps).toBeUndefined();
    expect(p.why).toEqual([PAIN_HOLD_WHY]);
  });

  it("does not count a painful workout toward a deload", () => {
    const sessions = [
      session("s1", D1, "60.00", [5, 5, 3]),
      session("s2", D2, "60.00", [5, 5, 3]),
      hurt(session("s3", D3, "60.00", [5, 5, 3])),
    ];
    expect(run(sessions.slice(0, 2)).kind).toBe("hold");
    const p = run(sessions);
    expect(p).toMatchObject({ kind: "hold", weight: 60 });
    expect(p.why).toEqual([PAIN_HOLD_WHY]);
  });

  it("says so without numbers or a dash, in words that fit any exercise", () => {
    expect(PAIN_HOLD_WHY).toMatch(/^Pain was flagged last time/);
    expect(PAIN_HOLD_WHY).not.toMatch(/\d/);
    expect(PAIN_HOLD_WHY).not.toContain("—");
    expect(PAIN_HOLD_WHY).not.toMatch(/weight|kg|lb|reps|seconds/i);
    expect(PAIN_HOLD_WHY).toMatch(/easier/);
  });
});
