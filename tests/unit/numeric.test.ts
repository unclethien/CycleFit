import { describe, expect, it } from "vitest";
import { parseNumeric } from "@/lib/numeric";

describe("parseNumeric", () => {
  it("reads the text of a numeric column", () => {
    expect(parseNumeric("62.50")).toBe(62.5);
    expect(parseNumeric("0")).toBe(0);
    expect(parseNumeric("-3")).toBe(-3);
  });

  it("passes a finite number through", () => {
    expect(parseNumeric(8)).toBe(8);
  });

  it("reads an absent value as null", () => {
    expect(parseNumeric(null)).toBeNull();
    expect(parseNumeric(undefined)).toBeNull();
  });

  it("reads anything that is not a finite number as null", () => {
    expect(parseNumeric("NaN")).toBeNull();
    expect(parseNumeric("Infinity")).toBeNull();
    expect(parseNumeric("12 kg")).toBeNull();
    expect(parseNumeric("")).toBeNull();
    expect(parseNumeric("  ")).toBeNull();
    expect(parseNumeric(Number.NaN)).toBeNull();
  });
});
