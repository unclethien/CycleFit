import { describe, expect, it } from "vitest";

import { COACH_RESPONSE_CHARACTER_LIMIT } from "@/lib/coach/contracts";
import {
  COACH_RESPONSE_SCHEMA_VERSION,
  coachEditItemsOf,
  coachResponseJsonSchema,
  coachResponseSchema,
  MAX_COACH_DAY_EDIT_ITEMS,
  MAX_COACH_NOTE_LENGTH,
  MAX_COACH_REPLY_LENGTH,
} from "@/server/ai/schemas/coach-response";

/**
 * The only reader of raw coach output. What it refuses matters more than what
 * it accepts: a proposal shaped like a change in the model's own words, a
 * weight smuggled in beside an option id, a field the contract never named.
 * The strict-mode recursion is checked here because the gateway's 400 would
 * name the request, not the node.
 */

const PLANNED = "0192f2c2-9f3a-7000-8000-00000000a001";
const REPLACEMENT = "0192f2c2-9f3a-7000-8000-00000000e002";

const removeItem = (plannedExerciseId: string) => ({
  mode: "remove_exercise",
  plannedExerciseId,
});
const targetsItem = (overrides: Record<string, unknown> = {}) => ({
  mode: "coach_targets",
  plannedExerciseId: PLANNED,
  sets: null,
  repMin: null,
  repMax: null,
  targetLoad: null,
  ...overrides,
});
const addItem = (overrides: Record<string, unknown> = {}) => ({
  mode: "add_exercise",
  dayOffset: 3,
  exerciseId: REPLACEMENT,
  sets: 3,
  repMin: 10,
  repMax: 12,
  targetLoad: null,
  ...overrides,
});

/** The provider-facing schema of one proposal kind. */
function proposalVariantOf(kind: string): {
  properties: Record<string, unknown>;
  required: string[];
} {
  const proposal = (
    coachResponseJsonSchema["properties"] as Record<string, { anyOf: unknown[] }>
  )["proposal"]!;
  const variants = proposal.anyOf.filter(
    (variant): variant is { properties: Record<string, unknown>; required: string[] } =>
      typeof variant === "object" &&
      variant !== null &&
      "properties" in variant &&
      JSON.stringify(
        (variant as { properties: Record<string, unknown> }).properties["kind"],
      ).includes(`"${kind}"`),
  );
  expect(variants).toHaveLength(1);
  return variants[0]!;
}

function response(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: COACH_RESPONSE_SCHEMA_VERSION,
    reply: "Today is a full-body day with one squat movement.",
    onTopic: true,
    proposal: null,
    proposalReason: null,
    unsupportedRequest: null,
    ...overrides,
  };
}

