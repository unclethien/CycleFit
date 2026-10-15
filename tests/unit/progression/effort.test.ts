/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/lib/effort.test.js), licensed AGPL-3.0-or-later; see NOTICE.md.
 * Adapted: only the cases for the scale itself are ported. openGym's windowed
 * summaries, weekly averages and histograms read its whole store and belong
 * with the stats screens.
 */
import { describe, expect, it } from "vitest";

import {
  EFFORT,
  HARD_RIR,
  avgRir,
  capEffort,
  EASY_FROM_RIR,
  FEEL_TAPS_SINCE,
  HARD_BELOW_RIR,
  feelOf,
  feelOfAverage,
  isHardSet,
  rirForFeel,
  rirOf,
  stepEffort,
  targetRirOf,
  toScale,
} from "@/domain/progression/effort";

describe("rirOf", () => {
  it("reads RIR straight and RPE as its mirror — RPE 8 is RIR 2", () => {
    expect(rirOf({ rir: 2 })).toBe(2);
    expect(rirOf({ rpe: 8 })).toBe(2);
    expect(rirOf({ rpe: 9.5 })).toBe(0.5);
  });

  it("keeps a rated 0 and rejects everything that only looks like one", () => {
    // taken to failure — a rating, not "empty"
    expect(rirOf({ rir: 0 })).toBe(0);
    expect(rirOf({ rpe: 10 })).toBe(0);
    expect(rirOf({})).toBe(null);
    expect(rirOf({ rir: null })).toBe(null);
    expect(rirOf(null)).toBe(null);
  });

  it("prefers the scale the set itself was logged on when a file wrote both", () => {
    expect(rirOf({ rir: 3, rpe: 9 })).toBe(3);
  });
});

describe("toScale", () => {
  it("converts back to whichever scale is on screen", () => {
    expect(toScale("rir", 2)).toBe(2);
    expect(toScale("rpe", 2)).toBe(8);
    expect(toScale("rpe", 0)).toBe(10);
    expect(toScale("rir", null)).toBe(null);
  });

  it("does not let the round trip produce float dust", () => {
    expect(toScale("rpe", 10 - 7.5)).toBe(7.5);
  });
});

describe("avgRir", () => {
  it("averages the rated sets and ignores the rest", () => {
    expect(avgRir([{ rir: 1 }, { rir: 3 }])).toBe(2);
    // RPE 7 = RIR 3
    expect(avgRir([{ rir: 1 }, {}, { rpe: 7 }])).toBe(2);
  });

  it("is null rather than 0 when nothing was rated", () => {
    expect(avgRir([{}, { rir: null }])).toBe(null);
    expect(avgRir([])).toBe(null);
    expect(avgRir(null)).toBe(null);
  });
});

describe("isHardSet", () => {
  it("draws the line at the effort that actually drives adaptation", () => {
    expect(isHardSet({ rir: HARD_RIR })).toBe(true);
    expect(isHardSet({ rir: HARD_RIR + 0.5 })).toBe(false);
    expect(isHardSet({ rpe: 10 })).toBe(true);
    // unrated is not hard, and not easy either
    expect(isHardSet({})).toBe(false);
  });
});

describe("stepEffort", () => {
  it("starts an empty cell at the bottom of the scale rather than at failure", () => {
    expect(stepEffort("rir", null, 1)).toBe(EFFORT.rir.min);
    expect(stepEffort("rpe", null, 1)).toBe(EFFORT.rpe.min);
  });

  it("leaves an empty cell empty when stepped down, so a mistap is undoable", () => {
    expect(stepEffort("rir", null, -1)).toBe(null);
    expect(stepEffort("rir", 0, -1)).toBe(null);
  });

  it("walks the scale in even steps and stops at the ceiling", () => {
    expect(stepEffort("rir", 2, 1)).toBe(2.5);
    expect(stepEffort("rir", 2, -1)).toBe(1.5);
    expect(stepEffort("rir", EFFORT.rir.max, 1)).toBe(EFFORT.rir.max);
  });
});

describe("capEffort", () => {
  it("caps a typed value but never floors it mid-keystroke", () => {
    expect(capEffort("rpe", 12)).toBe(10);
    expect(capEffort("rpe", 3)).toBe(3);
    expect(capEffort("rir", null)).toBe(null);
  });
});

