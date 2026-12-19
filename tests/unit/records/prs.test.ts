import { describe, expect, it } from "vitest";

import { estimateSetE1rm, type RecordSet } from "@/domain/records/e1rm";
import {
  beats,
  RECORD_CATEGORIES,
  recordCandidates,
  recordModeFor,
  type RecordCandidate,
} from "@/domain/records/prs";
import { sessionModeFor } from "@/domain/progression/from-cyclefit";
import { exerciseModality } from "@/server/db/schema/exercises";
import { personalRecordCategory } from "@/server/db/schema/reviews";

/**
 * Which records a session offers, and what beats a stored one.
 *
 * Two of these tests are pins rather than behaviour: the category tuple and the
 * modality mapping are restated inside the pure domain (which cannot import
 * Drizzle, and cannot value-import the engine's adapter under Node), so the
 * suite is what keeps them equal to the Postgres enum and to `sessionModeFor`.
 * Everything else is hand-computed from the sets written out in each case.
 */

function set(overrides: Partial<RecordSet> = {}): RecordSet {
  return {
    setLogId: "set-1",
    isWarmup: false,
    completed: true,
    achievedAt: "2026-08-25T18:10:00Z",
    loadKg: null,
    addedLoadKg: null,
    assistedLoadKg: null,
    reps: null,
    durationSeconds: null,
    distanceM: null,
    ...overrides,
  };
}

function candidate(
  category: RecordCandidate["category"],
  value: number,
  secondaryValue: number | null = null,
): RecordCandidate {
  return {
    category,
    value,
    secondaryValue,
    setLogId: "set-1",
    achievedAt: new Date("2026-08-25T18:10:00Z"),
  };
}

/** The candidate of one category, or undefined when none was offered. */
function pick(
  candidates: RecordCandidate[],
  category: RecordCandidate["category"],
): RecordCandidate | undefined {
  return candidates.find((entry) => entry.category === category);
}

describe("the vocabulary of records", () => {
  it("lists exactly the categories the column enforces, in the same order", () => {
    expect([...RECORD_CATEGORIES]).toEqual([...personalRecordCategory.enumValues]);
  });

  it("maps every modality the way the progression engine does", () => {
    for (const modality of exerciseModality.enumValues) {
      expect(recordModeFor(modality), modality).toBe(sessionModeFor(modality));
    }
  });
});

describe("candidates from a session of loaded work", () => {
  // 100 kg × 5, 105 kg × 3, 100 kg × 8 — the middle set is the heaviest and
  // the last one is the best estimate: 100 × (1 + 8/30) = 126.666… → 126.7,
  // against 116.7 and 105 × (1 + 3/30) = 115.5.
  const sets = [
    set({ setLogId: "set-1", loadKg: "100.00", reps: 5 }),
    set({ setLogId: "set-2", loadKg: "105.00", reps: 3 }),
    set({ setLogId: "set-3", loadKg: "100.00", reps: 8 }),
  ];

  const candidates = recordCandidates("strength", sets);

  it("offers the three loaded categories and nothing else", () => {
    expect(candidates.map((entry) => entry.category)).toEqual([
      "highest_load",
      "highest_e1rm",
      "most_reps_at_load",
    ]);
  });

  it("takes the heaviest set as the load record", () => {
    expect(pick(candidates, "highest_load")).toMatchObject({
      value: 105,
      secondaryValue: null,
      setLogId: "set-2",
    });
  });

  it("qualifies the rep record with the load it was set at", () => {
    // Load decides first, so the triple at 105 wins over the eight at 100.
    expect(pick(candidates, "most_reps_at_load")).toMatchObject({
      value: 3,
      secondaryValue: 105,
      setLogId: "set-2",
    });
  });

  it("takes the best estimate of the session", () => {
    expect(pick(candidates, "highest_e1rm")).toMatchObject({
      value: 126.7,
      secondaryValue: null,
      setLogId: "set-3",
    });
  });

  it("carries the instant the winning set was ticked", () => {
    expect(pick(candidates, "highest_load")?.achievedAt).toEqual(
      new Date("2026-08-25T18:10:00Z"),
    );
  });
});

describe("candidates from bodyweight work", () => {
  it("reads the added load, and offers nothing for an unweighted set", () => {
    const weighted = recordCandidates("bodyweight", [
      set({ setLogId: "set-1", addedLoadKg: "10.00", reps: 8 }),
    ]);

    // 10 × (1 + 8/30) = 12.666… → 12.7
    expect(pick(weighted, "highest_load")?.value).toBe(10);
    expect(pick(weighted, "highest_e1rm")?.value).toBe(12.7);
    expect(pick(weighted, "most_reps_at_load")).toMatchObject({
      value: 8,
      secondaryValue: 10,
    });

    expect(recordCandidates("bodyweight", [set({ reps: 12 })])).toEqual([]);
  });
});

