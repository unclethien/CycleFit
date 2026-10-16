import {
  CYCLE_DAY_COUNT,
  FIRST_CYCLE_MAX_DAYS,
  FIRST_CYCLE_MIN_DAYS,
  STORED_CYCLE_MAX_DAYS,
  STORED_CYCLE_MIN_DAYS,
  WEEK_DAY_COUNT,
} from "./plan-input";

export {
  FIRST_CYCLE_MAX_DAYS,
  FIRST_CYCLE_MIN_DAYS,
  STORED_CYCLE_MAX_DAYS,
  STORED_CYCLE_MIN_DAYS,
};

/**
 * How long a cycle is, and how its days fall into plan weeks.
 *
 * Every cycle is fourteen days except the first, and a plan that replaces an
 * untouched first one. A first cycle ends on the first Sunday at least thirteen
 * days from its start, so the one after it starts on a Monday and every later
 * cycle lines up with the calendar week: a Monday start is the ordinary
 * fourteen, a Tuesday start thirteen, and a Wednesday to Sunday start runs
 * 19 down to 15 days. The length is decided once, when the cycle is written;
 * everything that reads a cycle afterwards takes it from the cycle's own dates,
 * and accepts any stored length (`STORED_CYCLE_MIN_DAYS` to
 * `STORED_CYCLE_MAX_DAYS`): 11 to 17 days written under the earlier
 * nearest-Sunday rule, and room up to the longest a cycle may become once it
 * is extended in whole weeks.
 *
 * Plan weeks are counted back from the end: the last seven days are a week, the
 * seven before them another, and whatever is left at the front is a short
 * lead-in week. A fourteen-day cycle is exactly the two halves it always was,
 * and a first cycle's weeks are its calendar weeks.
 *
 * Days are `YYYY-MM-DD` text read through UTC midnight, like every other date
 * helper here: the day has already been resolved in the user's zone.
 */

const DAY_MS = 86_400_000;

function calendarTime(day: string): number {
  return new Date(`${day}T00:00:00.000Z`).getTime();
}

/** Days from `startsOn` through its own week's Sunday, 1 (a Sunday) to 7. */
function daysLeftInWeek(startsOn: string): number {
  const weekday = new Date(calendarTime(startsOn)).getUTCDay();
  // `getUTCDay` is Sunday-based; the week runs Monday to Sunday.
  return weekday === 0 ? 1 : 8 - weekday;
}

/**
 * The first cycle's length for a start date: through the first Sunday at least
 * `FIRST_CYCLE_MIN_DAYS` days out.
 *
 * The start week's remainder is added to one full week when that reaches
 * thirteen days (a Monday or Tuesday start), and to two otherwise.
 */
export function firstCycleDayCount(startsOn: string): number {
  const withOneWeek = daysLeftInWeek(startsOn) + WEEK_DAY_COUNT;
  return withOneWeek >= FIRST_CYCLE_MIN_DAYS
    ? withOneWeek
    : withOneWeek + WEEK_DAY_COUNT;
}

/** A cycle's length: the first-cycle rule for a first cycle, fourteen otherwise. */
export function cycleDayCount(startsOn: string, options: { first: boolean }): number {
  return options.first ? firstCycleDayCount(startsOn) : CYCLE_DAY_COUNT;
}

/** How many days a stored cycle runs, both ends included. */
export function dayCountOf(startsOn: string, endsOn: string): number {
  return Math.round((calendarTime(endsOn) - calendarTime(startsOn)) / DAY_MS) + 1;
}

/** The first and last offset of one plan week, both included. */
export type PlanWeek = { first: number; last: number };

/**
 * A cycle's plan weeks, in order: a short lead-in week when the length is not a
 * whole number of weeks, then full seven-day weeks through the last day.
 */
export function planWeeks(dayCount: number): PlanWeek[] {
  const lead = dayCount % WEEK_DAY_COUNT;
  const weeks: PlanWeek[] = lead === 0 ? [] : [{ first: 0, last: lead - 1 }];

  for (let first = lead; first < dayCount; first += WEEK_DAY_COUNT) {
    weeks.push({ first, last: first + WEEK_DAY_COUNT - 1 });
  }

  return weeks;
}

/** The plan week holding `dayOffset`, or null when it is outside the cycle. */
export function planWeekOf(dayOffset: number, dayCount: number): PlanWeek | null {
  return (
    planWeeks(dayCount).find(
      (week) => dayOffset >= week.first && dayOffset <= week.last,
    ) ?? null
  );
}
