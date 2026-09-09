import { describe, expect, it } from "vitest";

import {
  recordDaysOf,
  summarizeRecords,
  RECORD_UNITS,
  type RecordEntry,
} from "@/domain/stats/records";
import { RECORD_CATEGORIES } from "@/domain/records/prs";
import {
  bucketWeeklyVolume,
  isoWeekStart,
  isVolumeWindow,
  weekStartsEndingOn,
  type ExerciseWeekRow,
} from "@/domain/stats/weekly-volume";

/**
 * The arithmetic behind the records timeline and the volume trend, over rows
 * built by hand.
 *
 * Both helpers are pure so that the interesting cases can be arranged without a
 * database: an exercise claiming two muscles that fold onto one region, a
 * bodyweight week with sets and no tonnage, a record set on the window's first
 * day. The repository's own suite proves the SQL produces rows of this shape;
 * this one proves what happens to them afterwards.
 */

const week = (
  weekStart: string,
  over: Partial<ExerciseWeekRow> = {},
): ExerciseWeekRow => ({
  weekStart,
  exerciseId: "bench",
  volumeKg: 1000,
  sets: 3,
  muscleSlug: "chest",
  role: "target" as const,
  ...over,
});

describe("bucketWeeklyVolume", () => {
  it("counts an exercise once however many muscles it claims", () => {
    // The catalog files every exercise under a broad group AND a specific
    // muscle, so the same week arrives twice. A stack is read as a total, so
    // counting both claims would double the tonnage on the axis.
    const rows = [
      week("2026-08-31", { muscleSlug: "chest", role: "target" }),
      week("2026-08-31", { muscleSlug: "pectoralis-major", role: "primary" }),
    ];

    expect(bucketWeeklyVolume(rows)).toEqual([
      { weekStart: "2026-08-31", region: "chest", volumeKg: 1000, sets: 3 },
    ]);
  });

  it("puts an exercise's volume in one region rather than spreading it", () => {
    // A bench press names chest and triceps. `loadByRegion` credits both
    // because it answers "how hard did my chest work"; a total cannot.
    const rows = [
      week("2026-08-31", { muscleSlug: "chest", role: "primary" }),
      week("2026-08-31", { muscleSlug: "triceps", role: "secondary" }),
    ];

    const bucketed = bucketWeeklyVolume(rows);

    expect(bucketed).toHaveLength(1);
    expect(bucketed[0]?.region).toBe("chest");
    expect(bucketed[0]?.volumeKg).toBe(1000);
  });

  it("adds up the exercises of one week and keeps the weeks apart", () => {
    const rows = [
      week("2026-08-31", { exerciseId: "bench", volumeKg: 1000, sets: 3 }),
      week("2026-08-31", { exerciseId: "flyes", volumeKg: 400, sets: 2 }),
      week("2026-09-07", { exerciseId: "bench", volumeKg: 1200, sets: 3 }),
    ];

    expect(bucketWeeklyVolume(rows)).toEqual([
      { weekStart: "2026-08-31", region: "chest", volumeKg: 1400, sets: 5 },
      { weekStart: "2026-09-07", region: "chest", volumeKg: 1200, sets: 3 },
    ]);
  });

  it("keeps a bodyweight week as sets with no volume", () => {
    // A month of pull-ups is training. Dropping a zero-volume region would
    // report it as a month off.
    const rows = [
      week("2026-08-31", {
        exerciseId: "pullup",
        volumeKg: 0,
        sets: 4,
        muscleSlug: "back",
      }),
    ];

    expect(bucketWeeklyVolume(rows)).toEqual([
      { weekStart: "2026-08-31", region: "upper-back", volumeKg: 0, sets: 4 },
    ]);
  });

  it("prefers the specific muscle's region when the claims disagree", () => {
    // The workbook's broad grouping is not anatomically usable: `erector-spinae`
    // is filed under glutes. The finer claim is the one the map was drawn from.
    const rows = [
      week("2026-08-31", { muscleSlug: "glutes", role: "target" }),
      week("2026-08-31", { muscleSlug: "erector-spinae", role: "primary" }),
    ];

    expect(bucketWeeklyVolume(rows)[0]?.region).toBe("lower-back");
  });

  it("does not let row order decide where equal claims land", () => {
    const claims: ExerciseWeekRow[] = [
      week("2026-08-31", { muscleSlug: "chest", role: "target" }),
      week("2026-08-31", { muscleSlug: "quadriceps", role: "target" }),
    ];

    const forwards = bucketWeeklyVolume(claims);
    const backwards = bucketWeeklyVolume([...claims].reverse());

    expect(forwards).toEqual(backwards);
  });

  it("ignores a muscle the body map cannot draw and rows with no sets", () => {
    expect(
      bucketWeeklyVolume([week("2026-08-31", { muscleSlug: "no-such-muscle" })]),
    ).toEqual([]);
    expect(bucketWeeklyVolume([week("2026-08-31", { sets: 0 })])).toEqual([]);
  });

  it("reports weeks oldest first and regions in body order", () => {
    const rows = [
      week("2026-09-07", { exerciseId: "squat", muscleSlug: "quadriceps" }),
      week("2026-09-07", { exerciseId: "bench", muscleSlug: "chest" }),
      week("2026-08-31", { exerciseId: "bench", muscleSlug: "chest" }),
    ];

    expect(bucketWeeklyVolume(rows).map((row) => [row.weekStart, row.region])).toEqual([
      ["2026-08-31", "chest"],
      ["2026-09-07", "chest"],
      ["2026-09-07", "quadriceps"],
    ]);
  });
});

