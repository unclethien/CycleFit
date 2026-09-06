import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { KnowledgeContent } from "../../../lib/knowledge/knowledge-card.ts";
import { createdAt, primaryKeyId, timestampTz } from "./columns.ts";

export const knowledgeSourceStatus = pgEnum("knowledge_source_status", [
  "active",
  "retracted",
]);
export const knowledgeReuseStatus = pgEnum("knowledge_reuse_status", [
  "pending",
  "permitted",
  "prohibited",
]);
export const knowledgeVersionStatus = pgEnum("knowledge_version_status", [
  "draft",
  "approved",
  "retired",
]);

/** Public research provenance; deliberately separate from exercise vectors and user data. */
export const trainingKnowledgeSources = pgTable("training_knowledge_sources", {
  id: primaryKeyId(),
  key: text("key").notNull().unique(),
  title: text("title").notNull(),
  url: text("url").notNull(),
  publishedOn: date("published_on"),
  accessedOn: date("accessed_on").notNull(),
  reuseNotes: text("reuse_notes").notNull(),
  reuseStatus: knowledgeReuseStatus("reuse_status").notNull().default("pending"),
  status: knowledgeSourceStatus("status").notNull().default("active"),
  createdAt: createdAt(),
});

export const trainingKnowledgeCards = pgTable("training_knowledge_cards", {
  id: primaryKeyId(),
  key: text("key").notNull().unique(),
  createdAt: createdAt(),
});

export const trainingKnowledgeVersions = pgTable(
  "training_knowledge_versions",
  {
    id: primaryKeyId(),
    cardId: uuid("card_id")
      .notNull()
      .references(() => trainingKnowledgeCards.id, { onDelete: "restrict" }),
    version: integer("version").notNull(),
    content: jsonb("content").$type<KnowledgeContent>().notNull(),
    contentHash: text("content_hash").notNull(),
    status: knowledgeVersionStatus("status").notNull().default("draft"),
    reviewedBy: text("reviewed_by"),
    reviewerQualification: text("reviewer_qualification"),
    reviewRationale: text("review_rationale"),
    reviewedAt: timestampTz("reviewed_at"),
    createdAt: createdAt(),
  },
  (table) => [
    unique("training_knowledge_version_number_unique").on(table.cardId, table.version),
    unique("training_knowledge_version_content_unique").on(
      table.cardId,
      table.contentHash,
    ),
    uniqueIndex("training_knowledge_one_approved_idx")
      .on(table.cardId)
      .where(sql`${table.status} = 'approved'`),
    index("training_knowledge_status_idx").on(table.status),
    check("training_knowledge_version_positive", sql`${table.version} > 0`),
    check(
      "training_knowledge_review_required",
      sql`${table.status} <> 'approved' OR (
    length(trim(${table.reviewedBy})) > 0 AND ${table.reviewedBy} IS NOT NULL AND
    length(trim(${table.reviewerQualification})) > 0 AND ${table.reviewerQualification} IS NOT NULL AND
    length(trim(${table.reviewRationale})) > 0 AND ${table.reviewRationale} IS NOT NULL AND ${table.reviewedAt} IS NOT NULL
  )`,
    ),
  ],
);

export const trainingKnowledgeCitations = pgTable(
  "training_knowledge_citations",
  {
    versionId: uuid("version_id")
      .notNull()
      .references(() => trainingKnowledgeVersions.id, { onDelete: "restrict" }),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => trainingKnowledgeSources.id, { onDelete: "restrict" }),
    locator: text("locator").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.versionId, table.sourceId] }),
    index("training_knowledge_citation_source_idx").on(table.sourceId),
  ],
);
