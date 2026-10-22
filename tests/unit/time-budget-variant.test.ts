import { describe, expect, it } from "vitest";

import {
  DURATION_ESTIMATOR_VERSION,
  selectTimeBudgetVariant,
  UnsupportedTimeBudgetVersionError,
  type TimeBudgetInput,
  type TimeBudgetGroup,
  type TimeBudgetSlot,
} from "@/domain/workouts/time-budget-variant";

/**
 * The selector, which is the one thing a phone and a server have to agree about
 * without talking to each other.
 *
 * Every case fixes both the outcome AND the reason, because "it fits" and "it
 * fits for the right reason" are different guarantees: a protection rule that
 * silently stopped firing would still produce a session of the right length,
 * made of the wrong work.
 */

/** Three sets of ten with two minutes' rest: 4.5 minutes of work. */
function slot(
  overrides: Partial<TimeBudgetSlot> & Pick<TimeBudgetSlot, "id" | "position">,
): TimeBudgetSlot {
  return {
    groupId: null,
    groupPosition: null,
    laterality: "bilateral",
    sets: 3,
    repMin: 8,
    repMax: 10,
    targetDurationSeconds: null,
    restSeconds: 60,
    plannedSets: null,
    patternBucket: "other",
    ...overrides,
  };
}

/** Four ungrouped 4.5-minute slots: twenty-one minutes with the warm-up. */
function plainDay(): TimeBudgetSlot[] {
  return [
    slot({ id: "a", position: 0, patternBucket: "knee" }),
    slot({ id: "b", position: 1, patternBucket: "arms" }),
    slot({ id: "c", position: 2, patternBucket: "core" }),
    slot({ id: "d", position: 3, patternBucket: "other" }),
  ];
}

const NO_GROUPS: TimeBudgetGroup[] = [];

/**
 * The selector's own rules are pinned against the first estimator, whose
 * arithmetic is easy to do by hand; the estimator's versions are exercised
 * where they are the subject, at the end of this file.
 */
const FIRST_ESTIMATOR = { selector: 1, protection: 1, estimator: 1 } as const;
const select = (input: TimeBudgetInput) =>
  selectTimeBudgetVariant({ versions: FIRST_ESTIMATOR, ...input });

describe("a budget the selector refuses to read", () => {
  it.each([
    ["a fraction", 12.5],
    ["below the floor", 4],
    ["above the ceiling", 241],
    ["not a number", "25"],
    ["NaN", Number.NaN],
    ["infinite", Number.POSITIVE_INFINITY],
    ["absent", undefined],
    ["null", null],
  ])("refuses %s rather than guessing", (_label, budgetMinutes) => {
    expect(select({ slots: plainDay(), groups: NO_GROUPS, budgetMinutes })).toEqual({
      status: "invalid-budget",
    });
  });
});

describe("work the estimator cannot measure", () => {
  it("refuses a fitting claim when a slot has no set count", () => {
    const slots = plainDay();
    slots[2] = slot({ id: "c", position: 2, sets: null });
    expect(select({ slots, groups: NO_GROUPS, budgetMinutes: 60 })).toEqual({
      status: "unmeasurable",
      slotIds: ["c"],
    });
  });

  it("refuses when a slot states neither reps, duration nor a prescribed set list", () => {
    const slots = plainDay();
    slots[1] = slot({ id: "b", position: 1, repMin: null, repMax: null });
    expect(select({ slots, groups: NO_GROUPS, budgetMinutes: 60 })).toEqual({
      status: "unmeasurable",
      slotIds: ["b"],
    });
  });

  it("names every unmeasurable slot, in plan order", () => {
    const slots = [
      slot({ id: "a", position: 0 }),
      slot({ id: "b", position: 1, sets: null }),
      slot({ id: "c", position: 2, repMin: null, repMax: null }),
    ];
    const selection = select({
      slots: [...slots].reverse(),
      groups: NO_GROUPS,
      budgetMinutes: 30,
    });
    expect(selection).toEqual({ status: "unmeasurable", slotIds: ["b", "c"] });
  });
});

describe("a budget the whole plan already fits", () => {
  it("reports the fit instead of fabricating a variant", () => {
    const selection = select({
      slots: plainDay(),
      groups: NO_GROUPS,
      budgetMinutes: 21,
    });
    expect(selection.status).toBe("full-fits");
    if (selection.status !== "full-fits") return;
    expect(selection.estimatedMinutes).toBe(21);
    expect(selection.units.map((unit) => unit.id)).toEqual(["a", "b", "c", "d"]);
  });
});

