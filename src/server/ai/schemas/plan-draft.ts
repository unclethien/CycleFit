import { z } from "zod";
import { plannedSetsWireSchema } from "@/domain/workouts/planned-set-prescription";

import { PLAN_DRAFT_SCHEMA_VERSION } from "@/domain/planning/contract";
import {
  CYCLE_DAY_COUNT,
  MAX_DAY_NAME_LENGTH,
  MAX_EXERCISES_PER_DAY,
  MAX_GROUPS_PER_DAY,
  MAX_NOTE_LENGTH,
  PLANNED_EXERCISE_SOURCES,
  PLANNED_TARGET_BOUNDS,
  PROGRESSION_STRATEGIES,
} from "@/lib/cycles/plan-input";

/**
 * The wire contract for a generated plan (AI_SAFETY.md, step one of the safety
 * chain: model output → Zod → domain gates → draft → approval → write).
 *
 * This schema is the only thing that ever sees raw model output. It is
 * deliberately shape-only — it proves the JSON is a plan, not that the plan is
 * safe. Whether the exercises exist, are equipment-compatible, are unrestricted
 * and fit the session budget is `validateFirstCycle`'s job, because those
 * answers need the candidate pool and the user's profile, and a schema that
 * needed those could not also be handed to the gateway as a JSON schema.
 *
 * Every field is required and nullable rather than optional. That is not
 * stylistic: OpenAI-style strict structured output requires every property to
 * appear in `required` and forbids `additionalProperties`, so an optional field
 * is unrepresentable. `.nullable()` says the same thing in a shape the gateway
 * accepts.
 */

export { PLAN_DRAFT_SCHEMA_VERSION } from "@/domain/planning/contract";

/**
 * A cycle can carry a lot of warnings when a pool is thin, but not unbounded
 * ones — the banner has to render them.
 */
export const MAX_PLAN_DRAFT_WARNINGS = 20;
export const MAX_WARNING_LENGTH = 200;
export const MAX_CYCLE_TITLE_LENGTH = 80;
export const MAX_SUMMARY_LENGTH = 1_000;

const bounded = (schema: z.ZodNumber, range: { min: number; max: number }) =>
  schema.min(range.min).max(range.max);

export const planDraftExerciseSchema = z.strictObject({
  groupId: z.string().min(1).max(40).nullable().default(null),
  plannedSets: plannedSetsWireSchema.nullable().default(null),
  exerciseId: z.uuid(),
  /** Null for the first cycle: no history means no engine-approved actions. */
  allowedActionId: z.uuid().nullable(),
  sets: bounded(z.int(), PLANNED_TARGET_BOUNDS.sets),
  repMin: bounded(z.int(), PLANNED_TARGET_BOUNDS.reps).nullable(),
  repMax: bounded(z.int(), PLANNED_TARGET_BOUNDS.reps).nullable(),
  targetDurationSeconds: bounded(
    z.int(),
    PLANNED_TARGET_BOUNDS.durationSeconds,
  ).nullable(),
  targetRir: bounded(z.int(), PLANNED_TARGET_BOUNDS.rir).nullable(),
  targetRpe: bounded(z.number(), PLANNED_TARGET_BOUNDS.rpe).nullable(),
  restSeconds: bounded(z.int(), PLANNED_TARGET_BOUNDS.restSeconds),
  progressionStrategy: z.enum(PROGRESSION_STRATEGIES),
  sourceType: z.enum(PLANNED_EXERCISE_SOURCES),
  /** Lands in `planned_exercises.note`, so it shares that column's ceiling. */
  explanation: z.string().trim().min(1).max(MAX_NOTE_LENGTH),
});

export const planDraftDaySchema = z.strictObject({
  groups: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(40),
        kind: z.enum(["superset", "circuit"]),
        label: z.string().max(8).nullable(),
        rounds: z.int().min(1).max(20),
        restSecondsAfter: z.int().min(0).max(3600),
      }),
    )
    .max(MAX_GROUPS_PER_DAY)
    .default([]),
  dayOffset: z
    .int()
    .min(0)
    .max(CYCLE_DAY_COUNT - 1),
  name: z.string().trim().min(1).max(MAX_DAY_NAME_LENGTH),
  isRest: z.boolean(),
  exercises: z.array(planDraftExerciseSchema).max(MAX_EXERCISES_PER_DAY),
});

export const planDraftSchema = z.strictObject({
  schemaVersion: z.union([z.literal(1), z.literal(PLAN_DRAFT_SCHEMA_VERSION)]),
  cycleTitle: z.string().trim().min(1).max(MAX_CYCLE_TITLE_LENGTH),
  summary: z.string().trim().min(1).max(MAX_SUMMARY_LENGTH),
  warnings: z
    .array(z.string().trim().min(1).max(MAX_WARNING_LENGTH))
    .max(MAX_PLAN_DRAFT_WARNINGS),
  days: z.array(planDraftDaySchema).length(CYCLE_DAY_COUNT),
});

export type PlanDraft = z.infer<typeof planDraftSchema>;

type JsonSchemaNode = Record<string, unknown>;

/**
 * Walks an emitted JSON schema and makes every object node strict.
 *
 * `z.toJSONSchema` already does this for `strictObject`, but the gateway
 * rejects the whole request over one non-conforming node and the error names
 * the request, not the node. Enforcing it here — and asserting it recursively
 * in a test — turns "the model call 400s" into a failure at build time.
 */
function enforceStrict(node: unknown): void {
  if (Array.isArray(node)) {
    for (const child of node) enforceStrict(child);
    return;
  }
  if (typeof node !== "object" || node === null) return;

  const record = node as JsonSchemaNode;

  if (record["type"] === "object") {
    const properties = (record["properties"] ?? {}) as JsonSchemaNode;
    record["additionalProperties"] = false;
    record["required"] = Object.keys(properties);
  }

  for (const value of Object.values(record)) enforceStrict(value);
}

/**
 * The strict-mode JSON schema handed to the gateway's `json_schema` response
 * format. Built once at module load — it is a pure function of the Zod schema.
 */
export const planDraftJsonSchema: JsonSchemaNode = (() => {
  const schema = z.toJSONSchema(
    planDraftSchema.extend({ schemaVersion: z.literal(PLAN_DRAFT_SCHEMA_VERSION) }),
    {
      target: "draft-7",
    },
  ) as JsonSchemaNode;
  enforceStrict(schema);
  return schema;
})();
