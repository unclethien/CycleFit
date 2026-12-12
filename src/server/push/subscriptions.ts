import "server-only";
import { and, eq, exists, isNotNull, sql } from "drizzle-orm";

import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  type NotificationPreferences,
  type PushSubscriptionInput,
  type PushTopic,
} from "@/lib/push/contract";
import { db, type TransactionRunner } from "@/server/db/client";
import {
  notificationPreferences,
  pushDeliveries,
  pushSubscriptions,
} from "@/server/db/schema";

/**
 * Subscriptions, per-topic consent and delivery bookkeeping
 * (DATA_MODEL.md "Domain: notifications").
 *
 * One module for the three tables because a send touches all three in a fixed
 * order — is the topic wanted, has this event already been notified, which
 * endpoints are still alive — and splitting them would only let a caller take
 * two of the three steps.
 */

export type StoredSubscription = {
  id: string;
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

/** The `keys` column is jsonb, so what comes back is `unknown` until checked. */
function keysOf(value: unknown): { p256dh: string; auth: string } | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.p256dh !== "string" || typeof record.auth !== "string") return null;
  return { p256dh: record.p256dh, auth: record.auth };
}

/**
 * An endpoint another account holds, offered by someone who cannot prove it is
 * theirs.
 */
export class PushEndpointOwnedError extends Error {
  constructor() {
    super("This push endpoint belongs to another account.");
    this.name = "PushEndpointOwnedError";
  }
}

/**
 * Stores a browser's endpoint, or updates the row it already has.
 *
 * Conflict on the endpoint rather than on (user, endpoint): the endpoint is
 * the identity the push service knows, and the same browser signing in as
 * someone else must move the row instead of leaving one that would deliver
 * this user's notifications to the previous one.
 *
 * Moving a row from one account to another needs more than the endpoint: the
 * keys the browser generated with it must match the stored ones too. The
 * browser that really holds the subscription has both; someone who learned only
 * the endpoint URL does not, and cannot take the row, or silence the
 * notifications of whoever owns it, by posting it.
 */
export async function upsertPushSubscription(
  userId: string,
  input: PushSubscriptionInput,
  options: { userAgent?: string | null; now?: Date } = {},
  tx: TransactionRunner = db,
): Promise<string> {
  const expirationTime =
    input.expirationTime == null ? null : new Date(input.expirationTime);
  const userAgent = options.userAgent ?? null;
  const now = options.now ?? new Date();

  const [row] = await tx
    .insert(pushSubscriptions)
    .values({
      userId,
      endpoint: input.endpoint,
      keys: input.keys,
      userAgent,
      expirationTime,
      lastUsedAt: now,
    })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: { userId, keys: input.keys, userAgent, expirationTime, lastUsedAt: now },
      // Decided by the statement itself so two requests cannot race past a
      // separate check: the row changes hands only for its own account, or for
      // whoever brings the keys it was stored with.
      setWhere: sql`${pushSubscriptions.userId} = ${userId} or ${pushSubscriptions.keys} = ${JSON.stringify(input.keys)}::jsonb`,
    })
    .returning({ id: pushSubscriptions.id });

  // A conflict whose `setWhere` failed updates nothing and returns nothing.
  if (!row) throw new PushEndpointOwnedError();
  return row.id;
}

/** Forgets one of this user's endpoints. Absent is success: it is already gone. */
export async function deletePushSubscription(
  userId: string,
  endpoint: string,
  tx: TransactionRunner = db,
): Promise<void> {
  await tx
    .delete(pushSubscriptions)
    .where(
      and(
        eq(pushSubscriptions.userId, userId),
        eq(pushSubscriptions.endpoint, endpoint),
      ),
    );
}

/**
 * Forgets an endpoint the push service rejected as gone.
 *
 * Not scoped to a user: a 404/410 is a statement about the endpoint itself,
 * and the row it belongs to is the row that must go.
 */
export async function deleteSubscriptionByEndpoint(
  endpoint: string,
  tx: TransactionRunner = db,
): Promise<void> {
  await tx.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint));
}

export async function listPushSubscriptions(
  userId: string,
  tx: TransactionRunner = db,
): Promise<StoredSubscription[]> {
  const rows = await tx
    .select({
      id: pushSubscriptions.id,
      endpoint: pushSubscriptions.endpoint,
      keys: pushSubscriptions.keys,
    })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId));

  return rows.flatMap((row) => {
    const keys = keysOf(row.keys);
    if (keys === null) {
      // A row whose keys are unreadable cannot be encrypted for; skipping it
      // beats failing every other subscription this user has.
      console.warn(`Push subscription ${row.id} has unusable keys; skipping it.`);
      return [];
    }
    return [{ id: row.id, endpoint: row.endpoint, keys }];
  });
}

