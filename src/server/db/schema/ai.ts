import { relations } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  uuid,
} from "drizzle-orm/pg-core";

import { users } from "./auth.ts";
import { createdAt, primaryKeyId, timestampTz } from "./columns.ts";
import { cycleReviews } from "./reviews.ts";

/**
 * AI runs and plan drafts (DATA_MODEL.md "Domain: AI").
 *
 * Created in the same migration as the workout tables even though nothing
 * writes them yet: `training_cycles.plan_draft_id` is a real foreign key from
 * the first day, rather than a bare uuid that a later ALTER has to constrain on
 * a table already holding a user's training history.
 *
 * `ai_runs` is the audit trail AI_SAFETY.md requires — every model call is
 * recorded with what was asked for, what answered, and whether a human
 * approved the result. Nothing here lets a model write training data directly.
 */

export const aiRunTask = pgEnum("ai_run_task", [
  "plan_generation",
  "media_analysis",
  "summary",
  "embedding",
  "coach_conversation",
]);

/**
 * Validation failure and transport failure are separate terminal states: a
 * model that answered with unusable JSON is a prompt/schema problem, while a
 * refused connection is an infrastructure one, and collapsing them would hide
 * which of the two is happening.
 */
export const aiRunStatus = pgEnum("ai_run_status", [
  "running",
  "succeeded",
  "failed_validation",
  "failed_error",
  "timeout",
]);

export const planDraftStatus = pgEnum("plan_draft_status", [
  "draft",
  "approved",
  "rejected",
  "superseded",
  "invalid",
]);

export const aiRuns = pgTable(
  "ai_runs",
  {
    id: primaryKeyId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    task: aiRunTask("task").notNull(),
    /** The logical role asked for ("planner"), not a provider model name. */
    requestedModel: text("requested_model").notNull(),
    /** What the router actually served, when it says. */
    resolvedModel: text("resolved_model"),
    provider: text("provider"),
    promptVersion: text("prompt_version"),
    schemaVersion: integer("schema_version"),
    startedAt: timestampTz("started_at").notNull().defaultNow(),
    completedAt: timestampTz("completed_at"),
    latencyMs: integer("latency_ms"),
    status: aiRunStatus("status").notNull().default("running"),
    validationErrorCount: integer("validation_error_count").notNull().default(0),
    repairAttempted: boolean("repair_attempted").notNull().default(false),
    inputHash: text("input_hash"),
    outputHash: text("output_hash"),
    /** Null until a person decides; never defaulted to true. */
    userApproved: boolean("user_approved"),
    costMetadata: jsonb("cost_metadata"),
    createdAt: createdAt(),
  },
  (table) => [index("ai_runs_user_id_idx").on(table.userId)],
);

export const planDrafts = pgTable(
  "plan_drafts",
  {
    id: primaryKeyId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /**
     * Null for the very first cycle, which has no review to plan from. Nulls
     * rather than cascades: recomputing a review must not delete the draft the
     * user is looking at.
     */
    cycleReviewId: uuid("cycle_review_id").references(
      (): AnyPgColumn => cycleReviews.id,
      { onDelete: "set null" },
    ),
    /** Null marks a deterministic template draft — no model was involved. */
    aiRunId: uuid("ai_run_id").references(() => aiRuns.id, { onDelete: "set null" }),
    /** The PlanDraft envelope, carrying its own schemaVersion. */
    payload: jsonb("payload").notNull(),
    status: planDraftStatus("status").notNull().default("draft"),
    validationErrors: jsonb("validation_errors"),
    /** Precomputed difference against the previous cycle. */
    diff: jsonb("diff"),
    createdAt: createdAt(),
    decidedAt: timestampTz("decided_at"),
  },
  (table) => [
    index("plan_drafts_user_id_idx").on(table.userId),
    index("plan_drafts_ai_run_id_idx").on(table.aiRunId),
    index("plan_drafts_cycle_review_id_idx").on(table.cycleReviewId),
  ],
);

export const aiRunsRelations = relations(aiRuns, ({ one, many }) => ({
  user: one(users, { fields: [aiRuns.userId], references: [users.id] }),
  planDrafts: many(planDrafts),
}));

export const planDraftsRelations = relations(planDrafts, ({ one }) => ({
  user: one(users, { fields: [planDrafts.userId], references: [users.id] }),
  aiRun: one(aiRuns, { fields: [planDrafts.aiRunId], references: [aiRuns.id] }),
  cycleReview: one(cycleReviews, {
    fields: [planDrafts.cycleReviewId],
    references: [cycleReviews.id],
  }),
}));