describe("coachResponseSchema", () => {
  it("accepts a plain reply with no proposal", () => {
    expect(coachResponseSchema.safeParse(response()).success).toBe(true);
  });

  it("accepts each proposal variant the server can act on", () => {
    for (const proposal of [
      { kind: "rest_today" },
      { kind: "reset_plan" },
      { kind: "reset_plan", wish: null, startsOn: "2026-09-09" },
      { kind: "reset_plan", wish: "start with Legs", startsOn: null },
      { kind: "reset_plan", wish: null, startsOn: null, startWith: "Legs" },
      { kind: "reset_plan", wish: null, startsOn: null, startWith: null },
      { kind: "end_plan" },
      { kind: "extend_plan", weeks: 1 },
      { kind: "extend_plan", weeks: 2 },
      { kind: "rewrite_days", wish: "more legs" },
      { kind: "rewrite_days", wish: null },
      { kind: "apply_target_option", optionId: "opt-1" },
      {
        kind: "substitute_exercise",
        plannedExerciseId: PLANNED,
        replacementExerciseId: REPLACEMENT,
      },
      { kind: "swap_days", firstDate: "2026-09-08", secondDate: "2026-09-15" },
      { kind: "edit_days", items: [removeItem(PLANNED)] },
      {
        kind: "reschedule_days",
        assignments: [
          { date: "2026-09-08", from: "2026-09-09" },
          { date: "2026-09-09", from: "2026-09-08" },
        ],
      },
    ]) {
      const parsed = coachResponseSchema.safeParse(
        response({ proposal, proposalReason: "Because you asked." }),
      );
      expect(parsed.success, JSON.stringify(proposal)).toBe(true);
    }
  });

  describe("a reset proposal's start day", () => {
    const reset = (startsOn: unknown) =>
      coachResponseSchema.safeParse(
        response({
          proposal: { kind: "reset_plan", wish: null, startsOn },
          proposalReason: "You asked for a fresh plan.",
        }),
      );

    it("is a date by its shape, or null for today", () => {
      expect(reset("2026-09-09").success).toBe(true);
      expect(reset(null).success).toBe(true);
    });

    it("refuses anything that is not a date, rather than guessing which day was meant", () => {
      for (const startsOn of ["tomorrow", "2026-9-9", "09/09/2026", "", 5])
        expect(reset(startsOn).success, String(startsOn)).toBe(false);
    });

    it("is a required string-or-null in the schema the provider is sent", () => {
      const proposal = (
        coachResponseJsonSchema["properties"] as Record<string, { anyOf: unknown[] }>
      )["proposal"]!;
      const variants = proposal.anyOf.filter(
        (
          variant,
        ): variant is { properties: Record<string, unknown>; required: string[] } =>
          typeof variant === "object" &&
          variant !== null &&
          "properties" in variant &&
          "startsOn" in (variant as { properties: object }).properties,
      );

      expect(variants).toHaveLength(1);
      expect(variants[0]!.required).toContain("startsOn");
      expect(JSON.stringify(variants[0]!.properties["startsOn"])).toContain('"null"');
    });
  });

  describe("a reset proposal's opening day", () => {
    const reset = (startWith?: unknown) =>
      coachResponseSchema.safeParse(
        response({
          proposal: {
            kind: "reset_plan",
            wish: null,
            ...(startWith === undefined ? {} : { startWith }),
          },
          proposalReason: "You asked for a fresh plan.",
        }),
      );
    const startWithOf = (parsed: ReturnType<typeof reset>) => {
      if (!parsed.success) throw new Error("expected a parse");
      const proposal = parsed.data.proposal;
      if (proposal?.kind !== "reset_plan") throw new Error("expected a reset");
      return proposal.startWith;
    };

    it("is a day name, or null to keep the plan's own order", () => {
      expect(startWithOf(reset("Legs"))).toBe("Legs");
      expect(startWithOf(reset(null))).toBeNull();
    });

    it("is absent on a proposal stored before the field existed", () => {
      expect(startWithOf(reset())).toBeUndefined();
    });

    it("turns a blank name into none rather than failing the turn", () => {
      expect(startWithOf(reset("   "))).toBeNull();
      expect(startWithOf(reset(""))).toBeNull();
    });

    it("refuses what is not a string", () => {
      for (const startWith of [5, true, ["Legs"]])
        expect(reset(startWith).success, String(startWith)).toBe(false);
    });

    it("trims a name, and turns one longer than any day's into none rather than cutting it", () => {
      expect(startWithOf(reset("  Legs "))).toBe("Legs");
      expect(startWithOf(reset("x".repeat(80)))).toBe("x".repeat(80));
      expect(startWithOf(reset("x".repeat(81)))).toBeNull();
      expect(
        startWithOf(
          reset(
            "Start the new plan with the leg day, please and thank you, ".repeat(3),
          ),
        ),
      ).toBeNull();
      // Padding does not count against the limit.
      expect(startWithOf(reset(`  ${"x".repeat(80)}  `))).toBe("x".repeat(80));
    });

    it("is a required string-or-null in the schema the provider is sent", () => {
      const variant = proposalVariantOf("reset_plan");

      expect(variant.required).toContain("startWith");
      expect(JSON.stringify(variant.properties["startWith"])).toContain('"null"');
    });
  });

  describe("a rewrite proposal's opening session", () => {
    const rewrite = (startWith?: unknown) =>
      coachResponseSchema.safeParse(
        response({
          proposal: {
            kind: "rewrite_days",
            wish: null,
            ...(startWith === undefined ? {} : { startWith }),
          },
          proposalReason: "You asked to plan the days ahead again.",
        }),
      );
    const startWithOf = (parsed: ReturnType<typeof rewrite>) => {
      if (!parsed.success) throw new Error("expected a parse");
      const proposal = parsed.data.proposal;
      if (proposal?.kind !== "rewrite_days") throw new Error("expected a rewrite");
      return proposal.startWith;
    };

    it("is a session name, trimmed, or null to keep the planner's own order", () => {
      expect(startWithOf(rewrite("  Pull "))).toBe("Pull");
      expect(startWithOf(rewrite(null))).toBeNull();
    });

    it("is absent on a proposal stored before the field existed", () => {
      expect(startWithOf(rewrite())).toBeUndefined();
    });

    it("turns a blank or over-long name into none, and refuses what is not a string", () => {
      expect(startWithOf(rewrite("   "))).toBeNull();
      expect(startWithOf(rewrite("x".repeat(81)))).toBeNull();
      for (const startWith of [5, true, ["Pull"]])
        expect(rewrite(startWith).success, String(startWith)).toBe(false);
    });

    it("is a required string-or-null in the schema the provider is sent", () => {
      const variant = proposalVariantOf("rewrite_days");

      expect(variant.required).toContain("startWith");
      expect(JSON.stringify(variant.properties["startWith"])).toContain('"null"');
    });
  });

  describe("a reset proposal's wish", () => {
    const reset = (wish?: unknown) =>
      coachResponseSchema.safeParse(
        response({
          proposal: { kind: "reset_plan", ...(wish === undefined ? {} : { wish }) },
          proposalReason: "You asked for a fresh plan.",
        }),
      );

    it("may be absent, null, or a short request in the user's words", () => {
      expect(reset().success).toBe(true);
      expect(reset(null).success).toBe(true);
      const parsed = coachResponseSchema.parse(
        response({
          proposal: { kind: "reset_plan", wish: "  start with Pull " },
          proposalReason: "You asked for a fresh plan.",
        }),
      );
      expect(parsed.proposal).toEqual({ kind: "reset_plan", wish: "start with Pull" });
    });

    const wishOf = (wish: unknown) => {
      const parsed = reset(wish);
      if (!parsed.success) throw new Error("expected the reply to parse");
      return (parsed.data.proposal as { wish?: string | null }).wish;
    };

    it("keeps a wish of exactly 200 characters whole", () => {
      expect(wishOf("x".repeat(200))).toBe("x".repeat(200));
    });

    it("turns a blank wish into no wish instead of failing the reply", () => {
      expect(wishOf("   ")).toBeNull();
      expect(wishOf("\n\t ")).toBeNull();
      expect(wishOf("")).toBeNull();
    });

    it("cuts a longer wish at the last word boundary inside the limit", () => {
      const words = "start with Pull then ";
      const long = words.repeat(20);
      const wish = wishOf(long) as string;

      expect(long.length).toBeGreaterThan(200);
      expect(wish.length).toBeLessThanOrEqual(200);
      expect(wish).toBe(wish.trim());
      // Whole words only, so it is a prefix that ends where a word ends.
      expect(long.startsWith(wish)).toBe(true);
      expect(/\s/.test(long.charAt(wish.length))).toBe(true);
    });

    it("cuts a long wish with no spaces at the limit", () => {
      expect(wishOf("x".repeat(500))).toBe("x".repeat(200));
    });

    it("keeps a word that ends exactly at the limit", () => {
      expect(wishOf(`${"x".repeat(197)} yz and more`)).toBe(`${"x".repeat(197)} yz`);
    });

    it("does not leave half a surrogate pair at the cut", () => {
      const wish = wishOf(`${"x".repeat(199)}\u{1F4AA}\u{1F4AA}`) as string;

      expect(wish).toBe("x".repeat(199));
    });

    it("is still a plain string or null in the schema sent to the provider", () => {
      const proposal = (
        coachResponseJsonSchema["properties"] as Record<string, { anyOf: unknown[] }>
      )["proposal"]!;
      const variants = proposal.anyOf.filter(
        (variant): variant is { properties: Record<string, unknown> } =>
          typeof variant === "object" &&
          variant !== null &&
          "properties" in variant &&
          "wish" in (variant as { properties: object }).properties,
      );

      // A reset and a rewrite carry the same wish.
      expect(variants).toHaveLength(2);
      for (const variant of variants)
        expect(variant.properties["wish"]).toEqual({
          anyOf: [{ type: "string", minLength: 1, maxLength: 200 }, { type: "null" }],
        });
    });

    it("still refuses a wish that is not text", () => {
      expect(reset(5).success).toBe(false);
      expect(reset({}).success).toBe(false);
    });

    it("cannot be smuggled onto another proposal", () => {
      expect(
        coachResponseSchema.safeParse(
          response({
            proposal: { kind: "rest_today", wish: "start with Pull" },
            proposalReason: "x",
          }),
        ).success,
      ).toBe(false);
    });
  });

  it("refuses a swap that names a weekday instead of an exact date", () => {
    // "Tuesday" is two dates in an active fortnight. Resolving one here would
    // be the server picking which the user meant; the coach has to ask.
    for (const dates of [
      { firstDate: "Tuesday", secondDate: "2026-09-15" },
      { firstDate: "2026-09-08", secondDate: "next Thursday" },
      { firstDate: "2026-9-8", secondDate: "2026-09-15" },
      { firstDate: "2026-02-30", secondDate: "2026-09-15" },
    ]) {
      expect(
        coachResponseSchema.safeParse(
          response({ proposal: { kind: "swap_days", ...dates } }),
        ).success,
        JSON.stringify(dates),
      ).toBe(false);
    }
  });

  it("refuses a swap that names only one date, or more than two", () => {
    for (const proposal of [
      { kind: "swap_days", firstDate: "2026-09-08" },
      {
        kind: "swap_days",
        firstDate: "2026-09-08",
        secondDate: "2026-09-15",
        thirdDate: "2026-09-16",
      },
    ]) {
      expect(
        coachResponseSchema.safeParse(response({ proposal })).success,
        JSON.stringify(proposal),
      ).toBe(false);
    }
  });

  describe("reschedule_days", () => {
    const reschedule = (assignments: { date: string; from: string }[]) =>
      response({ proposal: { kind: "reschedule_days", assignments } });
    const place = (date: string, from: string) => ({ date, from });

    it("accepts a rotation of three dates, which no swap can express", () => {
      expect(
        coachResponseSchema.safeParse(
          reschedule([
            place("2026-09-08", "2026-09-10"),
            place("2026-09-09", "2026-09-08"),
            place("2026-09-10", "2026-09-09"),
          ]),
        ).success,
      ).toBe(true);
    });

    it("sends a list that loses or doubles a day back for repair", () => {
      for (const assignments of [
        // The day that was on 09-09 has nowhere to go.
        [place("2026-09-08", "2026-09-09"), place("2026-09-09", "2026-09-10")],
        // 09-09 supplies two dates.
        [place("2026-09-08", "2026-09-09"), place("2026-09-10", "2026-09-09")],
        // 09-08 receives two days.
        [place("2026-09-08", "2026-09-09"), place("2026-09-08", "2026-09-08")],
      ]) {
        const parsed = coachResponseSchema.safeParse(reschedule(assignments));
        expect(parsed.success, JSON.stringify(assignments)).toBe(false);
        if (parsed.success) continue;
        expect(parsed.error.issues[0]?.message).toContain("no day is lost or doubled");
      }
    });

    it("accepts a rotation of every date of a twenty-eight-day cycle and no more", () => {
      const rotation = (count: number) => {
        const dates = Array.from({ length: count }, (_, index) =>
          new Date(Date.UTC(2026, 8, 1 + index)).toISOString().slice(0, 10),
        );
        return dates.map((date, index) => place(date, dates[(index + 1) % count]!));
      };
      expect(coachResponseSchema.safeParse(reschedule(rotation(28))).success).toBe(
        true,
      );
      expect(coachResponseSchema.safeParse(reschedule(rotation(29))).success).toBe(
        false,
      );
    });

    it("refuses a list in which nothing changes date", () => {
      const parsed = coachResponseSchema.safeParse(
        reschedule([
          place("2026-09-08", "2026-09-08"),
          place("2026-09-09", "2026-09-09"),
        ]),
      );
      expect(parsed.success).toBe(false);
    });

    it("refuses fewer than two entries, more than a cycle has days, and extra keys", () => {
      expect(
        coachResponseSchema.safeParse(reschedule([place("2026-09-08", "2026-09-08")]))
          .success,
      ).toBe(false);
      expect(coachResponseSchema.safeParse(reschedule([])).success).toBe(false);
      expect(
        coachResponseSchema.safeParse(
          response({
            proposal: {
              kind: "reschedule_days",
              assignments: [
                { date: "2026-09-08", from: "2026-09-09", name: "Pull" },
                { date: "2026-09-09", from: "2026-09-08" },
              ],
            },
          }),
        ).success,
      ).toBe(false);
    });

    it("refuses a weekday where a date belongs", () => {
      expect(
        coachResponseSchema.safeParse(
          reschedule([place("Tuesday", "2026-09-09"), place("2026-09-09", "Tuesday")]),
        ).success,
      ).toBe(false);
    });
  });

  it("refuses a proposal kind it has never heard of", () => {
    expect(
      coachResponseSchema.safeParse(response({ proposal: { kind: "change_load" } }))
        .success,
    ).toBe(false);
  });

  it("refuses numbers smuggled in beside an option id", () => {
    expect(
      coachResponseSchema.safeParse(
        response({
          proposal: { kind: "apply_target_option", optionId: "opt-1", weight: 80 },
        }),
      ).success,
    ).toBe(false);
  });

  it("refuses a substitution whose ids are not uuids", () => {
    expect(
      coachResponseSchema.safeParse(
        response({
          proposal: {
            kind: "substitute_exercise",
            plannedExerciseId: "day-1-squat",
            replacementExerciseId: REPLACEMENT,
          },
        }),
      ).success,
    ).toBe(false);
  });

  it("refuses a property the contract does not name", () => {
    expect(
      coachResponseSchema.safeParse(response({ appliedChange: true })).success,
    ).toBe(false);
  });

  it("refuses an empty reply and a reply that would not fit the column with its notes", () => {
    expect(coachResponseSchema.safeParse(response({ reply: "   " })).success).toBe(
      false,
    );
    expect(
      coachResponseSchema.safeParse(
        response({ reply: "x".repeat(MAX_COACH_REPLY_LENGTH + 1) }),
      ).success,
    ).toBe(false);
    // The reply plus both notes and their separators is exactly the column.
    expect(MAX_COACH_REPLY_LENGTH + 2 * (MAX_COACH_NOTE_LENGTH + 2)).toBe(
      COACH_RESPONSE_CHARACTER_LIMIT,
    );
  });

  it("bounds the notes that sit under a reply", () => {
    expect(
      coachResponseSchema.safeParse(
        response({ unsupportedRequest: "y".repeat(MAX_COACH_NOTE_LENGTH + 1) }),
      ).success,
    ).toBe(false);
  });

  it("refuses a schema version it does not speak", () => {
    for (const schemaVersion of [
      COACH_RESPONSE_SCHEMA_VERSION - 1,
      COACH_RESPONSE_SCHEMA_VERSION + 1,
    ]) {
      expect(coachResponseSchema.safeParse(response({ schemaVersion })).success).toBe(
        false,
      );
    }
  });

  it("needs the coach to say whether the message was about training", () => {
    const { onTopic: _onTopic, ...withoutJudgement } = response();
    expect(coachResponseSchema.safeParse(withoutJudgement).success).toBe(false);
    expect(coachResponseSchema.safeParse(response({ onTopic: "no" })).success).toBe(
      false,
    );
    expect(coachResponseSchema.safeParse(response({ onTopic: false })).success).toBe(
      true,
    );
  });
});