/** Notes that an endpoint accepted a message, so a sweep can see dead ones. */
export async function touchSubscription(
  id: string,
  now: Date,
  tx: TransactionRunner = db,
): Promise<void> {
  await tx
    .update(pushSubscriptions)
    .set({ lastUsedAt: now })
    .where(eq(pushSubscriptions.id, id));
}

/**
 * This user's consent, or every topic off when they never answered.
 *
 * A missing row reads as the defaults rather than as an error: the row is
 * created the first time the settings screen saves, and "no row" is the
 * honest state of a user who never opened it.
 */
export async function readNotificationPreferences(
  userId: string,
  tx: TransactionRunner = db,
): Promise<NotificationPreferences> {
  const [row] = await tx
    .select({
      rest_complete: notificationPreferences.restComplete,
      workout_reminder: notificationPreferences.workoutReminder,
      cycle_ending: notificationPreferences.cycleEnding,
      ai_plan_ready: notificationPreferences.aiPlanReady,
      inspiration_analyzed: notificationPreferences.inspirationAnalyzed,
      reminderLocalTime: notificationPreferences.reminderLocalTime,
    })
    .from(notificationPreferences)
    .where(eq(notificationPreferences.userId, userId))
    .limit(1);

  if (!row) return DEFAULT_NOTIFICATION_PREFERENCES;

  const { reminderLocalTime, ...topics } = row;

  return {
    topics,
    // A `time` column comes back as `HH:MM:SS`; the contract is `HH:MM`, and
    // seconds are not something the screen ever offered to set.
    reminderLocalTime:
      reminderLocalTime === null ? null : reminderLocalTime.slice(0, 5),
  };
}

/**
 * The users the reminder scheduler looks at: the workout reminder on, a time
 * set, and at least one stored subscription to send to. At most `limit`, in a
 * stable order.
 *
 * Everyone else is left out here rather than read and dismissed one by one, so
 * a run costs one query plus a few per person who could actually be reminded.
 */
export async function listReminderRecipients(
  limit: number,
  tx: TransactionRunner = db,
): Promise<string[]> {
  const rows = await tx
    .select({ userId: notificationPreferences.userId })
    .from(notificationPreferences)
    .where(
      and(
        eq(notificationPreferences.workoutReminder, true),
        isNotNull(notificationPreferences.reminderLocalTime),
        exists(
          tx
            .select({ id: pushSubscriptions.id })
            .from(pushSubscriptions)
            .where(eq(pushSubscriptions.userId, notificationPreferences.userId)),
        ),
      ),
    )
    .orderBy(notificationPreferences.userId)
    .limit(limit);

  return rows.map((row) => row.userId);
}

export async function saveNotificationPreferences(
  userId: string,
  input: NotificationPreferences,
  tx: TransactionRunner = db,
): Promise<NotificationPreferences> {
  const values = {
    restComplete: input.topics.rest_complete,
    workoutReminder: input.topics.workout_reminder,
    cycleEnding: input.topics.cycle_ending,
    aiPlanReady: input.topics.ai_plan_ready,
    inspirationAnalyzed: input.topics.inspiration_analyzed,
    reminderLocalTime: input.reminderLocalTime,
    updatedAt: new Date(),
  };

  await tx
    .insert(notificationPreferences)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: notificationPreferences.userId, set: values });

  return readNotificationPreferences(userId, tx);
}

export type DeliveryStatus = "sent" | "failed" | "expired";

/**
 * Reserves the right to notify about one event, or reports that somebody
 * already did.
 *
 * The insert IS the check. Every trigger fires from whichever request happens
 * to read the relevant screen, so two devices opening the app in the same
 * second both reach this; a read-then-write would let both through. The row
 * goes in as `sent` and is corrected if the attempt fails, because the column
 * exists for the audit and the unique key exists for the decision.
 */
export async function claimDelivery(
  input: { userId: string; topic: PushTopic; dedupeKey: string; now?: Date },
  tx: TransactionRunner = db,
): Promise<string | null> {
  const [row] = await tx
    .insert(pushDeliveries)
    .values({
      userId: input.userId,
      topic: input.topic,
      dedupeKey: input.dedupeKey,
      status: "sent",
      ...(input.now ? { sentAt: input.now } : {}),
    })
    .onConflictDoNothing({ target: pushDeliveries.dedupeKey })
    .returning({ id: pushDeliveries.id });

  return row?.id ?? null;
}

export async function markDelivery(
  id: string,
  status: DeliveryStatus,
  error: string | null,
  tx: TransactionRunner = db,
): Promise<void> {
  await tx
    .update(pushDeliveries)
    .set({ status, error })
    .where(eq(pushDeliveries.id, id));
}
