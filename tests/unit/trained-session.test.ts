import { describe, expect, it } from "vitest";

import { countsAsTrained } from "@/domain/workouts/trained-session";

/**
 * Whether a session makes its day one the user has trained.
 *
 * A workout started by mistake and abandoned with nothing logged must not pin
 * its day: that was the dogfood failure. Anything else a session can be — still
 * open, finished, or abandoned with real sets — does count.
 */
describe("countsAsTrained", () => {
  it("does not count an abandoned session with nothing logged", () => {
    expect(countsAsTrained({ status: "abandoned", completedSets: 0 })).toBe(false);
  });

  it("counts an abandoned session with a logged set", () => {
    expect(countsAsTrained({ status: "abandoned", completedSets: 1 })).toBe(true);
  });

  it("counts a session still open, whatever it holds", () => {
    expect(countsAsTrained({ status: "active", completedSets: 0 })).toBe(true);
  });

  it("counts a finished session even with no sets", () => {
    expect(countsAsTrained({ status: "completed", completedSets: 0 })).toBe(true);
  });
});
