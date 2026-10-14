import { describe, expect, it } from "vitest";

import { movedTargets, type TargetBundle } from "@/domain/planning/edit-permissions";

const CURRENT: TargetBundle = {
  sets: 3,
  repMin: 8,
  repMax: 12,
  targetLoad: 60,
  targetDurationSeconds: null,
};

describe("movedTargets", () => {
  it("names only the targets that differ from what the action was written against", () => {
    expect(movedTargets({ ...CURRENT, targetLoad: 62.5 }, CURRENT)).toEqual({
      sets: null,
      repMin: null,
      repMax: null,
      targetLoad: 62.5,
      targetDurationSeconds: null,
    });
  });

  it("names nothing for an action that leaves every target alone", () => {
    expect(movedTargets({ ...CURRENT }, CURRENT)).toBeNull();
  });

  it("names nothing for an action that proposes no targets", () => {
    expect(movedTargets(null, CURRENT)).toBeNull();
    expect(movedTargets(null, null)).toBeNull();
  });

  it("counts the whole proposal as moved when nothing says what it was written against", () => {
    expect(movedTargets(CURRENT, null)).toEqual(CURRENT);
  });
});
