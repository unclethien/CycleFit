import { relations } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

import { ALLOWED_ACTION_KINDS } from "../../../domain/planning/contract.ts";
import type {
  AllowedActionBlockingReason,
  ReviewMetrics,
} from "../../../lib/reviews/contract.ts";
import { users } from "./auth.ts";
import { createdAt, primaryKeyId, timestampTz } from "./columns.ts";
import { exercises } from "./exercises.ts";
import { setLogs, trainingCycles, workoutDays } from "./workouts.ts";

/**
 * Records, estimated one-rep maxes, and the cycle review with its allowed
 * actions (DATA_MODEL.md "progression & records" and "cycle review & allowed
 * actions").
 *
 * `progression_decisions` from that document is deliberately absent. The
 * progression engine is stateless — `docs/PROGRESSION_ENGINE.md` derives every
 * decision from the log each time it is needed, so a stored decision could only
 * ever drift from the history it claims to describe. The `allowed_actions` rows
 * of a review carry the decision, its reason code and its explanation instead,
 * which is what the user actually approves.
 *
 * A record row is the current best, not an append-only log: the unique key on
 * (user, exercise, category) is what makes "beaten" an update rather than a
 * read-then-insert that two finishing workouts could both win.
 *
 * Everything here is derived from `set_logs`, so every reference to one
 * cascades. Deleting a mistyped set must not leave a record claiming it.
 */

export const personalRecordCategory = pgEnum("personal_record_category", [
  "highest_load",
  "highest_e1rm",
  "most_reps_at_load",
  "longest_duration",
  "longest_distance",
  "fastest_pace",
]);

/** Both formulas are kept per row: a change of formula must not rewrite history. */
export const estimated1rmFormula = pgEnum("estimated_1rm_formula", [
  "epley",
  "brzycki",
]);

/**
 * The thirteen moves of PRODUCT_SPEC §16, taken from the planning contract's
 * tuple rather than restated, so the enum the database enforces and the list
 * the client parses cannot disagree.
 */
export const allowedActionKind = pgEnum("allowed_action_kind", ALLOWED_ACTION_KINDS);

export const allowedActionScope = pgEnum("allowed_action_scope", [
  "exercise",
  "workout_day",
  "cycle",
]);

export const personalRecords = pgTable(
  "personal_records",
  {
    id: primaryKeyId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    exerciseId: uuid("exercise_id")
      .notNull()
      .references(() => exercises.id, { onDelete: "restrict" }),
    category: personalRecordCategory("category").notNull(),
    value: numeric("value", { precision: 8, scale: 2 }).notNull(),
    /** The qualifier a category needs — the load a most-reps record was set at. */
    secondaryValue: numeric("secondary_value", { precision: 8, scale: 2 }),
    setLogId: uuid("set_log_id")
      .notNull()
      .references(() => setLogs.id, { onDelete: "cascade" }),
    achievedAt: timestampTz("achieved_at").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    /**
     * One row per category per exercise: the current best. Beating it replaces
     * it, and this key — not an application read — is what makes that safe.
     */
    unique("personal_records_user_exercise_category_key").on(
      table.userId,
      table.exerciseId,
      table.category,
    ),
    /** Serves the cascade and "which record did this set set?" on the session. */
    index("personal_records_set_log_id_idx").on(table.setLogId),
  ],
);

export const estimated1rms = pgTable(
  "estimated_1rms",
  {
    id: primaryKeyId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    exerciseId: uuid("exercise_id")
      .notNull()
      .references(() => exercises.id, { onDelete: "restrict" }),
    setLogId: uuid("set_log_id")
      .notNull()
      .references(() => setLogs.id, { onDelete: "cascade" }),
    formula: estimated1rmFormula("formula").notNull(),
    valueKg: numeric("value_kg", { precision: 6, scale: 2 }).notNull(),
    calculatedAt: timestampTz("calculated_at").notNull().defaultNow(),
  },
  (table) => [
    /**
     * One estimate per set. Which modalities qualify at all is domain
     * validation; that a set is never counted twice is this key.
     */
    unique("estimated_1rms_set_log_id_key").on(table.setLogId),
  ],
);

