import { describe, expect, it } from "vitest";

import {
  cellNumber,
  stepped,
  unreadableCells,
} from "@/features/workouts/set-row-fields";
import { MEASURED_FIELDS } from "@/lib/workouts/set-entry";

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

describe("the cells holding text that is not a number", () => {
  it.each(MEASURED_FIELDS)("names %s when it holds a grouped number", (field) => {
    const draft = Object.fromEntries(
      MEASURED_FIELDS.map((key) => [key, "5"]),
    ) as Record<(typeof MEASURED_FIELDS)[number], string>;
    draft[field] = "1,000";

    expect(unreadableCells(draft, MEASURED_FIELDS)).toEqual([field]);
  });

  it("does not name an empty cell", () => {
    const draft = Object.fromEntries(MEASURED_FIELDS.map((key) => [key, ""])) as Record<
      (typeof MEASURED_FIELDS)[number],
      string
    >;

    expect(unreadableCells(draft, MEASURED_FIELDS)).toEqual([]);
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
