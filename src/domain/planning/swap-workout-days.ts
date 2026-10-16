import { STORED_CYCLE_MAX_DAYS, STORED_CYCLE_MIN_DAYS } from "@/lib/cycles/plan-input";

export type SwapDay = {
  id: string;
  dayOffset: number;
  name: string | null;
  isRest: boolean;
};

/** One of the two days, where it was and where the exchange puts it. */
export type SwapDayMove = {
  workoutDayId: string;
  name: string | null;
  isRest: boolean;
  fromOffset: number;
  toOffset: number;
  fromDate: string;
  toDate: string;
  /**
   * This day lands on a date that has already passed.
   *
   * A swap is an exchange, not a shift: pairing a missed workout with a future
   * one moves that future workout backwards into the past. The user agreed to
   * that, and the preview has to say it out loud rather than let it be
   * discovered afterwards.
   */
  landsInPast: boolean;
};

export type WorkoutDaySwap = {
  today: string;
  /** The two dates the user named, in the order the calendar runs. */
  dates: [string, string];
  /** Exactly two moves. A swap that touched a third date is not this change. */
  moves: [SwapDayMove, SwapDayMove];
  /** Dates a workout lands on that the profile does not train on. */
  unavailableDates: string[];
};

export type SwapFailure =
  | "invalid_schedule"
  | "same_date"
  | "outside_cycle"
  | "started_workout"
  | "rest_to_rest";

/** One date the picker offers, and whether it may be chosen. */
export type SwapDayOption = {
  workoutDayId: string;
  dayOffset: number;
  date: string;
  name: string | null;
  isRest: boolean;
  /**
   * The user has trained this day: a session is open or finished on it, or
   * logged a set before being abandoned. Its plan is what was trained against,
   * so it can never be exchanged — which the picker says rather than hiding the
   * date. A session abandoned with nothing logged does not count.
   */
  trained: boolean;
  /** This date has already passed; it is offered, and the preview says so. */
  inPast: boolean;
};

const DAY_MS = 86400000;

function calendarTime(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
    ? time
    : NaN;
}

function sortedDays(days: readonly SwapDay[]): SwapDay[] {
  return [...days].sort((a, b) => a.dayOffset - b.dayOffset);
}

/**
 * The rows have to be a complete, distinct schedule from offset 0 to the
 * cycle's last to index by offset: fourteen days, or a first cycle's eleven to
 * nineteen.
 */
function isCompleteSchedule(days: readonly SwapDay[]): boolean {
  return (
    days.length >= STORED_CYCLE_MIN_DAYS &&
    days.length <= STORED_CYCLE_MAX_DAYS &&
    days.every((day, index) => day.dayOffset === index && Boolean(day.id)) &&
    new Set(days.map((day) => day.id)).size === days.length
  );
}

