import { describe, expect, it } from "vitest";

import { FEEL_DROP_WHY } from "@/domain/progression/effort";
import { PAIN_HOLD_WHY } from "@/domain/progression/from-cyclefit";
import {
  KIND_CHIP,
  chipOf,
  currentReason,
  describeTarget,
  isCapturedReason,
  isFeelDrop,
  renderWhy,
  startingLoadCopy,
  withStartingLoadSource,
  type PrescriptionCopyInput,
} from "@/lib/progression/why-copy";
import { PRESCRIPTION_KINDS } from "@/domain/progression/policies";
import { MANUAL_SET_SEQUENCE_REASON } from "@/domain/workouts/planned-set-prescription";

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
    expect(renderWhy(["Stalled {0} workouts. Deload to {1} {2}.", 3, 55, "kg"])).toBe(
      "Stalled 3 workouts. Deload to 55 kg.",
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
    expect(renderWhy(["Nothing logged yet. This workout sets the baseline."])).toBe(
      "Nothing logged yet. This workout sets the baseline.",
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
    why: ["Stalled {0} workouts. Deload to {1} {2}.", 3, 55, "kg"],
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
  it("reads a weighted target as reps then load, in the prescription's unit, as every screen does", () => {
    expect(describeTarget({ ...base, weight: 65, reps: 8 })).toBe("8 reps · 65 kg");
    expect(describeTarget({ ...base, weight: 65, reps: 8, sets: 4 })).toBe(
      "4 × 8 · 65 kg",
    );
    expect(describeTarget({ ...base, unit: "lb", weight: 132.5, reps: 6 })).toBe(
      "6 reps · 132.5 lb",
    );
    expect(describeTarget({ ...base, weight: 65, reps: 8, sets: 4 }, "spoken")).toBe(
      "4 sets of 8 at 65 kilograms",
    );
  });

  it("reads bodyweight work by its reps and sets, never as zero load", () => {
    expect(describeTarget({ ...base, weight: 0, reps: 9 })).toBe("9 reps");
    expect(describeTarget({ ...base, weight: 0, reps: 8, sets: 4 })).toBe("4 × 8");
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
      "From your recent Barbell row workouts",
    );
  });
});

describe("a pain hold frozen before the wording changed", () => {
  const dashed =
    "Pain was flagged last time — same target, nothing added until it is clear.";
  const plain =
    "Pain was flagged last time, so nothing is added. Keep it the same, or go easier if it still hurts.";

  it("reads the wording with a dash as the current one", () => {
    expect(renderWhy([dashed])).toBe(PAIN_HOLD_WHY);
  });

  it("still renders the other older wording as stored", () => {
    expect(renderWhy([plain])).toBe(plain);
  });

  it.each([dashed, plain])("is not the current wording: %s", (stored) => {
    expect(stored).not.toBe(PAIN_HOLD_WHY);
  });

  it("is the wording the owner chose", () => {
    expect(PAIN_HOLD_WHY).toBe(
      "Pain was flagged last time, so the target is held, not raised. Keep it, or go easier if it still hurts.",
    );
  });
});

describe("a reason frozen with the em-dash wording", () => {
  it("renders as the current sentence, with its arguments", () => {
    expect(renderWhy(["Stalled {0} sessions — deload to {1} {2}.", 3, 55, "kg"])).toBe(
      "Stalled 3 workouts. Deload to 55 kg.",
    );
    expect(
      renderWhy(["Your last set felt hard — same weight until it feels right."]),
    ).toBe("Your last set felt hard. Same weight until it feels right.");
  });

  it("still carries a starting-weight source appended to the old template", () => {
    // What `withStartingLoadSource` stored: the old template, then the source slot.
    expect(
      renderWhy([
        "Every rep last time — {0} {1} more. {2}.",
        2.5,
        "kg",
        "From your last 3 Pull days",
      ]),
    ).toBe("Every rep last time. 2.5 kg more. From your last 3 Pull days.");
  });

  it("is still a step down the lifter asked for", () => {
    const old = {
      kind: "deload",
      why: ["Hard two workouts running — down {0} {1}.", 2.5, "kg"],
    } as const;
    expect(isFeelDrop(old)).toBe(true);
    expect(chipOf(old)).toBe("↓ Down a step");
    expect(isFeelDrop({ ...old, kind: "hold" })).toBe(false);
  });

  it("leaves a reason this build never worded alone", () => {
    expect(renderWhy(["Something else — entirely."])).toBe(
      "Something else — entirely.",
    );
  });
});

