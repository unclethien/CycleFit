import "server-only";
import { and, eq, ne } from "drizzle-orm";

import { db } from "@/server/db/client";
import { workoutSessions } from "@/server/db/schema";
import { notifyLater } from "@/server/push/notify";
import { readNotificationPreferences } from "@/server/push/subscriptions";
import { findActiveCycle, findWorkoutDay } from "@/server/repositories/cycles";
import { findProfileSnapshotSettings } from "@/server/repositories/profile";
import { localDate, resolveTimeZone } from "@/server/time/zone";

/**
 * The two triggers that have no event of their own (docs/PWA.md "Web Push").
 *
 * A cycle running out and a planned day going unstarted are states, not
 * things that happen, and this deployment has no scheduler to notice a state.
 * So Today asks on open, and the dedupe key — the cycle, or the user and the
 * date — is what keeps "asked on every open" from meaning "notified on every
 * open". The consequence is stated on the settings screen and in the docs:
 * nothing arrives unless some device opens the app.
 */

/** Notify this many days before the last day of a cycle, inclusive. */
const CYCLE_ENDING_WITHIN_DAYS = 2;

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

  const cycle = await findActiveCycle(userId);
  if (!cycle) return;

  const settings = await findProfileSnapshotSettings(userId);
  const timeZone = resolveTimeZone(settings?.timezone);
  const today = localDate(now, timeZone);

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
  if (localTime(now, timeZone) < preferences.reminderLocalTime) return;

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
