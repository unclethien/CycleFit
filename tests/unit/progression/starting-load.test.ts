import { describe, expect, it } from "vitest";

import {
  PAIN_HOLD_WHY,
  type HistorySession,
  type HistorySetRow,
} from "@/domain/progression/from-cyclefit";
import {
  SEED_HISTORY_MAX_AGE_DAYS,
  chooseRowHistory,
  engineTargetsOf,
  historySinceOf,
  namedSessionCount,
  seededSourceOf,
  startingLoad,
  type PlannedRowTargets,
  type RowHistory,
  type TaggedHistoryRow,
} from "@/domain/progression/starting-load";

const EXERCISE = "11111111-1111-4111-8111-111111111111";

function row(overrides: Partial<TaggedHistoryRow> = {}): TaggedHistoryRow {
  return {
    exerciseId: EXERCISE,
    sessionId: "s1",
    startedAt: "2026-08-01T10:00:00.000Z",
    setNumber: 1,
    isWarmup: false,
    completed: true,
    loadKg: "60.00",
    addedLoadKg: null,
    assistedLoadKg: null,
    reps: 12,
    durationSeconds: null,
    painFlag: false,
    sameDay: true,
    ...overrides,
  };
}

/** A session of `weightKg` where every set reached `reps`. */
function session(
  id: string,
  startedAt: string,
  weightKg: string,
  reps = 12,
  extra: Partial<HistorySetRow> = {},
): HistorySession {
  return {
    sessionId: id,
    performedAt: startedAt,
    painFlag: extra.painFlag ?? false,
    sets: [1, 2, 3].map((setNumber) =>
      row({
        sessionId: id,
        startedAt,
        setNumber,
        loadKg: weightKg,
        reps,
        ...extra,
      }),
    ),
  };
}

const sameDay = (...sessions: HistorySession[]): RowHistory => ({
  source: "same_day",
  sessions,
});

const doubleProgression: PlannedRowTargets = {
  sets: 3,
  repMin: 8,
  repMax: 12,
  targetDurationSeconds: null,
  progressionStrategy: "double_progression",
};
const barbell = { modality: "strength" as const, targetMuscleSlugs: ["chest"] };

const input = (
  overrides: Partial<Parameters<typeof startingLoad>[0]> = {},
): Parameters<typeof startingLoad>[0] => ({
  row: doubleProgression,
  facts: barbell,
  unit: "kg",
  ...overrides,
});

