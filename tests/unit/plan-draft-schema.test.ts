import { describe, expect, it } from "vitest";

import {
  cyclePlanSchema,
  CYCLE_DAY_COUNT,
  emptyCyclePlan,
  WEEK_DAY_COUNT,
} from "@/lib/cycles/plan-input";
import {
  MAX_TARGET_LOAD_KG,
  PLAN_DRAFT_SCHEMA_VERSION,
  planDraftJsonSchema,
  planDraftSchema,
  planWeekJsonSchema,
  planWeekSchema,
  storedPlanDraftSchema,
} from "@/server/ai/schemas/plan-draft";

/**
 * The schema is the only thing that ever reads raw model output, so these
 * cases are about what it refuses as much as what it accepts. The strict-mode
 * assertions matter for a different reason: the gateway rejects the whole
 * request over one loose node, and the 400 it returns names the request rather
 * than the node — so the recursion is checked here instead of live.
 */

const EXERCISE_ID = "0192f2c2-9f3a-7000-8000-000000000001";

function exercise(overrides: Record<string, unknown> = {}) {
  return {
    exerciseId: EXERCISE_ID,
    allowedActionId: null,
    sets: 3,
    repMin: 8,
    repMax: 12,
    targetDurationSeconds: null,
    targetRir: 2,
    targetRpe: null,
    restSeconds: 120,
    progressionStrategy: "double_progression",
    sourceType: "established",
    explanation: "A compound push to open the session.",
    ...overrides,
  };
}

function draft(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
    cycleTitle: "First cycle",
    summary: "Three full-body days a week for two weeks.",
    warnings: [],
    days: Array.from({ length: CYCLE_DAY_COUNT }, (_unused, dayOffset) => ({
      dayOffset,
      name: dayOffset % 2 === 0 ? "Full body A" : "Rest",
      isRest: dayOffset % 2 !== 0,
      exercises: dayOffset % 2 === 0 ? [exercise()] : [],
    })),
    ...overrides,
  };
}

