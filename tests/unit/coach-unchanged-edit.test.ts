import { describe, expect, it } from "vitest";

import { isUnchangedEdit, sameTargets } from "@/features/coach/unchanged-edit";
import type { PlanEditChange } from "@/lib/cycles/plan-change-client";

const EXERCISE = "01936b3c-0000-7000-8000-00000000c001";
const OTHER = "01936b3c-0000-7000-8000-00000000c002";
const PLANNED = "01936b3c-0000-7000-8000-00000000c003";

type Bundle = PlanEditChange["before"];

const bundle = (overrides: Partial<Bundle> = {}): Bundle => ({
  exerciseId: EXERCISE,
  sets: 3,
  repMin: 8,
  repMax: 12,
  targetLoad: 45,
  targetDurationSeconds: null,
  ...overrides,
});

const change = (mode: string, before: Bundle, after: Bundle): PlanEditChange => ({
  plannedExerciseId: PLANNED,
  dayOffset: 0,
  exerciseName: "Lateral Raise",
  mode,
  before,
  after,
  why: null,
});

describe("sameTargets", () => {
  it("is true for identical bundles", () => {
    expect(sameTargets(bundle(), bundle())).toBe(true);
  });

  it.each([
    ["exercise", { exerciseId: OTHER }],
    ["sets", { sets: 4 }],
    ["lowest reps", { repMin: 10 }],
    ["highest reps", { repMax: 10 }],
    ["load", { targetLoad: 47.5 }],
    ["duration", { targetDurationSeconds: 45 }],
  ])("is false when only the %s changes", (_field, after) => {
    expect(sameTargets(bundle(), bundle(after))).toBe(false);
  });

  it("is false for no load against a load", () => {
    expect(sameTargets(bundle({ targetLoad: null }), bundle({ targetLoad: 45 }))).toBe(
      false,
    );
  });

  it("compares the numbers, not how they print: a load that rounds to the same text still changes", () => {
    expect(
      sameTargets(bundle({ targetLoad: 45 }), bundle({ targetLoad: 45.004 })),
    ).toBe(false);
  });
});

describe("isUnchangedEdit", () => {
  it("is true for a computed option that keeps every value", () => {
    expect(
      isUnchangedEdit({ changes: [change("permission", bundle(), bundle())] }),
    ).toBe(true);
  });

  it("is true for the coach's own targets that keep every value", () => {
    expect(
      isUnchangedEdit({ changes: [change("coach_targets", bundle(), bundle())] }),
    ).toBe(true);
  });

  it("is true for equal loads in a pounds preview, compared as the numbers they are", () => {
    const pounds = bundle({ targetLoad: 99.2 });
    expect(
      isUnchangedEdit({ changes: [change("permission", pounds, { ...pounds })] }),
    ).toBe(true);
  });

  it("is false when one field of one change moves", () => {
    expect(
      isUnchangedEdit({
        changes: [
          change("permission", bundle(), bundle()),
          change("permission", bundle(), bundle({ targetLoad: 47.5 })),
        ],
      }),
    ).toBe(false);
  });

  it.each(["remove_exercise", "substitute", "user_explicit", "add_exercise", "future"])(
    "never calls a %s change a no-op, because its bundle is not all it writes",
    (mode) => {
      expect(isUnchangedEdit({ changes: [change(mode, bundle(), bundle())] })).toBe(
        false,
      );
    },
  );

  it("is false for an edit with no changes in it", () => {
    expect(isUnchangedEdit({ changes: [] })).toBe(false);
  });
});
