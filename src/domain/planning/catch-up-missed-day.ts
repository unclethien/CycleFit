import type { RescheduleAssignment } from "@/domain/planning/reschedule-workout-days";
import {
  calendarTime,
  dateAt,
  DAY_MS,
  isCompleteSchedule,
  sortedDays,
  type SwapDay,
} from "@/domain/planning/swap-workout-days";

export type CatchUpFailure =
  | "invalid_schedule"
  /** Today is not a date of this plan. */
  | "outside_cycle"
  /** The missed date is not a date of this plan: a catch-up never reaches another cycle. */
  | "missed_outside_cycle"
  /** The date has not passed, so there is nothing to catch up. */
  | "not_missed"
  | "missed_rest_day"
  /** The day on the missed date, or one that would slide, has been trained. */
  | "started_workout"
  | "trained_today";

/** A past workout day nobody trained, which a catch-up could bring to today. */
export type MissedDay = {
  workoutDayId: string;
  dayOffset: number;
  date: string;
  name: string | null;
};

export type CatchUp = {
  /** Days after the cycle's first day that the skipped workout sat on. */
  missedOffset: number;
  /** Put the day on `from` onto `date`, for every date the catch-up touches. */
  assignments: RescheduleAssignment[];
  /**
   * The workout that has no date left, when the plan has no rest day ahead to
   * absorb the slide: the cycle's last day takes the missed date and cannot be
   * trained there. Null when a rest day took it.
   */
  dropped: { workoutDayId: string; name: string | null } | null;
};

/**
 * Bringing a skipped day to today by sliding the days after it, rather than
 * trading it for a later workout.
 *
 * The missed workout lands on today. Today's day and each day after it move one
 * date later, up to the first rest day ahead, and that rest day takes the
 * missed date — so the rest the plan already had pays for the catch-up and no
 * workout is lost. If today is itself a rest day there is nothing to slide: the
 * missed workout and today's rest trade. If no rest day is left before the
 * cycle ends, the cycle's last day takes the missed date instead, where it
 * cannot be trained, and `dropped` says which workout that is so the preview can
 * say it plainly rather than let it be discovered.
 *
 * A permutation by construction: every date that receives a day also gives one
 * up, once each, which is what the reschedule it feeds validates. Days keep
 * their identity; only the dates they sit on change. Calendar-only arithmetic,
 * like the reschedule beside it, so a daylight-saving change cannot add or remove
 * an hour from a date. Nothing outside today's own plan is reached: the missed
 * date has to belong to the same cycle.
 */
export function catchUpMissedDay(input: {
  startsOn: string;
  today: string;
  days: readonly SwapDay[];
  trainedDayIds: readonly string[];
  missedDate: string;
}): { ok: true; catchUp: CatchUp } | { ok: false; reason: CatchUpFailure } {
  const start = calendarTime(input.startsOn);
  const today = calendarTime(input.today);
  const missed = calendarTime(input.missedDate);
  const days = sortedDays(input.days);
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(today) ||
    !Number.isFinite(missed) ||
    !isCompleteSchedule(days)
  )
    return { ok: false, reason: "invalid_schedule" };

  const last = days.length - 1;
  const todayOffset = (today - start) / DAY_MS;
  const missedOffset = (missed - start) / DAY_MS;
  if (todayOffset < 0 || todayOffset > last)
    return { ok: false, reason: "outside_cycle" };
  if (missedOffset < 0 || missedOffset > last)
    return { ok: false, reason: "missed_outside_cycle" };
  if (missedOffset >= todayOffset) return { ok: false, reason: "not_missed" };

  const missedDay = days[missedOffset]!;
  if (missedDay.isRest) return { ok: false, reason: "missed_rest_day" };

  const trained = new Set(input.trainedDayIds);
  if (trained.has(days[todayOffset]!.id)) return { ok: false, reason: "trained_today" };
  if (trained.has(missedDay.id)) return { ok: false, reason: "started_workout" };

  // The rest day that absorbs the slide: today's own when today is one, else the
  // first one ahead. Without any, the last day gives way.
  let absorbing = todayOffset;
  while (absorbing <= last && !days[absorbing]!.isRest) absorbing += 1;
  const dropsLast = absorbing > last;
  if (dropsLast) absorbing = last;

  const sliding = days.slice(todayOffset, absorbing + 1);
  if (sliding.some((day) => trained.has(day.id)))
    return { ok: false, reason: "started_workout" };

  const dateOf = (offset: number) => dateAt(start, offset);
  const assignments: RescheduleAssignment[] = [
    { date: dateOf(todayOffset), from: dateOf(missedOffset) },
  ];
  // Everything from today up to the absorbing day moves one date later; the
  // absorbing day itself is the one that goes back to the missed date.
  for (let offset = todayOffset; offset < absorbing; offset += 1)
    assignments.push({ date: dateOf(offset + 1), from: dateOf(offset) });
  assignments.push({ date: dateOf(missedOffset), from: dateOf(absorbing) });

  const lastDay = days[last]!;
  return {
    ok: true,
    catchUp: {
      missedOffset,
      assignments,
      dropped: dropsLast ? { workoutDayId: lastDay.id, name: lastDay.name } : null,
    },
  };
}

/**
 * The missed workout days a catch-up could bring to today, most recent first.
 *
 * Each date is run through `catchUpMissedDay` rather than filtered by a shorter
 * rule, so a list can never offer a date the catch-up itself would refuse: a day
 * trained today, or an earlier slide that has no room, empties it. The first
 * entry is the one to default to, usually yesterday.
 */
export function missedDaysFor(input: {
  startsOn: string;
  today: string;
  days: readonly SwapDay[];
  trainedDayIds: readonly string[];
}): MissedDay[] {
  const start = calendarTime(input.startsOn);
  const today = calendarTime(input.today);
  const days = sortedDays(input.days);
  if (!Number.isFinite(start) || !Number.isFinite(today) || !isCompleteSchedule(days))
    return [];

  const todayOffset = (today - start) / DAY_MS;
  return days
    .filter((day) => day.dayOffset < todayOffset && !day.isRest)
    .reverse()
    .map((day) => ({
      workoutDayId: day.id,
      dayOffset: day.dayOffset,
      date: dateAt(start, day.dayOffset),
      name: day.name,
    }))
    .filter(
      (missed) => catchUpMissedDay({ ...input, days, missedDate: missed.date }).ok,
    );
}