describe("candidates from assisted work", () => {
  // 45.36 kg of help for 10 reps, then 36.29 kg (80 lb) for 8, then 36.29 kg
  // again for 10, then a lighter-help single that is not a rep of work.
  const sets = [
    set({ setLogId: "set-1", assistedLoadKg: "45.36", reps: 10 }),
    set({ setLogId: "set-2", assistedLoadKg: "36.29", reps: 8 }),
    set({ setLogId: "set-3", assistedLoadKg: "36.29", reps: 10 }),
    set({ setLogId: "set-4", assistedLoadKg: "27.22", reps: null }),
  ];

  const candidates = recordCandidates("strength", sets);

  it("offers least assistance and no load-based category", () => {
    expect(candidates.map((entry) => entry.category)).toEqual(["least_assistance"]);
  });

  it("takes the lowest assistance, and on a tie the most reps", () => {
    expect(pick(candidates, "least_assistance")).toMatchObject({
      value: 36.29,
      secondaryValue: 10,
      setLogId: "set-3",
    });
  });

  it("keeps the earlier set when assistance and reps are both equal", () => {
    const tied = recordCandidates("bodyweight", [
      set({ setLogId: "set-1", assistedLoadKg: "36.29", reps: 10 }),
      set({ setLogId: "set-2", assistedLoadKg: "36.29", reps: 10 }),
    ]);
    expect(pick(tied, "least_assistance")?.setLogId).toBe("set-1");
  });

  it("ignores warm-ups and unticked sets", () => {
    expect(
      recordCandidates("strength", [
        set({ assistedLoadKg: "20.00", reps: 10, isWarmup: true }),
        set({ assistedLoadKg: "20.00", reps: 10, completed: false }),
      ]),
    ).toEqual([]);
  });

  it("offers nothing when external load was also on the set", () => {
    // Net of the help this is still a load, so it is a load record and not a
    // least-assistance one.
    const loaded = recordCandidates("strength", [
      set({ loadKg: "100.00", assistedLoadKg: "20.00", reps: 5 }),
      set({ addedLoadKg: "10.00", assistedLoadKg: "20.00", reps: 5 }),
    ]);
    expect(pick(loaded, "least_assistance")).toBeUndefined();
  });

  it("never offers a load record or an estimate for an assisted set", () => {
    const only = recordCandidates("strength", [
      set({ assistedLoadKg: "45.36", reps: 10 }),
    ]);
    expect(pick(only, "highest_load")).toBeUndefined();
    expect(pick(only, "highest_e1rm")).toBeUndefined();
    expect(pick(only, "most_reps_at_load")).toBeUndefined();
  });

  it("is not read from a plain bodyweight set", () => {
    expect(recordCandidates("bodyweight", [set({ reps: 12 })])).toEqual([]);
  });
});

describe("candidates from a held position", () => {
  it("takes the longest hold and offers no loaded category", () => {
    const candidates = recordCandidates("isometric", [
      set({ setLogId: "set-1", durationSeconds: 60 }),
      set({ setLogId: "set-2", durationSeconds: 90 }),
    ]);

    expect(candidates.map((entry) => entry.category)).toEqual(["longest_duration"]);
    expect(candidates[0]).toMatchObject({ value: 90, setLogId: "set-2" });
  });

  it("keeps the longest hold whatever weight a shorter one carried", () => {
    // 40 s at +10 kg against 50 s with nothing: the record is the 50 s, and the
    // added weight makes no weight or 1RM record of its own.
    const sets = [
      set({ setLogId: "set-1", durationSeconds: 40, addedLoadKg: "10.00", reps: null }),
      set({ setLogId: "set-2", durationSeconds: 50, reps: null }),
    ];
    const candidates = recordCandidates("isometric", sets);

    expect(candidates.map((entry) => entry.category)).toEqual(["longest_duration"]);
    expect(candidates[0]).toMatchObject({ value: 50, setLogId: "set-2" });
    expect(sets.map(estimateSetE1rm)).toEqual([null, null]);
  });

  it("stays a hold even if a load and reps somehow reached the row", () => {
    // The modality decides which categories exist; stray measurements from a
    // mis-typed client do not turn a plank into a lift.
    const candidates = recordCandidates("timed", [
      set({ durationSeconds: 45, loadKg: "100.00", reps: 5 }),
    ]);

    expect(candidates.map((entry) => entry.category)).toEqual(["longest_duration"]);
  });
});

