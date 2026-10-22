import { z } from "zod";

/**
 * The wire shapes of a workout-history import (docs/WORKOUT_IMPORT.md).
 *
 * Browser-safe: no `server-only`, no Drizzle. The screen, the client and the
 * Route Handlers all validate against these, so a field the server stops
 * sending is a parse failure at the boundary rather than an `undefined`
 * rendered as blank.
 */

export const WORKOUT_IMPORT_UNITS = ["kg", "lb"] as const;

/** The unit a file's numbers are in when the file itself does not say. */
export type WorkoutImportUnit = (typeof WORKOUT_IMPORT_UNITS)[number];

export const workoutImportUnitSchema = z.enum(WORKOUT_IMPORT_UNITS);

/**
 * The upload cap, checked from the part's own declared size.
 *
 * Five megabytes is several hundred thousand rows of CSV — years of training
 * for anyone — and small enough that the whole file can be read into memory
 * and hashed without thinking about it.
 */
export const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024;

/** Rows past which this is not a training history but a mistake. */
export const MAX_IMPORT_ROWS = 100_000;

export const WORKOUT_IMPORT_FAILURES = [
  "unknown_format",
  "already_imported",
  "empty",
  "too_many_rows",
  "unsupported_type",
  "too_large",
  "not_found",
  "unknown_exercise",
  "slug_taken",
  "unknown_taxonomy",
  "changed",
  "run_failed",
  "unknown_name",
  "answered_differently",
] as const;

export type WorkoutImportFailure = (typeof WORKOUT_IMPORT_FAILURES)[number];

/**
 * The workouts and sets a discard confirmation showed, sent back with the
 * delete so the server can refuse one that would remove more than the person
 * was told about.
 *
 * Optional on the wire: a caller that sends none gets today's unconditional
 * delete, so an older client keeps working un-migrated.
 */
export const discardWorkoutImportExpectationSchema = z.object({
  workouts: z.number().int().nonnegative(),
  sets: z.number().int().nonnegative(),
});

export type DiscardWorkoutImportExpectation = z.infer<
  typeof discardWorkoutImportExpectationSchema
>;

export const discardWorkoutImportRequestSchema = z.object({
  expected: discardWorkoutImportExpectationSchema.optional(),
});

export type DiscardWorkoutImportRequest = z.infer<
  typeof discardWorkoutImportRequestSchema
>;

/**
 * The identity every run holds: each data row of the file became exactly one
 * outcome, so the four numbers add up to the rows that were read.
 */
export const importCountsSchema = z.object({
  rowsSeen: z.number().int(),
  imported: z.number().int(),
  pending: z.number().int(),
  skipped: z.number().int(),
  failed: z.number().int(),
});

export type ImportCounts = z.infer<typeof importCountsSchema>;

export function countsBalance(counts: ImportCounts): boolean {
  return (
    counts.rowsSeen ===
    counts.imported + counts.pending + counts.skipped + counts.failed
  );
}

export const importMatchSchema = z.object({
  exerciseId: z.uuid(),
  name: z.string(),
  /** How the ladder found it, so the picker can say why it is offered. */
  rung: z.string(),
  score: z.number(),
});

export type ImportMatch = z.infer<typeof importMatchSchema>;

export const pendingNameSchema = z.object({
  /** The name exactly as the file spelled it. */
  sourceName: z.string(),
  /** Its normalized form, which is what the test ids and the mapping key use. */
  slug: z.string(),
  /** How many rows are waiting on this one answer. */
  rows: z.number().int(),
  matches: z.array(importMatchSchema),
});

export type PendingName = z.infer<typeof pendingNameSchema>;

/**
 * How a file's weight is read for an assisted exercise, where the app records
 * the help a band or machine gave and never a weight lifted.
 *
 * `help`: the number, whatever its sign, is the help, so it is saved as help.
 * `omit`: the weight is left out and the sets keep their reps.
 */
export const ASSISTED_WEIGHT_ANSWERS = ["help", "omit"] as const;

export type AssistedWeightAnswer = (typeof ASSISTED_WEIGHT_ANSWERS)[number];

export const assistedWeightAnswerSchema = z.enum(ASSISTED_WEIGHT_ANSWERS);

/**
 * A name that resolved to an assisted exercise and carries a weight, waiting for
 * the person to say how to read it. Asked once per name per run.
 */
export const assistedWeightQuestionSchema = z.object({
  /** The name exactly as the file spelled it. */
  sourceName: z.string(),
  /** Its normalized form, which is what the test ids and the answer's key use. */
  slug: z.string(),
  /** The assisted exercise the name resolved to. */
  exerciseName: z.string(),
  /** How many waiting sets of this name list a weight. */
  rows: z.number().int(),
  /** The first such weight as the file gave it, with the unit it was read in. */
  sampleWeight: z.object({ kg: z.number(), unit: z.enum(WORKOUT_IMPORT_UNITS) }),
});