describe("startingLoad", () => {
  it("steps up from one same-day session that reached the top of the range", () => {
    expect(
      startingLoad(input(), sameDay(session("a", "2026-08-01T10:00:00Z", "60.00"))),
    ).toEqual({ weight: 62.5, source: "same_day", sessions: 1 });
  });

  it("reads the newest of two and of three sessions", () => {
    const first = session("a", "2026-08-01T10:00:00Z", "60.00");
    const second = session("b", "2026-08-08T10:00:00Z", "62.50");
    const third = session("c", "2026-08-15T10:00:00Z", "65.00");

    expect(startingLoad(input(), sameDay(first, second))).toMatchObject({
      weight: 65,
      sessions: 2,
    });
    expect(startingLoad(input(), sameDay(first, second, third))).toMatchObject({
      weight: 67.5,
      sessions: 3,
    });
  });

  it("holds the weight when the last session fell short of the range", () => {
    expect(
      startingLoad(input(), sameDay(session("a", "2026-08-01T10:00:00Z", "60.00", 10))),
    ).toMatchObject({ weight: 60 });
  });

  it("never counts a warm-up set toward the load or the session count", () => {
    const warmupOnly: HistorySession = {
      sessionId: "w",
      performedAt: "2026-08-08T10:00:00Z",
      painFlag: false,
      sets: [
        row({
          sessionId: "w",
          startedAt: "2026-08-08T10:00:00Z",
          isWarmup: true,
          loadKg: "20.00",
        }),
      ],
    };
    const real = session("a", "2026-08-01T10:00:00Z", "60.00");

    expect(startingLoad(input(), sameDay(real, warmupOnly))).toMatchObject({
      weight: 62.5,
      sessions: 1,
    });
  });

  it("is null when nothing was performed, never a made-up number", () => {
    expect(startingLoad(input(), undefined)).toBeNull();
    expect(startingLoad(input(), sameDay())).toBeNull();
  });

  it("holds after pain instead of progressing", () => {
    const clean = session("a", "2026-08-01T10:00:00Z", "60.00");
    const hurt = session("b", "2026-08-08T10:00:00Z", "62.50", 12, {
      painFlag: true,
    });

    const result = startingLoad(input(), sameDay(clean, hurt));

    // The target the engine had before the session that hurt, held.
    expect(result).toMatchObject({ weight: 62.5, sessions: 2 });
    expect(PAIN_HOLD_WHY).toContain("Pain was flagged");
  });

  it("keeps the source it was handed, and names any-day history as such", () => {
    expect(
      startingLoad(input(), {
        source: "any_day",
        sessions: [session("a", "2026-08-01T10:00:00Z", "60.00")],
      }),
    ).toMatchObject({ source: "any_day", weight: 62.5 });
  });

  it("works in the lifter's own unit", () => {
    // 60 kg is 132.3 lb; a chest lift steps 5 lb, then snaps to 135.
    expect(
      startingLoad(
        input({ unit: "lb" }),
        sameDay(session("a", "2026-08-01T10:00:00Z", "60.00")),
      ),
    ).toMatchObject({ weight: 135 });
  });

  it.each(["bodyweight", "timed", "isometric", "distance", "cardio"] as const)(
    "never seeds a %s exercise, which logs no load",
    (modality) => {
      expect(
        startingLoad(
          input({ facts: { modality, targetMuscleSlugs: [] } }),
          sameDay(session("a", "2026-08-01T10:00:00Z", "60.00")),
        ),
      ).toBeNull();
    },
  );

  it.each(["percentage_based", "training_max", "wave_531"])(
    "leaves a %s row for its own maximum to set",
    (progressionStrategy) => {
      expect(
        startingLoad(
          input({ row: { ...doubleProgression, progressionStrategy } }),
          sameDay(session("a", "2026-08-01T10:00:00Z", "60.00")),
        ),
      ).toBeNull();
    },
  );

  it("leaves a row with progression switched off, which prescribes no weight", () => {
    expect(
      startingLoad(
        input({ row: { ...doubleProgression, progressionStrategy: "manual" } }),
        sameDay(session("a", "2026-08-01T10:00:00Z", "60.00")),
      ),
    ).toBeNull();
  });

  it("leaves a row whose sets follow their own sequence", () => {
    const plannedSets = {
      version: 1,
      items: [
        { setNumber: 1, role: "warmup", reps: 10, durationSeconds: null, tempo: null },
        { setNumber: 2, role: "working", reps: 8, durationSeconds: null, tempo: null },
      ],
    };
    expect(
      startingLoad(
        input({ row: { ...doubleProgression, plannedSets } }),
        sameDay(session("a", "2026-08-01T10:00:00Z", "60.00")),
      ),
    ).toBeNull();
  });
});

