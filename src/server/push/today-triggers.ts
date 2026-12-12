import "server-only";
import { and, eq, ne } from "drizzle-orm";

import { db } from "@/server/db/client";
import { workoutSessions } from "@/server/db/schema";
import { notifyLater } from "@/server/push/notify";
import { readNotificationPreferences } from "@/server/push/subscriptions";
import {
  type ActiveCycle,
  findActiveCycle,
  findWorkoutDay,
} from "@/server/repositories/cycles";
import { findProfileSnapshotSettings } from "@/server/repositories/profile";
import { localDate, resolveTimeZone } from "@/server/time/zone";

/**
 * The two triggers that have no event of their own (docs/PWA.md "Web Push").
 *
 * A cycle running out and a planned day going unstarted are states, not
 * things that happen. Two callers ask about them, and the dedupe key — the
 * cycle, or the user and the date — is what keeps "asked again" from meaning
 * "notified again":
 *
 * - Today asks about both on open (`notifyTodayTriggers`).
 * - The reminder scheduler, a host cron job calling an internal route every
 *   few minutes, asks about the workout reminder alone
 *   (`notifyScheduledReminder`), so a reminder arrives at its time with the
 *   app closed. The cycle-ending warning stays with Today.
 *
 * Both claim the same `reminder:<user>:<day>` key, so whichever reaches a
 * day's reminder first sends it and the other finds it taken.
 */

/** Notify this many days before the last day of a cycle, inclusive. */
const CYCLE_ENDING_WITHIN_DAYS = 2;

/**
 * How late the scheduler may still send a day's reminder, in minutes after its
 * set time. Past this, a reminder that could not go out in time (the server
 * was down, the job stopped) is skipped for the day rather than arriving hours
 * after it was useful. Opening Today has no such bound: there the person is
 * looking at the app, and the reminder is the answer to what they opened.
 */
const SCHEDULED_REMINDER_LATEST_MINUTES = 60;

/** Whole days from one `YYYY-MM-DD` to another, both read as UTC midnight. */
function daysBetween(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000,
  );
}

/**
 * The wall clock in a zone, as `HH:MM`.
 *
 * `hourCycle: "h23"` rather than `hour12: false`, which renders midnight as
 * `24:00` under some ICU versions and would then sort after every reminder
 * time instead of before them.
 */
function localTime(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(instant);
}

/** Minutes since midnight of an `HH:MM` wall-clock time. */
function minutesOfDay(time: string): number {
  const [hours = 0, minutes = 0] = time.split(":").map(Number);
  return hours * 60 + minutes;
}

/**
 * Whether the person has already begun today's planned workout.
 *
 * Keyed on the planned day rather than on the session's local start date: the
 * day is the thing the reminder is about, and matching on a date would have to
 * redo the zone arithmetic the plan already answered. An abandoned session
 * does not count — that day still has no workout in it.
 */
async function hasSessionForDay(
  userId: string,
  workoutDayId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: workoutSessions.id })
    .from(workoutSessions)
    .where(
      and(
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.workoutDayId, workoutDayId),
        ne(workoutSessions.status, "abandoned"),
      ),
    )
    .limit(1);

  return row !== undefined;
}

type TriggerContext = { cycle: ActiveCycle; timeZone: string; today: string };

/** The active cycle and the person's own zone and date, or null without a cycle. */
async function readTriggerContext(
  userId: string,
  now: Date,
): Promise<TriggerContext | null> {
  const cycle = await findActiveCycle(userId);
  if (!cycle) return null;

  const settings = await findProfileSnapshotSettings(userId);
  const timeZone = resolveTimeZone(settings?.timezone);
  return { cycle, timeZone, today: localDate(now, timeZone) };
}

/**
 * Queues today's workout reminder when it is due: the person's local time is
 * at or past `reminderLocalTime` (and, when `latestMinutes` is given, no more
 * than that many minutes past it), today is a planned training day of the
 * active cycle, and no workout for it has been started.
 */
async function queueWorkoutReminder(
  userId: string,
  context: TriggerContext,
  reminderLocalTime: string,
  now: Date,
  latestMinutes: number | null,
): Promise<void> {
  const { cycle, timeZone, today } = context;

  const lateBy =
    minutesOfDay(localTime(now, timeZone)) - minutesOfDay(reminderLocalTime);
  if (lateBy < 0) return;
  if (latestMinutes !== null && lateBy > latestMinutes) return;

  const dayOffset = daysBetween(cycle.startsOn, today);
  if (dayOffset < 0) return;

  const day = await findWorkoutDay(cycle.id, dayOffset);
  if (!day || day.isRest) return;

  if (await hasSessionForDay(userId, day.id)) return;

  notifyLater(
    userId,
    "workout_reminder",
    {
      // A payload with a blank title fails the contract, and a plan may carry
      // an unnamed day; the fallback is a title, not a placeholder.
      title: day.name !== null && day.name.trim() !== "" ? day.name : "Time to train",
      body: "Today's workout is still waiting.",
      url: "/today",
      tag: `reminder:${today}`,
    },
    `reminder:${userId}:${today}`,
  );
}

/**
 * Evaluates both Today triggers and queues whatever is due.
 *
 * Reads nothing when both topics are off, which is the common case: a user who
 * never enabled push costs one preferences read per Today open and no more.
 */
export async function notifyTodayTriggers(
  userId: string,
  now: Date = new Date(),
): Promise<void> {
  const preferences = await readNotificationPreferences(userId);
  const wantsEnding = preferences.topics.cycle_ending;
  const wantsReminder = preferences.topics.workout_reminder;
  if (!wantsEnding && !wantsReminder) return;

  const context = await readTriggerContext(userId, now);
  if (!context) return;
  const { cycle, today } = context;

  if (wantsEnding) {
    const remaining = daysBetween(today, cycle.endsOn);
    if (remaining >= 0 && remaining <= CYCLE_ENDING_WITHIN_DAYS) {
      notifyLater(
        userId,
        "cycle_ending",
        {
          title: "Your cycle is nearly over",
          body:
            remaining === 0
              ? "Today is the last day of this cycle. Review it to plan the next one."
              : `${String(remaining)} day${remaining === 1 ? "" : "s"} left in this cycle. Review it to plan the next one.`,
          url: "/plan",
          tag: `cycle-ending:${cycle.id}`,
        },
        `cycle-ending:${cycle.id}`,
      );
    }
  }

  if (!wantsReminder || preferences.reminderLocalTime === null) return;
  await queueWorkoutReminder(userId, context, preferences.reminderLocalTime, now, null);
}

/**
 * The scheduler's question: is this person's workout reminder due now?
 *
 * The reminder alone, never the cycle-ending warning, and only within
 * `SCHEDULED_REMINDER_LATEST_MINUTES` of its set time. Like the Today path,
 * the send is queued with `after()`, so the caller must be a request.
 */
export async function notifyScheduledReminder(
  userId: string,
  now: Date = new Date(),
): Promise<void> {
  const preferences = await readNotificationPreferences(userId);
  if (!preferences.topics.workout_reminder || preferences.reminderLocalTime === null) {
    return;
  }

  const context = await readTriggerContext(userId, now);
  if (!context) return;

  await queueWorkoutReminder(
    userId,
    context,
    preferences.reminderLocalTime,
    now,
    SCHEDULED_REMINDER_LATEST_MINUTES,
  );
}
