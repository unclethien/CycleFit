import { describe, expect, it } from "vitest";

import {
  KIND_CHIP,
  describeTarget,
  renderWhy,
  type PrescriptionCopyInput,
} from "@/lib/progression/why-copy";
import { PRESCRIPTION_KINDS } from "@/domain/progression/policies";

const base: PrescriptionCopyInput = {
  kind: "up",
  unit: "kg",
  weight: null,
  reps: null,
  sets: null,
  seconds: null,
  why: null,
};

describe("renderWhy", () => {
  it("fills every slot from the arguments, in order", () => {
    expect(renderWhy(["Stalled {0} sessions — deload to {1} {2}.", 3, 55, "kg"])).toBe(
      "Stalled 3 sessions — deload to 55 kg.",
    );
  });

  it("reuses an argument the template names twice", () => {
    expect(renderWhy(["{0} then {0} again, then {1}", "a", "b"])).toBe(
      "a then a again, then b",
    );
  });

  it("leaves a slot with no argument visible rather than blanking it", () => {
    // A hole in the sentence would read as fluent copy; the slot reads as a bug.
    expect(renderWhy(["Back to {0} {1}.", 8])).toBe("Back to 8 {1}.");
  });

  it("has nothing to say for no template", () => {
    expect(renderWhy(null)).toBeNull();
    expect(renderWhy(undefined)).toBeNull();
    expect(renderWhy(["Nothing logged yet — this session sets the baseline."])).toBe(
      "Nothing logged yet — this session sets the baseline.",
    );
  });

  it("renders 0 as a visible number, not as missing", () => {
    // An argument of 0 is real data; the slot must render "0", not be left unfilled.
    expect(renderWhy(["Reset weight to {0} {1}.", 0, "kg"])).toBe(
      "Reset weight to 0 kg.",
    );
  });
});

describe("KIND_CHIP", () => {
  it("names every kind the engine can return, and hides only 'off'", () => {
    for (const kind of PRESCRIPTION_KINDS) {
      expect(kind in KIND_CHIP).toBe(true);
    }
    expect(KIND_CHIP.off).toBeNull();
    expect(KIND_CHIP.up).toContain("↑");
    expect(KIND_CHIP.deload).toContain("↓");
  });
});

describe("describeTarget", () => {
  it("reads a weighted target as load × reps in the prescription's unit", () => {
    expect(describeTarget({ ...base, weight: 65, reps: 8 })).toBe("65 kg × 8");
    expect(describeTarget({ ...base, unit: "lb", weight: 132.5, reps: 6 })).toBe(
      "132.5 lb × 6",
    );
  });

  it("reads bodyweight work by its reps and sets, never as zero load", () => {
    expect(describeTarget({ ...base, weight: 0, reps: 9 })).toBe("9 reps");
    expect(describeTarget({ ...base, weight: 0, reps: 8, sets: 4 })).toBe("4 × 8 reps");
  });

  it("reads a hold by its seconds", () => {
    expect(describeTarget({ ...base, seconds: 50 })).toBe("50 s");
    expect(describeTarget({ ...base, seconds: 50, sets: 3 })).toBe("3 × 50 s");
  });

  it("has no target line when the prescription names no number", () => {
    expect(describeTarget({ ...base, kind: "first" })).toBeNull();
    expect(describeTarget({ ...base, weight: 60 })).toBe("60 kg");
  });
});
