/**
 * How much of a plan the coach is shown, and how far ahead it may edit.
 *
 * The coach is sent today and the days left, not the whole cycle: a day that is
 * over cannot be changed and what happened on it is in the log, which reaches
 * the coach through the history block. Edit offers stop a week out for the same
 * reason the plan shrinks — a long plan's offers cost more than its days, and
 * a workout two weeks away is edited when it is within a week. Pure date
 * arithmetic on `YYYY-MM-DD` strings, so it holds in any process.
 */

/** Edit offers cover today and the six days after it. */
export const EDIT_OFFER_WINDOW_DAYS = 7;

/**
 * How many days the coach is shown in full: today (or the plan's first day) and
 * the thirteen after it. Later days of a longer plan are named, one line each,
 * so a plan extended to four weeks costs about what a nineteen-day plan does.
 */
export const COACH_FULL_DAY_WINDOW_DAYS = 14;

export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/**
 * The days a conversation about the plan is about: today's and every later one,
 * while the plan is the one being lived. A plan that is not active, or whose
 * last day has passed, is returned whole — there is no "days left" to speak of,
 * and what it held is all the coach has to go on.
 */
export function remainingCycleDays<T extends { date: string }>(
  days: readonly T[],
  cycle: { status: string; endsOn: string },
  today: string,
): T[] {
  if (cycle.status !== "active" || today > cycle.endsOn) return [...days];
  return days.filter((day) => day.date >= today);
}

/**
 * The days the coach reads in full and the days it reads as one line, split at
 * the full-day window counted from the first day it is shown. Order is kept.
 */
export function splitCoachDays<T extends { date: string }>(
  days: readonly T[],
): { full: T[]; later: T[] } {
  const first = days[0];
  if (first === undefined) return { full: [], later: [] };
  const edge = addDays(first.date, COACH_FULL_DAY_WINDOW_DAYS);
  return {
    full: days.filter((day) => day.date < edge),
    later: days.filter((day) => day.date >= edge),
  };
}

/**
 * The dates the coach's direct edits reach, counted from the plan's first
 * editable day: a target edit through the offer window, adding or removing an
 * exercise through the days the coach reads in full.
 */
export function coachEditWindow(
  cycle: { startsOn: string },
  today: string,
): { targetsThrough: string; structureThrough: string } {
  const from = today > cycle.startsOn ? today : cycle.startsOn;
  return {
    targetsThrough: addDays(from, EDIT_OFFER_WINDOW_DAYS - 1),
    structureThrough: addDays(from, COACH_FULL_DAY_WINDOW_DAYS - 1),
  };
}

/**
 * The edit offers and limits whose day falls in today's window.
 *
 * Offers that are not about one day's targets (rest, reset, swap) pass through.
 * The window opens at the plan's first day when the plan has not begun, since
 * "today plus six" would otherwise offer nothing for a plan that starts later.
 */
export function limitToEditWindow<
  T extends { kind: string; dayOffset?: number },
  L extends { dayOffset: number },
>(
  offers: readonly T[],
  limits: readonly L[],
  cycle: { startsOn: string },
  today: string,
): { offers: T[]; limits: L[] } {
  const from = today > cycle.startsOn ? today : cycle.startsOn;
  const through = addDays(from, EDIT_OFFER_WINDOW_DAYS - 1);
  const inWindow = (dayOffset: number): boolean => {
    const date = addDays(cycle.startsOn, dayOffset);
    return date >= from && date <= through;
  };

  return {
    offers: offers.filter(
      (offer) => offer.dayOffset === undefined || inWindow(offer.dayOffset),
    ),
    limits: limits.filter((limit) => inWindow(limit.dayOffset)),
  };
}
