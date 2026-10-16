/**
 * When a first cycle may open.
 *
 * One rule with two enforcers: onboarding refuses a date before it sends
 * anything, and the generate route refuses the same date again. A separate
 * module rather than a corner of `plan-input.ts` because the route needs this
 * rule without the whole plan schema, and because the client has to state the
 * refusal in the same words the server would.
 *
 * Browser-bundled: no `server-only`, no Drizzle. Plain ISO dates throughout,
 * compared as strings — the ordering is the calendar ordering, which is what
 * `workout-snapshot.ts` and `cycle-activation.ts` already rely on.
 */

/**
 * How far ahead a first cycle may be planned.
 *
 * Far enough for "I start after the holiday", short enough that the plan is
 * still built from the answers the user gave rather than from a month-old
 * picture of them.
 */
export const MAX_START_OFFSET_DAYS = 30;

/** `date + days`, in UTC arithmetic on a plain ISO date (cf. `cycleEndDate`). */
export function shiftDate(date: string, days: number): string {
  const shifted = new Date(`${date}T00:00:00Z`);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

/**
 * `null` when this date may open a cycle, otherwise why it may not.
 *
 * `today` is the caller's today: the device's local date on the client, and
 * the profile's zone on the server. Both are the day the user is living in,
 * which is the only day a start date means anything against.
 */
export function startDateIssue(startsOn: string, today: string): string | null {
  if (startsOn === "") return "Pick a start date.";
  if (startsOn < today) return "A cycle cannot start in the past.";
  if (startsOn > shiftDate(today, MAX_START_OFFSET_DAYS))
    return `Start within the next ${String(MAX_START_OFFSET_DAYS)} days.`;
  return null;
}

/**
 * How far ahead Kai's fresh plan may start: today through today plus six, so a
 * replacement never leaves more than a week with no plan. Tighter than a first
 * cycle's window on purpose: the user is replacing a plan that is running now.
 */
export const MAX_RESET_START_OFFSET_DAYS = 6;

/** `null` when a reset's replacement may open on this date, otherwise why not. */
export function resetStartDateIssue(startsOn: string, today: string): string | null {
  if (startsOn < today) return "A new plan cannot start in the past.";
  if (startsOn > shiftDate(today, MAX_RESET_START_OFFSET_DAYS))
    return `A new plan starts within the next ${String(MAX_RESET_START_OFFSET_DAYS)} days.`;
  return null;
}

/** Every date a reset's replacement may open on, from `first` on, in order. */
export function resetStartDates(today: string, first: string = today): string[] {
  const last = shiftDate(today, MAX_RESET_START_OFFSET_DAYS);
  const dates: string[] = [];
  for (let date = first; date <= last; date = shiftDate(date, 1)) dates.push(date);
  return dates;
}