function objectNodes(node: unknown, found: Record<string, unknown>[] = []) {
  if (Array.isArray(node)) {
    for (const child of node) objectNodes(child, found);
    return found;
  }
  if (typeof node !== "object" || node === null) return found;

  const record = node as Record<string, unknown>;
  if (record["type"] === "object") found.push(record);
  for (const value of Object.values(record)) objectNodes(value, found);

  return found;
}

describe("coachResponseJsonSchema", () => {
  it("is strict-mode compatible at every level, including each proposal variant", () => {
    const nodes = objectNodes(coachResponseJsonSchema);

    // The envelope plus the four proposal variants.
    expect(nodes.length).toBeGreaterThanOrEqual(5);

    for (const node of nodes) {
      expect(node["additionalProperties"]).toBe(false);
      const properties = Object.keys(
        (node["properties"] ?? {}) as Record<string, unknown>,
      );
      expect(node["required"]).toEqual(properties);
    }
  });
});

describe("the whole-plan proposals", () => {
  const parse = (proposal: Record<string, unknown>) =>
    coachResponseSchema.safeParse(response({ proposal, proposalReason: "x" }));

  it("name the whole weeks an extension adds, one or two, and nothing else", () => {
    expect(parse({ kind: "extend_plan", weeks: 1 }).success).toBe(true);
    expect(parse({ kind: "extend_plan", weeks: 2 }).success).toBe(true);
    // A count of days, a fraction, a third week and a missing count are not
    // whole weeks from the offer.
    for (const weeks of [0, 3, 7, 1.5, -1, "1", null, undefined])
      expect(parse({ kind: "extend_plan", weeks }).success).toBe(false);
    expect(parse({ kind: "extend_plan" }).success).toBe(false);
    expect(parse({ kind: "extend_plan", weeks: 1, endsOn: "2026-11-01" }).success).toBe(
      false,
    );
  });

  it("carry nothing the model could choose beyond a rewrite's wish", () => {
    expect(parse({ kind: "end_plan", date: "2026-10-20" }).success).toBe(false);
    // Deleting a plan is the lifter's own action on the Plan page, not a proposal.
    expect(parse({ kind: "delete_plan" }).success).toBe(false);
    expect(parse({ kind: "end_plan", wish: "now" }).success).toBe(false);
    expect(parse({ kind: "rewrite_days", requestedDate: "2026-10-20" }).success).toBe(
      false,
    );
  });

  it("fit a rewrite's wish to the limit as a reset's is fitted", () => {
    const parsed = parse({ kind: "rewrite_days", wish: `${"word ".repeat(60)}` });
    expect(parsed.success).toBe(true);
    if (!parsed.success || parsed.data.proposal?.kind !== "rewrite_days")
      throw new Error("expected a rewrite proposal");
    expect(parsed.data.proposal.wish?.length).toBeLessThanOrEqual(200);
    expect(parse({ kind: "rewrite_days", wish: "   " }).success).toBe(true);
  });
});

