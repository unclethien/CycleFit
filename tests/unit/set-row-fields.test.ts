import { describe, expect, it } from "vitest";

import {
  cellNumber,
  cellProblem,
  cellProblems,
  stepped,
} from "@/features/workouts/set-row-fields";
import { MEASURED_FIELDS, type MeasuredField } from "@/lib/workouts/set-entry";

/**
 * What a set cell reads as a number. Plain decimals only, with one decimal
 * comma read as the point, as the app's other number boxes read it. Anything
 * a lifter could mean two ways, such as a grouped "1,000", is refused rather
 * than guessed, so the row asks for the number again.
 */

describe("a cell's number", () => {
  it.each([
    ["60", 60],
    ["60.5", 60.5],
    ["60,5", 60.5],
    ["  62.5  ", 62.5],
    ["0", 0],
    ["0,500", 0.5],
    ["1234,5", 1234.5],
    ["60.", 60],
    [",5", 0.5],
    [".5", 0.5],
    ["-5", -5],
  ])("reads %j as %d", (text, value) => {
    expect(cellNumber(text)).toBe(value);
  });

  it.each([
    "1,000",
    "12,345",
    "-1,000",
    "1.000,5",
    "1,000.5",
    "1,2,3",
    "1 000",
    "60..5",
    "60 kg",
    "0x10",
    "1e2",
    "Infinity",
    "+5",
    "-",
    ".",
    ",",
  ])("reads %j as no number", (text) => {
    expect(cellNumber(text)).toBeNull();
  });

  it("is null for an empty cell", () => {
    expect(cellNumber("")).toBeNull();
    expect(cellNumber("   ")).toBeNull();
  });
});

function draftOf(text: string): Record<MeasuredField, string> {
  return Object.fromEntries(MEASURED_FIELDS.map((key) => [key, text])) as Record<
    MeasuredField,
    string
  >;
}

describe("the cells a set cannot store as they are", () => {
  it.each(MEASURED_FIELDS)("names %s when it holds a grouped number", (field) => {
    const draft = draftOf("5");
    draft[field] = "1,000";

    expect(cellProblems(draft, MEASURED_FIELDS, "kg")).toEqual([
      { field, problem: expect.stringContaining("which is not a number") },
    ]);
  });

  it("names no empty cell", () => {
    expect(cellProblems(draftOf(""), MEASURED_FIELDS, "kg")).toEqual([]);
  });

  it.each(MEASURED_FIELDS.filter((field) => field !== "incline"))(
    "refuses a negative %s",
    (field) => {
      expect(cellProblem(field, "-1", "kg")).toMatch(/can't be negative\.$/);
    },
  );

  it("takes a negative incline down to the column's limit", () => {
    expect(cellProblem("incline", "-2,5", "kg")).toBeNull();
    expect(cellProblem("incline", "-999.9", "kg")).toBeNull();
    expect(cellProblem("incline", "-1000", "kg")).toBe(
      "Incline (%) must be at least -999.9.",
    );
    expect(cellProblem("incline", "1000", "kg")).toBe(
      "Incline (%) must be 999.9 or less.",
    );
  });

  it.each([
    ["reps", "8.5", "Reps takes a whole number."],
    ["duration", "45,5", "Duration (s) takes a whole number."],
    ["reps", "10001", "Reps must be 10000 or less."],
    ["reps", "100000000000000000000", "Reps must be 10000 or less."],
    ["duration", "86401", "Duration (s) must be 86400 or less."],
    ["distance", "1000000", "Distance (m) must be 999999.99 or less."],
    ["speed", "1000", "Speed (km/h) must be 999.99 or less."],
    ["load", "10000", "Load (kg) must be 9999.99 or less."],
    ["addedLoad", "10000", "Added (kg) must be 9999.99 or less."],
    ["assistedLoad", "10000", "Assist (kg) must be 9999.99 or less."],
  ] as const)("says why %s cannot hold %j", (field, text, problem) => {
    expect(cellProblem(field, text, "kg")).toBe(problem);
  });

  it("states a load limit in the lifter's own unit, and takes a load just under it", () => {
    expect(cellProblem("load", "22046.3", "lb")).toBe(
      "Load (lb) must be 22046.2 or less.",
    );
    expect(cellProblem("load", "22046.2", "lb")).toBeNull();
  });

  it("takes every number inside the limits", () => {
    expect(
      cellProblems(
        { ...draftOf("5"), reps: "0", duration: "86400", distance: "1000" },
        MEASURED_FIELDS,
        "kg",
      ),
    ).toEqual([]);
  });
});

describe("a stepper press", () => {
  it("steps from a decimal comma", () => {
    expect(stepped("60,5", 2.5, 1)).toBe("63");
  });

  it("steps from nothing when the cell holds no number", () => {
    expect(stepped("1,000", 2.5, 1)).toBe("2.5");
  });
});
