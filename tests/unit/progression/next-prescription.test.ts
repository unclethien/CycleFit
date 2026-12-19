/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/lib/progression.test.js), licensed AGPL-3.0-or-later; see
 * NOTICE.md. Adapted: the fixtures build this exercise's own entries instead of
 * a whole store, and an exercise is described by whether it is upper body
 * rather than by an id in openGym's bundled index. Every case and every
 * expected number is openGym's.
 */
import { describe, expect, it } from "vitest";

import {
  BODYWEIGHT_NEW_SET_WHY,
  applyPrescription,
  nextPrescription,
  readSession,
  sessionsFor,
  snap,
  stallCount,
  type ExerciseConfig,
  type LoggedEntry,
  type SessionTarget,
} from "@/domain/progression/next-prescription";
import {
  DELOAD_AFTER,
  MAX_BW_SETS,
  POLICIES_FOR,
  defaultIncrement,
  policyFor,
} from "@/domain/progression/policies";

/**
 * A history given as [weight, ...repsPerSet] rows. A rep count of null means
 * "the set was never checked off".
 */
const hist = (rows: (number | null)[][], target?: SessionTarget): LoggedEntry[] =>
  rows.map((row, index) => ({
    date: `2026-01-0${index + 1}`,
    target: target ?? { sets: 3, reps: 5 },
    sets: row
      .slice(1)
      .map((reps) =>
        reps === null
          ? { weight: row[0], reps: 0, done: false }
          : { weight: row[0], reps, done: true },
      ),
  }));

const ask = (
  entries: LoggedEntry[],
  config: ExerciseConfig,
  unit: "kg" | "lb" = "kg",
) => nextPrescription({ entries, config, unit });

describe("readSession", () => {
  const target: SessionTarget = { sets: 3, reps: 5 };

  it("counts a session where every set made its reps as a hit", () => {
    const session = readSession({
      date: "2026-01-01",
      target,
      sets: [
        { weight: 60, reps: 5, done: true },
        { weight: 60, reps: 5, done: true },
        { weight: 60, reps: 6, done: true },
      ],
    });
    expect(session.ok).toBe(true);
    expect(session.weight).toBe(60);
    expect(session.mode).toBe("reps");
    if (session.mode !== "reps") throw new Error("expected a reps session");
    expect(session.amrap).toBe(6);
    expect(session.low).toBe(5);
  });

  it("counts short reps as a miss even when the set was checked off", () => {
    const session = readSession({
      date: "2026-01-01",
      target,
      sets: [
        { weight: 60, reps: 5, done: true },
        { weight: 60, reps: 5, done: true },
        { weight: 60, reps: 3, done: true },
      ],
    });
    expect(session.ok).toBe(false);
  });

  it("counts an unchecked set as a miss — it was not performed", () => {
    const session = readSession({
      date: "2026-01-01",
      target,
      sets: [
        { weight: 60, reps: 5, done: true },
        { weight: 60, reps: 5, done: true },
        { weight: 60, reps: 0, done: false },
      ],
    });
    expect(session.ok).toBe(false);
    // The working weight is still known from the sets that counted.
    expect(session.weight).toBe(60);
  });

  it("counts fewer sets than prescribed as a miss", () => {
    const session = readSession({
      date: "2026-01-01",
      target,
      sets: [
        { weight: 60, reps: 5, done: true },
        { weight: 60, reps: 5, done: true },
      ],
    });
    expect(session.ok).toBe(false);
  });

  it("refuses to call a session a hit when nothing was prescribed", () => {
    const session = readSession({
      date: "2026-01-01",
      target: {},
      sets: [{ weight: 60, reps: 5, done: true }],
    });
    expect(session.ok).toBe(false);
  });

  it("reads a timed session by the hold, not by reps", () => {
    const timed: SessionTarget = { sets: 2, seconds: 45, mode: "time" };
    const session = readSession({
      date: "2026-01-01",
      target: timed,
      sets: [
        { seconds: 45, weight: 0, done: true },
        { seconds: 50, weight: 0, done: true },
      ],
    });
    expect(session.mode).toBe("time");
    expect(session.ok).toBe(true);
    if (session.mode !== "time") throw new Error("expected a timed session");
    expect(session.best).toBe(50);

    const short = readSession({
      date: "2026-01-02",
      target: timed,
      sets: [
        { seconds: 45, done: true },
        { seconds: 30, done: true },
      ],
    });
    expect(short.ok).toBe(false);
  });
});

