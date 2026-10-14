/**
 * How a past workout is labelled and dated.
 *
 * Both of these are read by the history list and the history detail, so they are
 * defined once — a status the list called "Abandoned" and the detail called
 * "Incomplete" would be two vocabularies for one column.
 *
 * Browser-bundled: no `server-only`, no Drizzle.
 */

import { countsAsTrained } from "@/domain/workouts/trained-session";

export type SessionStatus = "active" | "completed" | "abandoned";

/**
 * What each status is called on screen.
 *
 * "Still open" rather than "Active", because a session with this status in
 * history is not one being trained — it is one that was never ended, usually
 * because the app was force-quit mid-workout. Calling it active would read as a
 * workout under way right now, and the user would go looking for it.
 *
 * "Abandoned" says what happened without editorialising. The applier keeps every
 * set, so this is a status and not a judgement, and a workout that ended early
 * is not a failure (PRODUCT_SPEC §17: missed workouts are not failures).
 */
const STATUS_LABELS: Record<SessionStatus, string> = {
  active: "Still open",
  completed: "Finished",
  abandoned: "Abandoned",
};

/**
 * "Discarded" is an abandoned session with nothing logged: the row stays in
 * history, but it was a start by mistake rather than a workout cut short.
 */
export function statusLabel(status: SessionStatus, completedSets: number): string {
  return status === "abandoned" && !countsAsTrained({ status, completedSets })
    ? "Discarded"
    : STATUS_LABELS[status];
}

/**
 * The date a workout happened, in the zone it happened in.
 *
 * `workout_sessions.timezone` is snapshotted at `start_session` rather than read
 * from the current profile, precisely so this reads correctly for a session
 * logged while travelling — a Tuesday-evening workout in Chicago must not
 * re-render as Wednesday because the phone is now in Berlin.
 *
 * Falls back to the viewer's own zone when the column is null, which is what an
 * ad-hoc session written by an early build has. That is a display approximation
 * and never a data change.
 */
export function formatSessionDate(at: Date, timezone: string | null): string {
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(timezone === null ? {} : { timeZone: timezone }),
  }).format(at);
}

/** The clock time of an instant, in the workout's own zone. */
export function formatSessionTime(at: Date, timezone: string | null): string {
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
    ...(timezone === null ? {} : { timeZone: timezone }),
  }).format(at);
}

/**
 * How long the workout took, or null when it never ended.
 *
 * Rounded to whole minutes: the difference between 47 and 47.4 minutes is not
 * something anybody acts on, and a seconds-precise duration invites reading the
 * number as a measurement of effort rather than of elapsed time.
 */
export function formatSessionDuration(
  startedAt: Date,
  completedAt: Date | null,
): string | null {
  if (completedAt === null) return null;

  const minutes = Math.round((completedAt.getTime() - startedAt.getTime()) / 60_000);
  if (minutes < 0) return null;
  if (minutes < 60) return `${String(minutes)} min`;

  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;

  return rest === 0 ? `${String(hours)} h` : `${String(hours)} h ${String(rest)} min`;
}
