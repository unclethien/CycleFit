import { describe, expect, it } from "vitest";

import {
  cellNumber,
  cellProblem,
  cellProblems,
  stepped,
  toDraft,
} from "@/features/workouts/set-row-fields";
import {
  emptyEntry,
  MEASURED_FIELDS,
  type MeasuredField,
} from "@/lib/workouts/set-entry";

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
    ["0.125", 0.125],
    [",125", 0.125],
    ["1,0000", 1],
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
    "1.000",
    "2.500",
    "12,345",
    "-1,000",
    "1,000,000",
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
      { field, problem: expect.stringContaining("which could mean 1000 or 1") },
    ]);
  });

  it("names no empty cell", () => {
    expect(cellProblems(draftOf(""), MEASURED_FIELDS, "kg")).toEqual([]);
  });

  it.each(MEASURED_FIELDS.filter((field) => field !== "incline"))(
    "refuses a negative %s",
    (field) => {
      expect(cellProblem(field, "-1", "kg")).toMatch(
        /can't be negative\. Correct it to save this set\.$/,
      );
    },
  );

  it.each(["load", "addedLoad", "assistedLoad"] as const)(
    "refuses a negative %s too small to show in kilograms",
    (field) => {
      expect(cellProblem(field, "-0.001", "kg")).toMatch(/can't be negative\./);
    },
  );

  it("takes a negative incline down to the column's limit", () => {
    expect(cellProblem("incline", "-2,5", "kg")).toBeNull();
    expect(cellProblem("incline", "-999.9", "kg")).toBeNull();
    expect(cellProblem("incline", "-1000", "kg")).toBe(
      "Incline (%) must be at least -999.9. Correct it to save this set.",
    );
    expect(cellProblem("incline", "1000", "kg")).toBe(
      "Incline (%) must be 999.9 or less. Correct it to save this set.",
    );
  });

  it.each([
    ["reps", "8.5", "Reps takes a whole number. Correct it to save this set."],
    [
      "duration",
      "45,5",
      "Duration (s) takes a whole number. Correct it to save this set.",
    ],
    ["reps", "10001", "Reps must be 10000 or less. Correct it to save this set."],
    [
      "reps",
      "100000000000000000000",
      "Reps must be 10000 or less. Correct it to save this set.",
    ],
    [
      "duration",
      "86401",
      "Duration (s) must be 86400 or less. Correct it to save this set.",
    ],
    [
      "distance",
      "1000000",
      "Distance (m) must be 999999.99 or less. Correct it to save this set.",
    ],
    [
      "speed",
      "1000",
      "Speed (km/h) must be 999.99 or less. Correct it to save this set.",
    ],
    [
      "load",
      "10000",
      "Load (kg) must be 9999.99 or less. Correct it to save this set.",
    ],
    [
      "addedLoad",
      "10000",
      "Added (kg) must be 9999.99 or less. Correct it to save this set.",
    ],
    [
      "assistedLoad",
      "10000",
      "Assist (kg) must be 9999.99 or less. Correct it to save this set.",
    ],
  ] as const)("says why %s cannot hold %j", (field, text, problem) => {
    expect(cellProblem(field, text, "kg")).toBe(problem);
  });

  it("states a load limit in the lifter's own unit, and takes a load just under it", () => {
    expect(cellProblem("load", "22046.3", "lb")).toBe(
      "Load (lb) must be 22046.2 or less. Correct it to save this set.",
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

describe("a number typed with a thousands mark", () => {
  it.each(MEASURED_FIELDS)("is refused in %s, with both readings", (field) => {
    for (const [text, readings] of [
      ["1,000", "1000 or 1"],
      ["1.000", "1000 or 1"],
      ["2.500", "2500 or 2.5"],
      ["12,345", "12345 or 12.345"],
    ] as const) {
      expect(cellProblem(field, text, "kg")).toMatch(
        new RegExp(
          `holds “${text.replace(".", "\\.")}”, which could mean ${readings.replace(".", "\\.")}\\. Type the one you mean, with no thousands mark, to save this set\\.$`,
        ),
      );
    }
  });

  it.each([
    ["1,000,000", "1000000"],
    ["1.000.000", "1000000"],
    ["1.000,5", "1000.5"],
    ["1,000.5", "1000.5"],
    ["1.000,200", "1000.200"],
    ["1,000,000.25", "1000000.25"],
  ])("is refused as %j, saying to type %s", (text, plain) => {
    expect(cellProblem("distance", text, "kg")).toBe(
      `Distance (m) holds “${text}”. Type it as ${plain}, with no thousands mark, to save this set.`,
    );
  });

  it("is not a number when the groups swap marks, so no reading is offered", () => {
    for (const text of ["1.000,200.300", "1,000.200,300", "1.000,200,300"]) {
      expect(cellProblem("distance", text, "kg")).toBe(
        `Distance (m) holds “${text}”, which is not a number. Correct it to save this set.`,
      );
    }
  });

  it("is not read where the digits after the mark are not a group of three", () => {
    for (const text of ["0.125", ",125", "1,0000", "60,50", "1234,567"]) {
      expect(cellProblem("distance", text, "kg")).toBeNull();
    }
  });
});

describe("what the app writes into a cell", () => {
  it.each(MEASURED_FIELDS)("is never a number %s then refuses", (field) => {
    // Values as stored or carried: up to the columns' two decimals, or more
    // from a sum or a conversion, all drawn through the same formatting.
    for (const value of [
      0, 0.5, 1, 2.5, 1.005, 1000, 1000.5, 2.4999, 999.99, 1234.567,
    ]) {
      const entry = { ...emptyEntry(), [field]: value };
      const text = toDraft(entry)[field];
      expect(text).toMatch(/^\d+(\.\d{1,2})?$/);
      expect(groupedLike(text)).toBe(false);
    }
  });
});

/** One mark followed by exactly three digits, as a grouped number has. */
function groupedLike(text: string): boolean {
  return /[.,]\d{3}$/.test(text);
}

describe("a stepper press", () => {
  it("steps from a decimal comma", () => {
    expect(stepped("60,5", 2.5, 1)).toBe("63");
  });

  it("steps from nothing when the cell holds no number", () => {
    expect(stepped("1,000", 2.5, 1)).toBe("2.5");
  });
});