describe("candidates from distance work", () => {
  // 5 km in 25:00 is 300 s/km; 3 km in 14:00 is 280 s/km — the shorter run is
  // the faster pace and the longer one is the distance record.
  const candidates = recordCandidates("cardio", [
    set({ setLogId: "set-1", distanceM: "5000.00", durationSeconds: 1500 }),
    set({ setLogId: "set-2", distanceM: "3000.00", durationSeconds: 840 }),
  ]);

  it("takes the longest distance", () => {
    expect(pick(candidates, "longest_distance")).toMatchObject({
      value: 5000,
      setLogId: "set-1",
    });
  });

  it("takes the lowest seconds per kilometre as the fastest pace", () => {
    expect(pick(candidates, "fastest_pace")).toMatchObject({
      value: 280,
      setLogId: "set-2",
    });
  });

  it("offers no pace when the interval was not timed", () => {
    const untimed = recordCandidates("cardio", [set({ distanceM: "4000.00" })]);

    expect(untimed.map((entry) => entry.category)).toEqual(["longest_distance"]);
  });

  it("offers nothing for a row with no distance", () => {
    expect(recordCandidates("cardio", [set({ durationSeconds: 600 })])).toEqual([]);
  });
});

describe("a session that set nothing", () => {
  it("offers no candidate for warm-ups, unticked rows or no sets at all", () => {
    expect(
      recordCandidates("strength", [
        set({ loadKg: "100.00", reps: 5, isWarmup: true }),
        set({ loadKg: "100.00", reps: 5, completed: false }),
      ]),
    ).toEqual([]);
    expect(recordCandidates("strength", [])).toEqual([]);
  });

  it("keeps the earlier set when two are equal", () => {
    const candidates = recordCandidates("strength", [
      set({ setLogId: "set-1", loadKg: "100.00", reps: 5 }),
      set({ setLogId: "set-2", loadKg: "100.00", reps: 5 }),
    ]);

    expect(pick(candidates, "highest_load")?.setLogId).toBe("set-1");
    expect(pick(candidates, "highest_e1rm")?.setLogId).toBe("set-1");
  });
});

describe("beating a stored record", () => {
  it("takes any candidate when nothing is stored", () => {
    expect(beats(null, candidate("highest_load", 60))).toBe(true);
    expect(beats(undefined, candidate("fastest_pace", 600))).toBe(true);
  });

  it("needs more than the stored value, and a tie does not replace", () => {
    for (const category of [
      "highest_load",
      "highest_e1rm",
      "longest_duration",
      "longest_distance",
    ] as const) {
      expect(
        beats({ value: 100, secondaryValue: null }, candidate(category, 101)),
      ).toBe(true);
      expect(
        beats({ value: 100, secondaryValue: null }, candidate(category, 100)),
      ).toBe(false);
      expect(beats({ value: 100, secondaryValue: null }, candidate(category, 99))).toBe(
        false,
      );
    }
  });

  it("reads a faster pace as a lower number", () => {
    const stored = { value: 300, secondaryValue: null };

    expect(beats(stored, candidate("fastest_pace", 280))).toBe(true);
    expect(beats(stored, candidate("fastest_pace", 300))).toBe(false);
    expect(beats(stored, candidate("fastest_pace", 320))).toBe(false);
  });

  it("reads less assistance as better, then more reps at the same assistance", () => {
    const stored = { value: 36.29, secondaryValue: 8 };

    expect(beats(stored, candidate("least_assistance", 31.75, 3))).toBe(true);
    expect(beats(stored, candidate("least_assistance", 36.29, 9))).toBe(true);
    expect(beats(stored, candidate("least_assistance", 36.29, 8))).toBe(false);
    expect(beats(stored, candidate("least_assistance", 36.29, 5))).toBe(false);
    expect(beats(stored, candidate("least_assistance", 45.36, 20))).toBe(false);
  });

  it("weighs load before reps for the rep record", () => {
    const stored = { value: 8, secondaryValue: 100 };

    // Heavier at fewer reps still wins; the same weight needs more reps; and a
    // rep PR at a lighter load is a different record, not this one.
    expect(beats(stored, candidate("most_reps_at_load", 3, 105))).toBe(true);
    expect(beats(stored, candidate("most_reps_at_load", 9, 100))).toBe(true);
    expect(beats(stored, candidate("most_reps_at_load", 8, 100))).toBe(false);
    expect(beats(stored, candidate("most_reps_at_load", 20, 95))).toBe(false);
  });
});
