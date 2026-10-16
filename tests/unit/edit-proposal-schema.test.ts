import { describe, expect, it } from "vitest";

import {
  coachEditItemSchema,
  editDraftRequestSchema,
  editProposalSchema,
  explicitTargetsSchema,
  MAX_EDIT_ITEMS,
} from "@/lib/cycles/edit-proposal";

const CYCLE = "0198f000-0000-7000-8000-000000000002";
const PLANNED_A = "0198f000-0000-7000-8000-000000000003";
const PLANNED_B = "0198f000-0000-7000-8000-000000000005";
const REPLACEMENT = "0198f000-0000-7000-8000-000000000006";

const permissionItem = {
  mode: "permission",
  plannedExerciseId: PLANNED_A,
  optionId: "abc",
};
const explicitItem = {
  mode: "user_explicit",
  plannedExerciseId: PLANNED_B,
  confirmed: true,
  targets: {
    sets: 3,
    repMin: 6,
    repMax: 8,
    targetLoad: 65,
    targetDurationSeconds: null,
    restSeconds: 90,
  },
};
const substituteItem = {
  mode: "substitute",
  plannedExerciseId: PLANNED_A,
  replacementExerciseId: REPLACEMENT,
};

const envelope = (overrides: Record<string, unknown> = {}) => ({
  kind: "edit_proposal",
  schemaVersion: 1,
  cycleId: CYCLE,
  baseRevision: 2,
  unit: "kg",
  policyVersion: "edit-permissions-v1",
  source: "user",
  reason: null,
  items: [permissionItem],
  ...overrides,
});

describe("editProposalSchema", () => {
  it("accepts each provenance", () => {
    expect(editProposalSchema.safeParse(envelope()).success).toBe(true);
    expect(
      editProposalSchema.safeParse(envelope({ items: [explicitItem] })).success,
    ).toBe(true);
    expect(
      editProposalSchema.safeParse(envelope({ items: [substituteItem] })).success,
    ).toBe(true);
    expect(
      editProposalSchema.safeParse(envelope({ items: [permissionItem, explicitItem] }))
        .success,
    ).toBe(true);
  });

  it("refuses a coach envelope carrying user-entered targets", () => {
    expect(
      editProposalSchema.safeParse(envelope({ source: "coach", items: [explicitItem] }))
        .success,
    ).toBe(false);
    expect(
      editProposalSchema.safeParse(
        envelope({ source: "coach", items: [permissionItem] }),
      ).success,
    ).toBe(true);
  });

  it("refuses a permission item that smuggles numbers", () => {
    expect(
      editProposalSchema.safeParse(
        envelope({ items: [{ ...permissionItem, targetLoad: 100 }] }),
      ).success,
    ).toBe(false);
    expect(
      editProposalSchema.safeParse(
        envelope({ items: [{ ...permissionItem, targets: explicitItem.targets }] }),
      ).success,
    ).toBe(false);
  });

  it("refuses unconfirmed explicit targets and a mixed-provenance item", () => {
    expect(
      editProposalSchema.safeParse(
        envelope({ items: [{ ...explicitItem, confirmed: false }] }),
      ).success,
    ).toBe(false);
    expect(
      editProposalSchema.safeParse(
        envelope({ items: [{ ...explicitItem, optionId: "abc" }] }),
      ).success,
    ).toBe(false);
  });

  it("refuses the same planned exercise twice", () => {
    expect(
      editProposalSchema.safeParse(
        envelope({ items: [permissionItem, { ...substituteItem }] }),
      ).success,
    ).toBe(false);
  });

  it("refuses unknown fields, kinds and versions", () => {
    expect(editProposalSchema.safeParse(envelope({ extra: 1 })).success).toBe(false);
    expect(editProposalSchema.safeParse(envelope({ kind: "plan" })).success).toBe(
      false,
    );
    expect(editProposalSchema.safeParse(envelope({ schemaVersion: 2 })).success).toBe(
      false,
    );
    expect(editProposalSchema.safeParse(envelope({ unit: "stone" })).success).toBe(
      false,
    );
    expect(editProposalSchema.safeParse(envelope({ items: [] })).success).toBe(false);
    expect(
      editProposalSchema.safeParse(
        envelope({
          items: Array.from({ length: MAX_EDIT_ITEMS + 1 }, (_, i) => ({
            ...permissionItem,
            plannedExerciseId: `0198f000-0000-7000-8000-0000000001${String(i).padStart(2, "0")}`,
          })),
        }),
      ).success,
    ).toBe(false);
  });
});

