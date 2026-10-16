import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./auth.ts";
import { aiRuns, planDrafts } from "./ai.ts";
import { trainingCycles } from "./workouts.ts";
import { createdAt, primaryKeyId, timestampTz, updatedAt } from "./columns.ts";
import type { PlanChangeRequest } from "../../../lib/cycles/plan-controls.ts";

export const coachThreads = pgTable(
  "coach_threads",
  {
    id: primaryKeyId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    cycleId: uuid("cycle_id").references(() => trainingCycles.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("coach_threads_user_idx").on(t.userId),
    index("coach_threads_cycle_idx").on(t.cycleId),
  ],
);

export const planChangeRequests = pgTable(
  "plan_change_requests",
  {
    id: primaryKeyId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    cycleId: uuid("cycle_id")
      .notNull()
      .references(() => trainingCycles.id, { onDelete: "cascade" }),
    requestId: uuid("request_id").notNull(),
    payloadHash: text("payload_hash").notNull(),
    kind: text("kind", {
      enum: [
        "reset",
        "skip",
        "edit",
        "swap",
        "reschedule",
        "rewrite",
        "end",
        "delete",
        "extend",
      ],
    }).notNull(),
    baseRevision: integer("base_revision").notNull(),
    contextHash: text("context_hash").notNull(),
    draftId: uuid("draft_id").references(() => planDrafts.id, { onDelete: "set null" }),
    payload: jsonb("payload").$type<PlanChangeRequest>().notNull(),
    status: text("status", {
      enum: ["pending", "applied", "rejected", "cancelled", "stale"],
    })
      .notNull()
      .default("pending"),
    // Applied result contains only plan audit metadata, never private chat text.
    result: jsonb("result"),
    createdAt: createdAt(),
    decidedAt: timestampTz("decided_at"),
  },
  (t) => [
    unique("plan_change_requests_owner_request_key").on(t.userId, t.requestId),
    index("plan_change_requests_cycle_idx").on(t.cycleId),
    index("plan_change_requests_draft_idx").on(t.draftId),
    check("plan_change_requests_revision_check", sql`${t.baseRevision} >= 0`),
    check(
      "plan_change_requests_kind_check",
      sql`${t.kind} in ('reset','skip','edit','swap','reschedule','rewrite','end','delete','extend')`,
    ),
    check(
      "plan_change_requests_status_check",
      sql`${t.status} in ('pending','applied','rejected','cancelled','stale')`,
    ),
  ],
);

export const coachMessages = pgTable(
  "coach_messages",
  {
    id: primaryKeyId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => coachThreads.id, { onDelete: "cascade" }),
    requestId: uuid("request_id").notNull(),
    payloadHash: text("payload_hash").notNull(),
    role: text("role", { enum: ["user", "assistant"] }).notNull(),
    text: text("text").notNull().default(""),
    status: text("status", {
      enum: ["pending", "completed", "failed", "cancelled", "timeout"],
    }).notNull(),
    deadlineAt: timestampTz("deadline_at"),
    aiRunId: uuid("ai_run_id").references(() => aiRuns.id, { onDelete: "set null" }),
    proposalId: uuid("proposal_id").references(() => planChangeRequests.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
    completedAt: timestampTz("completed_at"),
  },
  (t) => [
    unique("coach_messages_owner_request_role_key").on(t.userId, t.requestId, t.role),
    index("coach_messages_thread_idx").on(t.threadId, t.createdAt),
    index("coach_messages_ai_run_idx").on(t.aiRunId),
    index("coach_messages_proposal_idx").on(t.proposalId),
    uniqueIndex("coach_messages_one_pending_thread_idx")
      .on(t.threadId)
      .where(sql`${t.status} = 'pending'`),
    check(
      "coach_messages_text_check",
      sql`char_length(${t.text}) <= case when ${t.role} = 'user' then 4000 else 16000 end`,
    ),
    check("coach_messages_role_check", sql`${t.role} in ('user','assistant')`),
    check(
      "coach_messages_status_check",
      sql`${t.status} in ('pending','completed','failed','cancelled','timeout')`,
    ),
    check(
      "coach_messages_pending_check",
      sql`${t.status} <> 'pending' or (${t.role} = 'assistant' and ${t.deadlineAt} is not null)`,
    ),
  ],
);
