import { describe, expect, it } from "vitest";

import { formatTarget, planRepRange, plannedTarget } from "@/lib/workouts/target-copy";

/**
 * One writer for a target, whatever screen shows it. The compact form is the
 * line a row or a header prints, the full form the same target in a sentence,
 * and the spoken form what a screen reader says for the compact one.
 */

describe("formatTarget, compact", () => {
  it("writes sets and reps with the multiplication sign and spaces", () => {
    expect(formatTarget({ sets: 3, reps: 8 }, "kg")).toBe("3 × 8");
  });

  it("writes a range with an en dash, and an open end in words", () => {
    expect(formatTarget({ sets: 3, reps: { min: 8, max: 12 } }, "kg")).toBe("3 × 8–12");
    expect(formatTarget({ sets: 3, reps: { min: 8, max: 8 } }, "kg")).toBe("3 × 8");
    expect(formatTarget({ sets: 3, reps: { min: 8, max: null } }, "kg")).toBe("3 × 8+");
    expect(formatTarget({ sets: 3, reps: { min: null, max: 12 } }, "kg")).toBe(
      "3 × up to 12",
    );
  });

  it("writes time and distance with the unit after a space", () => {
    expect(formatTarget({ sets: 3, seconds: 45 }, "kg")).toBe("3 × 45 s");
    expect(formatTarget({ sets: 4, metres: 400 }, "kg")).toBe("4 × 400 m");
  });

  it("writes the load in the unit it is shown in", () => {
    expect(formatTarget({ sets: 4, reps: 8, load: 102.5 }, "kg")).toBe(
      "4 × 8 · 102.5 kg",
    );
    expect(formatTarget({ sets: 4, reps: 8, load: 135 }, "lb")).toBe("4 × 8 · 135 lb");
  });

  it("writes no unit when there is no load", () => {
    expect(formatTarget({ sets: 3, reps: 10, load: null }, "lb")).toBe("3 × 10");
    expect(formatTarget({ sets: 3, reps: 10, load: 0 }, "lb")).toBe("3 × 10");
  });

  it("writes added and assisted load beside a bodyweight target", () => {
    expect(formatTarget({ sets: 3, reps: 8, addedLoad: 10 }, "kg")).toBe(
      "3 × 8 · +10 kg",
    );
    expect(formatTarget({ sets: 3, reps: 8, assistedLoad: 20 }, "lb")).toBe(
      "3 × 8 · 20 lb assistance",
    );
  });

  it("names one-sided work as each side, after the load", () => {
    expect(formatTarget({ sets: 3, reps: 8, load: 12, eachSide: true }, "kg")).toBe(
      "3 × 8 · 12 kg · each side",
    );
  });

  it("names a set count alone, and an amount alone", () => {
    expect(formatTarget({ sets: 3 }, "kg")).toBe("3 sets");
    expect(formatTarget({ sets: 1 }, "kg")).toBe("1 set");
    expect(formatTarget({ reps: 8, load: 60 }, "kg")).toBe("8 reps · 60 kg");
    expect(formatTarget({ reps: { min: 8, max: 12 } }, "kg")).toBe("8–12 reps");
    expect(formatTarget({ seconds: 45 }, "kg")).toBe("45 s");
  });

  it("writes a ladder set by set, the unit once when every step shares it", () => {
    const steps = [15, 12, 10, 10].map((reps) => ({ reps, seconds: null }));
    expect(formatTarget({ steps }, "kg")).toBe("15 / 12 / 10 / 10 reps");
    const holds = [45, 45, 30].map((seconds) => ({ reps: null, seconds }));
    expect(formatTarget({ steps: holds }, "kg")).toBe("45 / 45 / 30 s");
    const mixed = [
      { reps: 10, seconds: null },
      { reps: null, seconds: 30 },
    ];
    expect(formatTarget({ steps: mixed }, "kg")).toBe("10 reps / 30 s");
  });

  it("names warm-up sets as a count after the working sets", () => {
    expect(formatTarget({ sets: 3, reps: 8, warmups: 1 }, "kg")).toBe(
      "3 × 8 · 1 warm-up set",
    );
    expect(formatTarget({ sets: 3, reps: 8, warmups: 2 }, "kg")).toBe(
      "3 × 8 · 2 warm-up sets",
    );
  });

  it("is null when the target names nothing", () => {
    expect(formatTarget({}, "kg")).toBeNull();
    expect(formatTarget({ sets: null, reps: null, load: null }, "kg")).toBeNull();
  });
});