describe("explicitTargetsSchema", () => {
  it("bounds every field like the plan editor", () => {
    const ok = explicitTargetsSchema.safeParse(explicitItem.targets);
    expect(ok.success).toBe(true);
    for (const bad of [
      { sets: 0 },
      { sets: 51 },
      { repMin: -1 },
      { repMax: 10_001 },
      { targetLoad: -1 },
      { targetLoad: 10_000 },
      { targetDurationSeconds: 86_401 },
      { restSeconds: 3_601 },
      { repMin: 9, repMax: 8 },
      { sets: 3.5 },
    ]) {
      expect(
        explicitTargetsSchema.safeParse({ ...explicitItem.targets, ...bad }).success,
      ).toBe(false);
    }
  });

  it("requires every field to be stated, null included", () => {
    const { restSeconds: _rest, ...missing } = explicitItem.targets;
    expect(explicitTargetsSchema.safeParse(missing).success).toBe(false);
    expect(
      explicitTargetsSchema.safeParse({ ...explicitItem.targets, extra: true }).success,
    ).toBe(false);
  });
});

describe("editDraftRequestSchema", () => {
  it("names a request id and the reviewed revision", () => {
    expect(
      editDraftRequestSchema.safeParse({
        requestId: "0198f000-0000-7000-8000-0000000000a1",
        expectedRevision: 2,
        items: [permissionItem],
      }).success,
    ).toBe(true);
    expect(
      editDraftRequestSchema.safeParse({ expectedRevision: 2, items: [permissionItem] })
        .success,
    ).toBe(false);
    expect(
      editDraftRequestSchema.safeParse({
        requestId: "0198f000-0000-7000-8000-0000000000a1",
        expectedRevision: 2,
        items: [permissionItem],
        source: "coach",
      }).success,
    ).toBe(false);
  });
});

describe("the coach's direct edits", () => {
  const targets = { mode: "coach_targets", plannedExerciseId: PLANNED_A, sets: 4 };
  const add = {
    mode: "add_exercise",
    dayOffset: 3,
    exerciseId: REPLACEMENT,
    sets: 3,
    repMin: 10,
    repMax: 12,
  };
  const remove = { mode: "remove_exercise", plannedExerciseId: PLANNED_B };

  it("are accepted from a coach envelope", () => {
    expect(
      editProposalSchema.safeParse(
        envelope({ source: "coach", items: [targets, add, remove] }),
      ).success,
    ).toBe(true);
  });

  it("are refused from a person's envelope, wherever they sit in it", () => {
    for (const item of [targets, add, remove])
      expect(
        editProposalSchema.safeParse(envelope({ source: "user", items: [item] }))
          .success,
      ).toBe(false);
    expect(
      editProposalSchema.safeParse(
        envelope({ source: "user", items: [permissionItem, remove] }),
      ).success,
    ).toBe(false);
  });

  it("are not part of what a person's request is read with", () => {
    for (const item of [targets, add, remove])
      expect(
        editDraftRequestSchema.safeParse({
          expectedRevision: 2,
          requestId: "0198f000-0000-7000-8000-0000000000aa",
          items: [item],
        }).success,
      ).toBe(false);
  });

  it("name a row once, though a day may take several additions", () => {
    expect(
      editProposalSchema.safeParse(
        envelope({ source: "coach", items: [targets, { ...targets, sets: 5 }] }),
      ).success,
    ).toBe(false);
    expect(
      editProposalSchema.safeParse(
        envelope({ source: "coach", items: [add, { ...add, dayOffset: 4 }, add] }),
      ).success,
    ).toBe(true);
  });

  it("refuse a target edit that names nothing, and any field the mode does not carry", () => {
    expect(
      coachEditItemSchema.safeParse({
        mode: "coach_targets",
        plannedExerciseId: PLANNED_A,
      }).success,
    ).toBe(false);
    expect(coachEditItemSchema.safeParse({ ...remove, sets: 3 }).success).toBe(false);
    expect(coachEditItemSchema.safeParse({ ...add, confirmed: true }).success).toBe(
      false,
    );
    expect(coachEditItemSchema.safeParse({ ...add, dayOffset: 28 }).success).toBe(
      false,
    );
  });
});
