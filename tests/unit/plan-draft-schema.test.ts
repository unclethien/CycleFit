import { describe, expect, it } from "vitest";

import {
  cyclePlanSchema,
  CYCLE_DAY_COUNT,
  emptyCyclePlan,
} from "@/lib/cycles/plan-input";
import {
  MAX_TARGET_LOAD_KG,
  PLAN_DRAFT_SCHEMA_VERSION,
  planDraftJsonSchema,
  planDraftSchema,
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

  it("reads a draft stored before loads existed", () => {
    const parsed = storedPlanDraftSchema.safeParse(draft());
    expect(parsed.success).toBe(true);
    expect(parsed.data?.days[0]?.exercises[0]?.targetLoadKg).toBeNull();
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
