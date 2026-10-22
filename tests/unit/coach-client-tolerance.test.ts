import { describe, expect, it } from "vitest";

import {
  coachProposalSchema,
  isKnownCoachProposal,
  KNOWN_COACH_PROPOSAL_KINDS,
} from "@/lib/coach/coach-client";
import {
  COACH_CAPABILITIES,
  COACH_CLIENT_CAPABILITIES,
  coachClientCapabilitiesSchema,
} from "@/lib/coach/contracts";
import {
  editPreviewSchema,
  isKnownPlanEditMode,
} from "@/lib/cycles/plan-change-client";

/**
 * An installed app parses what a newer server sends. A kind or mode it has
 * never heard of must not fail the whole reply: the send would look failed
 * while a request sat pending on the server.
 */

const ID = "0192f2c2-9f3a-7000-8000-000000000001";
const OTHER_ID = "0192f2c2-9f3a-7000-8000-000000000002";
const HASH = "a".repeat(64);

const proposal = {
  proposalId: ID,
  requestId: OTHER_ID,
  cycleId: ID,
  expectedRevision: 1,
  contextHash: HASH,
  reason: null,
  preview: null,
};

const change = (mode: string) => ({
  plannedExerciseId: ID,
  dayOffset: 1,
  exerciseName: "Back Squat",
  mode,
  before: {
    exerciseId: ID,
    sets: 3,
    repMin: 8,
    repMax: 8,
    targetLoad: 60,
    targetDurationSeconds: null,
  },
  after: {
    exerciseId: ID,
    sets: 3,
    repMin: 8,
    repMax: 8,
    targetLoad: 62.5,
    targetDurationSeconds: null,
  },
  why: null,
});

const editPreview = (mode: string) => ({
  kind: "edit",
  cycleId: ID,
  expectedRevision: 1,
  contextHash: HASH,
  unit: "kg",
  changes: [change(mode)],
  warnings: [],
});

describe("coach proposal parsing", () => {
  it.each(KNOWN_COACH_PROPOSAL_KINDS)(
    "keeps a known %s proposal's own fields",
    (kind) => {
      const parsed = coachProposalSchema.parse({ ...proposal, kind });
      expect(isKnownCoachProposal(parsed)).toBe(true);
      expect(parsed).toMatchObject({ kind, cycleId: ID, expectedRevision: 1 });
    },
  );

  it.each(["delete", "something_new"])(
    "parses an unknown %s proposal as one this build cannot review",
    (kind) => {
      const parsed = coachProposalSchema.parse({ ...proposal, kind });
      expect(isKnownCoachProposal(parsed)).toBe(false);
      expect(parsed.kind).toBe(kind);
    },
  );

  it("parses an unknown kind that carries a preview shape this build has no name for", () => {
    const parsed = coachProposalSchema.parse({
      ...proposal,
      kind: "delete",
      preview: { kind: "delete", plannedRows: 3 },
    });
    expect(isKnownCoachProposal(parsed)).toBe(false);
  });

  it("still refuses a known kind whose body is malformed", () => {
    expect(
      coachProposalSchema.safeParse({ ...proposal, kind: "reset", contextHash: "nope" })
        .success,
    ).toBe(false);
    expect(
      coachProposalSchema.safeParse({
        ...proposal,
        kind: "swap",
        preview: { kind: "swap" },
      }).success,
    ).toBe(false);
    expect(
      coachProposalSchema.safeParse({
        ...proposal,
        kind: "end",
        preview: { kind: "end", endsOn: "2026-10-20" },
      }).success,
    ).toBe(false);
  });

  it("reads an end and a rewrite preview with the facts the card states", () => {
    const base = {
      cycleId: ID,
      expectedRevision: 1,
      contextHash: HASH,
      today: "2026-10-15",
      previewOnly: true,
    };
    expect(
      coachProposalSchema.parse({
        ...proposal,
        kind: "end",
        preview: { ...base, kind: "end", loggedWorkouts: 3 },
      }),
    ).toMatchObject({ preview: { kind: "end", loggedWorkouts: 3 } });
    expect(
      coachProposalSchema.parse({
        ...proposal,
        kind: "rewrite",
        wish: "more legs",
        preview: {
          ...base,
          kind: "rewrite",
          dates: [{ dayOffset: 2, date: "2026-10-17", name: "Legs", isRest: false }],
          includesToday: false,
          budgetMinutes: 60,
        },
      }),
    ).toMatchObject({ wish: "more legs", preview: { kind: "rewrite" } });
  });
});

