/**
 * Civil-date helpers for fixtures that cannot hand the code under test a clock.
 *
 * A route decides what "today" is from the process clock in the user's
 * timezone. A fixture that pins a start date is therefore only correct while
 * the real date still matches it, and goes red on its own the morning after.
 * Seeding from these helpers anchors the fixture to the same clock the code
 * reads, so the relationship under test — today is day 1, that day is in the
 * future, this log is three days old — holds on any date.
 */

/** The civil date at `instant` in `timeZone`, the way the services decide it. */
export function localDateIn(timeZone: string, instant: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}

/** The civil date `days` after `date`; a negative count walks backwards. */
export function addDays(date: string, days: number): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

/** The weekday of a civil date, Sunday 0 through Saturday 6, as the planner counts. */
export function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** The instant `days` before `instant`, for seeding a log relative to now. */
export function daysBefore(days: number, instant: Date = new Date()): Date {
  return new Date(instant.getTime() - days * 24 * 60 * 60 * 1000);
}