describe("isCapturedReason", () => {
  it("matches the sentence the workout froze, in the current wording or the old one", () => {
    const current = ["Stalled {0} workouts. Deload to {1} {2}.", 3, 55, "kg"] as const;
    const old = ["Stalled {0} sessions — deload to {1} {2}.", 3, 55, "kg"] as const;

    expect(isCapturedReason("Stalled 3 workouts. Deload to 55 kg.", current)).toBe(
      true,
    );
    expect(isCapturedReason("Stalled 3 sessions — deload to 55 kg.", old)).toBe(true);
    expect(isCapturedReason("Stalled 3 workouts. Deload to 55 kg.", old)).toBe(true);
  });

  it("matches an old sentence the workout froze against the reason in today's words", () => {
    const current = ["Stalled {0} workouts. Deload to {1} {2}.", 3, 55, "kg"] as const;

    expect(isCapturedReason("Stalled 3 sessions — deload to 55 kg.", current)).toBe(
      true,
    );
    expect(isCapturedReason("Stalled 3 sessions. Deload to 55 kg.", current)).toBe(
      true,
    );
    expect(
      isCapturedReason(
        "Nothing logged yet. This session sets the baseline. From your recent Row sessions.",
        withStartingLoadSource(
          ["Nothing logged yet. This workout sets the baseline."],
          "From your recent Row workouts",
        ),
      ),
    ).toBe(true);
  });
});

describe("currentReason", () => {
  it("reads a sentence frozen in an old wording in today's words", () => {
    expect(currentReason("Stalled 3 sessions — deload to 55 kg.")).toBe(
      "Stalled 3 workouts. Deload to 55 kg.",
    );
    expect(
      currentReason("Missed reps 2 sessions running. Reset to 60 kg and work back up."),
    ).toBe("Missed reps 2 workouts running. Reset to 60 kg and work back up.");
    expect(
      currentReason(
        "Individual warm-up or varying set targets use manual progression so one repeated target cannot replace the sequence.",
      ),
    ).toBe(MANUAL_SET_SEQUENCE_REASON);
  });

  it("keeps an argument the old wording names twice", () => {
    expect(
      currentReason(
        "80 % of a 100 kg training max is 80 kg — the first session sets the baseline.",
      ),
    ).toBe(
      "80 % of a 100 kg training max is 80 kg. The first workout sets the baseline.",
    );
  });

  it("rewords the starting weight's source, after an old reason or on its own", () => {
    expect(
      currentReason(
        "Nothing logged yet — this session sets the baseline. From your recent Row sessions.",
      ),
    ).toBe(
      "Nothing logged yet. This workout sets the baseline. From your recent Row workouts.",
    );
    expect(
      currentReason(
        "Same weight. Aim for 8 reps this time. From your recent Row sessions.",
      ),
    ).toBe("Same weight. Aim for 8 reps this time. From your recent Row workouts.");
    expect(currentReason("From your recent Row sessions.")).toBe(
      "From your recent Row workouts.",
    );
  });

  it("leaves today's words and a reason of its own as they are", () => {
    expect(currentReason("Stalled 3 workouts. Deload to 55 kg.")).toBe(
      "Stalled 3 workouts. Deload to 55 kg.",
    );
    expect(currentReason("Held at the coach's number after a missed week.")).toBe(
      "Held at the coach's number after a missed week.",
    );
    expect(currentReason(null)).toBeNull();
    expect(currentReason(undefined)).toBeNull();
  });

  it("is false for a reason of its own, and when there is nothing to compare", () => {
    const why = ["Stalled {0} workouts. Deload to {1} {2}.", 3, 55, "kg"] as const;
    expect(isCapturedReason("Your own target", why)).toBe(false);
    expect(isCapturedReason(null, why)).toBe(false);
    expect(isCapturedReason("Your own target", null)).toBe(false);
  });
});

describe("withStartingLoadSource", () => {
  it("adds the source as a closing sentence without changing the engine's slots", () => {
    const why = withStartingLoadSource(
      ["Held every set. Target up by {0} {1}.", 2.5, "kg"],
      "From your last 3 Pull days",
    );

    expect(renderWhy(why)).toBe(
      "Held every set. Target up by 2.5 kg. From your last 3 Pull days.",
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