describe("formatTarget, full and spoken", () => {
  it("says sets of reps at a load, as the screen reader hears it", () => {
    const target = { sets: 3, reps: { min: 8, max: 12 }, load: 60 };
    expect(formatTarget(target, "kg", "spoken")).toBe(
      "3 sets of 8 to 12 at 60 kilograms",
    );
    expect(formatTarget(target, "kg", "full")).toBe("3 sets of 8–12 at 60 kg");
    expect(formatTarget({ ...target, load: 135 }, "lb", "spoken")).toBe(
      "3 sets of 8 to 12 at 135 pounds",
    );
  });

  it("says one set, one unit and one second in the singular", () => {
    expect(formatTarget({ sets: 1, seconds: 1, load: 1 }, "kg", "spoken")).toBe(
      "1 set of 1 second at 1 kilogram",
    );
  });

  it("says a tempo after what it is the tempo of, and names it when alone", () => {
    expect(formatTarget({ sets: 3, reps: 8, tempo: "3010" }, "kg", "spoken")).toBe(
      "3 sets of 8 at tempo 3 0 1 0",
    );
    expect(formatTarget({ tempo: "30X0" }, "kg", "spoken")).toBe("Tempo 3 0 X 0");
    expect(formatTarget({ tempo: "30X0" }, "kg")).toBe("Tempo 30X0");
  });

  it("says one rep in the singular, with no set count too", () => {
    expect(formatTarget({ reps: 1, load: 140 }, "kg")).toBe("1 rep · 140 kg");
    expect(formatTarget({ reps: 1, load: 140 }, "kg", "spoken")).toBe(
      "1 rep at 140 kilograms",
    );
    expect(formatTarget({ reps: { min: 1, max: 1 } }, "kg", "full")).toBe("1 rep");
    expect(formatTarget({ reps: 2 }, "kg")).toBe("2 reps");
  });

  it("says time, distance and open ranges in words", () => {
    expect(formatTarget({ sets: 3, seconds: 45 }, "kg", "spoken")).toBe(
      "3 sets of 45 seconds",
    );
    expect(formatTarget({ sets: 3, seconds: 45 }, "kg", "full")).toBe("3 sets of 45 s");
    expect(formatTarget({ sets: 4, metres: 400 }, "kg", "spoken")).toBe(
      "4 sets of 400 metres",
    );
    expect(formatTarget({ sets: 3, reps: { min: 8, max: null } }, "kg", "spoken")).toBe(
      "3 sets of 8 or more",
    );
    expect(formatTarget({ sets: 3, reps: { min: null, max: 12 } }, "kg", "full")).toBe(
      "3 sets of up to 12",
    );
  });

  it("says added load, assistance, one-sided work and warm-ups", () => {
    expect(formatTarget({ sets: 3, reps: 8, addedLoad: 10 }, "kg", "spoken")).toBe(
      "3 sets of 8 with 10 kilograms added",
    );
    expect(formatTarget({ sets: 3, reps: 8, assistedLoad: 20 }, "lb", "full")).toBe(
      "3 sets of 8 with 20 lb assistance",
    );
    expect(formatTarget({ sets: 3, reps: 8, eachSide: true }, "kg", "spoken")).toBe(
      "3 sets of 8, each side",
    );
    expect(formatTarget({ sets: 3, reps: 8, warmups: 1 }, "kg", "spoken")).toBe(
      "3 sets of 8, after 1 warm-up set",
    );
  });

  it("says a ladder as a list", () => {
    const steps = [15, 12, 10, 10].map((reps) => ({ reps, seconds: null }));
    expect(formatTarget({ steps, load: 60 }, "kg", "spoken")).toBe(
      "4 sets: 15, 12, 10 and 10 reps at 60 kilograms",
    );
    expect(formatTarget({ steps }, "kg", "full")).toBe(
      "4 sets: 15, 12, 10 and 10 reps",
    );
  });

  it("says a load alone and an amount alone", () => {
    expect(formatTarget({ load: 60 }, "kg", "spoken")).toBe("60 kilograms");
    expect(formatTarget({ reps: 8 }, "kg", "full")).toBe("8 reps");
  });
});

