import { relations } from "drizzle-orm";
import { index, jsonb, pgEnum, pgTable, text, uuid } from "drizzle-orm/pg-core";

import { createdAt, timestampTz } from "./columns.ts";
import { users } from "./auth.ts";

/**
 * The idempotency ledger (DATA_MODEL.md "Domain: offline sync & idempotency",
 * docs/OFFLINE_SYNC.md §7).
 *
 * One row per client operation, keyed by the id the client minted before it
 * ever reached the network. A queued write may be delivered any number of
 * times — a flaky connection, a reopened app, a manual retry — and this table
 * is what makes the second delivery a read instead of a second workout.
 *
 * `result` holds the answer the first delivery produced, so a replay returns an
 * identical body without touching a single log row.
 */

/** The ten mutations the offline queue can carry (docs/OFFLINE_SYNC.md §2). */
export const clientOperationKind = pgEnum("client_operation_kind", [
  "start_session",
  "complete_set",
  "edit_set",
  "add_set",
  "remove_set",
  "substitute_exercise",
  "finish_session",
  "checkin",
  "flag_pain",
  "abandon_session",
]);

export const clientOperations = pgTable(
  "client_operations",
  {
    /**
     * The client's UUIDv7, not a server id. It is the primary key precisely so
     * that a duplicate delivery collides with the unique index rather than
     * being detected by a read that could race.
     */
    operationId: uuid("operation_id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: clientOperationKind("kind").notNull(),
    /**
     * The row the operation targets — a session, an exercise log, a set. Not a
     * foreign key: which table it points at depends on `kind`, and several of
     * those rows are created by the very operation that names them.
     */
    entityId: uuid("entity_id").notNull(),
    /**
     * Hash of the canonicalized payload. Lets an audit path notice the same
     * operation id arriving with different contents, which means a client bug
     * rather than a retry. Recorded, not enforced (docs/OFFLINE_SYNC.md §7).
     */
    payloadHash: text("payload_hash").notNull(),
    appliedAt: timestampTz("applied_at"),
    result: jsonb("result"),
    /**
     * Server-stamped, and what the 90-day sweep measures against. The client's
     * own clock is untrustworthy by design (OFFLINE_SYNC.md §11 — a device in
     * airplane mode can be wrong by days), and `applied_at` is nullable in
     * shape, so neither is a safe thing to age rows by.
     */
    createdAt: createdAt(),
  },
  (table) => [
    index("client_operations_user_id_idx").on(table.userId),
    /** Drives the 90-day sweep (docs/OFFLINE_SYNC.md §10). */
    index("client_operations_created_at_idx").on(table.createdAt),
  ],
);

export const clientOperationsRelations = relations(clientOperations, ({ one }) => ({
  user: one(users, { fields: [clientOperations.userId], references: [users.id] }),
}));
