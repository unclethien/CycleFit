import {
  STORED_CYCLE_MAX_DAYS,
  STORED_CYCLE_MIN_DAYS,
  planWeekOf,
} from "@/lib/cycles/cycle-length";

export type RotationDay = {
  id: string;
  dayOffset: number;
  name: string | null;
  isRest: boolean;
};

export type RestDayRotation = {
  today: string;
  weekStartOffset: number;
  restDayId: string;
  moves: {
    workoutDayId: string;
    name: string | null;
    isRest: boolean;
    fromOffset: number;
    toOffset: number;
    fromDate: string;
    toDate: string;
  }[];
  unavailableDates: string[];
  consecutiveWorkouts: {
    startsOn: string;
    endsOn: string;
    days: number;
    workoutDayIds: string[];
  }[];
};

type RotationFailure =
  | "invalid_schedule"
  | "outside_cycle"
  | "already_rest"
  | "no_future_rest"
  | "started_workout";

const DAY_MS = 86400000;

function calendarTime(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
    ? time
    : NaN;
}

/** Calendar-only arithmetic: moving a rest day must not add/subtract a DST hour. */
export function previewRestDayRotation(input: {
  startsOn: string;
  today: string;
  days: readonly RotationDay[];
  availableWeekdays: readonly number[];
  trainedDayIds: readonly string[];
}): { ok: true; preview: RestDayRotation } | { ok: false; reason: RotationFailure } {
  const start = calendarTime(input.startsOn);
  const today = calendarTime(input.today);
  const days = [...input.days].sort((a, b) => a.dayOffset - b.dayOffset);
  // Fourteen days, or a first cycle's eleven to nineteen: the schedule is
  // whole when it holds every offset from 0 to its last exactly once.
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(today) ||
    days.length < STORED_CYCLE_MIN_DAYS ||
    days.length > STORED_CYCLE_MAX_DAYS ||
    days.some((day, index) => day.dayOffset !== index || !day.id) ||
    new Set(days.map((day) => day.id)).size !== days.length ||
    input.availableWeekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6)
  ) {
    return { ok: false, reason: "invalid_schedule" };
  }
  const todayOffset = (today - start) / DAY_MS;
  const week = planWeekOf(todayOffset, days.length);
  if (week === null) return { ok: false, reason: "outside_cycle" };
  if (days[todayOffset]!.isRest) return { ok: false, reason: "already_rest" };
  const weekStartOffset = week.first;
  const rest = days.find(
    (day) => day.dayOffset > todayOffset && day.dayOffset <= week.last && day.isRest,
  );
  if (!rest) return { ok: false, reason: "no_future_rest" };
  const affected = days.slice(todayOffset, rest.dayOffset + 1);
  const trained = new Set(input.trainedDayIds);
  if (affected.some((day) => trained.has(day.id)))
    return { ok: false, reason: "started_workout" };
  const dateAt = (offset: number) =>
    new Date(start + offset * DAY_MS).toISOString().slice(0, 10);
  const moves = affected.map((day) => {
    const toOffset = day.id === rest.id ? todayOffset : day.dayOffset + 1;
    return {
      workoutDayId: day.id,
      name: day.name,
      isRest: day.isRest,
      fromOffset: day.dayOffset,
      toOffset,
      fromDate: dateAt(day.dayOffset),
      toDate: dateAt(toOffset),
    };
  });
  const unavailableDates = moves
    .filter(
      (move) =>
        !move.isRest &&
        !input.availableWeekdays.includes(
          new Date(start + move.toOffset * DAY_MS).getUTCDay(),
        ),
    )
    .map((move) => move.toDate)
    .sort();
  const offsets = new Map(moves.map((move) => [move.workoutDayId, move.toOffset]));
  const rotated = days
    .map((day) => ({ ...day, dayOffset: offsets.get(day.id) ?? day.dayOffset }))
    .sort((a, b) => a.dayOffset - b.dayOffset);
  const consecutiveWorkouts: RestDayRotation["consecutiveWorkouts"] = [];
  let run: RotationDay[] = [];
  const finishRun = () => {
    if (run.length >= 2)
      consecutiveWorkouts.push({
        startsOn: dateAt(run[0]!.dayOffset),
        endsOn: dateAt(run.at(-1)!.dayOffset),
        days: run.length,
        workoutDayIds: run.map((day) => day.id),
      });
    run = [];
  };
  for (const day of rotated) {
    if (day.isRest) finishRun();
    else run.push(day);
  }
  finishRun();
  return {
    ok: true,
    preview: {
      today: input.today,
      weekStartOffset,
      restDayId: rest.id,
      moves,
      unavailableDates,
      consecutiveWorkouts,
    },
  };
}