describe("plannedTarget", () => {
  const row = {
    sets: 4,
    repMin: 10,
    repMax: 15,
    targetLoadKg: null,
    targetAssistedLoadKg: null,
    targetDurationSeconds: null,
    plannedSets: null,
  };

  it("reads a plan row's sets, range and load in the user's unit", () => {
    expect(formatTarget(plannedTarget(row, "kg"), "kg")).toBe("4 × 10–15");
    expect(formatTarget(plannedTarget({ ...row, targetLoadKg: 60 }, "lb"), "lb")).toBe(
      "4 × 10–15 · 132.3 lb",
    );
    expect(
      formatTarget(plannedTarget({ ...row, targetLoadKg: "61.23" }, "kg"), "kg"),
    ).toBe("4 × 10–15 · 61.23 kg");
  });

  it("reads a timed row as a hold", () => {
    const timed = { ...row, repMin: null, repMax: null, targetDurationSeconds: 45 };
    expect(formatTarget(plannedTarget(timed, "kg"), "kg")).toBe("4 × 45 s");
  });

  it("reads a row with no target as its set count", () => {
    const bare = { ...row, repMin: null, repMax: null };
    expect(formatTarget(plannedTarget(bare, "kg"), "kg")).toBe("4 sets");
  });

  it("reads set-by-set targets as a ladder and warm-ups as a count", () => {
    const ladder = {
      ...row,
      plannedSets: {
        version: 1 as const,
        items: [
          {
            setNumber: 1,
            role: "warmup" as const,
            reps: 12,
            durationSeconds: null,
            tempo: null,
          },
          ...[15, 12, 10, 10].map((reps, index) => ({
            setNumber: index + 2,
            role: "working" as const,
            reps,
            durationSeconds: null,
            tempo: null,
          })),
        ],
      },
    };
    expect(formatTarget(plannedTarget(ladder, "kg"), "kg")).toBe(
      "15 / 12 / 10 / 10 reps · 1 warm-up set",
    );
  });

  it("reads set-by-set targets that agree as one", () => {
    const same = {
      ...row,
      plannedSets: {
        version: 1 as const,
        items: [1, 2, 3].map((setNumber) => ({
          setNumber,
          role: "working" as const,
          reps: 8,
          durationSeconds: null,
          tempo: null,
        })),
      },
    };
    expect(formatTarget(plannedTarget(same, "kg"), "kg")).toBe("3 × 8");
  });

  it("names one-sided work when asked", () => {
    expect(formatTarget(plannedTarget(row, "kg", { eachSide: true }), "kg")).toBe(
      "4 × 10–15 · each side",
    );
  });

  it("names a tempo every set shares once, and a tempo of its own per set", () => {
    const item = (setNumber: number, reps: number, tempo: string) => ({
      setNumber,
      role: "working" as const,
      reps,
      durationSeconds: null,
      tempo,
    });
    const shared = {
      ...row,
      plannedSets: {
        version: 1 as const,
        items: [item(1, 8, "3010"), item(2, 8, "3010")],
      },
    };
    expect(formatTarget(plannedTarget(shared, "kg"), "kg")).toBe("2 × 8 · Tempo 3010");
    expect(formatTarget(plannedTarget(shared, "kg"), "kg", "spoken")).toBe(
      "2 sets of 8 at tempo 3 0 1 0",
    );
    const own = {
      ...row,
      plannedSets: {
        version: 1 as const,
        items: [item(1, 8, "3010"), item(2, 6, "2010")],
      },
    };
    expect(formatTarget(plannedTarget(own, "kg"), "kg")).toBe(
      "8 reps @ 3010 / 6 reps @ 2010",
    );
  });

  it("keeps the working sets' tempo when the warm-ups have none", () => {
    const warmup = {
      setNumber: 1,
      role: "warmup" as const,
      reps: 8,
      durationSeconds: null,
      tempo: null,
    };
    const warmed = {
      ...row,
      plannedSets: {
        version: 1 as const,
        items: [
          warmup,
          ...[2, 3, 4].map((setNumber) => ({
            setNumber,
            role: "working" as const,
            reps: 8,
            durationSeconds: null,
            tempo: "3010",
          })),
        ],
      },
    };
    expect(formatTarget(plannedTarget(warmed, "kg"), "kg")).toBe(
      "3 × 8 · 1 warm-up set · Tempo 3010",
    );
  });

  it("keeps the plan row's line and adds the warm-ups' tempo when every set is a warm-up", () => {
    const warmups = {
      ...row,
      sets: 2,
      repMin: 8,
      repMax: 8,
      plannedSets: {
        version: 1 as const,
        items: [1, 2].map((setNumber) => ({
          setNumber,
          role: "warmup" as const,
          reps: 8,
          durationSeconds: null,
          tempo: "3010",
        })),
      },
    };
    expect(formatTarget(plannedTarget(warmups, "kg"), "kg")).toBe("2 × 8 · Tempo 3010");
  });

  it("lists the tempo per set when the same reps have different tempos", () => {
    const mixed = {
      ...row,
      plannedSets: {
        version: 1 as const,
        items: ["3010", "3010", "4010"].map((tempo, index) => ({
          setNumber: index + 1,
          role: "working" as const,
          reps: 8,
          durationSeconds: null,
          tempo,
        })),
      },
    };
    expect(formatTarget(plannedTarget(mixed, "kg"), "kg")).toBe(
      "8 reps @ 3010 / 8 reps @ 3010 / 8 reps @ 4010",
    );
  });

  it("reads a distance row as metres, and not over reps or a hold", () => {
    const distance = { ...row, repMin: null, repMax: null, targetDistanceM: 400 };
    expect(formatTarget(plannedTarget(distance, "kg"), "kg")).toBe("4 × 400 m");
    expect(
      formatTarget(
        plannedTarget({ ...distance, targetDistanceM: "400.00" }, "kg"),
        "kg",
        "spoken",
      ),
    ).toBe("4 sets of 400 metres");
    expect(
      formatTarget(plannedTarget({ ...row, targetDistanceM: 400 }, "kg"), "kg"),
    ).toBe("4 × 10–15");
    expect(
      formatTarget(
        plannedTarget({ ...distance, targetDurationSeconds: 45 }, "kg"),
        "kg",
      ),
    ).toBe("4 × 45 s");
  });
});

describe("planRepRange", () => {
  it("is the plan's reps: a range, one open end or one number", () => {
    expect(planRepRange({ repMin: 8, repMax: 12 })).toEqual({ min: 8, max: 12 });
    expect(planRepRange({ repMin: 8, repMax: null })).toEqual({ min: 8, max: null });
    expect(planRepRange({ repMin: null, repMax: 12 })).toEqual({ min: null, max: 12 });
    expect(planRepRange({ repMin: 10, repMax: 10 })).toEqual({ min: 10, max: 10 });
  });

  it("is null for no reps or no plan row", () => {
    expect(planRepRange({ repMin: null, repMax: null })).toBeNull();
    expect(planRepRange(null)).toBeNull();
    expect(planRepRange(undefined)).toBeNull();
  });
});