describe("stallCount", () => {
  it("counts consecutive misses back from the most recent session", () => {
    expect(stallCount([{ ok: true }, { ok: true }])).toBe(0);
    expect(stallCount([{ ok: true }, { ok: false }])).toBe(1);
    expect(stallCount([{ ok: false }, { ok: false }, { ok: false }])).toBe(3);
    expect(stallCount([{ ok: false }, { ok: true }, { ok: false }])).toBe(1);
    expect(stallCount([])).toBe(0);
  });
});

describe("policyFor", () => {
  it("keeps linear progression as the default for reps work", () => {
    expect(policyFor({}, null, "reps")).toBe("linear");
  });

  it("leaves timed and cardio work alone unless asked", () => {
    expect(policyFor({ mode: "time" }, null, "time")).toBe("off");
    expect(policyFor({ mode: "cardio" }, null, "cardio")).toBe("off");
  });

  it("lets the exercise override the cycle, and the cycle override the default", () => {
    expect(policyFor({}, "greyskull", "reps")).toBe("greyskull");
    expect(policyFor({ policy: "double" }, "greyskull", "reps")).toBe("double");
  });

  it("runs a hold's reps rule as time and refuses one that makes no sense for the mode", () => {
    expect(policyFor({ mode: "time", policy: "greyskull" }, null, "time")).toBe("time");
    expect(policyFor({ mode: "cardio", policy: "linear" }, null, "cardio")).toBe("off");
    expect(POLICIES_FOR.cardio).toEqual(["off"]);
  });
});

describe("defaultIncrement", () => {
  it("gives lower-body lifts the bigger jump", () => {
    expect(defaultIncrement("kg", true)).toBe(2.5);
    expect(defaultIncrement("kg", false)).toBe(5);
  });

  it("scales to pounds", () => {
    expect(defaultIncrement("lb", true)).toBe(5);
    expect(defaultIncrement("lb", false)).toBe(10);
  });

  it("falls back to the smaller jump when nobody said which end of the body", () => {
    expect(defaultIncrement("kg")).toBe(2.5);
  });
});

describe("linear progression", () => {
  const config: ExerciseConfig = { sets: 3, reps: 5, policy: "linear" };

  it("says nothing useful before there is any history", () => {
    const p = ask([], config);
    expect(p.kind).toBe("first");
    expect(p.weight).toBeUndefined();
  });

  it("adds the increment after a clean session", () => {
    const p = ask(hist([[60, 5, 5, 5]]), config);
    expect(p.kind).toBe("up");
    expect(p.weight).toBe(62.5);
  });

  it("repeats the weight after a miss instead of advancing", () => {
    const p = ask(hist([[60, 5, 5, 3]]), config);
    expect(p.kind).toBe("hold");
    expect(p.weight).toBe(60);
  });

  it("does not advance when the last set was left unchecked", () => {
    const p = ask(hist([[60, 5, 5, null]]), config);
    expect(p.kind).toBe("hold");
    expect(p.weight).toBe(60);
  });

  it("deloads after three misses in a row, onto a loadable weight", () => {
    const p = ask(
      hist([
        [60, 5, 5, 3],
        [60, 5, 4, 4],
        [60, 5, 5, 4],
      ]),
      config,
    );
    expect(p.kind).toBe("deload");
    // 60 × 0.9 = 54 → nearest loadable 2.5 step
    expect(p.weight).toBe(55);
    expect(DELOAD_AFTER.linear).toBe(3);
  });

  it("a good session in between clears the stall", () => {
    const p = ask(
      hist([
        [60, 5, 5, 3],
        [60, 5, 5, 5],
        [60, 5, 5, 3],
      ]),
      config,
    );
    expect(p.kind).toBe("hold");
  });

  it("never deloads below one increment, however light the lift already is", () => {
    const p = ask(
      hist([
        [2.5, 1, 1, 1],
        [2.5, 1, 1, 1],
        [2.5, 1, 1, 1],
      ]),
      config,
    );
    expect(p.kind).toBe("deload");
    expect(p.weight).toBe(2.5);
  });

  it("always makes a deload actually lighter, even when rounding would not", () => {
    // 20 × 0.9 = 18 → nearest 2.5 step is 17.5, fine. 5 × 0.9 = 4.5 → nearest
    // step is 5, which is no deload at all, so it has to step down instead.
    const p = ask(
      hist([
        [5, 1, 1, 1],
        [5, 1, 1, 1],
        [5, 1, 1, 1],
      ]),
      config,
    );
    expect(p.weight).toBeLessThan(5);
  });

  it("uses the heavier step for a lower-body lift", () => {
    const p = ask(hist([[100, 5, 5, 5]]), { ...config, isUpper: false });
    expect(p.weight).toBe(105);
  });

  it("honours a per-exercise increment override", () => {
    const p = ask(hist([[60, 5, 5, 5]]), { ...config, increment: 1 });
    expect(p.weight).toBe(61);
  });

  it("works in pounds", () => {
    const p = ask(hist([[135, 5, 5, 5]]), config, "lb");
    expect(p.weight).toBe(140);
  });
});

