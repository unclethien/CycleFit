import { dayDate } from "@/lib/cycles/describe";

/**
 * A date a plan change moves a day from or to, said the way a person would:
 * "today" and "tomorrow" in words, any other day as its weekday and date
 * (`Wed, Oct 14`, the words a day card uses), and the raw date only when it
 * cannot be read.
 *
 * `today` is the preview's own, decided by the server in the owner's zone, so
 * the words agree with the dates about to be written rather than with the
 * device clock.
 */
export function formatMoveDate(date: string, today: string): string {
  if (date === today) return "today";
  if (date === nextDay(today)) return "tomorrow";
  return dayDate(date, 0) || date;
}

/** The ISO date after `date`, or "" while it cannot be read. */
function nextDay(date: string): string {
  const next = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(next.getTime())) return "";
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}