describe("planDraftSchema", () => {
  it("reads legacy drafts without groups or individual targets", () => {
    const parsed = planDraftSchema.parse(draft({ schemaVersion: 1 }));
    expect(parsed.days[0]?.groups).toEqual([]);
    expect(parsed.days[0]?.exercises[0]?.plannedSets).toBeNull();
    expect(parsed.days[0]?.exercises[0]?.groupId).toBeNull();
  });

  it("rejects invented loads nested inside individual set targets", () => {
    const input = draft();
    input.days[0] = {
      ...input.days[0],
      exercises: [
        exercise({
          plannedSets: {
            version: 1,
            items: [
              {
                setNumber: 1,
                role: "working",
                reps: 8,
                durationSeconds: null,
                tempo: null,
                loadKg: 60,
              },
            ],
          },
        }),
      ],
    } as never;
    expect(planDraftSchema.safeParse(input).success).toBe(false);
  });
  it("accepts a well-formed fourteen-day draft", () => {
    const parsed = planDraftSchema.safeParse(draft());

    expect(parsed.success).toBe(true);
    expect(parsed.data?.days).toHaveLength(CYCLE_DAY_COUNT);
  });

  it("refuses a day offset past the end of the cycle", () => {
    const overrun = draft();
    overrun.days[0] = { ...overrun.days[0], dayOffset: CYCLE_DAY_COUNT } as never;

    expect(planDraftSchema.safeParse(overrun).success).toBe(false);
  });

  it("refuses a cycle that is not fourteen days", () => {
    expect(planDraftSchema.safeParse(draft({ days: [] })).success).toBe(false);
  });

  it("refuses a property the contract does not name", () => {
    // A model that invents `targetLoadKg` is guessing at a number no first
    // cycle has any basis for; silently stripping it would hide that.
    const invented = draft();
    invented.days[0] = {
      ...invented.days[0],
      exercises: [exercise({ targetLoadKg: 60 })],
    } as never;

    expect(planDraftSchema.safeParse(invented).success).toBe(false);
  });

  it("refuses a progression strategy outside the enum", () => {
    const wrong = draft();
    wrong.days[0] = {
      ...wrong.days[0],
      exercises: [exercise({ progressionStrategy: "vibes" })],
    } as never;

    expect(planDraftSchema.safeParse(wrong).success).toBe(false);
  });

  it("refuses a schema version it does not speak", () => {
    expect(planDraftSchema.safeParse(draft({ schemaVersion: 99 })).success).toBe(false);
  });

  it("keeps its own load ceiling in step with the plan column", () => {
    const withLoad = (targetLoadKg: number) => {
      const plan = emptyCyclePlan("2026-09-07");
      plan.days[0] = {
        ...plan.days[0]!,
        exercises: [
          {
            id: EXERCISE_ID,
            exerciseId: EXERCISE_ID,
            groupId: null,
            sets: 3,
            repMin: 8,
            repMax: 12,
            targetLoadKg,
            trainingMaxKg: null,
            percentOfMax: null,
            targetAssistedLoadKg: null,
            targetRir: 2,
            targetRpe: null,
            targetDurationSeconds: null,
            targetDistanceM: null,
            restSeconds: 120,
            progressionStrategy: "linear",
            sourceType: "progression",
          },
        ],
      };
      return cyclePlanSchema.safeParse(plan).success;
    };

    expect(withLoad(MAX_TARGET_LOAD_KG)).toBe(true);
    expect(withLoad(MAX_TARGET_LOAD_KG + 0.01)).toBe(false);
  });

  it("accepts a null effort target but not both scales at once bounds", () => {
    const both = draft();
    both.days[0] = {
      ...both.days[0],
      exercises: [exercise({ targetRir: null, targetRpe: 8 })],
    } as never;

    // The schema is shape-only: two scales at once is a domain gate's call, an
    // out-of-range one is the schema's.
    expect(planDraftSchema.safeParse(both).success).toBe(true);

    const outOfRange = draft();
    outOfRange.days[0] = {
      ...outOfRange.days[0],
      exercises: [exercise({ targetRpe: 11 })],
    } as never;

    expect(planDraftSchema.safeParse(outOfRange).success).toBe(false);
  });
});

describe("storedPlanDraftSchema", () => {
  it("accepts the load only the app's own writers can know", () => {
    const priced = draft();
    priced.days[0] = {
      ...priced.days[0],
      exercises: [exercise({ targetLoadKg: 62.5 })],
    } as never;

    const parsed = storedPlanDraftSchema.safeParse(priced);
    expect(parsed.success).toBe(true);
    expect(parsed.data?.days[0]?.exercises[0]?.targetLoadKg).toBe(62.5);

    // The model's schema still refuses it, which is what stops a generated
    // plan naming a weight it has no basis for.
    expect(planDraftSchema.safeParse(priced).success).toBe(false);
  });

  it("keeps the miss of a reset's opening session optional, and the model's schema refuses it", () => {
    const missed = {
      ...draft(),
      startWithUnmet: true,
      startWithRequested: "Legs",
      startWithActual: "Push",
    };

    expect(storedPlanDraftSchema.safeParse(missed).success).toBe(true);
    // Only the app writes it: a model cannot claim a plan it wrote missed a wish.
    expect(planDraftSchema.safeParse(missed).success).toBe(false);
    // A draft that never asked for a session carries none of the three.
    expect(storedPlanDraftSchema.safeParse(draft()).data).not.toHaveProperty(
      "startWithUnmet",
    );
    for (const bad of [
      { startWithUnmet: false },
      { startWithRequested: "" },
      { startWithActual: "x".repeat(81) },
    ])
      expect(
        storedPlanDraftSchema.safeParse({ ...draft(), ...bad }).success,
        JSON.stringify(bad),
      ).toBe(false);
  });

  it("reads a draft stored before loads existed", () => {
    const parsed = storedPlanDraftSchema.safeParse(draft());
    expect(parsed.success).toBe(true);
    expect(parsed.data?.days[0]?.exercises[0]?.targetLoadKg).toBeNull();
  });

  it.for([11, 17, 18, 19, 28])("accepts a stored cycle of %i days", (dayCount) => {
    const base = draft();
    const days = Array.from({ length: dayCount }, (_unused, dayOffset) => ({
      ...base.days[dayOffset % base.days.length]!,
      dayOffset,
    }));
    expect(storedPlanDraftSchema.safeParse({ ...base, days }).success).toBe(true);
  });

  it.for([10, 29])("refuses %i days", (dayCount) => {
    const base = draft();
    const days = Array.from({ length: dayCount }, (_unused, dayOffset) => ({
      ...base.days[dayOffset % base.days.length]!,
      dayOffset,
    }));
    expect(storedPlanDraftSchema.safeParse({ ...base, days }).success).toBe(false);
  });

  it("refuses days that leave a gap", () => {
    const gapped = draft();
    gapped.days[13] = { ...gapped.days[13], dayOffset: 15 } as never;
    expect(storedPlanDraftSchema.safeParse(gapped).success).toBe(false);
  });

  it("refuses a load past the column's precision", () => {
    const overflow = draft();
    overflow.days[0] = {
      ...overflow.days[0],
      exercises: [exercise({ targetLoadKg: MAX_TARGET_LOAD_KG + 0.01 })],
    } as never;

    expect(storedPlanDraftSchema.safeParse(overflow).success).toBe(false);
  });
});