describe("the trend's calendar", () => {
  it("opens every week on its Monday", () => {
    // 2026-09-09 is a Wednesday.
    expect(isoWeekStart("2026-09-09")).toBe("2026-09-07");
    expect(isoWeekStart("2026-09-07")).toBe("2026-09-07");
    // A Sunday belongs to the week that started six days earlier, not to the
    // one about to open — the failure a Sunday-based week would produce.
    expect(isoWeekStart("2026-09-13")).toBe("2026-09-07");
  });

  it("draws a column for every week in the window, empty ones included", () => {
    expect(weekStartsEndingOn("2026-09-09", 4)).toEqual([
      "2026-08-17",
      "2026-08-24",
      "2026-08-31",
      "2026-09-07",
    ]);
  });

  it("crosses a month and a year without losing a week", () => {
    const starts = weekStartsEndingOn("2027-01-05", 8);

    expect(starts).toHaveLength(8);
    expect(starts[0]).toBe("2026-11-16");
    expect(starts.at(-1)).toBe("2027-01-04");
  });

  it("refuses a day it cannot read", () => {
    expect(() => isoWeekStart("last tuesday")).toThrow(/calendar day/);
  });

  it("accepts only the three windows the chart offers", () => {
    expect([4, 8, 12].every(isVolumeWindow)).toBe(true);
    expect(isVolumeWindow(6)).toBe(false);
    expect(isVolumeWindow(0)).toBe(false);
  });
});

const record = (over: Partial<RecordEntry> = {}): RecordEntry => ({
  id: "r1",
  category: "highest_load",
  value: 100,
  secondaryValue: null,
  unit: "kg",
  achievedAt: "2026-09-01T17:00:00.000Z",
  exerciseId: "e1",
  exerciseName: "Barbell Back Squat",
  setSummary: { loadKg: 100, reps: 5, durationSeconds: null, distanceM: null },
  ...over,
});

describe("summarizeRecords", () => {
  it("counts the records inside the window the grid is showing", () => {
    const summary = summarizeRecords(
      [
        record({ id: "a", achievedAt: "2026-09-01T17:00:00.000Z" }),
        record({ id: "b", achievedAt: "2026-04-01T17:00:00.000Z" }),
      ],
      "2026-06-01",
    );

    expect(summary.total).toBe(2);
    expect(summary.inWindow).toBe(1);
    expect(summary.latest?.id).toBe("a");
  });

  it("counts a record set on the window's first day", () => {
    // The window is whole local days, the same boundary the activity grid opens
    // on, so the day it names is inside it.
    const summary = summarizeRecords(
      [record({ achievedAt: "2026-06-01T02:00:00.000Z" })],
      "2026-06-01",
    );

    expect(summary.inWindow).toBe(1);
  });

  it("names the newest record whatever order the rows arrive in", () => {
    const summary = summarizeRecords(
      [
        record({ id: "old", achievedAt: "2026-01-01T00:00:00.000Z" }),
        record({ id: "new", achievedAt: "2026-09-01T00:00:00.000Z" }),
        record({ id: "middle", achievedAt: "2026-05-01T00:00:00.000Z" }),
      ],
      "2026-01-01",
    );

    expect(summary.latest?.id).toBe("new");
  });

  it("reports an empty history as empty rather than as zero records held", () => {
    expect(summarizeRecords([], "2026-06-01")).toEqual({
      total: 0,
      inWindow: 0,
      latest: null,
    });
  });

  it("names a unit for every category the database can store", () => {
    // A category with no unit would render a bare number, and a bare number in
    // a records list reads as kilograms whatever it actually is.
    expect(RECORD_CATEGORIES.every((category) => RECORD_UNITS[category])).toBe(true);
  });
});

describe("recordDaysOf", () => {
  const estimate = (achievedAt: string, e1rm: number) => ({ achievedAt, e1rm });

  it("marks only the days that beat every earlier estimate", () => {
    const days = recordDaysOf([
      estimate("2026-07-01T17:00:00.000Z", 100),
      estimate("2026-07-08T17:00:00.000Z", 98),
      estimate("2026-07-15T17:00:00.000Z", 105),
    ]);

    expect([...days]).toEqual(["2026-07-01", "2026-07-15"]);
  });

  it("does not treat repeating your best as a new record", () => {
    // The same rule `beats` applies on the write path: a tie keeps the row that
    // got there first.
    const days = recordDaysOf([
      estimate("2026-07-01T17:00:00.000Z", 100),
      estimate("2026-07-08T17:00:00.000Z", 100),
    ]);

    expect([...days]).toEqual(["2026-07-01"]);
  });

  it("reads the history in time order however it was handed over", () => {
    const days = recordDaysOf([
      estimate("2026-07-15T17:00:00.000Z", 105),
      estimate("2026-07-01T17:00:00.000Z", 100),
    ]);

    expect([...days].sort()).toEqual(["2026-07-01", "2026-07-15"]);
  });

  it("marks every set of one day once, whichever of them was the record", () => {
    const days = recordDaysOf([
      estimate("2026-07-01T17:00:00.000Z", 100),
      estimate("2026-07-01T17:10:00.000Z", 104),
    ]);

    expect(days.size).toBe(1);
  });

  it("has nothing to mark on an exercise with no stored estimates", () => {
    expect(recordDaysOf([]).size).toBe(0);
  });
});