describe("extend preview parsing", () => {
  const preview = {
    cycleId: ID,
    expectedRevision: 1,
    contextHash: HASH,
    today: "2026-10-15",
    previewOnly: true,
    kind: "extend",
    weeks: 1,
    currentEndsOn: "2026-10-25",
    endsOn: "2026-11-01",
    dayCount: 18,
    days: [
      { dayOffset: 11, date: "2026-10-26", name: "Pull", isRest: false },
      { dayOffset: 12, date: "2026-10-27", name: null, isRest: true },
    ],
  };

  it("reads the days an extension adds and the day the plan then ends", () => {
    const parsed = coachProposalSchema.parse({ ...proposal, kind: "extend", preview });
    expect(isKnownCoachProposal(parsed)).toBe(true);
    expect(parsed).toMatchObject({
      preview: { kind: "extend", weeks: 1, endsOn: "2026-11-01", dayCount: 18 },
    });
  });

  it("refuses an extension whose preview is missing what the card states", () => {
    const { endsOn: _endsOn, ...incomplete } = preview;
    expect(
      coachProposalSchema.safeParse({
        ...proposal,
        kind: "extend",
        preview: incomplete,
      }).success,
    ).toBe(false);
  });
});

describe("edit preview parsing", () => {
  it("labels the modes this build knows", () => {
    for (const mode of ["permission", "user_explicit", "substitute"]) {
      expect(isKnownPlanEditMode(mode)).toBe(true);
      expect(editPreviewSchema.safeParse(editPreview(mode)).success).toBe(true);
    }
  });

  it("parses a mode a newer server names, and reports it as unknown", () => {
    const parsed = editPreviewSchema.parse(editPreview("coach_set_values"));
    expect(parsed.changes[0]!.mode).toBe("coach_set_values");
    expect(isKnownPlanEditMode(parsed.changes[0]!.mode)).toBe(false);
  });
});

describe("coach capabilities", () => {
  it("lets the server gate every behaviour that has a flag", () => {
    expect([...COACH_CAPABILITIES]).toEqual([
      "swap_days",
      "reschedule_days",
      "catch_up_day",
      "reset_starts_on",
      "reset_start_with",
      "end_plan",
      "delete_plan",
      "rewrite_days",
      "rewrite_start_with",
      "extend_plan",
      "coach_day_edits",
    ]);
  });

  it("claims only what this build can display", () => {
    expect([...COACH_CLIENT_CAPABILITIES]).toEqual([
      "swap_days",
      "reschedule_days",
      "catch_up_day",
      "reset_starts_on",
      "reset_start_with",
      "end_plan",
      "rewrite_days",
      "rewrite_start_with",
      "extend_plan",
      "coach_day_edits",
    ]);
    for (const claimed of COACH_CLIENT_CAPABILITIES) {
      expect(COACH_CAPABILITIES).toContain(claimed);
    }
  });

  it("reads a claim of any known capability, in the server's order, and drops the rest", () => {
    expect(
      coachClientCapabilitiesSchema.parse([
        "extend_plan",
        "unheard_of",
        "swap_days",
        "end_plan",
        "swap_days",
      ]),
    ).toEqual(["swap_days", "end_plan", "extend_plan"]);
  });
});
