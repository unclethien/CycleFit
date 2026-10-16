import { z } from "zod";
import { plannedSetsWireSchema } from "@/domain/workouts/planned-set-prescription";

import { strictJsonSchemaOf, type JsonSchemaNode } from "./strict-json-schema";

import { PLAN_DRAFT_SCHEMA_VERSION } from "@/domain/planning/contract";
import {
  WEEK_TWO_GROUP_MARKER,
  WEEK_TWO_GROUP_SUFFIX,
} from "@/domain/planning/mirror-week";
import {
  CYCLE_DAY_COUNT,
  STORED_CYCLE_MAX_DAYS,
  STORED_CYCLE_MIN_DAYS,
  MAX_DAY_NAME_LENGTH,
  MAX_EXERCISES_PER_DAY,
  MAX_GROUPS_PER_DAY,
  MAX_NOTE_LENGTH,
  PLANNED_EXERCISE_SOURCES,
  PLANNED_TARGET_BOUNDS,
  progressionReferenceIssue,
  PROGRESSION_STRATEGIES,
  WEEK_DAY_COUNT,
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

/**
 * The ceiling a group id written into `plan_drafts.payload` has to fit.
 *
 * The same number the plan column allows, because a draft is read back with
 * `storedPlanDraftSchema` and an id it refuses is a draft nobody can open.
 */
const MAX_GROUP_ID_LENGTH = 40;

/**
 * How much shorter a week's group id has to be, and the character a model may
 * not use in one.
 *
 * Both halves keep the mirror honest. Without the length there is no room for
 * the suffix it appends, and a 40-character id would come back 42 and no longer
 * fit the column the draft is read out of; without the ban a model could hand
 * back both `a` and `a~2` and the mirror would collide with itself.
 */
const MAX_WEEK_GROUP_ID_LENGTH = MAX_GROUP_ID_LENGTH - WEEK_TWO_GROUP_SUFFIX.length;

const draftGroupSchemaOf = (maxIdLength: number) =>
  z.strictObject({
    id: z.string().min(1).max(maxIdLength),
    kind: z.enum(["superset", "circuit"]),
    label: z.string().max(8).nullable(),
    rounds: z.int().min(1).max(20),
    restSecondsAfter: z.int().min(0).max(3600),
  });

const draftGroupSchema = draftGroupSchemaOf(MAX_GROUP_ID_LENGTH);

/**
 * A group id the mirror can extend: short enough for the suffix, and without
 * the character the suffix is made of.
 *
 * The ban is a refinement rather than a `.regex()` on purpose. The wire schema
 * is emitted by `strictJsonSchemaOf`, and a Zod regex arrives there as a JSON
 * Schema `pattern` keyword — one this contract has never carried and that
 * strict-mode providers honour unevenly. A refinement emits nothing, so the
 * model is shown a length alone and the rule is kept where it can actually be
 * enforced: at parse, on this side of the call.
 */
const weekGroupSchema = draftGroupSchemaOf(MAX_WEEK_GROUP_ID_LENGTH).refine(
  (group) => !group.id.includes(WEEK_TWO_GROUP_MARKER),
  {
    path: ["id"],
    message: `A group id may not contain "${WEEK_TWO_GROUP_MARKER}"; the app reserves it for the repeated week.`,
  },
);

/** The day and envelope shapes, over whichever exercise and group schema applies. */
const draftDaySchemaOf = <T extends z.ZodType, G extends z.ZodType>(
  exercise: T,
  group: G,
  dayCount: number,
) =>
  z.strictObject({
    groups: z.array(group).max(MAX_GROUPS_PER_DAY).default([]),
    dayOffset: z
      .int()
      .min(0)
      .max(dayCount - 1),
    name: z.string().trim().min(1).max(MAX_DAY_NAME_LENGTH),
    isRest: z.boolean(),
    exercises: z.array(exercise).max(MAX_EXERCISES_PER_DAY),
  });

/** An exact day count, or the range a stored draft may hold. */
type DraftDayCount = number | { min: number; max: number };

const draftSchemaOf = <T extends z.ZodType>(day: T, dayCount: DraftDayCount) =>
  z.strictObject({
    schemaVersion: z.union([z.literal(1), z.literal(PLAN_DRAFT_SCHEMA_VERSION)]),
    cycleTitle: z.string().trim().min(1).max(MAX_CYCLE_TITLE_LENGTH),
    summary: z.string().trim().min(1).max(MAX_SUMMARY_LENGTH),
    warnings: z
      .array(z.string().trim().min(1).max(MAX_WARNING_LENGTH))
      .max(MAX_PLAN_DRAFT_WARNINGS),
    days:
      typeof dayCount === "number"
        ? z.array(day).length(dayCount)
        : z.array(day).min(dayCount.min).max(dayCount.max),
  });

export const planDraftDaySchema = draftDaySchemaOf(
  planDraftExerciseSchema,
  draftGroupSchema,
  CYCLE_DAY_COUNT,
);

export const planDraftSchema = draftSchemaOf(planDraftDaySchema, CYCLE_DAY_COUNT);

/**
 * What a model actually writes now: one week, which the server mirrors onto
 * offsets 7-13 before anything else sees it (`@/domain/planning/mirror-week`).
 *
 * A sibling of `planDraftSchema` rather than a relaxation of it — same strict
 * envelope, same rows, seven days instead of fourteen — so the fortnight the
 * rest of the app reads, writes and stores keeps its exact contract.
 */
export const planWeekDaySchema = draftDaySchemaOf(
  planDraftExerciseSchema,
  weekGroupSchema,
  WEEK_DAY_COUNT,
);

export const planWeekSchema = draftSchemaOf(planWeekDaySchema, WEEK_DAY_COUNT);

export type PlanWeekPayload = z.infer<typeof planWeekSchema>;

/**
 * One seeded weight and where it came from. App-written, never model output.
 */
export const startingLoadRecordSchema = z.strictObject({
  dayOffset: z
    .int()
    .min(0)
    .max(STORED_CYCLE_MAX_DAYS - 1),
  exerciseId: z.uuid(),
  loadKg: z.number().gt(0).max(MAX_TARGET_LOAD_KG),
  source: z.enum(["same_day", "any_day"]),
  sessions: z.int().min(1).max(100),
});

/**
 * The payload as `plan_drafts.payload` holds it, load included.
 *
 * Any stored length, 11 to 28 days (`STORED_CYCLE_MIN_DAYS` to
 * `STORED_CYCLE_MAX_DAYS`). Whether this draft's count is the right one for its
 * start date is the gates' question; the shape only holds every offset from 0
 * to the last exactly once.
 */
export const storedPlanDraftSchema = draftSchemaOf(
  draftDaySchemaOf(
    storedPlanDraftExerciseSchema,
    draftGroupSchema,
    STORED_CYCLE_MAX_DAYS,
  ),
  { min: STORED_CYCLE_MIN_DAYS, max: STORED_CYCLE_MAX_DAYS },
)
  .extend({
    /**
     * The app's note that this draft stands in for a model's. Absent on every
     * draft written before the field existed and on every model-written one.
     */
    fallbackReason: z.string().max(40).nullable().default(null),
    /**
     * The rows whose load the app took from the user's own recent sessions, for
     * the review to say so. Absent when nothing was seeded, and on every draft written
     * before seeding existed.
     */
    startingLoads: z
      .array(startingLoadRecordSchema)
      .max(STORED_CYCLE_MAX_DAYS * MAX_EXERCISES_PER_DAY)
      .optional(),
    /**
     * A reset's request to open on a named session that the plan could not
     * honour: the name asked for and the day the plan does open on. Absent on
     * every other draft, so a reader that predates it sees no change.
     */
    startWithUnmet: z.literal(true).optional(),
    startWithRequested: z.string().trim().min(1).max(MAX_DAY_NAME_LENGTH).optional(),
    startWithActual: z.string().trim().min(1).max(MAX_DAY_NAME_LENGTH).optional(),
  })
  .refine(
    (draft) =>
      new Set(draft.days.map((day) => day.dayOffset)).size === draft.days.length &&
      draft.days.every((day) => day.dayOffset < draft.days.length),
    {
      error: "A draft's days must run from its start date without gaps.",
      path: ["days"],
    },
  );

export type PlanDraft = z.infer<typeof planDraftSchema>;

/**
 * The strict-mode JSON schema for a whole fortnight, kept as the reference the
 * converter's own rules are held to. Nothing sends it: a model is asked for a
 * week, and the app writes the second one.
 *
 * Built once at module load — it is a pure function of the Zod schema.
 */
export const planDraftJsonSchema: JsonSchemaNode = strictJsonSchemaOf(
  planDraftSchema.extend({ schemaVersion: z.literal(PLAN_DRAFT_SCHEMA_VERSION) }),
);

/** The one a planner request actually carries: seven days, offsets 0 to 6. */
export const planWeekJsonSchema: JsonSchemaNode = strictJsonSchemaOf(
  planWeekSchema.extend({ schemaVersion: z.literal(PLAN_DRAFT_SCHEMA_VERSION) }),
);