function dateAt(start: number, offset: number): string {
  return new Date(start + offset * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Exchanging the whole contents of two exact dates in one cycle.
 *
 * Calendar-only arithmetic, like the rest-day rotation beside it: a swap must
 * not add or subtract a DST hour, and both endpoints are civil dates in the
 * user's own zone rather than instants.
 *
 * Nothing here moves a third date. The two named days trade offsets and every
 * other row keeps the one it has, which is what makes this a swap rather than
 * the rotation — that one shifts the run of days between here and a rest day.
 * Identities are untouched: a day keeps its id, its name and everything planned
 * under it, and only the offset it sits at changes.
 */
export function previewWorkoutDaySwap(input: {
  startsOn: string;
  today: string;
  days: readonly SwapDay[];
  availableWeekdays: readonly number[];
  trainedDayIds: readonly string[];
  dates: readonly [string, string];
}): { ok: true; preview: WorkoutDaySwap } | { ok: false; reason: SwapFailure } {
  const start = calendarTime(input.startsOn);
  const today = calendarTime(input.today);
  const days = sortedDays(input.days);
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(today) ||
    !isCompleteSchedule(days) ||
    input.availableWeekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6)
  ) {
    return { ok: false, reason: "invalid_schedule" };
  }

  const times = input.dates.map(calendarTime);
  if (times.some((time) => !Number.isFinite(time)))
    return { ok: false, reason: "invalid_schedule" };
  const [firstTime, secondTime] = times as [number, number];
  // Sorted so the preview reads in calendar order whichever way they were named.
  const [earlier, later] =
    firstTime <= secondTime ? [firstTime, secondTime] : [secondTime, firstTime];
  if (earlier === later) return { ok: false, reason: "same_date" };

  const offsets = [earlier, later].map((time) => (time - start) / DAY_MS);
  if (offsets.some((offset) => offset < 0 || offset > days.length - 1))
    return { ok: false, reason: "outside_cycle" };
  const [earlierOffset, laterOffset] = offsets as [number, number];

  const pair = [days[earlierOffset]!, days[laterOffset]!] as const;
  const trained = new Set(input.trainedDayIds);
  if (pair.some((day) => trained.has(day.id)))
    return { ok: false, reason: "started_workout" };
  // Two rest days trade nothing: the plan after is the plan before.
  if (pair.every((day) => day.isRest)) return { ok: false, reason: "rest_to_rest" };

  const todayOffset = (today - start) / DAY_MS;
  const move = (day: SwapDay, toOffset: number): SwapDayMove => ({
    workoutDayId: day.id,
    name: day.name,
    isRest: day.isRest,
    fromOffset: day.dayOffset,
    toOffset,
    fromDate: dateAt(start, day.dayOffset),
    toDate: dateAt(start, toOffset),
    landsInPast: !day.isRest && toOffset < todayOffset,
  });
  const moves: [SwapDayMove, SwapDayMove] = [
    move(pair[0], laterOffset),
    move(pair[1], earlierOffset),
  ];

  const unavailableDates = moves
    .filter(
      (candidate) =>
        !candidate.isRest &&
        !input.availableWeekdays.includes(
          new Date(start + candidate.toOffset * DAY_MS).getUTCDay(),
        ),
    )
    .map((candidate) => candidate.toDate)
    .sort();

  return {
    ok: true,
    preview: {
      today: input.today,
      dates: [dateAt(start, earlierOffset), dateAt(start, laterOffset)],
      moves,
      unavailableDates,
    },
  };
}

/**
 * Every date in the cycle, each marked with whether it may be swapped.
 *
 * All of them are listed rather than only the eligible ones: a date that
 * silently vanished from the picker is a date the user goes looking for. The
 * one thing that makes a date ineligible on its own is training recorded
 * against it. Whether a particular *pair* works — two rest days exchange
 * nothing — is a question about two dates, and only the preview answers it.
 */
export function swapDayOptions(input: {
  startsOn: string;
  today: string;
  days: readonly SwapDay[];
  trainedDayIds: readonly string[];
}): SwapDayOption[] {
  const start = calendarTime(input.startsOn);
  const today = calendarTime(input.today);
  const days = sortedDays(input.days);
  if (!Number.isFinite(start) || !Number.isFinite(today) || !isCompleteSchedule(days))
    return [];

  const todayOffset = (today - start) / DAY_MS;
  const trained = new Set(input.trainedDayIds);
  return days.map((day) => ({
    workoutDayId: day.id,
    dayOffset: day.dayOffset,
    date: dateAt(start, day.dayOffset),
    name: day.name,
    isRest: day.isRest,
    trained: trained.has(day.id),
    inPast: day.dayOffset < todayOffset,
  }));
}

/**
 * The calendar and schedule helpers a sibling change over the same days shares,
 * so the rule for "a complete schedule" and for civil-date arithmetic has one
 * home. Exported here at the end rather than inline so the declarations above
 * stay as they were.
 */
export { calendarTime, dateAt, DAY_MS, isCompleteSchedule, sortedDays };
