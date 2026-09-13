import { describe, expect, it } from "vitest";

import {
  blockSetProgress,
  focusPositionLabel,
  initialFocusIndex,
  resolveFocusIndex,
} from "@/lib/workouts/workout-focus";
import type { WorkoutBlock } from "@/lib/workouts/exercise-groups";

/**
 * Which unit the focused logger is on.
 *
 * Tested as data because the rules that matter are about a session moving
 * underneath the choice: a set arriving, a projection dropping an exercise, a
 * queue refresh rebuilding every object. A rendered tree would exercise one of
 * those at a time and hide the rest behind timing.
 */

type Set = { completed: boolean };

function block(input: {
  key: string;
  sets: boolean[][];
  group?: { kind: "superset" | "circuit"; label: string } | undefined;
}): WorkoutBlock {
  const entries = input.sets.map((sets, index) => ({
    log: {
      id: `${input.key}-${String(index)}`,
      setLogs: sets.map((completed): Set => ({ completed })),
    },
    planned: null,
    partnerLabel: null,
  }));

  return {
    key: input.key,
    group:
      input.group === undefined
        ? null
        : { id: `${input.key}-group`, kind: input.group.kind },
    label: input.group?.label ?? null,
    entries,
  } as unknown as WorkoutBlock;
}

describe("counting a unit's sets", () => {
  it("counts the whole group, not one partner", () => {
    const superset = block({
      key: "a",
      sets: [
        [true, false],
        [true, true],
      ],
      group: { kind: "superset", label: "A" },
    });

    expect(blockSetProgress(superset)).toEqual({ done: 3, total: 4 });
  });

  it("reports nothing to do for a unit with no sets", () => {
    expect(blockSetProgress(block({ key: "a", sets: [[]] }))).toEqual({
      done: 0,
      total: 0,
    });
  });
});

describe("where a fresh mount starts", () => {
  it("lands on the first unit with a set still to do", () => {
    const blocks = [
      block({ key: "a", sets: [[true]] }),
      block({ key: "b", sets: [[true, false]] }),
      block({ key: "c", sets: [[false]] }),
    ];

    expect(initialFocusIndex(blocks)).toBe(1);
  });

  /**
   * A workout with everything logged is one the user is about to finish. The
   * top of it is the wrong place to put them.
   */
  it("lands on the last unit when the workout is finished", () => {
    const blocks = [
      block({ key: "a", sets: [[true]] }),
      block({ key: "b", sets: [[true]] }),
    ];

    expect(initialFocusIndex(blocks)).toBe(1);
  });

  it("has nowhere to land in an empty workout", () => {
    expect(initialFocusIndex([])).toBe(-1);
  });
});

describe("holding the choice while the session moves", () => {
  const blocks = [
    block({ key: "a", sets: [[false]] }),
    block({ key: "b", sets: [[false]] }),
    block({ key: "c", sets: [[false]] }),
  ];

  it("follows the unit by key when the blocks are rebuilt around it", () => {
    // The projection mints fresh objects on every queue read; the key is what
    // survives that, and an index alone would not.
    const rebuilt = [blocks[1]!, blocks[0]!, blocks[2]!];

    expect(resolveFocusIndex(rebuilt, { key: "a", index: 0 })).toBe(1);
  });

  it("takes the unit that followed when the chosen one is gone", () => {
    expect(resolveFocusIndex([blocks[0]!, blocks[2]!], { key: "b", index: 1 })).toBe(1);
  });

  it("falls back to the last unit when the one that went was last", () => {
    expect(resolveFocusIndex([blocks[0]!], { key: "c", index: 2 })).toBe(0);
  });

  it("starts from the rule again when nothing has been chosen", () => {
    expect(resolveFocusIndex(blocks, null)).toBe(0);
  });

  it("has no answer for an empty workout", () => {
    expect(resolveFocusIndex([], { key: "a", index: 0 })).toBe(-1);
  });
});

describe("naming the unit", () => {
  it("numbers an ungrouped exercise against the units, not the exercises", () => {
    expect(focusPositionLabel(block({ key: "a", sets: [[false]] }), 2, 7)).toBe(
      "Exercise 3 of 7",
    );
  });

  it("names a superset by its label and its size", () => {
    const superset = block({
      key: "a",
      sets: [[false], [false]],
      group: { kind: "superset", label: "A" },
    });

    expect(focusPositionLabel(superset, 0, 3)).toBe("Superset A · 2 exercises");
  });

  it("calls a circuit a circuit, and copes with a label that was cleared", () => {
    const circuit = block({
      key: "a",
      sets: [[false], [false], [false]],
      group: { kind: "circuit", label: "" },
    });

    expect(focusPositionLabel(circuit, 0, 2)).toBe("Circuit · 3 exercises");
  });
});