describe("chooseRowHistory", () => {
  it("prefers the same-named days when they performed the exercise", () => {
    const rows = [
      ...session("pull", "2026-08-08T10:00:00Z", "60.00").sets.map((set) => ({
        ...set,
        sameDay: true,
      })),
      ...session("legs", "2026-08-10T10:00:00Z", "80.00").sets.map((set) => ({
        ...set,
        sameDay: false,
      })),
    ];

    const chosen = chooseRowHistory(rows).get(EXERCISE);

    expect(chosen?.source).toBe("same_day");
    expect(chosen?.sessions.map((entry) => entry.sessionId)).toEqual(["pull"]);
  });

  it("falls back to every day when no same-named session performed it", () => {
    const rows = [
      ...session("legs", "2026-08-10T10:00:00Z", "80.00").sets.map((set) => ({
        ...set,
        sameDay: false,
      })),
      // A same-named day that carried the exercise but left every set blank.
      row({
        sessionId: "pull",
        startedAt: "2026-08-12T10:00:00Z",
        completed: false,
        sameDay: true,
      }),
    ];

    const chosen = chooseRowHistory(rows).get(EXERCISE);

    expect(chosen?.source).toBe("any_day");
    expect(chosen?.sessions.map((entry) => entry.sessionId)).toContain("legs");
  });

  const tagged = (
    id: string,
    startedAt: string,
    weight: string,
    sameDay: boolean,
    painFlag = false,
  ) =>
    session(id, startedAt, weight, 12, { painFlag }).sets.map((set) => ({
      ...set,
      sameDay,
    }));

  it("carries a newer other-named day's pain flag onto the same-day history", () => {
    const rows = [
      ...tagged("upper-a", "2026-08-03T10:00:00Z", "60.00", true),
      ...tagged("upper-b", "2026-08-06T10:00:00Z", "80.00", false, true),
    ];

    const chosen = chooseRowHistory(rows).get(EXERCISE);

    expect(chosen?.source).toBe("same_day");
    expect(chosen?.sessions.map((entry) => entry.sessionId)).toEqual([
      "upper-a",
      "upper-b",
    ]);
    expect(chosen?.carriedPain).toBe(true);
    // The carried session is not one of the named days.
    expect(namedSessionCount(chosen!)).toBe(1);
    // The engine holds the target it had before that session, from the same-day sessions only.
    expect(startingLoad(input(), chosen)).toMatchObject({
      weight: 62.5,
      source: "same_day",
      sessions: 1,
    });
  });

  it("carries pain only: a newer other-named day without it changes nothing", () => {
    const rows = [
      ...tagged("upper-a", "2026-08-03T10:00:00Z", "60.00", true),
      ...tagged("upper-b", "2026-08-06T10:00:00Z", "80.00", false),
    ];

    const chosen = chooseRowHistory(rows).get(EXERCISE);

    expect(chosen?.sessions.map((entry) => entry.sessionId)).toEqual(["upper-a"]);
    expect(chosen?.carriedPain).toBeUndefined();
  });

  it("does not carry an older other-named day's pain past a newer same-day session", () => {
    const rows = [
      ...tagged("upper-b", "2026-08-03T10:00:00Z", "80.00", false, true),
      ...tagged("upper-a", "2026-08-06T10:00:00Z", "60.00", true),
    ];

    const chosen = chooseRowHistory(rows).get(EXERCISE);

    expect(chosen?.sessions.map((entry) => entry.sessionId)).toEqual(["upper-a"]);
  });

  it("has no entry for an exercise nothing performed", () => {
    expect(chooseRowHistory([row({ completed: false })]).has(EXERCISE)).toBe(false);
  });
});

describe("the history window", () => {
  it("reaches back exactly the seeding cutoff from the clock it is given", () => {
    const now = new Date("2026-10-15T12:00:00Z");

    expect(SEED_HISTORY_MAX_AGE_DAYS).toBe(42);
    expect(historySinceOf(now).toISOString()).toBe("2026-09-03T12:00:00.000Z");
  });
});

describe("engineTargetsOf", () => {
  it("lets a uniform per-set target stand in for the row's range", () => {
    const plannedSets = {
      version: 1,
      items: [
        { setNumber: 1, role: "working", reps: 6, durationSeconds: null, tempo: null },
        { setNumber: 2, role: "working", reps: 6, durationSeconds: null, tempo: null },
      ],
    };

    expect(engineTargetsOf({ ...doubleProgression, plannedSets })).toMatchObject({
      repMin: 6,
      repMax: 6,
    });
    expect(engineTargetsOf(doubleProgression)).toMatchObject({
      repMin: 8,
      repMax: 12,
    });
  });
});

describe("seededSourceOf", () => {
  it("maps a history source onto the stored column value", () => {
    expect(seededSourceOf("same_day")).toBe("seeded_same_day");
    expect(seededSourceOf("any_day")).toBe("seeded_any_day");
  });
});