describe("edit_days", () => {
  const edit = (items: unknown[]) =>
    coachResponseSchema.safeParse(response({ proposal: { kind: "edit_days", items } }));

  it("accepts each of the three edits, with null for what stays", () => {
    expect(
      edit([
        targetsItem({ sets: 4, repMin: 6, repMax: 8, targetLoad: 82.5 }),
        addItem(),
        removeItem(PLANNED),
      ]).success,
    ).toBe(true);
  });

  it("needs one edit and takes at most the cap", () => {
    expect(edit([]).success).toBe(false);
    expect(
      edit(Array.from({ length: MAX_COACH_DAY_EDIT_ITEMS }, () => removeItem(PLANNED)))
        .success,
    ).toBe(true);
    expect(
      edit(
        Array.from({ length: MAX_COACH_DAY_EDIT_ITEMS + 1 }, () => removeItem(PLANNED)),
      ).success,
    ).toBe(false);
  });

  it("refuses a field an edit does not name, a missing one, and ids that are not uuids", () => {
    expect(edit([{ ...removeItem(PLANNED), sets: 1 }]).success).toBe(false);
    const { targetLoad: _targetLoad, ...incomplete } = targetsItem();
    expect(edit([incomplete]).success).toBe(false);
    expect(edit([removeItem("day-1-squat")]).success).toBe(false);
    expect(edit([addItem({ exerciseId: "face-pull" })]).success).toBe(false);
    expect(edit([{ mode: "user_explicit", plannedExerciseId: PLANNED }]).success).toBe(
      false,
    );
  });

  it("carries numbers beyond the coach's limits through, for the server to refuse", () => {
    // A set too many is not worth failing a turn for: the server drops the
    // proposal and the reply stays.
    expect(edit([targetsItem({ sets: 9 })]).success).toBe(true);
  });

  it("turns the model's nulls into the plan's own edit items", () => {
    const parsed = edit([
      targetsItem({ sets: 4, targetLoad: 82.5 }),
      addItem({ repMin: null, repMax: null }),
      removeItem(PLANNED),
    ]);
    if (!parsed.success || parsed.data.proposal?.kind !== "edit_days")
      throw new Error("expected day edits");

    expect(coachEditItemsOf(parsed.data.proposal.items)).toEqual([
      { mode: "coach_targets", plannedExerciseId: PLANNED, sets: 4, targetLoad: 82.5 },
      {
        mode: "add_exercise",
        dayOffset: 3,
        exerciseId: REPLACEMENT,
        sets: 3,
      },
      { mode: "remove_exercise", plannedExerciseId: PLANNED },
    ]);
  });

  it("refuses a whole list when an edit names nothing to change", () => {
    const parsed = edit([removeItem(PLANNED), targetsItem()]);
    if (!parsed.success || parsed.data.proposal?.kind !== "edit_days")
      throw new Error("expected day edits");

    expect(coachEditItemsOf(parsed.data.proposal.items)).toBeNull();
  });
});
