import { describe, expect, it } from "vitest";

import { explain } from "@/domain/review/explanations";
import {
  currentBlockingReasons,
  currentExplanation,
} from "@/domain/review/legacy-explanations";

const args = {
  exerciseName: "Push-up",
  targets: {
    sets: 5,
    repMin: 10,
    repMax: 15,
    targetLoad: null,
    targetDurationSeconds: null,
  },
};

describe("currentExplanation", () => {
  it("words a stored bodyweight-ceiling sentence as explain does today", () => {
    const stored =
      "Push-up is already at 5 sets, so more sets are no longer the way forward — added load or a harder movement is.";
    expect(currentExplanation(stored)).toBe(
      "Push-up is already at 5 sets, so more sets are no longer the way forward. Added load or a harder movement is.",
    );
  });

  it("words a stored main-lift sentence as explain does today", () => {
    expect(
      currentExplanation(
        "Back squat is a main lift, so it stays put — variety comes from the accessories around it.",
      ),
    ).toBe(
      "Back squat is a main lift, so it stays put. Variety comes from the accessories around it.",
    );
  });

  it("is the sentence explain writes today, for the same exercise", () => {
    const written = explain("compound_preserved", { exerciseName: "Back squat" });
    expect(written).not.toContain("—");
    expect(currentExplanation(written)).toBe(written);
    expect(
      currentExplanation(written.replace("stays put. Variety", "stays put — variety")),
    ).toBe(written);

    const ceiling = explain("bodyweight_max_sets", args);
    expect(ceiling).not.toContain("—");
    expect(
      currentExplanation(ceiling.replace("way forward. Added", "way forward — added")),
    ).toBe(ceiling);
  });

  it("leaves every other sentence alone", () => {
    for (const text of [
      "Pain was flagged this cycle, so nothing is added until it has settled.",
      "A sentence of someone's own — with a dash.",
      "",
    ]) {
      expect(currentExplanation(text)).toBe(text);
    }
  });
});

describe("currentBlockingReasons", () => {
  it("rewords each stored reason's explanation and keeps the rest of it", () => {
    const stored = [
      {
        reasonCode: "compound_preserved",
        explanation:
          "Back squat is a main lift, so it stays put — variety comes from the accessories around it.",
      },
      { reasonCode: "pain_reported", explanation: "Pain was flagged this cycle." },
    ];
    expect(currentBlockingReasons(stored)).toEqual([
      {
        reasonCode: "compound_preserved",
        explanation:
          "Back squat is a main lift, so it stays put. Variety comes from the accessories around it.",
      },
      { reasonCode: "pain_reported", explanation: "Pain was flagged this cycle." },
    ]);
  });

  it("passes through anything that is not a list of reasons", () => {
    expect(currentBlockingReasons(null)).toBeNull();
    expect(currentBlockingReasons({ explanation: "x" })).toEqual({ explanation: "x" });
    expect(currentBlockingReasons([1, null, { reasonCode: "a" }])).toEqual([
      1,
      null,
      { reasonCode: "a" },
    ]);
  });
});