/** Every object node the gateway will see, in one flat list. */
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

describe("planDraftJsonSchema", () => {
  it("is strict-mode compatible at every level", () => {
    const nodes = objectNodes(planDraftJsonSchema);

    // The envelope, a day and an exercise at minimum — a walk that found only
    // the root would pass the assertions below without proving anything.
    expect(nodes.length).toBeGreaterThanOrEqual(3);

    for (const node of nodes) {
      expect(node["additionalProperties"]).toBe(false);

      const properties = Object.keys(
        (node["properties"] ?? {}) as Record<string, unknown>,
      );
      expect(node["required"]).toEqual(properties);
    }
  });

  it("carries no optional property anywhere", () => {
    // `.optional()` is unrepresentable in strict mode; nullability is how the
    // contract says "may be absent". A property missing from `required` would
    // mean an `.optional()` slipped in.
    for (const node of objectNodes(planDraftJsonSchema)) {
      const properties = Object.keys(
        (node["properties"] ?? {}) as Record<string, unknown>,
      );
      const required = new Set(node["required"] as string[]);
      for (const name of properties) expect(required.has(name)).toBe(true);
    }
  });
});

/** The week the model is actually asked for, and everything it may not answer. */
function weekDraft(overrides: Record<string, unknown> = {}) {
  return {
    ...draft(),
    days: Array.from({ length: WEEK_DAY_COUNT }, (_unused, dayOffset) => ({
      dayOffset,
      name: dayOffset % 2 === 0 ? "Full body A" : "Rest",
      isRest: dayOffset % 2 !== 0,
      exercises: dayOffset % 2 === 0 ? [exercise()] : [],
    })),
    ...overrides,
  };
}

function withGroup(id: string) {
  const week = weekDraft();
  week.days[0] = {
    ...week.days[0],
    groups: [{ id, kind: "superset", label: "A", rounds: 3, restSecondsAfter: 90 }],
    exercises: [exercise({ groupId: id })],
  } as never;
  return week;
}