describe("feelOf", () => {
  it("puts every RIR in exactly one of three half-open bands", () => {
    expect(HARD_BELOW_RIR).toBe(2);
    expect(EASY_FROM_RIR).toBe(4);
    const edges: [number, "hard" | "right" | "easy"][] = [
      [0, "hard"],
      [0.5, "hard"],
      [1.5, "hard"],
      [1.99, "hard"],
      [2, "right"],
      [3, "right"],
      [3.5, "right"],
      [3.99, "right"],
      [4, "easy"],
      [6, "easy"],
    ];
    for (const [rir, feel] of edges) expect(feelOf({ rir }), `rir ${rir}`).toBe(feel);
  });

  it("reads RPE through RIR, so half-step RPEs have a bucket too", () => {
    expect(feelOf({ rpe: 10 })).toBe("hard");
    expect(feelOf({ rpe: 9 })).toBe("hard");
    expect(feelOf({ rpe: 8.5 })).toBe("hard");
    expect(feelOf({ rpe: 8 })).toBe("right");
    expect(feelOf({ rpe: 6.5 })).toBe("right");
    expect(feelOf({ rpe: 6 })).toBe("easy");
  });

  it("calls an unrated set nothing, and 0 a rating", () => {
    expect(feelOf({})).toBeNull();
    expect(feelOf(null)).toBeNull();
    expect(feelOf({ rir: null, rpe: null })).toBeNull();
    expect(feelOf({ rir: 0 })).toBe("hard");
  });

  it("saves each tap as a value that reads back as the same tap", () => {
    expect(rirForFeel("hard")).toBe(0);
    expect(rirForFeel("right")).toBe(2);
    expect(rirForFeel("easy")).toBe(4);
    for (const feel of ["hard", "right", "easy"] as const)
      expect(feelOf({ rir: rirForFeel(feel) })).toBe(feel);
  });
});

describe("feelOfAverage", () => {
  it("rounds a mean to the nearest tap value: Hard 0, Right 2, Easy 4", () => {
    const edges: [number, "hard" | "right" | "easy"][] = [
      [0, "hard"],
      [0.99, "hard"],
      [1, "right"],
      [1.5, "right"],
      [2, "right"],
      [2.99, "right"],
      [3, "easy"],
      [4, "easy"],
      [7, "easy"],
    ];
    for (const [mean, feel] of edges)
      expect(feelOfAverage(mean), `mean ${mean}`).toBe(feel);
  });

  it("does not lean Hard the way a single set does: one Hard and three Right is Right", () => {
    // Mean RIR (0 + 2 + 2 + 2) / 4 = 1.5.
    expect(feelOf({ rir: 1.5 })).toBe("hard");
    expect(feelOfAverage(1.5)).toBe("right");
  });

  it("calls nothing rated nothing", () => {
    expect(feelOfAverage(null)).toBeNull();
    expect(feelOfAverage(undefined)).toBeNull();
  });
});

describe("targetRirOf", () => {
  it("keeps a plan's own RIR target", () => {
    expect(targetRirOf({ targetRir: 2, targetRpe: null })).toBe(2);
    expect(targetRirOf({ targetRir: 0, targetRpe: 8 })).toBe(0);
  });

  it("converts an old RPE target to RIR", () => {
    expect(targetRirOf({ targetRir: null, targetRpe: 8 })).toBe(2);
    expect(targetRirOf({ targetRir: null, targetRpe: 10 })).toBe(0);
    expect(targetRirOf({ targetRir: null, targetRpe: 6 })).toBe(4);
  });

  it("rounds a half-step RPE to a whole RIR, since the plan column holds integers", () => {
    expect(Number.isInteger(targetRirOf({ targetRir: null, targetRpe: 8.5 }))).toBe(
      true,
    );
    expect(targetRirOf({ targetRir: null, targetRpe: 8.5 })).toBe(2);
  });

  it("stays empty when neither was set", () => {
    expect(targetRirOf({ targetRir: null, targetRpe: null })).toBeNull();
  });
});

describe("FEEL_TAPS_SINCE", () => {
  it("is a valid ISO instant", () => {
    expect(Number.isNaN(Date.parse(FEEL_TAPS_SINCE))).toBe(false);
    expect(new Date(FEEL_TAPS_SINCE).toISOString()).toBe(FEEL_TAPS_SINCE);
  });
});