describe("bodyweight exercises", () => {
  const config: ExerciseConfig = { sets: 3, reps: 10, policy: "linear" };
  const bw = (rows: (number | null)[][]) => hist(rows, { sets: 3, reps: 10 });

  it("never invents a weight to deload to — there is nothing to take off a push-up", () => {
    const p = ask(
      bw([
        [0, 10, 10, 8],
        [0, 10, 10, 9],
        [0, 10, 10, 8],
      ]),
      config,
    );
    expect(p.kind).toBe("hold");
    expect(p.weight).toBe(0);
    expect(p.reps).toBe(10);
  });

  it("progresses in reps instead of load after a clean session", () => {
    const p = ask(bw([[0, 10, 10, 10]]), config);
    expect(p.kind).toBe("up");
    expect(p.weight).toBe(0);
    expect(p.reps).toBe(11);
  });

  it("climbs to the ceiling one rep at a time", () => {
    const p = ask(bw([[0, 10, 10, 10]]), { ...config, repsMax: 15 });
    expect(p.kind).toBe("up");
    expect(p.reps).toBe(11);
    expect(p.sets).toBeUndefined();
  });

  it("adds a set and restarts the range once the ceiling is reached", () => {
    const at15 = hist([[0, 15, 15, 15]], { sets: 3, reps: 15 });
    const p = ask(at15, { ...config, reps: 10, repsMax: 15 });
    expect(p.kind).toBe("up");
    expect(p.sets).toBe(4);
    expect(p.reps).toBe(10);
    expect(p.weight).toBe(0);
  });

  it("goes back to the bottom of the range, not its top, when it adds a set", () => {
    // 8 to 12 reps: twelve in every set earns a fourth set and a return to eight.
    const at12 = hist([[0, 12, 12, 12]], { sets: 3, reps: 12 });
    const p = ask(at12, {
      ...config,
      policy: "double",
      reps: 12,
      repsMin: 8,
      repsMax: 12,
    });
    expect(p.kind).toBe("up");
    expect(p.sets).toBe(4);
    expect(p.reps).toBe(8);
  });

  it("starts the reps at the bottom for a set the plan already has, without another", () => {
    // 3 x 12 was clean, the review made the plan 4 x 8 to 12.
    const at12 = hist([[0, 12, 12, 12]], { sets: 3, reps: 12 });
    const p = ask(at12, {
      ...config,
      policy: "double",
      sets: 4,
      reps: 12,
      repsMin: 8,
      repsMax: 12,
    });
    expect(p.kind).toBe("up");
    expect(p.reps).toBe(8);
    expect(p.sets).toBeUndefined();
    expect(p.why).toEqual([BODYWEIGHT_NEW_SET_WHY, 4, 8]);
  });

  it("stops adding sets at the cap and says what to do instead", () => {
    // The session used as many sets as the plan has, so the set is not new.
    const at15 = hist([[0, ...Array.from({ length: MAX_BW_SETS }, () => 15)]], {
      sets: MAX_BW_SETS,
      reps: 15,
    });
    const p = ask(at15, { ...config, sets: MAX_BW_SETS, reps: 10, repsMax: 15 });
    expect(p.kind).toBe("hold");
    expect(p.sets).toBeUndefined();
    expect(p.why?.[0]).toMatch(/harder variation/);
  });

  it("leaves a belted set to the normal policies — there is a load to add now", () => {
    const belted = hist([[10, 10, 10, 10]], { sets: 3, reps: 10 });
    const p = ask(belted, { ...config, repsMax: 15 });
    expect(p.kind).toBe("up");
    expect(p.weight).toBeGreaterThan(10);
    expect(p.sets).toBeUndefined();
  });

  it("steps a unilateral total by two, so it lands on 16, 18, 20", () => {
    const at16 = hist([[0, 16, 16, 16]], { sets: 3, reps: 16 });
    expect(ask(at16, { ...config, reps: 16, perSide: true }).reps).toBe(18);
    // and by one when it is not
    expect(ask(at16, { ...config, reps: 16 }).reps).toBe(17);
  });

  it("keeps climbing reps forever when no ceiling was set", () => {
    const at30 = hist([[0, 30, 30, 30]], { sets: 3, reps: 30 });
    const p = ask(at30, config);
    expect(p.kind).toBe("up");
    expect(p.reps).toBe(31);
    expect(p.sets).toBeUndefined();
  });

  it("applies to every policy, not just linear", () => {
    for (const policy of ["linear", "greyskull", "double"] as const) {
      const p = ask(
        bw([
          [0, 10, 10, 4],
          [0, 10, 10, 4],
          [0, 10, 10, 4],
        ]),
        { ...config, policy },
      );
      expect(p.weight, policy).toBe(0);
      expect(p.kind, policy).toBe("hold");
    }
  });

  it("still adds load the moment the exercise is actually weighted", () => {
    const p = ask(hist([[10, 10, 10, 10]], { sets: 3, reps: 10 }), config);
    expect(p.kind).toBe("up");
    expect(p.weight).toBe(12.5);
  });
});

