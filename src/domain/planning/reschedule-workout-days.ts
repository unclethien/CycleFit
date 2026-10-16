import {
  calendarTime,
  dateAt,
  DAY_MS,
  isCompleteSchedule,
  sortedDays,
  type SwapDay,
  type SwapDayMove,
} from "@/domain/planning/swap-workout-days";

/** Put the day that now sits on `from` onto `date`. Civil dates in the owner's zone. */
export type RescheduleAssignment = { date: string; from: string };

export type WorkoutDayReschedule = {
  today: string;
  /**
   * Only the days that change date, in the order the calendar runs. A date
   * assigned its own day is not a move and is not listed.
   */
  moves: SwapDayMove[];
  /** Dates a workout lands on that the profile does not train on. */
  unavailableDates: string[];
};

export type RescheduleFailure =
  | "invalid_schedule"
  | "outside_cycle"
  | "in_past"
  | "not_a_permutation"
  | "started_workout"
  | "no_change";

/**
 * Re-arranging the days still ahead, as a list of "this date gets that day".
 *
 * A swap names two dates; this names as many as the arrangement needs, which
 * is what "pull today, then the rest in order" or "legs on Monday" come to.
 * The one invariant is a permutation: the dates that receive a day are exactly
 * the dates that give one up, each once, so no day is lost and none is doubled.
 * A partial list therefore refuses instead of being completed on the model's
 * behalf — guessing where the displaced days go is the one thing a proposal
 * must never do silently.
 *
 * Nothing in the past moves and nothing is moved onto it, and a day the user
 * has trained against stays where it is, because what was trained is what the
 * plan said on that date. Identities, names and everything planned under a day
 * are untouched: only the offset it sits at changes.
 *
 * Calendar-only arithmetic, like the swap beside it, so a daylight-saving
 * change cannot add or remove an hour from a date.
 */
export function previewWorkoutDayReschedule(input: {
  startsOn: string;
  today: string;
  days: readonly SwapDay[];
  availableWeekdays: readonly number[];
  trainedDayIds: readonly string[];
  assignments: readonly RescheduleAssignment[];
}):
  | { ok: true; preview: WorkoutDayReschedule }
  | { ok: false; reason: RescheduleFailure } {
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

  const entries = input.assignments.map((assignment) => ({
    to: calendarTime(assignment.date),
    from: calendarTime(assignment.from),
  }));
  if (
    entries.some((entry) => !Number.isFinite(entry.to) || !Number.isFinite(entry.from))
  )
    return { ok: false, reason: "invalid_schedule" };

  const offsetOf = (time: number) => (time - start) / DAY_MS;
  const todayOffset = offsetOf(today);
  const placed = entries.map((entry) => ({
    to: offsetOf(entry.to),
    from: offsetOf(entry.from),
  }));

  if (
    placed.some(
      (entry) =>
        entry.to < 0 ||
        entry.to > days.length - 1 ||
        entry.from < 0 ||
        entry.from > days.length - 1,
    )
  )
    return { ok: false, reason: "outside_cycle" };
  if (placed.some((entry) => entry.to < todayOffset || entry.from < todayOffset))
    return { ok: false, reason: "in_past" };

  const targets = new Set(placed.map((entry) => entry.to));
  const sources = new Set(placed.map((entry) => entry.from));
  if (
    targets.size !== placed.length ||
    sources.size !== placed.length ||
    [...targets].some((offset) => !sources.has(offset))
  )
    return { ok: false, reason: "not_a_permutation" };

  const changed = placed.filter((entry) => entry.to !== entry.from);
  // Rest days are interchangeable, so moving only them exchanges nothing; a
  // swap refuses the same case. Every date that receives a day also gives one
  // up, so the days that leave cover the days that arrive.
  if (changed.length === 0 || changed.every((entry) => days[entry.from]!.isRest))
    return { ok: false, reason: "no_change" };

  // Either end of a move: the day leaving, and the day the arriving one displaces.
  const trained = new Set(input.trainedDayIds);
  if (
    changed.some(
      (entry) => trained.has(days[entry.from]!.id) || trained.has(days[entry.to]!.id),
    )
  )
    return { ok: false, reason: "started_workout" };

  const moves = changed
    .map((entry): SwapDayMove => {
      const day = days[entry.from]!;
      return {
        workoutDayId: day.id,
        name: day.name,
        isRest: day.isRest,
        fromOffset: entry.from,
        toOffset: entry.to,
        fromDate: dateAt(start, entry.from),
        toDate: dateAt(start, entry.to),
        // Nothing before today moves or receives a day, so this stays false.
        // It is kept so the shape is a swap's and one renderer reads both.
        landsInPast: false,
      };
    })
    .sort((a, b) => a.toOffset - b.toOffset);

  const unavailableDates = moves
    .filter(
      (move) =>
        !move.isRest &&
        !input.availableWeekdays.includes(
          new Date(start + move.toOffset * DAY_MS).getUTCDay(),
        ),
    )
    .map((move) => move.toDate);

  return { ok: true, preview: { today: input.today, moves, unavailableDates } };
}