export type AssistedWeightQuestion = z.infer<typeof assistedWeightQuestionSchema>;

/** One answer to "how is this name's weight read?". */
export const assistedWeightDecisionSchema = z.strictObject({
  sourceName: z.string().trim().min(1).max(200),
  answer: assistedWeightAnswerSchema,
});

export type AssistedWeightDecision = z.infer<typeof assistedWeightDecisionSchema>;

export const importProblemSchema = z.object({
  row: z.number().int(),
  reason: z.string(),
  /** A sentence about the row, which is what the screen shows. */
  error: z.string(),
});

export type ImportProblem = z.infer<typeof importProblemSchema>;

export const importedSessionSchema = z.object({
  id: z.uuid(),
  title: z.string().nullable(),
  startedAt: z.string(),
  setCount: z.number().int(),
});

export type ImportedSession = z.infer<typeof importedSessionSchema>;

export const workoutImportRunSchema = z.object({
  id: z.uuid(),
  fileName: z.string().nullable(),
  status: z.enum(["running", "completed", "failed"]),
  startedAt: z.string(),
  counts: importCountsSchema,
  pendingNames: z.array(pendingNameSchema),
  /** Defaulted so a screen served before this field existed still parses. */
  pendingAssisted: z.array(assistedWeightQuestionSchema).default([]),
  problems: z.array(importProblemSchema),
  sessions: z.array(importedSessionSchema),
});

export type WorkoutImportRun = z.infer<typeof workoutImportRunSchema>;

/**
 * Which of the owner's runs a discovery page lists.
 *
 * `pending` is every run with at least one row still waiting on a name,
 * whatever its status says — a run is marked completed as soon as its upload
 * commits, and a name left unanswered keeps it resumable indefinitely.
 * `recent` is every run.
 */
export const WORKOUT_IMPORT_FILTERS = ["pending", "recent"] as const;

export type WorkoutImportFilter = (typeof WORKOUT_IMPORT_FILTERS)[number];

export const workoutImportFilterSchema = z.enum(WORKOUT_IMPORT_FILTERS);

/** Runs per discovery page. */
export const WORKOUT_IMPORT_PAGE_SIZE = 20;

/**
 * One run as a discovery list shows it: enough to recognise it and decide to
 * open it. The file, its notes and the names it waits on stay behind the
 * run's own endpoint, which is the one that answers them.
 */
export const workoutImportRunSummarySchema = z.object({
  id: z.uuid(),
  fileName: z.string().nullable(),
  startedAt: z.string(),
  status: z.enum(["running", "completed", "failed"]),
  counts: importCountsSchema,
  /** Sessions the run has written so far, and the sets in them. */
  workouts: z.number().int(),
  sets: z.number().int(),
});

export type WorkoutImportRunSummary = z.infer<typeof workoutImportRunSummarySchema>;

export const workoutImportRunPageSchema = z.object({
  runs: z.array(workoutImportRunSummarySchema),
  /** Opaque; passed back as `cursor` for the next page. Null on the last. */
  nextCursor: z.string().nullable(),
});

export type WorkoutImportRunPage = z.infer<typeof workoutImportRunPageSchema>;

/** The modalities a name created from the mapping screen can be given. */
export const IMPORT_CREATE_MODALITIES = [
  "strength",
  "bodyweight",
  "timed",
  "distance",
  "cardio",
  "isometric",
] as const;

/**
 * One answer to "which exercise is this name?".
 *
 * Either an exercise that already exists, or a new one to create — which is the
 * same pair of outcomes the inspiration inbox offers, for the same reason: a
 * name nothing in the library resembles is usually a real movement the library
 * has never heard of.
 *
 * `createNew` carries exactly what the custom-exercise form collects and goes
 * through the same writer, so there is one way an exercise a person authored
 * comes into being. That writer records no movement pattern, which leaves the
 * exercise library-only — visible everywhere, not yet something the planner
 * offers — and that is the honest state for a name read out of an export.
 */
export const mappingDecisionSchema = z.union([
  z.strictObject({
    sourceName: z.string().trim().min(1).max(200),
    exerciseId: z.uuid(),
  }),
  z.strictObject({
    sourceName: z.string().trim().min(1).max(200),
    createNew: z.strictObject({
      name: z.string().trim().min(1).max(200),
      modality: z.enum(IMPORT_CREATE_MODALITIES),
      muscleSlugs: z.array(z.string().trim().min(1).max(120)).min(1).max(10),
      equipmentSlugs: z.array(z.string().trim().min(1).max(120)).max(10),
    }),
  }),
]);

export type MappingDecision = z.infer<typeof mappingDecisionSchema>;