describe("Greyskull LP", () => {
  const config: ExerciseConfig = { sets: 3, reps: 5, policy: "greyskull" };

  it("advances when the final set makes the target", () => {
    const p = ask(hist([[60, 5, 5, 5]]), config);
    expect(p.kind).toBe("up");
    expect(p.weight).toBe(62.5);
  });

  it("takes a double jump when the last set doubles the target reps", () => {
    const p = ask(hist([[60, 5, 5, 10]]), config);
    expect(p.kind).toBe("up");
    expect(p.weight).toBe(65);
    expect(p.why?.[0]).toContain("double");
  });

  it("resets 10 % on the very first failure, unlike plain linear", () => {
    const p = ask(hist([[60, 5, 5, 3]]), config);
    expect(p.kind).toBe("deload");
    expect(p.weight).toBe(55);
    expect(DELOAD_AFTER.greyskull).toBe(1);
  });

  it("keeps resetting from the reduced weight, not the original", () => {
    const p = ask(
      hist([
        [60, 5, 5, 3],
        [55, 5, 5, 2],
      ]),
      config,
    );
    expect(p.kind).toBe("deload");
    // 55 × 0.9 = 49.5 → nearest loadable 2.5 step
    expect(p.weight).toBe(50);
  });
});

describe("double progression", () => {
  const config: ExerciseConfig = { sets: 3, reps: 12, repsMin: 8, policy: "double" };

  it("adds weight and drops back to the bottom of the range at the top of it", () => {
    const p = ask(hist([[40, 12, 12, 12]], { sets: 3, reps: 12 }), config);
    expect(p.kind).toBe("up");
    expect(p.weight).toBe(42.5);
    expect(p.reps).toBe(8);
  });

  it("keeps the weight and asks for one more rep while inside the range", () => {
    const p = ask(hist([[40, 10, 9, 9]], { sets: 3, reps: 12 }), config);
    expect(p.kind).toBe("hold");
    expect(p.weight).toBe(40);
    // worst set was 9 → aim for 10
    expect(p.reps).toBe(10);
  });

  it("never asks for more than the top of the range", () => {
    const p = ask(hist([[40, 12, 12, 11]], { sets: 3, reps: 12 }), config);
    expect(p.reps).toBeLessThanOrEqual(12);
  });

  it("deloads after a run of stalls and restarts at the bottom of the range", () => {
    const rows = [
      [40, 9, 9, 9],
      [40, 9, 9, 9],
      [40, 9, 9, 9],
    ];
    const p = ask(hist(rows, { sets: 3, reps: 12 }), config);
    expect(p.kind).toBe("deload");
    expect(p.reps).toBe(8);
    // 40 × 0.9 = 36 → nearest loadable 2.5 step
    expect(p.weight).toBe(35);
  });
});

