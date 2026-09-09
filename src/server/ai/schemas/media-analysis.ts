import { z } from "zod";

import { strictJsonSchemaOf, type JsonSchemaNode } from "./strict-json-schema";

/**
 * The wire contract for one media analysis: what the model says it saw in the
 * frames of an uploaded clip or photo.
 *
 * Like the plan draft, this schema is shape-only and is the only thing that
 * ever sees raw model output. It proves the JSON describes exercises; it proves
 * nothing about whether those exercises exist. Naming them against the
 * knowledge base is the matching ladder's job, and approving one into the
 * library is the user's — so every label here stays raw text, exactly as the
 * model wrote it, and no field is a slug or an id.
 *
 * Every field is required and nullable rather than optional, for the same
 * reason the plan draft's are: OpenAI-style strict structured output demands
 * every property appear in `required` and forbids `additionalProperties`, so an
 * optional field is unrepresentable and `.nullable()` is how "unknown" is said.
 */

export const EXERCISE_MEDIA_ANALYSIS_SCHEMA_VERSION = 1;

/** The `json_schema.name` the strict response format is registered under. */
export const MEDIA_ANALYSIS_SCHEMA_NAME = "exercise_media_analysis_v1";

/**
 * One entry per distinct exercise in the clip. Six is already more than a
 * phone clip of a single movement needs, and the reviewer has to read each one.
 */
export const MAX_ANALYZED_EXERCISES = 6;
export const MAX_PROPOSED_NAME_LENGTH = 120;
/** A raw muscle, equipment or pattern label as a person would say it. */
export const MAX_RAW_LABEL_LENGTH = 80;
export const MAX_RAW_MUSCLES = 6;
export const MAX_RAW_EQUIPMENT = 4;
export const MAX_BENEFITS = 4;
export const MAX_BENEFIT_LENGTH = 160;
export const MAX_ANALYSIS_NOTES_LENGTH = 500;

/** A suggested rep range, not a prescription: the user still approves it. */
export const SUGGESTED_REP_BOUNDS = { min: 1, max: 100 } as const;

const rawLabel = z.string().trim().min(1).max(MAX_RAW_LABEL_LENGTH);

const suggestedReps = z
  .int()
  .min(SUGGESTED_REP_BOUNDS.min)
  .max(SUGGESTED_REP_BOUNDS.max)
  .nullable();

/**
 * Where in the clip this exercise happens.
 *
 * Null whenever the frames carried no timestamps — an image has none, and a
 * segment invented from frames the model could not place in time would be
 * stored as fact against the media.
 */
const segmentSchema = z
  .strictObject({
    startSeconds: z.number().min(0),
    endSeconds: z.number().min(0),
  })
  .refine((segment) => segment.endSeconds >= segment.startSeconds, {
    message: "endSeconds cannot be earlier than startSeconds",
  })
  .nullable();

export const analyzedExerciseSchema = z.strictObject({
  /** A plain canonical gym name; matched against the catalog afterwards. */
  proposedName: z.string().trim().min(1).max(MAX_PROPOSED_NAME_LENGTH),
  movementPatternRaw: rawLabel.nullable(),
  primaryMusclesRaw: z.array(rawLabel).max(MAX_RAW_MUSCLES),
  secondaryMusclesRaw: z.array(rawLabel).max(MAX_RAW_MUSCLES),
  equipmentRaw: z.array(rawLabel).max(MAX_RAW_EQUIPMENT),
  benefits: z.array(z.string().trim().min(1).max(MAX_BENEFIT_LENGTH)).max(MAX_BENEFITS),
  suggestedRepMin: suggestedReps,
  suggestedRepMax: suggestedReps,
  /** How sure the model is it named the movement correctly, 0 to 1. */
  confidence: z.number().min(0).max(1),
  segment: segmentSchema,
});

export const exerciseMediaAnalysisSchema = z.strictObject({
  schemaVersion: z.literal(EXERCISE_MEDIA_ANALYSIS_SCHEMA_VERSION),
  exercises: z.array(analyzedExerciseSchema).max(MAX_ANALYZED_EXERCISES),
  /** Anything the model wants to say about the media as a whole. */
  notes: z.string().trim().max(MAX_ANALYSIS_NOTES_LENGTH),
});

export type ExerciseMediaAnalysis = z.infer<typeof exerciseMediaAnalysisSchema>;
export type AnalyzedExercise = z.infer<typeof analyzedExerciseSchema>;

/**
 * The strict-mode JSON schema handed to the gateway's `json_schema` response
 * format. Built once at module load — a pure function of the Zod schema.
 */
export const exerciseMediaAnalysisJsonSchema: JsonSchemaNode = strictJsonSchemaOf(
  exerciseMediaAnalysisSchema,
);