export const cycleReviews = pgTable(
  "cycle_reviews",
  {
    id: primaryKeyId(),
    cycleId: uuid("cycle_id")
      .notNull()
      .references(() => trainingCycles.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** `REVIEW_METRICS_SCHEMA_VERSION` as of the computation, so an old envelope is recognisable. */
    schemaVersion: integer("schema_version").notNull(),
    computedAt: timestampTz("computed_at").notNull().defaultNow(),
    adherencePct: numeric("adherence_pct", { precision: 5, scale: 2 }).notNull(),
    setCompletionPct: numeric("set_completion_pct", {
      precision: 5,
      scale: 2,
    }).notNull(),
    /** The long tail, so a new metric is a code change and not a migration. */
    metrics: jsonb("metrics").$type<ReviewMetrics>().notNull(),
  },
  (table) => [
    /**
     * One review per cycle. A late-recovered log makes the existing row stale
     * and it is recomputed in place — a second row would leave the screen
     * choosing between two answers about the same fourteen days.
     */
    unique("cycle_reviews_cycle_id_key").on(table.cycleId),
    index("cycle_reviews_user_id_idx").on(table.userId),
  ],
);

export const allowedActions = pgTable(
  "allowed_actions",
  {
    id: primaryKeyId(),
    cycleReviewId: uuid("cycle_review_id")
      .notNull()
      .references(() => cycleReviews.id, { onDelete: "cascade" }),
    action: allowedActionKind("action").notNull(),
    scope: allowedActionScope("scope").notNull(),
    /** Null for a cycle- or day-scoped action. */
    exerciseId: uuid("exercise_id").references(() => exercises.id, {
      onDelete: "set null",
    }),
    workoutDayId: uuid("workout_day_id").references(() => workoutDays.id, {
      onDelete: "set null",
    }),
    /** Shape depends on the action; the producer of each action owns its payload. */
    current: jsonb("current"),
    proposed: jsonb("proposed"),
    /** A `REASON_CODES` value; text so a new code needs no migration. */
    reasonCode: text("reason_code").notNull(),
    /** Deterministic prose. A model may reword it and may never invent a number. */
    explanation: text("explanation").notNull(),
    /**
     * Offered but not applicable — a pain flag, or a pipeline that does not
     * exist yet. Blocked actions are still written, because "why can I not do
     * this?" is the question the review has to answer.
     */
    blocked: boolean("blocked").notNull().default(false),
    blockingReasons: jsonb("blocking_reasons")
      .$type<AllowedActionBlockingReason[]>()
      .notNull()
      .default([]),
    /** Display order, decided by the engine rather than by the read query. */
    position: integer("position").notNull(),
    createdAt: createdAt(),
  },
  (table) => [index("allowed_actions_cycle_review_id_idx").on(table.cycleReviewId)],
);

export const personalRecordsRelations = relations(personalRecords, ({ one }) => ({
  user: one(users, { fields: [personalRecords.userId], references: [users.id] }),
  exercise: one(exercises, {
    fields: [personalRecords.exerciseId],
    references: [exercises.id],
  }),
  setLog: one(setLogs, {
    fields: [personalRecords.setLogId],
    references: [setLogs.id],
  }),
}));

export const estimated1rmsRelations = relations(estimated1rms, ({ one }) => ({
  user: one(users, { fields: [estimated1rms.userId], references: [users.id] }),
  exercise: one(exercises, {
    fields: [estimated1rms.exerciseId],
    references: [exercises.id],
  }),
  setLog: one(setLogs, { fields: [estimated1rms.setLogId], references: [setLogs.id] }),
}));

export const cycleReviewsRelations = relations(cycleReviews, ({ one, many }) => ({
  cycle: one(trainingCycles, {
    fields: [cycleReviews.cycleId],
    references: [trainingCycles.id],
  }),
  user: one(users, { fields: [cycleReviews.userId], references: [users.id] }),
  actions: many(allowedActions),
}));

export const allowedActionsRelations = relations(allowedActions, ({ one }) => ({
  cycleReview: one(cycleReviews, {
    fields: [allowedActions.cycleReviewId],
    references: [cycleReviews.id],
  }),
  exercise: one(exercises, {
    fields: [allowedActions.exerciseId],
    references: [exercises.id],
  }),
  workoutDay: one(workoutDays, {
    fields: [allowedActions.workoutDayId],
    references: [workoutDays.id],
  }),
}));
