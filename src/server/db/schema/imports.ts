import { relations } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

import { users } from "./auth.ts";
import { createdAt, primaryKeyId, timestampTz } from "./columns.ts";
import { exerciseSources, exercises } from "./exercises.ts";
import { setLogs, workoutSessions } from "./workouts.ts";

/**
 * Import bookkeeping (DATA_MODEL.md "Domain: imports (M1)").
 *
 * Every externally-sourced exercise is traceable to the run that created it,
 * and every source row is kept verbatim — a reference dataset of this size gets
 * re-derived more than once, and re-parsing the original file is a far worse
 * recovery story than re-reading stored JSON.
 *
 * Two kinds of file arrive here: the reference exercise workbook an operator
 * imports for the whole installation, and a training history a person uploads
 * for themselves. `import_runs.user_id` is what tells them apart, and each has
 * its own record table because a source row becomes an exercise in one case
 * and a logged set in the other.
 */

export const importRunKind = pgEnum("import_run_kind", [
  "exercise_excel",
  "workout_history",
  "wger",
]);

export const importRunStatus = pgEnum("import_run_status", [
  "running",
  "completed",
  "failed",
]);

export const exerciseImportRecordStatus = pgEnum("exercise_import_record_status", [
  "created",
  "updated",
  "skipped_duplicate",
  "failed",
]);

/**
 * What became of one row of an uploaded workout history.
 *
 * `pending_mapping` is the value that makes "never silently dropped" true: a
 * row naming an exercise the catalog does not recognise is kept, waiting for
 * the person to say which exercise it is, rather than counted as failed.
 */
export const workoutImportRecordStatus = pgEnum("workout_import_record_status", [
  "imported",
  "pending_mapping",
  "skipped_duplicate",
  "failed",
]);

export const importRuns = pgTable(
  "import_runs",
  {
    id: primaryKeyId(),
    /**
     * Whose upload this was. Null for a catalog import run by an operator from
     * the command line, which belongs to the installation rather than to a
     * person; set for every file uploaded through the app.
     */
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    sourceName: text("source_name").notNull(),
    sourceVersion: text("source_version"),
    /** sha256 of the input file — the repeat-detection key. */
    fileHash: text("file_hash"),
    kind: importRunKind("kind").notNull(),
    dryRun: boolean("dry_run").notNull().default(false),
    status: importRunStatus("status").notNull(),
    startedAt: timestampTz("started_at").notNull().defaultNow(),
    completedAt: timestampTz("completed_at"),
    rowsSeen: integer("rows_seen").notNull().default(0),
    rowsCreated: integer("rows_created").notNull().default(0),
    rowsUpdated: integer("rows_updated").notNull().default(0),
    rowsSkipped: integer("rows_skipped").notNull().default(0),
    rowsFailed: integer("rows_failed").notNull().default(0),
    report: jsonb("report"),
    createdAt: createdAt(),
  },
  (table) => [
    // The idempotency check reads exactly this pair.
    index("import_runs_source_name_file_hash_idx").on(table.sourceName, table.fileHash),
    index("import_runs_user_id_idx").on(table.userId),
  ],
);

/**
 * One row per source row, including the ones that produced no exercise.
 * `raw_data` is for debugging and reprocessing only — application reads go to
 * the normalized tables, never here.
 */
export const exerciseImportRecords = pgTable(
  "exercise_import_records",
  {
    id: primaryKeyId(),
    importRunId: uuid("import_run_id")
      .notNull()
      .references(() => importRuns.id, { onDelete: "cascade" }),
    /** Null when the row was skipped or failed, or on a dry run. */
    exerciseId: uuid("exercise_id").references(() => exercises.id, {
      onDelete: "set null",
    }),
    sourceRowNumber: integer("source_row_number").notNull(),
    rawData: jsonb("raw_data").notNull(),
    status: exerciseImportRecordStatus("status").notNull(),
    warnings: jsonb("warnings"),
    createdAt: createdAt(),
  },
  (table) => [
    index("exercise_import_records_import_run_id_idx").on(table.importRunId),
    index("exercise_import_records_exercise_id_idx").on(table.exerciseId),
  ],
);

/**
 * One row per set read out of an uploaded workout history, whatever happened
 * to it.
 *
 * The counterpart of `exercise_import_records` for a person's own training
 * rather than for the catalog, and kept separate because the two answer
 * different questions: that table asks which exercise a source row created,
 * this one asks which logged set a source row became. `raw_data` is the
 * verbatim row, so a mapping resolved days later can be replayed without the
 * original file.
 *
 * `session_id` and `set_log_id` are set null rather than cascade: deleting a
 * mistyped set must not erase the evidence that the file contained it.
 */