describe("timed progression", () => {
  const config: ExerciseConfig = { mode: "time", sets: 2, seconds: 45, policy: "time" };
  const target: SessionTarget = { sets: 2, seconds: 45, mode: "time" };
  const timeHist = (rows: number[][]): LoggedEntry[] =>
    rows.map((row, index) => ({
      date: `2026-02-0${index + 1}`,
      target,
      sets: row.map((seconds) => ({ seconds, weight: 0, done: true })),
    }));

  it("adds time when every set went the full duration", () => {
    const p = ask(timeHist([[45, 45]]), config);
    expect(p.kind).toBe("up");
    expect(p.seconds).toBe(50);
    expect(p.weight).toBeUndefined();
  });

  it("repeats the target when a hold came up short", () => {
    const p = ask(timeHist([[45, 38]]), config);
    expect(p.kind).toBe("hold");
    expect(p.seconds).toBe(45);
  });

  it("backs the target off after a run of short sessions", () => {
    const p = ask(
      timeHist([
        [45, 30],
        [45, 32],
        [45, 31],
      ]),
      config,
    );
    expect(p.kind).toBe("deload");
    // 45 × 0.9 = 40.5 → nearest 5 s step
    expect(p.seconds).toBe(40);
  });

  it("backs off on the exercise's own step when the plan sets one", () => {
    const minute: SessionTarget = { sets: 2, seconds: 60, mode: "time" };
    const history = timeHist([
      [60, 40],
      [60, 41],
      [60, 42],
    ]).map((entry) => ({ ...entry, target: minute }));
    const p = ask(history, { ...config, seconds: 60, increment: 15 });
    expect(p.kind).toBe("deload");
    // 60 × 0.9 = 54 → on the plan's 15 s grid, not the 5 s default
    expect(p.seconds).toBe(45);
  });

  it("ignores reps history when the exercise switched to time", () => {
    const p = ask(hist([[60, 5, 5, 5]]), config);
    // no timed session yet, so no opinion
    expect(p.kind).toBe("first");
  });

  it("says nothing about the duration when neither the session nor the plan set one", () => {
    const untargeted: LoggedEntry[] = [
      { date: "2026-02-01", sets: [{ seconds: 20, done: true }] },
    ];
    const p = nextPrescription({
      entries: untargeted,
      config: { mode: "time", policy: "time" },
    });
    expect(p.kind).toBe("hold");
    // A 0 here would travel through applyPrescription and wipe the plan's hold.
    expect(p.seconds).toBeUndefined();
    expect(applyPrescription([{ seconds: 60, done: false }], p)).toEqual([
      { seconds: 60, done: false },
    ]);
  });
});

describe('policy "off"', () => {
  it("has no opinion at all", () => {
    const p = ask(hist([[60, 5, 5, 5]]), { sets: 3, reps: 5, policy: "off" });
    expect(p.kind).toBe("off");
    expect(p.weight).toBeUndefined();
  });

  it("is what cardio always gets", () => {
    expect(ask([], { mode: "cardio", sets: 1 }).kind).toBe("off");
  });
});

describe("sessionsFor", () => {
  it("skips sessions where nothing was ever checked off", () => {
    const entries: LoggedEntry[] = [
      {
        date: "2026-01-01",
        target: { sets: 1, reps: 5 },
        sets: [{ weight: 60, reps: 5, done: true }],
      },
      {
        date: "2026-01-02",
        target: { sets: 1, reps: 5 },
        sets: [{ weight: 60, reps: 0, done: false }],
      },
    ];
    expect(sessionsFor(entries).map((session) => session.date)).toEqual(["2026-01-01"]);
  });

  it("reads an entry that has no target without crashing", () => {
    const entries: LoggedEntry[] = [
      { date: "2026-01-01", sets: [{ weight: 60, reps: 5, done: true }] },
    ];
    expect(sessionsFor(entries)).toHaveLength(1);
  });
});

/*
 * History logged before CycleFit recorded a session's own targets. Reading it
 * as "missed" would tell every long-standing user to deload on their first
 * session after the engine landed.
 */
