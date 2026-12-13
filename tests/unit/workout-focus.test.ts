import { describe, expect, it } from "vitest";

import {
  applyWalkOrder,
  blockSetProgress,
  currentEntryLogId,
  focusPosition,
  initialFocusIndex,
  moveInWalk,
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

type Set = { completed: boolean; setNumber: number };

function block(input: {
  key: string;
  sets: boolean[][];
  group?: { kind: "superset" | "circuit"; label: string } | undefined;
}): WorkoutBlock {
  const entries = input.sets.map((sets, index) => ({
    log: {
      id: `${input.key}-${String(index)}`,
      setLogs: sets.map((completed, at): Set => ({ completed, setNumber: at + 1 })),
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

  it("counts a one-sided set once, done only when both sides are", () => {
    const unilateral = {
      key: "u",
      group: null,
      label: null,
      entries: [
        {
          log: {
            id: "u-0",
            setLogs: [
              { completed: true, setNumber: 1, side: "left" },
              { completed: true, setNumber: 1, side: "right" },
              { completed: true, setNumber: 2, side: "left" },
              { completed: false, setNumber: 2, side: "right" },
            ],
          },
          planned: null,
          partnerLabel: null,
        },
      ],
    } as unknown as WorkoutBlock;

    expect(blockSetProgress(unilateral)).toEqual({ done: 1, total: 2 });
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

describe("which partner of a unit is being worked", () => {
  const superset = (sets: boolean[][]): WorkoutBlock =>
    block({ key: "u", sets, group: { kind: "superset", label: "A" } });

  it("is the only exercise of a single-exercise unit while it has a set to do", () => {
    expect(currentEntryLogId(block({ key: "u", sets: [[true, false]] }))).toBe("u-0");
  });

  it("is nothing once every set of the unit is done", () => {
    expect(currentEntryLogId(block({ key: "u", sets: [[true]] }))).toBeNull();
  });

  it("starts with the first partner", () => {
    expect(
      currentEntryLogId(
        superset([
          [false, false],
          [false, false],
        ]),
      ),
    ).toBe("u-0");
  });

  it("hands over to the partner owed the same round once the first has logged it", () => {
    expect(
      currentEntryLogId(
        superset([
          [true, false],
          [false, false],
        ]),
      ),
    ).toBe("u-1");
  });

  it("comes back to the first partner when the round is level again", () => {
    expect(
      currentEntryLogId(
        superset([
          [true, false],
          [true, false],
        ]),
      ),
    ).toBe("u-0");
  });

  it("stays with a partner that has sets left when the other has finished", () => {
    expect(currentEntryLogId(superset([[true], [true, false]]))).toBe("u-1");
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
  it("numbers an ungrouped exercise against the walk's units, without calling them exercises", () => {
    expect(focusPosition(block({ key: "a", sets: [[false]] }), 2, 7)).toEqual({
      position: "3 of 7",
      unit: null,
    });
  });

  it("puts the position first and names the group after it", () => {
    const superset = block({
      key: "a",
      sets: [[false], [false]],
      group: { kind: "superset", label: "A" },
    });

    expect(focusPosition(superset, 2, 3)).toEqual({
      position: "3 of 3",
      unit: "Superset A",
    });
  });

  it("calls a circuit a circuit, and copes with a label that was cleared", () => {
    const circuit = block({
      key: "a",
      sets: [[false], [false], [false]],
      group: { kind: "circuit", label: "" },
    });

    expect(focusPosition(circuit, 0, 2)).toEqual({
      position: "1 of 2",
      unit: "Circuit",
    });
  });
});

describe("the order the day is walked in", () => {
  const ids = ["a", "b", "c", "d"];

  it("is the plan's order until the user changes it", () => {
    expect(applyWalkOrder(ids, [], [])).toEqual(["a", "b", "c", "d"]);
  });

  it("follows the saved order", () => {
    expect(applyWalkOrder(ids, ["c", "a", "d", "b"], [])).toEqual(["c", "a", "d", "b"]);
  });

  it("forgets units that are no longer in the workout", () => {
    expect(applyWalkOrder(["a", "c"], ["c", "x", "b", "a"], [])).toEqual(["c", "a"]);
  });

  it("puts a unit the saved order never saw at the end", () => {
    expect(applyWalkOrder(ids, ["b", "a"], [])).toEqual(["b", "a", "c", "d"]);
  });

  it("walks skipped units last, keeping their saved order among themselves", () => {
    expect(applyWalkOrder(ids, ["c", "a", "d", "b"], ["c", "a"])).toEqual([
      "d",
      "b",
      "c",
      "a",
    ]);
  });

  it("puts a skipped unit back where it was once it is no longer skipped", () => {
    const order = ["c", "a", "d", "b"];

    expect(applyWalkOrder(ids, order, ["a"])).toEqual(["c", "d", "b", "a"]);
    expect(applyWalkOrder(ids, order, [])).toEqual(order);
  });

  it("ignores a skipped id that is not in the workout and never repeats a unit", () => {
    expect(applyWalkOrder(ids, ["a", "a", "b"], ["zz"])).toEqual(["a", "b", "c", "d"]);
  });

  it("does not change what it was given", () => {
    const order = ["b", "a"];
    const skipped = ["a"];

    applyWalkOrder(ids, order, skipped);

    expect(order).toEqual(["b", "a"]);
    expect(skipped).toEqual(["a"]);
    expect(ids).toEqual(["a", "b", "c", "d"]);
  });
});

describe("moving a unit in the walk", () => {
  it("swaps it with its neighbour", () => {
    expect(moveInWalk(["a", "b", "c"], "b", -1)).toEqual(["b", "a", "c"]);
    expect(moveInWalk(["a", "b", "c"], "b", 1)).toEqual(["a", "c", "b"]);
  });

  it("steps over skipped units, which keep their places", () => {
    expect(moveInWalk(["a", "b", "c", "d"], "a", 1, ["b"])).toEqual([
      "c",
      "b",
      "a",
      "d",
    ]);
    expect(moveInWalk(["a", "b", "c", "d"], "d", -1, ["c"])).toEqual([
      "a",
      "d",
      "c",
      "b",
    ]);
  });

  it("does not move past the last unit that is not skipped", () => {
    expect(moveInWalk(["a", "b", "c"], "a", 1, ["b", "c"])).toEqual(["a", "b", "c"]);
  });

  it("stays put at either end or when the unit is unknown", () => {
    expect(moveInWalk(["a", "b"], "a", -1)).toEqual(["a", "b"]);
    expect(moveInWalk(["a", "b"], "b", 1)).toEqual(["a", "b"]);
    expect(moveInWalk(["a", "b"], "z", 1)).toEqual(["a", "b"]);
  });
});