describe("removing whole units from the end", () => {
  it("keeps the front of the day and reports both estimates", () => {
    const selection = select({
      slots: plainDay(),
      groups: NO_GROUPS,
      budgetMinutes: 12,
    });
    expect(selection.status).toBe("variant");
    if (selection.status !== "variant") return;
    expect(selection.baseEstimatedMinutes).toBe(21);
    expect(selection.acceptedEstimatedMinutes).toBe(12);
    expect(selection.retainedUnitIds).toEqual(["a", "b"]);
    expect(selection.deferredUnitIds).toEqual(["c", "d"]);
    expect(selection.acceptedSlotIds).toEqual(["a", "b"]);
    expect(selection.deferredSlotIds).toEqual(["c", "d"]);
  });

  it("leaves every retained slot's identity, order and grouping untouched", () => {
    const slots = plainDay();
    const selection = select({
      slots,
      groups: NO_GROUPS,
      budgetMinutes: 12,
    });
    if (selection.status !== "variant") throw new Error(selection.status);
    expect(slots).toEqual(plainDay());
    for (const id of selection.acceptedSlotIds) {
      const original = plainDay().find((row) => row.id === id)!;
      expect(slots.find((row) => row.id === id)).toEqual(original);
    }
  });
});

describe("a day that ends with cardio", () => {
  it("defers the core circuit and then the cardio block, keeping the lifting", () => {
    const slots = [
      slot({ id: "press", position: 0, patternBucket: "push" }),
      slot({ id: "row", position: 1, patternBucket: "pull" }),
      // The app's cardio block: one 30-minute set, filed under carry.
      slot({
        id: "cardio",
        position: 2,
        sets: 1,
        repMin: null,
        repMax: null,
        targetDurationSeconds: 1800,
        restSeconds: 0,
        patternBucket: "carry",
      }),
      slot({
        id: "plank",
        position: 3,
        groupId: "core",
        groupPosition: 0,
        patternBucket: "core",
      }),
      slot({
        id: "crunch",
        position: 4,
        groupId: "core",
        groupPosition: 1,
        patternBucket: "core",
      }),
    ];
    const groups: TimeBudgetGroup[] = [
      { id: "core", kind: "circuit", restSecondsAfter: 60, position: 3 },
    ];

    const selection = select({ slots, groups, budgetMinutes: 15 });

    expect(selection).toMatchObject({
      status: "variant",
      retainedUnitIds: ["press", "row"],
      deferredUnitIds: expect.arrayContaining(["cardio", "core"]),
    });
  });
});

describe("what the selector will not defer", () => {
  it("protects the day's first unit", () => {
    const selection = select({
      slots: plainDay(),
      groups: NO_GROUPS,
      budgetMinutes: 5,
    });
    expect(selection.status).toBe("infeasible");
    if (selection.status !== "infeasible") return;
    expect(selection.protectedUnitIds).toEqual(["a"]);
    expect(selection.minimumMinutes).toBe(8);
    expect(selection.units[0]?.protection).toBe("first-unit");
  });

  it("protects a compound pattern wherever it sits", () => {
    const slots = plainDay();
    slots[1] = slot({ id: "b", position: 1, patternBucket: "pull" });
    const selection = select({
      slots,
      groups: NO_GROUPS,
      budgetMinutes: 8,
    });
    expect(selection.status).toBe("infeasible");
    if (selection.status !== "infeasible") return;
    expect(selection.protectedUnitIds).toEqual(["a", "b"]);
    expect(selection.minimumMinutes).toBe(12);
    expect(selection.units[1]?.protection).toBe("pattern");
  });

  it("protects a unit whose pattern the catalog never classified", () => {
    const slots = plainDay();
    slots[3] = slot({ id: "d", position: 3, patternBucket: null });
    const selection = select({
      slots,
      groups: NO_GROUPS,
      budgetMinutes: 12,
    });
    expect(selection.status).toBe("variant");
    if (selection.status !== "variant") return;
    // `d` is never a candidate, so the search keeps walking backwards past it
    // and gives up `c` and then `b` instead.
    expect(selection.deferredUnitIds).toEqual(["b", "c"]);
    expect(selection.acceptedSlotIds).toEqual(["a", "d"]);
    expect(selection.units[3]?.protection).toBe("unknown-pattern");
  });

  it("keeps a mixed accessory-and-core group whole", () => {
    const groups: TimeBudgetGroup[] = [
      { id: "g", kind: "superset", restSecondsAfter: 60, position: 0 },
    ];
    const slots = [
      slot({ id: "a", position: 0, patternBucket: "knee" }),
      slot({
        id: "b",
        position: 1,
        groupId: "g",
        groupPosition: 0,
        patternBucket: "arms",
      }),
      slot({
        id: "c",
        position: 2,
        groupId: "g",
        groupPosition: 1,
        patternBucket: "hinge",
      }),
    ];
    const selection = select({ slots, groups, budgetMinutes: 9 });
    expect(selection.status).toBe("infeasible");
    if (selection.status !== "infeasible") return;
    expect(selection.protectedUnitIds).toEqual(["a", "g"]);
    expect(selection.units[1]).toMatchObject({
      id: "g",
      slotIds: ["b", "c"],
      protection: "pattern",
    });
  });
});