describe("history logged before targets were recorded", () => {
  const legacy = (rows: number[][]): LoggedEntry[] =>
    rows.map((row, index) => ({
      date: `2026-03-${String(index + 1).padStart(2, "0")}`,
      // no target
      sets: row.slice(1).map((reps) => ({ weight: row[0], reps, done: true })),
    }));
  const config: ExerciseConfig = { sets: 3, reps: 5, policy: "linear" };

  it("judges a targetless session against the current plan instead of calling it a miss", () => {
    const p = ask(legacy([[60, 5, 5, 5]]), config);
    expect(p.kind).toBe("up");
    expect(p.weight).toBe(62.5);
  });

  it("does not manufacture a stall out of a long clean history", () => {
    const p = ask(legacy(Array.from({ length: 11 }, () => [60, 5, 5, 5])), config);
    expect(p.kind).toBe("up");
  });

  it("still spots a genuine miss in old data", () => {
    expect(ask(legacy([[60, 5, 5, 2]]), config).kind).toBe("hold");
  });

  it("matches the weight hint shown before this engine existed", () => {
    // Old rule: every set at or above the plan's reps, with a real weight →
    // suggest a step up.
    expect(ask(legacy([[60, 5, 6, 5]]), config).weight).toBe(62.5);
    expect(ask(legacy([[60, 5, 4, 5]]), config).kind).toBe("hold");
  });
});

describe("reps-only progression (adapted for repetition_progression)", () => {
  // Not one of openGym's cases: CycleFit's repetition_progression asks for the
  // bodyweight path by name while the bar still holds a real load.
  const config: ExerciseConfig = {
    sets: 3,
    reps: 10,
    repsMax: 12,
    policy: "double",
    repsOnly: true,
  };

  it("adds a rep and keeps the weight where it was", () => {
    const p = ask(hist([[20, 10, 10, 10]], { sets: 3, reps: 10 }), config);
    expect(p).toMatchObject({ kind: "up", weight: 20, reps: 11 });
    expect(p.why?.[0]).toMatch(/^Fixed load/);
  });

  it("adds a set instead of weight at the top of the range", () => {
    const p = ask(hist([[20, 12, 12, 12]], { sets: 3, reps: 12 }), config);
    expect(p).toMatchObject({ kind: "up", weight: 20, reps: 10, sets: 4 });
  });

  it("holds at the same weight after a miss", () => {
    const p = ask(hist([[20, 10, 10, 8]], { sets: 3, reps: 10 }), config);
    expect(p).toMatchObject({ kind: "hold", weight: 20, reps: 10 });
    expect(p.why?.[0]).toMatch(/^Fixed load/);
  });

  it("asks for a harder variation, never more load, once the sets run out", () => {
    const full = { ...config, sets: MAX_BW_SETS, reps: 12 };
    const p = ask(
      hist([[20, 12, 12, 12, 12, 12, 12]], { sets: MAX_BW_SETS, reps: 12 }),
      full,
    );
    expect(p).toMatchObject({ kind: "hold", weight: 20, reps: 12 });
    expect(p.why?.[0]).not.toMatch(/add weight/);
    expect(p.why?.[0]).toMatch(/harder variation/);
  });

  it("still calls actual bodyweight work bodyweight", () => {
    const p = ask(hist([[0, 10, 10, 10]], { sets: 3, reps: 10 }), {
      sets: 3,
      reps: 10,
    });
    expect(p).toMatchObject({ kind: "up", weight: 0, reps: 11 });
    expect(p.why?.[0]).toMatch(/^Bodyweight/);
  });

  describe("a session with nothing ticked", () => {
    const untouched = (weight: number): LoggedEntry[] => [
      {
        date: "2026-01-01",
        evaluation: "graded",
        target: { sets: 3, reps: 10 },
        sets: [1, 2, 3].map(() => ({ weight, reps: 0, done: false })),
      },
    ];

    it("keeps a loaded lift at its load, with a missed-reps reason, not a bodyweight one", () => {
      const p = ask(untouched(60), { sets: 3, reps: 10 });
      expect(p).toMatchObject({ kind: "hold", weight: 60 });
      expect(p.why?.[0]).toMatch(/^Missed reps/);
    });

    it("still calls a bodyweight movement bodyweight", () => {
      const p = ask(untouched(0), { sets: 3, reps: 10 });
      expect(p).toMatchObject({ kind: "hold", weight: 0 });
      expect(p.why?.[0]).toMatch(/^Bodyweight/);
    });

    it("still calls a repsOnly exercise 'Fixed load'", () => {
      const p = ask(untouched(20), { sets: 3, reps: 10, repsOnly: true });
      expect(p).toMatchObject({ kind: "hold", weight: 20 });
      expect(p.why?.[0]).toMatch(/^Fixed load/);
    });

    it("still reads a ticked set logged at 0 as bodyweight", () => {
      const entries: LoggedEntry[] = [
        {
          date: "2026-01-01",
          evaluation: "graded",
          target: { sets: 3, reps: 10 },
          sets: [
            { weight: 0, reps: 10, done: true },
            { weight: 60, reps: 0, done: false },
            { weight: 60, reps: 0, done: false },
          ],
        },
      ];
      expect(readSession(entries[0]!).weight).toBe(0);
    });
  });

  it("calls a repsOnly exercise with logged weight 0 'Fixed load', not 'Bodyweight'", () => {
    const p = ask(hist([[0, 10, 10, 10]], { sets: 3, reps: 10 }), config);
    expect(p).toMatchObject({ kind: "up", weight: 0, reps: 11 });
    // The label should be "Fixed load" because repsOnly=true, even though weight=0
    expect(p.why?.[0]).toMatch(/^Fixed load/);
  });
});

