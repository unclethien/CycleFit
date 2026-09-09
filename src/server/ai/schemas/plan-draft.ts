import { z } from "zod";
import { plannedSetsWireSchema } from "@/domain/workouts/planned-set-prescription";

import { strictJsonSchemaOf, type JsonSchemaNode } from "./strict-json-schema";

import { PLAN_DRAFT_SCHEMA_VERSION } from "@/domain/planning/contract";
import {
  CYCLE_DAY_COUNT,
  MAX_DAY_NAME_LENGTH,
  MAX_EXERCISES_PER_DAY,
  MAX_GROUPS_PER_DAY,
  MAX_NOTE_LENGTH,
  PLANNED_EXERCISE_SOURCES,
  PLANNED_TARGET_BOUNDS,
  progressionReferenceIssue,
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

/**
 * The ceiling on a planned load, matching `planned_exercises.target_load_kg`
 * (`numeric(6,2)`). Repeated rather than imported because `plan-input.ts` keeps
 * its column bounds private; the unit test holds the two against each other, so
 * a widened column cannot leave this behind.
 */
export const MAX_TARGET_LOAD_KG = 9999.99;

const bounded = (schema: z.ZodNumber, range: { min: number; max: number }) =>
  schema.min(range.min).max(range.max);

/** Everything a draft exercise carries whoever wrote it. */
const draftExerciseFields = {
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
};

/**
 * The one rule about a strategy the shape of a row can carry.
 *
 * The percentage, volume and wave rules progress reps at a load, so a row
 * measured in seconds or stating no rep target cannot have one. Which
 * MODALITIES may carry them is gate 7's question — it has the exercise in hand
 * and this schema does not — so the two checks are complementary rather than
 * duplicated: the schema refuses a shape, the gate refuses an exercise.
 *
 * Applied as a refinement rather than a field so the JSON schema the provider
 * is handed keeps its plain object shape.
 */
function withProgressionRule<T extends z.ZodType<PlanDraftRow>>(schema: T) {
  return schema.superRefine((row, ctx) => {
    const message = progressionReferenceIssue(row);
    if (message)
      ctx.addIssue({ code: "custom", path: ["progressionStrategy"], message });
  });
}

type PlanDraftRow = {
  progressionStrategy: string;
  repMin: number | null;
  repMax: number | null;
  targetDurationSeconds: number | null;
};

/**
 * What a model may write. No load: a generated plan has no basis for a working
 * weight, and a confident invented 60 kg is exactly what the safety chain
 * exists to stop, so the field is absent here and from the JSON schema the
 * provider is given rather than merely discouraged in the prompt.
 */
export const planDraftExerciseSchema = withProgressionRule(
  z.strictObject(draftExerciseFields),
);

/**
 * What the app itself may write. The deterministic next cycle names a load
 * because it read one off the log through the progression engine; defaulted to
 * null so every draft stored before the field existed still parses.
 */
export const storedPlanDraftExerciseSchema = withProgressionRule(
  z.strictObject({
    ...draftExerciseFields,
    targetLoadKg: z.number().min(0).max(MAX_TARGET_LOAD_KG).nullable().default(null),
  }),
);

const draftGroupSchema = z.strictObject({
  id: z.string().min(1).max(40),
  kind: z.enum(["superset", "circuit"]),
  label: z.string().max(8).nullable(),
  rounds: z.int().min(1).max(20),
  restSecondsAfter: z.int().min(0).max(3600),
});

/** The day and envelope shapes, over whichever exercise schema applies. */
const draftDaySchemaOf = <T extends z.ZodType>(exercise: T) =>
  z.strictObject({
    groups: z.array(draftGroupSchema).max(MAX_GROUPS_PER_DAY).default([]),
    dayOffset: z
      .int()
      .min(0)
      .max(CYCLE_DAY_COUNT - 1),
    name: z.string().trim().min(1).max(MAX_DAY_NAME_LENGTH),
    isRest: z.boolean(),
    exercises: z.array(exercise).max(MAX_EXERCISES_PER_DAY),
  });

const draftSchemaOf = <T extends z.ZodType>(day: T) =>
  z.strictObject({
    schemaVersion: z.union([z.literal(1), z.literal(PLAN_DRAFT_SCHEMA_VERSION)]),
    cycleTitle: z.string().trim().min(1).max(MAX_CYCLE_TITLE_LENGTH),
    summary: z.string().trim().min(1).max(MAX_SUMMARY_LENGTH),
    warnings: z
      .array(z.string().trim().min(1).max(MAX_WARNING_LENGTH))
      .max(MAX_PLAN_DRAFT_WARNINGS),
    days: z.array(day).length(CYCLE_DAY_COUNT),
  });

export const planDraftDaySchema = draftDaySchemaOf(planDraftExerciseSchema);

export const planDraftSchema = draftSchemaOf(planDraftDaySchema);

/** The payload as `plan_drafts.payload` holds it, load included. */
export const storedPlanDraftSchema = draftSchemaOf(
  draftDaySchemaOf(storedPlanDraftExerciseSchema),
).extend({
  /**
   * The app's note that this draft stands in for a model's. Absent on every
   * draft written before the field existed and on every model-written one.
   */
  fallbackReason: z.string().max(40).nullable().default(null),
});

export type PlanDraft = z.infer<typeof planDraftSchema>;

/**
 * The strict-mode JSON schema handed to the gateway's `json_schema` response
 * format. Built once at module load — it is a pure function of the Zod schema.
 */
export const planDraftJsonSchema: JsonSchemaNode = strictJsonSchemaOf(
  planDraftSchema.extend({ schemaVersion: z.literal(PLAN_DRAFT_SCHEMA_VERSION) }),
);