export const workoutImportRecords = pgTable(
  "workout_import_records",
  {
    id: primaryKeyId(),
    importRunId: uuid("import_run_id")
      .notNull()
      .references(() => importRuns.id, { onDelete: "cascade" }),
    /** 1-based line in the uploaded file, as the person would count it. */
    rowNumber: integer("row_number").notNull(),
    rawData: jsonb("raw_data").notNull(),
    status: workoutImportRecordStatus("status").notNull(),
    /** The exercise name exactly as the file spelled it. */
    exerciseNameRaw: text("exercise_name_raw"),
    /** Null until the name resolves to a catalog exercise. */
    exerciseId: uuid("exercise_id").references(() => exercises.id, {
      onDelete: "set null",
    }),
    sessionId: uuid("session_id").references(() => workoutSessions.id, {
      onDelete: "set null",
    }),
    setLogId: uuid("set_log_id").references(() => setLogs.id, {
      onDelete: "set null",
    }),
    error: text("error"),
    createdAt: createdAt(),
  },
  (table) => [
    index("workout_import_records_import_run_id_idx").on(table.importRunId),
    /** Serves the run summary, which counts and lists rows by outcome. */
    index("workout_import_records_run_status_idx").on(table.importRunId, table.status),
    index("workout_import_records_session_id_idx").on(table.sessionId),
    /** Serves the `set null` of every deleted set, which otherwise scans the table. */
    index("workout_import_records_set_log_id_idx").on(table.setLogId),
  ],
);

/**
 * A person's answer to "which exercise is this name?", remembered.
 *
 * Per user rather than global: one lifter's "Row" is a barbell row and
 * another's is a machine, and a global table would let the first upload decide
 * for everyone. `source_name` is stored normalized (`normalizeAlias`), so the
 * primary key matches however the next export spells the same movement.
 */
export const exerciseNameMappings = pgTable(
  "exercise_name_mappings",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sourceName: text("source_name").notNull(),
    exerciseId: uuid("exercise_id")
      .notNull()
      .references(() => exercises.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.sourceName] }),
    index("exercise_name_mappings_exercise_id_idx").on(table.exerciseId),
  ],
);

/**
 * Generic "this source already knows about this entity" index. The importer
 * also denormalizes provenance onto `exercises`; this table exists so a future
 * importer for a different source can ask the same question uniformly.
 */
export const externalReferences = pgTable(
  "external_references",
  {
    id: primaryKeyId(),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => exerciseSources.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("external_references_source_entity_external_key").on(
      table.sourceId,
      table.entityType,
      table.externalId,
    ),
    index("external_references_entity_idx").on(table.entityType, table.entityId),
  ],
);

export const importRunsRelations = relations(importRuns, ({ one, many }) => ({
  user: one(users, { fields: [importRuns.userId], references: [users.id] }),
  records: many(exerciseImportRecords),
  workoutRecords: many(workoutImportRecords),
}));

export const exerciseImportRecordsRelations = relations(
  exerciseImportRecords,
  ({ one }) => ({
    run: one(importRuns, {
      fields: [exerciseImportRecords.importRunId],
      references: [importRuns.id],
    }),
    exercise: one(exercises, {
      fields: [exerciseImportRecords.exerciseId],
      references: [exercises.id],
    }),
  }),
);

export const workoutImportRecordsRelations = relations(
  workoutImportRecords,
  ({ one }) => ({
    run: one(importRuns, {
      fields: [workoutImportRecords.importRunId],
      references: [importRuns.id],
    }),
    exercise: one(exercises, {
      fields: [workoutImportRecords.exerciseId],
      references: [exercises.id],
    }),
    session: one(workoutSessions, {
      fields: [workoutImportRecords.sessionId],
      references: [workoutSessions.id],
    }),
    setLog: one(setLogs, {
      fields: [workoutImportRecords.setLogId],
      references: [setLogs.id],
    }),
  }),
);

export const exerciseNameMappingsRelations = relations(
  exerciseNameMappings,
  ({ one }) => ({
    user: one(users, {
      fields: [exerciseNameMappings.userId],
      references: [users.id],
    }),
    exercise: one(exercises, {
      fields: [exerciseNameMappings.exerciseId],
      references: [exercises.id],
    }),
  }),
);
