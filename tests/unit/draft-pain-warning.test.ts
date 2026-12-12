import { describe, expect, it } from "vitest";

import type { PainFlagLog } from "@/domain/planning/coach-edit-bounds";
import { painWarningOf, withLeadingWarning } from "@/domain/planning/pain-warning";
import {
  MAX_PLAN_DRAFT_WARNINGS,
  MAX_WARNING_LENGTH,
} from "@/server/ai/schemas/plan-draft";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const NAMES = new Map([
  [id(1), "Back Squat"],
  [id(2), "Romanian Deadlift"],
  [id(3), "Overhead Press"],
  [id(4), "Lat Pulldown"],
]);
const nameOf = (exerciseId: string) => NAMES.get(exerciseId);

function log(
  exerciseId: string,
  daysAgo: number,
  painFlag: boolean,
  sessionId = `session-${exerciseId}-${String(daysAgo)}`,
): PainFlagLog {
  return {
    exerciseId,
    sessionId,
    startedAt: new Date(Date.UTC(2026, 11, 12) - daysAgo * 86_400_000),
    painFlag,
  };
}

function warningFor(
  exerciseIds: readonly string[],
  logs: readonly PainFlagLog[],
  lookup: (exerciseId: string) => string | undefined = nameOf,
) {
  return painWarningOf(exerciseIds, logs, lookup, MAX_WARNING_LENGTH);
}

describe("the pain warning on a whole-plan draft", () => {
  it("says nothing when no exercise in the draft was flagged", () => {
    expect(warningFor([id(1), id(2)], [])).toBeNull();
    expect(
      warningFor([id(1), id(2)], [log(id(1), 3, false), log(id(2), 5, false)]),
    ).toBe(null);
    expect(warningFor([], [log(id(1), 3, true)])).toBeNull();
  });

  it("says nothing about a flagged exercise the draft does not include", () => {
    expect(warningFor([id(2)], [log(id(1), 3, true)])).toBeNull();
  });

  it("names the one flagged exercise in a single sentence", () => {
    const warning = warningFor([id(1), id(2)], [log(id(1), 3, true)]);

    expect(warning).toBe(
      "Pain was flagged on Back Squat last time you trained it, and this plan still includes it. Check it before you approve.",
    );
  });

  it("names every flagged exercise in one sentence, in the order the draft has them", () => {
    const warning = warningFor(
      [id(3), id(2), id(1)],
      [log(id(1), 3, true), log(id(2), 4, false), log(id(3), 6, true)],
    );

    expect(warning).toBe(
      "Pain was flagged on Overhead Press and Back Squat last time you trained them, and this plan still includes them. Check them before you approve.",
    );

    const three = warningFor(
      [id(1), id(2), id(3), id(1)],
      [log(id(1), 3, true), log(id(2), 4, true), log(id(3), 6, true)],
    );
    expect(three).toBe(
      "Pain was flagged on Back Squat, Romanian Deadlift and Overhead Press last time you trained them, and this plan still includes them. Check them before you approve.",
    );
  });

  it("lets a later session without the flag clear it", () => {
    expect(warningFor([id(1)], [log(id(1), 9, true), log(id(1), 2, false)])).toBeNull();
    // Only the newest session decides, the other way round too.
    expect(warningFor([id(1)], [log(id(1), 9, false), log(id(1), 2, true)])).toContain(
      "Back Squat",
    );
  });

  it("names as many as fit and counts the rest, so the sentence stays within a warning's length", () => {
    const long = (n: number) =>
      `Single-Arm Landmine Rotational Press Variation ${String(n)}`;
    const ids = [1, 2, 3, 4, 5, 6].map((n) => id(100 + n));
    const names = new Map(
      ids.map((exerciseId, index) => [exerciseId, long(index + 1)]),
    );
    const warning = warningFor(
      ids,
      ids.map((exerciseId) => log(exerciseId, 3, true)),
      (exerciseId) => names.get(exerciseId),
    );

    expect(warning).not.toBeNull();
    expect(warning!.length).toBeLessThanOrEqual(MAX_WARNING_LENGTH);
    expect(warning).toContain(long(1));
    expect(warning).not.toContain(long(6));
    expect(warning).toMatch(/ and \d+ more last time you trained them/);
  });

  it("counts a flagged exercise it has no name for instead of leaving it out", () => {
    const unnamed = id(99);
    const warning = warningFor(
      [id(1), unnamed],
      [log(id(1), 3, true), log(unnamed, 3, true)],
    );

    expect(warning).toBe(
      "Pain was flagged on Back Squat and 1 more last time you trained them, and this plan still includes them. Check them before you approve.",
    );
  });

  it("still warns, without a name, when no name fits at all", () => {
    const huge = "X".repeat(MAX_WARNING_LENGTH);
    const warning = warningFor([id(1)], [log(id(1), 3, true)], () => huge);

    expect(warning).toBe(
      "Pain was flagged on an exercise last time you trained it, and this plan still includes it. Check it before you approve.",
    );
  });
});

describe("placing the pain warning in a draft's list", () => {
  const general = (count: number) =>
    Array.from(
      { length: count },
      (_, index) => `General warning ${String(index + 1)}.`,
    );

  it("leaves the list alone when there is no pain warning", () => {
    const warnings = general(3);
    expect(withLeadingWarning(warnings, null, MAX_PLAN_DRAFT_WARNINGS)).toEqual(
      warnings,
    );
  });

  it("still holds the list to the cap when there is no pain warning", () => {
    expect(withLeadingWarning(general(7), null, 5)).toEqual(general(5));
  });

  it("puts the pain warning first", () => {
    expect(withLeadingWarning(general(2), "Pain.", MAX_PLAN_DRAFT_WARNINGS)).toEqual([
      "Pain.",
      "General warning 1.",
      "General warning 2.",
    ]);
  });

  it("trims general warnings from the end to stay within the cap, never the pain warning", () => {
    const placed = withLeadingWarning(
      general(MAX_PLAN_DRAFT_WARNINGS),
      "Pain.",
      MAX_PLAN_DRAFT_WARNINGS,
    );

    expect(placed).toHaveLength(MAX_PLAN_DRAFT_WARNINGS);
    expect(placed[0]).toBe("Pain.");
    expect(placed.at(-1)).toBe(
      `General warning ${String(MAX_PLAN_DRAFT_WARNINGS - 1)}.`,
    );

    const rewrite = withLeadingWarning(general(5), "Pain.", 5);
    expect(rewrite).toEqual([
      "Pain.",
      "General warning 1.",
      "General warning 2.",
      "General warning 3.",
      "General warning 4.",
    ]);
  });

  it("does not repeat a pain warning the list already carries", () => {
    expect(
      withLeadingWarning(
        ["General warning 1.", "Pain."],
        "Pain.",
        MAX_PLAN_DRAFT_WARNINGS,
      ),
    ).toEqual(["Pain.", "General warning 1."]);
  });
});