describe("a superset the logger renders in two runs", () => {
  const groups: TimeBudgetGroup[] = [
    { id: "g", kind: "superset", restSecondsAfter: 90, position: 0 },
  ];
  const slots = (): TimeBudgetSlot[] => [
    slot({
      id: "a",
      position: 0,
      groupId: "g",
      groupPosition: 0,
      patternBucket: "knee",
    }),
    slot({ id: "b", position: 1, patternBucket: "arms" }),
    slot({ id: "c", position: 2, patternBucket: "core" }),
    slot({
      id: "d",
      position: 3,
      groupId: "g",
      groupPosition: 1,
      patternBucket: "other",
    }),
  ];

  it("treats non-contiguous members as one unit and retains them together", () => {
    const selection = select({
      slots: slots(),
      groups,
      budgetMinutes: 15,
    });
    expect(selection.status).toBe("variant");
    if (selection.status !== "variant") return;
    expect(selection.units.map((unit) => unit.slotIds)).toEqual([
      ["a", "d"],
      ["b"],
      ["c"],
    ]);
    expect(selection.retainedUnitIds).toEqual(["g", "b"]);
    expect(selection.deferredUnitIds).toEqual(["c"]);
    // Position 3 survives because position 0 did: half a superset is not a
    // thing anybody performs.
    expect(selection.acceptedSlotIds).toEqual(["a", "b", "d"]);
    expect(selection.deferredSlotIds).toEqual(["c"]);
  });

  it("defers the whole group or nothing, even when only part of it would fit", () => {
    const selection = select({
      slots: slots(),
      groups,
      budgetMinutes: 10,
    });
    expect(selection.status).toBe("infeasible");
    if (selection.status !== "infeasible") return;
    expect(selection.protectedUnitIds).toEqual(["g"]);
    expect(selection.minimumMinutes).toBe(11);
  });

  it("does not turn a normal group into a unit", () => {
    const normal: TimeBudgetGroup[] = [
      { id: "g", kind: "normal", restSecondsAfter: 90, position: 0 },
    ];
    const selection = select({
      slots: slots(),
      groups: normal,
      budgetMinutes: 240,
    });
    if (selection.status !== "full-fits") throw new Error(selection.status);
    expect(selection.units.map((unit) => unit.id)).toEqual(["a", "b", "c", "d"]);
  });
});

describe("determinism", () => {
  it("answers identically however the caller ordered its arrays", () => {
    const groups: TimeBudgetGroup[] = [
      { id: "g", kind: "superset", restSecondsAfter: 90, position: 0 },
      { id: "h", kind: "normal", restSecondsAfter: null, position: 1 },
    ];
    const slots = [
      slot({ id: "a", position: 0, groupId: "g", groupPosition: 0 }),
      slot({ id: "b", position: 1, groupId: "h", groupPosition: 0 }),
      slot({ id: "c", position: 2 }),
      slot({ id: "d", position: 3, groupId: "g", groupPosition: 1 }),
    ];
    const ordered = select({ slots, groups, budgetMinutes: 14 });
    const shuffled = select({
      slots: [slots[2]!, slots[0]!, slots[3]!, slots[1]!],
      groups: [groups[1]!, groups[0]!],
      budgetMinutes: 14,
    });
    expect(shuffled).toEqual(ordered);
    expect(ordered.status).toBe("variant");
  });

  it("breaks a tie on position with the slot id, not with arrival order", () => {
    const tied = [
      slot({ id: "zebra", position: 0, patternBucket: "other" }),
      slot({ id: "alpha", position: 0, patternBucket: "other" }),
      slot({ id: "other", position: 1, patternBucket: "other" }),
    ];
    for (const arrangement of [tied, [...tied].reverse()]) {
      const selection = select({
        slots: arrangement,
        groups: NO_GROUPS,
        budgetMinutes: 8,
      });
      if (selection.status !== "variant") throw new Error(selection.status);
      // `alpha` is the protected first unit in both arrangements.
      expect(selection.retainedUnitIds).toEqual(["alpha"]);
      expect(selection.deferredUnitIds).toEqual(["zebra", "other"]);
    }
  });
});

