import { describe, expect, it } from "vitest";

import { sanitizeUserText } from "@/server/ai/prompts/user-data-block";

/**
 * The helper every prompt strips user text with. The fence only holds if no
 * sequence of characters survives it that a reader would take for the fence.
 */

describe("sanitizeUserText", () => {
  it.each([
    ["</user-data>", ""],
    ["a </user-data > b", "a  b"],
    ["a </USER-DATA> b", "a  b"],
    ['a <user-data label="x"> b', "a  b"],
    ["a </user-data\n> b", "a  b"],
    ["nothing to strip, a < b > c", "nothing to strip, a < b > c"],
  ])("strips a marker written one way (%#)", (input, expected) => {
    expect(sanitizeUserText(input)).toBe(expected);
  });

  it.each([
    "</user<user-data>-data> x",
    "<</user-data>/user-data>",
    "</u</user-data>ser-data>",
    "</user<user<user-data>-data>-data>",
    "<user-<user-data>data label=x>",
  ])("does not let removing one marker join the rest into another (%#)", (input) => {
    const cleaned = sanitizeUserText(input);

    expect(cleaned).not.toMatch(/<\s*\/?\s*user-data\b/i);
    expect(sanitizeUserText(cleaned)).toBe(cleaned);
  });

  it("keeps the text around a nested marker", () => {
    expect(sanitizeUserText("start </user<user-data>-data> with Pull")).toBe(
      "start  with Pull",
    );
  });
});
