import { describe, expect, it } from "vitest";

import { FEEL_DROP_WHY } from "@/domain/progression/effort";
import { PAIN_HOLD_WHY } from "@/domain/progression/from-cyclefit";
import {
  KIND_CHIP,
  chipOf,
  describeTarget,
  isFeelDrop,
  renderWhy,
  startingLoadCopy,
  withStartingLoadSource,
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

describe("chipOf", () => {
  const stall = {
    kind: "deload",
    why: ["Stalled {0} sessions — deload to {1} {2}.", 3, 55, "kg"],
  } as const;
  const drop = { kind: "deload", why: [FEEL_DROP_WHY, 2.5, "kg"] } as const;

  it("calls a step down for two Hard workouts a step down, not a deload", () => {
    expect(isFeelDrop(drop)).toBe(true);
    expect(chipOf(drop)).toBe("↓ Down a step");
    expect(chipOf(drop)).not.toMatch(/deload/i);
  });

  it("keeps the kind's own chip for everything else", () => {
    expect(isFeelDrop(stall)).toBe(false);
    expect(chipOf(stall)).toBe(KIND_CHIP.deload);
    expect(chipOf({ kind: "deload", why: null })).toBe(KIND_CHIP.deload);
    expect(chipOf({ kind: "up", why: null })).toBe(KIND_CHIP.up);
    expect(chipOf({ kind: "off", why: null })).toBeNull();
    // The drop's words on any other kind do not make it a drop.
    expect(isFeelDrop({ kind: "hold", why: [FEEL_DROP_WHY, 2.5, "kg"] })).toBe(false);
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

describe("startingLoadCopy", () => {
  const names = { dayName: "Pull", exerciseName: "Barbell row" };

  it("names the last same-named days, at most three", () => {
    expect(startingLoadCopy({ kind: "same_day", sessions: 3 }, names)).toBe(
      "From your last 3 Pull days",
    );
    expect(startingLoadCopy({ kind: "same_day", sessions: 8 }, names)).toBe(
      "From your last 3 Pull days",
    );
    expect(startingLoadCopy({ kind: "same_day", sessions: 2 }, names)).toBe(
      "From your last 2 Pull days",
    );
    expect(startingLoadCopy({ kind: "same_day", sessions: 1 }, names)).toBe(
      "From your last Pull day",
    );
  });

  it("names the exercise when only other days supplied the weight", () => {
    expect(startingLoadCopy({ kind: "any_day", sessions: 4 }, names)).toBe(
      "From your recent Barbell row sessions",
    );
  });
});

describe("a pain hold frozen before the wording changed", () => {
  const legacy = [
    "Pain was flagged last time — same target, nothing added until it is clear.",
    "Pain was flagged last time, so nothing is added. Keep it the same, or go easier if it still hurts.",
  ];

  it.each(legacy)("still renders as stored: %s", (stored) => {
    expect(renderWhy([stored])).toBe(stored);
  });

  it.each(legacy)("is not the current wording: %s", (stored) => {
    expect(stored).not.toBe(PAIN_HOLD_WHY);
  });

  it("is the wording the owner chose", () => {
    expect(PAIN_HOLD_WHY).toBe(
      "Pain was flagged last time, so the target is held, not raised. Keep it, or go easier if it still hurts.",
    );
  });
});

describe("withStartingLoadSource", () => {
  it("adds the source as a closing sentence without changing the engine's slots", () => {
    const why = withStartingLoadSource(
      ["Held every set — target up by {0} {1}.", 2.5, "kg"],
      "From your last 3 Pull days",
    );

    expect(renderWhy(why)).toBe(
      "Held every set — target up by 2.5 kg. From your last 3 Pull days.",
    );
  });

  it("says only the source when the engine gave no reason", () => {
    expect(renderWhy(withStartingLoadSource(null, "From your last Pull day"))).toBe(
      "From your last Pull day.",
    );
  });

  it("leaves a reason other code recognises by its text exactly as it was", () => {
    for (const fixed of [FEEL_DROP_WHY, PAIN_HOLD_WHY]) {
      expect(
        withStartingLoadSource([fixed, 1, "kg"], "From your last Pull day"),
      ).toEqual([fixed, 1, "kg"]);
    }
  });
});