describe("planWeekSchema", () => {
  it("accepts the seven days the planner is asked for", () => {
    const parsed = planWeekSchema.safeParse(weekDraft());

    expect(parsed.success).toBe(true);
    expect(parsed.data?.days).toHaveLength(WEEK_DAY_COUNT);
  });

  it("refuses the fortnight the model used to be asked for", () => {
    // The server writes the second week. A model that wrote it too would have
    // its plan silently truncated or doubled, so it is refused outright.
    expect(planWeekSchema.safeParse(draft()).success).toBe(false);
  });

  it("refuses a day offset in the week the app repeats", () => {
    const overrun = weekDraft();
    overrun.days[0] = { ...overrun.days[0], dayOffset: WEEK_DAY_COUNT } as never;

    expect(planWeekSchema.safeParse(overrun).success).toBe(false);
  });

  it("refuses a group id the mirror could collide with", () => {
    // `a` and `a~2` in one week would both be `a~2` in the second.
    expect(planWeekSchema.safeParse(withGroup("pair~2")).success).toBe(false);
    expect(planWeekSchema.safeParse(withGroup("pair-a")).success).toBe(true);
  });

  it("refuses a group id with no room left for the suffix", () => {
    expect(planWeekSchema.safeParse(withGroup("g".repeat(38))).success).toBe(true);
    expect(planWeekSchema.safeParse(withGroup("g".repeat(39))).success).toBe(false);
  });

  it("stays as strict about a row as the fortnight schema is", () => {
    const invented = weekDraft();
    invented.days[0] = {
      ...invented.days[0],
      exercises: [exercise({ targetLoadKg: 60 })],
    } as never;

    expect(planWeekSchema.safeParse(invented).success).toBe(false);
  });
});

describe("planWeekJsonSchema", () => {
  it("is the schema the model is handed, and it asks for seven days", () => {
    const days = (planWeekJsonSchema["properties"] as Record<string, JsonNode>)["days"];

    expect(days?.["minItems"]).toBe(WEEK_DAY_COUNT);
    expect(days?.["maxItems"]).toBe(WEEK_DAY_COUNT);
  });

  it("shows a group id as a length and nothing else", () => {
    // The `~` rule is a refinement rather than a regex on purpose: a regex
    // arrives here as a `pattern` keyword on the group id, which this wire
    // contract has never carried on that field and which strict-mode providers
    // honour unevenly. What the model is shown is the length alone; the
    // character ban is enforced at parse, on the server.
    expect(groupIdNode(planWeekJsonSchema)).toEqual({
      type: "string",
      minLength: 1,
      maxLength: 38,
    });
    expect(groupIdNode(planDraftJsonSchema)).toEqual({
      type: "string",
      minLength: 1,
      maxLength: 40,
    });
  });

  it("is strict-mode compatible at every level", () => {
    const nodes = objectNodes(planWeekJsonSchema);
    expect(nodes.length).toBeGreaterThanOrEqual(3);

    for (const node of nodes) {
      expect(node["additionalProperties"]).toBe(false);

      const properties = Object.keys(
        (node["properties"] ?? {}) as Record<string, unknown>,
      );
      expect(node["required"]).toEqual(properties);
    }
  });
});

type JsonNode = Record<string, unknown>;

/** The emitted node for a day's group id, wherever the nesting puts it. */
function groupIdNode(schema: JsonNode): unknown {
  const days = (schema["properties"] as Record<string, JsonNode>)["days"];
  const day = days?.["items"] as JsonNode | undefined;
  const groups = (day?.["properties"] as Record<string, JsonNode> | undefined)?.[
    "groups"
  ];
  const group = groups?.["items"] as JsonNode | undefined;

  return (group?.["properties"] as Record<string, JsonNode> | undefined)?.["id"];
}

describe("storedPlanDraftSchema and the week schema together", () => {
  it("still reads a fourteen-day payload whose group ids run to forty characters", () => {
    const long = draft();
    const id = "g".repeat(40);
    long.days[0] = {
      ...long.days[0],
      groups: [{ id, kind: "superset", label: "A", rounds: 3, restSecondsAfter: 90 }],
      exercises: [exercise({ groupId: id, targetLoadKg: 60 })],
    } as never;

    expect(storedPlanDraftSchema.safeParse(long).success).toBe(true);
  });

  it("holds a mirrored week's longest possible group id", () => {
    // 38 characters is what the week allows, and `~2` makes 40 — exactly what
    // the stored payload can still be read back as.
    const mirrored = draft();
    const id = `${"g".repeat(38)}~2`;
    mirrored.days[7] = {
      ...mirrored.days[7],
      groups: [{ id, kind: "superset", label: "A", rounds: 3, restSecondsAfter: 90 }],
      exercises: [exercise({ groupId: id })],
    } as never;

    expect(storedPlanDraftSchema.safeParse(mirrored).success).toBe(true);
  });
});
