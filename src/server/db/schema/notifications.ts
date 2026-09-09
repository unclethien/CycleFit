import { relations } from "drizzle-orm";
import {
  boolean,
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  time,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

import { users } from "./auth.ts";
import { createdAt, primaryKeyId, timestampTz, updatedAt } from "./columns.ts";

/**
 * Web Push subscriptions, per-topic consent and delivery bookkeeping
 * (DATA_MODEL.md "Domain: notifications").
 *
 * Push is opt-in twice over: the browser grants permission, and then the
 * person chooses which topics may reach them. Consent therefore has to be
 * stored per topic rather than as one switch, and `notification_preferences`
 * defaults every topic to false so a row created by any other write can never
 * amount to consent nobody gave.
 *
 * A subscription is a browser endpoint, not a device and not a user: the same
 * person has one per browser they installed the app in, and the endpoint is
 * the identity the push service knows. Hence the unique key on the endpoint —
 * a re-subscribe of the same browser must update the row it already has rather
 * than accumulate dead ones.
 *
 * `push_deliveries` exists for deduplication first and audit second. A trigger
 * fires from whichever request happens to read the relevant screen, so the
 * same event can be noticed several times; `dedupe_key` unique is what makes
 * "notify once" a database guarantee instead of a race.
 */

export const pushDeliveryStatus = pgEnum("push_delivery_status", [
  "sent",
  "failed",
  /** The push service rejected the endpoint as gone; the subscription is dropped. */
  "expired",
]);

export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: primaryKeyId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull(),
    /** The `p256dh` and `auth` keys the payload is encrypted with. */
    keys: jsonb("keys").notNull(),
    userAgent: text("user_agent"),
    /** What the browser reported, when it reported anything; usually null. */
    expirationTime: timestampTz("expiration_time"),
    createdAt: createdAt(),
    lastUsedAt: timestampTz("last_used_at"),
  },
  (table) => [
    /** One row per browser endpoint, so a re-subscribe updates rather than piles up. */
    unique("push_subscriptions_endpoint_key").on(table.endpoint),
    index("push_subscriptions_user_id_idx").on(table.userId),
  ],
);

/**
 * One row per user, one column per topic.
 *
 * Columns rather than a jsonb bag or a row per topic: the set of topics is
 * closed and small, every send reads exactly one of them, and a typo in a key
 * name would otherwise read as "not subscribed" without anything failing.
 */
export const notificationPreferences = pgTable("notification_preferences", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  restComplete: boolean("rest_complete").notNull().default(false),
  workoutReminder: boolean("workout_reminder").notNull().default(false),
  cycleEnding: boolean("cycle_ending").notNull().default(false),
  aiPlanReady: boolean("ai_plan_ready").notNull().default(false),
  inspirationAnalyzed: boolean("inspiration_analyzed").notNull().default(false),
  /** Local wall-clock time the workout reminder is due; null means unset. */
  reminderLocalTime: time("reminder_local_time"),
  updatedAt: updatedAt(),
});

export const pushDeliveries = pgTable(
  "push_deliveries",
  {
    id: primaryKeyId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** A topic name; text rather than an enum so a new topic needs no migration. */
    topic: text("topic").notNull(),
    /**
     * Identifies the event, not the message — a draft id, a cycle id, a user
     * and a date. Unique, so the second attempt at the same event is refused
     * by the database rather than by a check that could race with itself.
     */
    dedupeKey: text("dedupe_key").notNull(),
    status: pushDeliveryStatus("status").notNull(),
    error: text("error"),
    sentAt: timestampTz("sent_at").notNull().defaultNow(),
  },
  (table) => [
    unique("push_deliveries_dedupe_key_key").on(table.dedupeKey),
    index("push_deliveries_user_id_idx").on(table.userId),
  ],
);

export const pushSubscriptionsRelations = relations(pushSubscriptions, ({ one }) => ({
  user: one(users, { fields: [pushSubscriptions.userId], references: [users.id] }),
}));

export const notificationPreferencesRelations = relations(
  notificationPreferences,
  ({ one }) => ({
    user: one(users, {
      fields: [notificationPreferences.userId],
      references: [users.id],
    }),
  }),
);

export const pushDeliveriesRelations = relations(pushDeliveries, ({ one }) => ({
  user: one(users, { fields: [pushDeliveries.userId], references: [users.id] }),
}));