describe("an implementation version this build does not have", () => {
  it("throws rather than re-judging an old choice by today's rules", () => {
    expect(() =>
      select({
        slots: plainDay(),
        groups: NO_GROUPS,
        budgetMinutes: 20,
        versions: { selector: 2, protection: 1, estimator: 1 },
      }),
    ).toThrow(UnsupportedTimeBudgetVersionError);
  });

  it.each([
    { selector: 1, protection: 9, estimator: 1 },
    { selector: 1, protection: 1, estimator: 4 },
  ])("names the whole triple it refused (%o)", (versions) => {
    expect(() =>
      select({
        slots: plainDay(),
        groups: NO_GROUPS,
        budgetMinutes: 20,
        versions,
      }),
    ).toThrow(/not supported/);
  });

  it.each([1, 2, 3])("accepts the triple with estimator %i", (estimator) => {
    expect(
      select({
        slots: plainDay(),
        groups: NO_GROUPS,
        budgetMinutes: 240,
        versions: { selector: 1, protection: 1, estimator },
      }).status,
    ).toBe("full-fits");
  });

  it("scores with the estimator the versions name, and the newest when none is named", () => {
    expect(DURATION_ESTIMATOR_VERSION).toBe(3);
    const input = { slots: plainDay(), groups: NO_GROUPS, budgetMinutes: 21 };

    // Work and stated rest alone: 3 + 4 × 4.5 = 21.
    const first = selectTimeBudgetVariant({
      ...input,
      versions: { selector: 1, protection: 1, estimator: 1 },
    });
    expect(first.status).toBe("full-fits");

    // Setup per exercise and two implicit warm-up sets on the knee lift:
    // 3 + 4 × 6 + 3 = 30.
    const second = selectTimeBudgetVariant({
      ...input,
      versions: { selector: 1, protection: 1, estimator: 2 },
    });
    expect(second.status).toBe("variant");
    if (second.status !== "variant") return;
    expect(second.baseEstimatedMinutes).toBe(30);

    // Setup per exercise and no warm-up sets the plan did not write: 3 + 4 × 6 = 27.
    for (const versions of [
      undefined,
      { selector: 1, protection: 1, estimator: 3 },
    ] as const) {
      const third = selectTimeBudgetVariant({ ...input, versions });
      expect(third.status).toBe("variant");
      if (third.status !== "variant") return;
      expect(third.baseEstimatedMinutes).toBe(27);
    }
  });
});

describe("timed, tempo and unilateral work", () => {
  it("charges a unilateral exercise both sides", () => {
    const bilateral = select({
      slots: [slot({ id: "a", position: 0 })],
      groups: NO_GROUPS,
      budgetMinutes: 240,
    });
    const unilateral = select({
      slots: [slot({ id: "a", position: 0, laterality: "unilateral" })],
      groups: NO_GROUPS,
      budgetMinutes: 240,
    });
    if (bilateral.status !== "full-fits" || unilateral.status !== "full-fits")
      throw new Error("expected both to fit");
    expect(bilateral.estimatedMinutes).toBe(8);
    expect(unilateral.estimatedMinutes).toBe(12);
  });

  it("measures held work from its duration and tempo from the prescribed sets", () => {
    const held = select({
      slots: [
        slot({
          id: "a",
          position: 0,
          repMin: null,
          repMax: null,
          targetDurationSeconds: 45,
        }),
      ],
      groups: NO_GROUPS,
      budgetMinutes: 240,
    });
    const tempo = select({
      slots: [
        slot({
          id: "a",
          position: 0,
          plannedSets: {
            version: 1,
            items: [1, 2, 3].map((setNumber) => ({
              setNumber,
              role: "working" as const,
              reps: 10,
              durationSeconds: null,
              tempo: "4010",
            })),
          },
        }),
      ],
      groups: NO_GROUPS,
      budgetMinutes: 240,
    });
    if (held.status !== "full-fits" || tempo.status !== "full-fits")
      throw new Error("expected both to fit");
    // 3 × 45s held + 3 × 60s rest, warm-up included.
    expect(held.estimatedMinutes).toBe(8);
    // 3 × 10 reps × 5s of prescribed tempo + 3 × 60s rest.
    expect(tempo.estimatedMinutes).toBe(9);
  });
});