describe("applyPrescription", () => {
  const sets = [
    { weight: 60, reps: 5, done: true },
    { weight: 60, reps: 5, done: false },
  ];

  it("rewrites only what the policy decided, and only unlogged sets", () => {
    const out = applyPrescription(sets, { policy: "linear", kind: "up", weight: 62.5 });
    expect(out[0]).toEqual({ weight: 60, reps: 5, done: true });
    expect(out[1]).toEqual({ weight: 62.5, reps: 5, done: false });
  });

  it("sets reps too when the policy has an opinion about them", () => {
    const out = applyPrescription(sets, {
      policy: "double",
      kind: "up",
      weight: 42.5,
      reps: 8,
    });
    expect(out[1]).toEqual({ weight: 42.5, reps: 8, done: false });
  });

  it('touches nothing for "off" or a first session', () => {
    expect(applyPrescription(sets, { policy: "off", kind: "off" })).toBe(sets);
    expect(applyPrescription(sets, { policy: "linear", kind: "first" })).toBe(sets);
    expect(applyPrescription(sets, null)).toBe(sets);
  });

  it("adjusts a timed set without inventing a weight", () => {
    const timed = [{ seconds: 45, weight: 0, done: false }];
    expect(
      applyPrescription(timed, { policy: "time", kind: "up", seconds: 50 }),
    ).toEqual([{ seconds: 50, weight: 0, done: false }]);
  });

  it("grows the list when the policy added a set", () => {
    const three = [
      { weight: 0, reps: 10, done: false },
      { weight: 0, reps: 10, done: false },
      { weight: 0, reps: 10, done: false },
    ];
    const out = applyPrescription(three, {
      policy: "linear",
      kind: "up",
      weight: 0,
      reps: 10,
      sets: 4,
    });
    expect(out).toHaveLength(4);
    expect(out[3]).toEqual({ weight: 0, reps: 10, done: false });
  });

  it("never shrinks a session that has already logged sets", () => {
    const out = applyPrescription(sets, {
      policy: "linear",
      kind: "up",
      weight: 60,
      sets: 1,
    });
    expect(out).toHaveLength(sets.length);
  });

  it("gives an added set the new target, not the logged seed's numbers", () => {
    const logged = [
      { weight: 20, reps: 12, done: true },
      { weight: 20, reps: 12, done: true },
      { weight: 20, reps: 12, done: true },
    ];
    const out = applyPrescription(logged, {
      policy: "double",
      kind: "up",
      weight: 20,
      reps: 10,
      sets: 4,
    });
    expect(out).toHaveLength(4);
    expect(out.slice(0, 3)).toEqual(logged);
    expect(out[3]).toEqual({ weight: 20, reps: 10, done: false });
  });

  it("grows nothing out of an empty set list", () => {
    // Adapted from openGym, which would manufacture untargeted rows here.
    const out = applyPrescription([], {
      policy: "linear",
      kind: "up",
      weight: 60,
      sets: 3,
    });
    expect(out).toEqual([]);
  });
});

describe("snap", () => {
  it("rounds to a multiple of the step, at the precision a load is stored", () => {
    expect(snap(61.3, 2.5)).toBe(62.5);
    expect(snap(61.2, 2.5)).toBe(60);
    // 0.05 granularity, not 0.1: a fine step is not coarsened.
    expect(snap(10.05, 0.05)).toBe(10.05);
    expect(snap(10.05, 0.25)).toBe(10);
  });

  it("falls back to the stored precision when there is no step", () => {
    expect(snap(12.34, 0)).toBe(12.35);
    expect(snap(12.34, -1)).toBe(12.35);
  });
});
