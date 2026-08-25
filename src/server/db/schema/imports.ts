import { relations } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

import { createdAt, primaryKeyId, timestampTz } from "./columns.ts";
import { exerciseSources, exercises } from "./exercises.ts";

/**
 * Import bookkeeping (DATA_MODEL.md "Domain: imports (M1)").
 *
 * Every externally-sourced exercise is traceable to the run that created it,
 * and every source row is kept verbatim — a reference dataset of this size gets
 * re-derived more than once, and re-parsing the original file is a far worse
 * recovery story than re-reading stored JSON.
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

export const exerciseImportRecordStatus = pgEnum(
  "exercise_import_record_status",
  ["created", "updated", "skipped_duplicate", "failed"],
);

export const importRuns = pgTable(
  "import_runs",
  {
    id: primaryKeyId(),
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
    index("import_runs_source_name_file_hash_idx").on(
      table.sourceName,
      table.fileHash,
    ),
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

export const importRunsRelations = relations(importRuns, ({ many }) => ({
  records: many(exerciseImportRecords),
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
