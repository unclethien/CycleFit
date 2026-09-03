/**
 * The run of weeks with at least one finished workout, counting back from this
 * one — the number the Today screen shows beside the flame.
 *
 * Weeks run Monday to Sunday, in the user's own calendar dates. The current
 * week joins the run as soon as it has a workout and does not break it before
 * it has one, so a Monday morning still reads last week's run rather than
 * zero. A week with nothing in it ends the count.
 */

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

/** The Monday that starts the week of a `YYYY-MM-DD` date, as a UTC instant. */
function weekStartMs(date: string): number {
  const ms = Date.parse(`${date}T00:00:00Z`);
  const daysSinceMonday = (new Date(ms).getUTCDay() + 6) % 7;
  return ms - daysSinceMonday * DAY_MS;
}

export function weekStreak(dates: readonly string[], today: string): number {
  const weeks = new Set(dates.map(weekStartMs));

  let cursor = weekStartMs(today);
  if (!weeks.has(cursor)) cursor -= WEEK_MS;

  let streak = 0;
  while (weeks.has(cursor)) {
    streak += 1;
    cursor -= WEEK_MS;
  }
  return streak;
}
