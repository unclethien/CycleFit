import { describe, expect, it } from "vitest";

import {
  dayDate,
  exerciseLine,
  formatDateRange,
  groupTitle,
  isTimedTarget,
} from "@/lib/cycles/describe";

describe("exerciseLine", () => {
  it("reads sets by rep range, load and rest", () => {
    expect(
      exerciseLine({
        sets: 3,
        repMin: 8,
        repMax: 12,
        targetLoadKg: 60,
        restSeconds: 90,
      }),
    ).toBe("3 × 8–12 · 60 kg · rest 1:30");
  });

  it("collapses a fixed rep count and drops what is unset", () => {
    expect(exerciseLine({ sets: 5, repMin: 5, repMax: 5 })).toBe("5 × 5");
    expect(exerciseLine({ sets: 2, repMin: 10, repMax: null })).toBe("2 × 10+");
    expect(exerciseLine({ sets: null, repMin: null, repMax: 20 })).toBe(
      "up to 20 reps",
    );
    expect(exerciseLine({ sets: 1 })).toBe("1 set");
    expect(exerciseLine({ sets: 4 })).toBe("4 sets");
  });

  it("reads a hold as time only when there is no rep range at all", () => {
    expect(exerciseLine({ sets: 3, targetDurationSeconds: 45 })).toBe("3 × 45 s");
    expect(isTimedTarget({ sets: 3, targetDurationSeconds: 45 })).toBe(true);
    expect(isTimedTarget({ sets: 3, repMin: 8, targetDurationSeconds: 45 })).toBe(
      false,
    );
  });

  it("says one-sided work is done on each side, as Today and the logger do", () => {
    const row = { sets: 3, repMin: 10, repMax: 10, targetLoadKg: 20, restSeconds: 90 };
    expect(exerciseLine({ ...row, laterality: "unilateral" })).toBe(
      "3 × 10 · 20 kg · each side · rest 1:30",
    );
    expect(
      exerciseLine({ ...row, laterality: "unilateral" }, "metric", "", "spoken"),
    ).toBe("3 sets of 10 at 20 kilograms, each side, rest 1:30");
    expect(exerciseLine({ ...row, laterality: "bilateral" })).toBe(
      "3 × 10 · 20 kg · rest 1:30",
    );
    expect(exerciseLine({ ...row, laterality: null })).toBe(
      "3 × 10 · 20 kg · rest 1:30",
    );
  });

  it("reads a distance as metres, as Today and the logger do", () => {
    expect(exerciseLine({ sets: 4, targetDistanceM: 400 })).toBe("4 × 400 m");
  });

  it("names assistance separately from load, in the word every screen uses", () => {
    expect(
      exerciseLine({ sets: 3, repMin: 6, repMax: 8, targetAssistedLoadKg: 20 }),
    ).toBe("3 × 6–8 · 20 kg assistance");
  });

  it("reads set-by-set targets as a ladder with warm-ups counted apart", () => {
    const item = (setNumber: number, role: "warmup" | "working", reps: number) => ({
      setNumber,
      role,
      reps,
      durationSeconds: null,
      tempo: null,
    });
    expect(
      exerciseLine({
        sets: 5,
        restSeconds: 90,
        plannedSets: {
          version: 1,
          items: [
            item(1, "warmup", 10),
            item(2, "working", 15),
            item(3, "working", 12),
            item(4, "working", 10),
            item(5, "working", 10),
          ],
        },
      }),
    ).toBe("15 / 12 / 10 / 10 reps · 1 warm-up set · rest 1:30");
  });

  it("says a rest of zero as no rest", () => {
    expect(exerciseLine({ sets: 3, repMin: 8, repMax: 8, restSeconds: 0 })).toBe(
      "3 × 8 · no rest",
    );
  });

  it("says the row for a screen reader in words", () => {
    expect(
      exerciseLine(
        { sets: 3, repMin: 8, repMax: 12, targetLoadKg: 60, restSeconds: 90 },
        "metric",
        "Tap to set targets",
        "spoken",
      ),
    ).toBe("3 sets of 8 to 12 at 60 kilograms, rest 1:30");
  });

  it("reads load and assistance in the user's own unit", () => {
    expect(
      exerciseLine(
        {
          sets: 3,
          repMin: 5,
          repMax: 5,
          targetLoadKg: 61.23,
          targetAssistedLoadKg: 9.07,
        },
        "imperial",
      ),
    ).toBe("3 × 5 · 135 lb · 20 lb assistance");
    expect(exerciseLine({ targetLoadKg: 52.5 }, "metric")).toBe("52.5 kg");
  });

  it("invites a tap when nothing is set", () => {
    expect(exerciseLine({})).toBe("Tap to set targets");
  });
});

describe("formatDateRange", () => {
  it("prints both ends as day and month", () => {
    const range = formatDateRange("2026-09-07", "2026-09-20");
    expect(range).toMatch(/7/);
    expect(range).toMatch(/20/);
    expect(range).toContain(" – ");
  });

  it("falls back to the raw dates when one is unreadable", () => {
    expect(formatDateRange("not-a-date", "2026-09-20")).toBe("not-a-date – 2026-09-20");
  });
});

describe("dayDate", () => {
  it("lands each offset on its own weekday", () => {
    expect(dayDate("2026-09-07", 0)).toMatch(/Mon/);
    expect(dayDate("2026-09-07", 6)).toMatch(/Sun/);
  });

  it("is empty while the start is unreadable", () => {
    expect(dayDate("", 3)).toBe("");
  });
});

describe("groupTitle", () => {
  it("uses the label when there is one and a number otherwise", () => {
    expect(groupTitle({ kind: "superset", label: "A" }, 0)).toBe("Superset A");
    expect(groupTitle({ kind: "circuit", label: null }, 1)).toBe("Circuit 2");
    expect(groupTitle({ label: "  " }, 0)).toBe("Straight sets 1");
  });
});
