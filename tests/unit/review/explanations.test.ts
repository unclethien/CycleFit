import { describe, expect, it } from "vitest";

import { EXPLANATIONS, explain } from "@/domain/review/explanations";
import { REASON_CODES } from "@/lib/reviews/contract";

/**
 * The exhaustiveness gate for review copy.
 *
 * A reason code with no sentence behind it reaches the user as a blank row on
 * the review, and the `Record` type only catches that at compile time inside
 * this repository's own build. This test catches the other half: a template
 * that exists but produces nothing for the arguments a caller actually has.
 * Every code is asked twice — with nothing, and with everything — because a
 * blocked action often knows only its own name.
 */

const RICH = {
  exerciseName: "Back Squat",
  dayName: "Lower",
  dayIndex: 4,
  restDayIndex: 3,
  targets: {
    sets: 4,
    repMin: 8,
    repMax: 12,
    targetLoad: 62.5,
    targetDurationSeconds: null,
  },
  unit: "kg" as const,
  sessions: 4,
  stallCount: 3,
  soreness: 4.25,
  estimatedMinutes: 45,
  averageMinutes: 61.5,
  exercises: 5,
};

describe("review explanations", () => {
  it("covers every reason code in the contract", () => {
    expect(Object.keys(EXPLANATIONS).sort()).toEqual([...REASON_CODES].sort());
  });

  for (const reasonCode of REASON_CODES) {
    it(`explains ${reasonCode} with and without arguments`, () => {
      const bare = explain(reasonCode);
      const rich = explain(reasonCode, RICH);

      for (const sentence of [bare, rich]) {
        expect(sentence.trim().length).toBeGreaterThan(0);
        expect(sentence).toMatch(/[.!]$/);
        // A template with a hole in it is the failure this catches: a slot left
        // unfilled, or a null formatted into the middle of a sentence.
        expect(sentence).not.toMatch(/\{\d+\}|undefined|null|NaN|\s{2}/);
      }
    });
  }

  it("names the exercise and the numbers it was given", () => {
    expect(explain("every_set_hit", RICH)).toBe(
      "Back Squat hit every set last cycle, so the weight goes up to 4 sets, 8–12 reps, at 62.5 kg.",
    );
    expect(explain("stalled", { exerciseName: "Back Squat", stallCount: 3 })).toBe(
      "Back Squat has not moved for 3 sessions, so something about it is worth changing.",
    );
    expect(explain("soreness_high", { soreness: 4.25 })).toBe(
      "Soreness averaged 4.3 out of 5 this cycle, so an extra easy day is worth taking.",
    );
  });

  it("falls back to a subject when the caller knows no name", () => {
    expect(explain("progression_off")).toBe(
      "This exercise progresses by hand, so the app changes none of its targets.",
    );
    expect(explain("workout_never_done", { dayIndex: 4 })).toBe(
      "Day 5 was never trained this cycle, so it may sit better on another day.",
    );
  });

  it("reads pain as the cycle's when no exercise is named", () => {
    expect(explain("pain_reported")).toContain("Pain was flagged this cycle");
    expect(explain("pain_reported", { exerciseName: "Biceps Curl" })).toContain(
      "Pain was flagged on Biceps Curl",
    );
  });

  it("says how little history there is in the singular and the plural", () => {
    expect(explain("insufficient_history", { sessions: 0 })).toContain(
      "no completed session in this cycle",
    );
    expect(explain("insufficient_history", { sessions: 1 })).toContain(
      "only 1 completed session in this cycle",
    );
    expect(explain("insufficient_history", { sessions: 3 })).toContain(
      "only 3 completed sessions in this cycle",
    );
  });

  it("words a change nothing called for apart from a move that stands on offer", () => {
    const refused = explain("no_change_needed", { action: "increase_weight" });
    expect(refused).toBe("Nothing in this cycle calls for that change.");
    // A blocked move is refused whatever it is; only an offered one is reworded.
    expect(explain("no_change_needed", { action: "no_change", offered: false })).toBe(
      refused,
    );

    const offered = (action: "keep" | "no_change" | "substitute_exercise") =>
      explain("no_change_needed", { action, offered: true });
    expect(offered("keep")).toBe(
      "Nothing in this cycle calls for a change, so the targets stay as they are.",
    );
    expect(offered("no_change")).toBe(
      "Nothing in this cycle calls for a change, so it can stay as it is.",
    );
    expect(offered("substitute_exercise")).toBe(
      "Nothing in this cycle calls for a swap, but you can still choose a different exercise.",
    );
  });
});
