import { describe, expect, it } from "vitest";

import { setVariantFor } from "@/lib/workouts/modality";
import {
  lastSetLabel,
  lastSetText,
  type SummarizableSet,
} from "@/lib/workouts/set-summary";

function previous(overrides: Partial<SummarizableSet>): SummarizableSet {
  return {
    side: "both",
    isWarmup: false,
    loadKg: null,
    addedLoadKg: null,
    assistedLoadKg: null,
    bodyweightKg: null,
    reps: null,
    durationSeconds: null,
    distanceM: null,
    speedKmh: null,
    inclinePct: null,
    rir: null,
    rpe: null,
    effortScale: null,
    ...overrides,
  };
}

describe("the Last column's text", () => {
  const strength = setVariantFor({ modality: "strength" });

  it("says load times reps in the user's unit", () => {
    expect(lastSetText(previous({ loadKg: "61.23", reps: 5 }), strength, "lb")).toBe(
      "135×5",
    );
    expect(lastSetText(previous({ loadKg: "60", reps: 8 }), strength, "kg")).toBe(
      "60×8",
    );
  });

  it("says what is there when half of a set was recorded", () => {
    expect(lastSetText(previous({ reps: 12 }), strength, "lb")).toBe("12");
    expect(lastSetText(previous({ loadKg: "45.36" }), strength, "lb")).toBe("100");
  });

  it("leaves effort out, since it has its own column", () => {
    expect(
      lastSetText(
        previous({ loadKg: "60", reps: 8, rir: 2, effortScale: "rir" }),
        strength,
        "kg",
      ),
    ).toBe("60×8");
  });

  it("follows the measurements of the row's own modality", () => {
    expect(
      lastSetText(
        previous({ durationSeconds: 45, loadKg: "60" }),
        setVariantFor({ modality: "timed" }),
        "kg",
      ),
    ).toBe("45s");
    expect(
      lastSetText(
        previous({ reps: 8, addedLoadKg: "10" }),
        setVariantFor({ modality: "bodyweight" }),
        "kg",
      ),
    ).toBe("+10×8");
    expect(
      lastSetText(
        previous({ distanceM: "1200", durationSeconds: 300 }),
        setVariantFor({ modality: "distance" }),
        "kg",
      ),
    ).toBe("1200m 300s");
  });

  it("is null with no earlier set, or one that recorded nothing the row asks for", () => {
    expect(lastSetText(null, strength, "lb")).toBeNull();
    expect(lastSetText(previous({ durationSeconds: 30 }), strength, "lb")).toBeNull();
  });
});

describe("the Last column read aloud", () => {
  it("says a load and reps with the unit, so a clipped cell loses nothing", () => {
    expect(lastSetLabel("135×5", "lb")).toBe("Last time 135 lb by 5");
    expect(lastSetLabel("102.5×10", "kg")).toBe("Last time 102.5 kg by 10");
  });

  it("reads the other measurements as they are written", () => {
    expect(lastSetLabel("45s", "lb")).toBe("Last time 45s");
    expect(lastSetLabel("1200m 300s", "kg")).toBe("Last time 1200m 300s");
  });

  it("says plainly when there is nothing to compare with", () => {
    expect(lastSetLabel(null, "lb")).toBe("No previous set");
  });
});
