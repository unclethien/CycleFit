import { describe, expect, it } from "vitest";
import { catchUpMissedDay, missedDaysFor } from "@/domain/planning/catch-up-missed-day";
import { previewWorkoutDayReschedule } from "@/domain/planning/reschedule-workout-days";
import type { SwapDay } from "@/domain/planning/swap-workout-days";

/**
 * Bringing a skipped day to today by sliding the days after it.
 *
 * What a person checks is the plan as it reads afterwards: the missed workout
 * sits on today, the days after it each moved one date later up to the first
 * rest day, that rest day took the missed date, and nothing before today or
 * trained moved. Most cases therefore apply the result and read the calendar.
 */

const START = "2026-10-12"; // a Monday

/** Two weeks with a rest day or two in each, as a PT-style plan lays them out. */
const TWO_WEEKS = [
  "Push",
  "Pull",
  "Legs",
  null,
  "Push",
  null,
  null,
  "Pull",
  "Push",
  "Legs",
  null,
  "Pull",
  null,
  null,
] as const;

/** Eleven days with a single rest day, so most of the plan has none ahead. */
const NO_REST_TAIL = [
  "Push",
  "Pull",
  null,
  "Legs",
  "Push",
  "Pull",
  "Legs",
  "Push",
  "Pull",
  "Legs",
  "Push",
] as const;

function planOf(names: readonly (string | null)[]): SwapDay[] {
  return names.map((name, dayOffset) => ({
    id: `day-${String(dayOffset)}`,
    dayOffset,
    name,
    isRest: name === null,
  }));
}

function dateAt(offset: number): string {
  const date = new Date(`${START}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

function run(
  names: readonly (string | null)[],
  today: number,
  missed: number,
  trainedDayIds: string[] = [],
) {
  return catchUpMissedDay({
    startsOn: START,
    today: dateAt(today),
    days: planOf(names),
    trainedDayIds,
    missedDate: dateAt(missed),
  });
}

/** `date <- from` by offsets, to read an expectation like the plan it describes. */
const pairs = (entries: readonly (readonly [number, number])[]) =>
  entries.map(([to, from]) => ({ date: dateAt(to), from: dateAt(from) }));

/** The calendar once the assignments are applied, by name. */
function after(
  names: readonly (string | null)[],
  assignments: { date: string; from: string }[],
): (string | null)[] {
  const source = planOf(names);
  const dayOnDate = (date: string) =>
    source[(Date.parse(date) - Date.parse(dateAt(0))) / 86400000]!;
  const arranged = [...names];
  for (const { date, from } of assignments) {
    arranged[(Date.parse(date) - Date.parse(dateAt(0))) / 86400000] =
      dayOnDate(from).name;
  }
  return arranged;
}

describe("catchUpMissedDay", () => {
  it("brings yesterday's workout to today and lets the next rest day pay for it", () => {
    // Tue Pull was skipped; today is Wed Legs; Thu is the rest day ahead.
    const result = run(TWO_WEEKS, 2, 1);
    if (!result.ok) throw new Error(result.reason);

    expect(result.catchUp.assignments).toEqual(
      pairs([
        [2, 1],
        [3, 2],
        [1, 3],
      ]),
    );
    expect(result.catchUp.dropped).toBeNull();
    expect(after(TWO_WEEKS, result.catchUp.assignments).slice(0, 5)).toEqual([
      "Push",
      null,
      "Pull",
      "Legs",
      "Push",
    ]);
  });

  it("brings a workout from two days ago and leaves the day between where it is", () => {
    // Mon Push skipped, Tue Pull skipped too, today Wed Legs: only Mon is asked for.
    const result = run(TWO_WEEKS, 2, 0);
    if (!result.ok) throw new Error(result.reason);

    expect(after(TWO_WEEKS, result.catchUp.assignments).slice(0, 5)).toEqual([
      null,
      "Pull",
      "Push",
      "Legs",
      "Push",
    ]);
  });

  it("trades the missed workout with today's rest when today is a rest day", () => {
    // Wed Legs skipped; Thu is a rest day, and it is today.
    const result = run(TWO_WEEKS, 3, 2);
    if (!result.ok) throw new Error(result.reason);

    expect(result.catchUp.assignments).toEqual(
      pairs([
        [3, 2],
        [2, 3],
      ]),
    );
    expect(result.catchUp.dropped).toBeNull();
    expect(after(TWO_WEEKS, result.catchUp.assignments).slice(0, 5)).toEqual([
      "Push",
      "Pull",
      null,
      "Legs",
      "Push",
    ]);
  });

  it("slides a run of workouts up to a rest day further ahead", () => {
    // Today is Fri Push; Sat is the first rest day. Wed Legs is brought over.
    const result = run(TWO_WEEKS, 4, 2);
    if (!result.ok) throw new Error(result.reason);

    expect(result.catchUp.assignments).toEqual(
      pairs([
        [4, 2],
        [5, 4],
        [2, 5],
      ]),
    );
    expect(after(TWO_WEEKS, result.catchUp.assignments).slice(0, 7)).toEqual([
      "Push",
      "Pull",
      null,
      null,
      "Legs",
      "Push",
      null,
    ]);
  });

  it("slides across a week boundary when the rest day is in the next week", () => {
    // Today is Mon Pull of week two (7); the next rest day is offset 10. Fri Push (4) is missed.
    const result = run(TWO_WEEKS, 7, 4);
    if (!result.ok) throw new Error(result.reason);

    expect(result.catchUp.assignments).toEqual(
      pairs([
        [7, 4],
        [8, 7],
        [9, 8],
        [10, 9],
        [4, 10],
      ]),
    );
    expect(after(TWO_WEEKS, result.catchUp.assignments).slice(4, 12)).toEqual([
      null,
      null,
      null,
      "Push",
      "Pull",
      "Push",
      "Legs",
      "Pull",
    ]);
  });

  it("names the workout that falls off when no rest day is left ahead", () => {
    // Legs (3) is missed; today is Sat Pull (5); nothing from 5 to the end rests.
    const result = run(NO_REST_TAIL, 5, 3);
    if (!result.ok) throw new Error(result.reason);

    expect(result.catchUp.dropped).toEqual({ workoutDayId: "day-10", name: "Push" });
    expect(result.catchUp.assignments).toEqual(
      pairs([
        [5, 3],
        [6, 5],
        [7, 6],
        [8, 7],
        [9, 8],
        [10, 9],
        [3, 10],
      ]),
    );
  });

  it("drops today's own workout when today is the last day and nothing rests", () => {
    const result = run(NO_REST_TAIL, 10, 9);
    if (!result.ok) throw new Error(result.reason);

    expect(result.catchUp.assignments).toEqual(
      pairs([
        [10, 9],
        [9, 10],
      ]),
    );
    expect(result.catchUp.dropped).toEqual({ workoutDayId: "day-10", name: "Push" });
  });

  it("is a permutation the reschedule accepts, whatever the shape", () => {
    for (const [names, today, missed] of [
      [TWO_WEEKS, 2, 1],
      [TWO_WEEKS, 2, 0],
      [TWO_WEEKS, 3, 2],
      [TWO_WEEKS, 4, 2],
      [TWO_WEEKS, 7, 4],
      [NO_REST_TAIL, 5, 3],
      [NO_REST_TAIL, 10, 9],
    ] as const) {
      const result = run(names, today, missed);
      if (!result.ok) throw new Error(result.reason);

      const checked = previewWorkoutDayReschedule({
        startsOn: START,
        today: dateAt(today),
        days: planOf(names),
        availableWeekdays: [0, 1, 2, 3, 4, 5, 6],
        trainedDayIds: [],
        assignments: result.catchUp.assignments,
        catchUp: { missedOffset: missed },
      });
      expect(checked.ok, `${String(today)} <- ${String(missed)}`).toBe(true);
      if (!checked.ok) continue;

      // Every day still exists exactly once afterwards.
      const dayIds = checked.preview.moves.map((move) => move.workoutDayId);
      expect(new Set(dayIds).size).toBe(dayIds.length);
      const toOffsets = checked.preview.moves.map((move) => move.toOffset);
      expect(new Set(toOffsets).size).toBe(toOffsets.length);
    }
  });

  it("refuses when today's workout has been trained, started or finished", () => {
    expect(run(TWO_WEEKS, 2, 1, ["day-2"])).toEqual({
      ok: false,
      reason: "trained_today",
    });
  });

  it("refuses a missed day that was trained", () => {
    expect(run(TWO_WEEKS, 2, 1, ["day-1"])).toEqual({
      ok: false,
      reason: "started_workout",
    });
  });

  it("refuses when a day that would slide has been trained", () => {
    // Sat to the end all slide one date later when nothing rests, and Tue Push is among them.
    expect(run(NO_REST_TAIL, 5, 3, ["day-7"])).toEqual({
      ok: false,
      reason: "started_workout",
    });
  });

  it("refuses a missed date before the cycle began", () => {
    expect(
      catchUpMissedDay({
        startsOn: START,
        today: dateAt(2),
        days: planOf(TWO_WEEKS),
        trainedDayIds: [],
        missedDate: "2026-10-11",
      }),
    ).toEqual({ ok: false, reason: "missed_outside_cycle" });
  });

  it("refuses a missed date after the cycle's last day", () => {
    expect(
      catchUpMissedDay({
        startsOn: START,
        today: dateAt(2),
        days: planOf(TWO_WEEKS),
        trainedDayIds: [],
        missedDate: dateAt(14),
      }),
    ).toEqual({ ok: false, reason: "missed_outside_cycle" });
  });

  it("refuses when today is outside the plan", () => {
    expect(
      catchUpMissedDay({
        startsOn: START,
        today: dateAt(14),
        days: planOf(TWO_WEEKS),
        trainedDayIds: [],
        missedDate: dateAt(1),
      }),
    ).toEqual({ ok: false, reason: "outside_cycle" });
    expect(
      catchUpMissedDay({
        startsOn: START,
        today: "2026-10-11",
        days: planOf(TWO_WEEKS),
        trainedDayIds: [],
        missedDate: dateAt(1),
      }),
    ).toEqual({ ok: false, reason: "outside_cycle" });
  });

  it("refuses a date that has not passed", () => {
    expect(run(TWO_WEEKS, 2, 2)).toEqual({ ok: false, reason: "not_missed" });
    expect(run(TWO_WEEKS, 2, 4)).toEqual({ ok: false, reason: "not_missed" });
  });

  it("refuses a missed rest day", () => {
    expect(run(TWO_WEEKS, 4, 3)).toEqual({ ok: false, reason: "missed_rest_day" });
  });

  it("refuses dates it cannot read and a schedule with a gap", () => {
    expect(
      catchUpMissedDay({
        startsOn: START,
        today: dateAt(2),
        days: planOf(TWO_WEEKS),
        trainedDayIds: [],
        missedDate: "yesterday",
      }),
    ).toEqual({ ok: false, reason: "invalid_schedule" });
    expect(
      catchUpMissedDay({
        startsOn: START,
        today: dateAt(2),
        days: planOf(TWO_WEEKS).filter((day) => day.dayOffset !== 5),
        trainedDayIds: [],
        missedDate: dateAt(1),
      }),
    ).toEqual({ ok: false, reason: "invalid_schedule" });
  });
});

describe("missedDaysFor", () => {
  const input = (today: number, trainedDayIds: string[] = []) => ({
    startsOn: START,
    today: dateAt(today),
    days: planOf(TWO_WEEKS),
    trainedDayIds,
  });

  it("lists past untrained workout days, the most recent first", () => {
    expect(missedDaysFor(input(4)).map((day) => day.date)).toEqual([
      dateAt(2),
      dateAt(1),
      dateAt(0),
    ]);
    expect(missedDaysFor(input(4))[0]).toEqual({
      workoutDayId: "day-2",
      dayOffset: 2,
      date: dateAt(2),
      name: "Legs",
    });
  });

  it("leaves out rest days and days that were trained", () => {
    expect(missedDaysFor(input(5, ["day-1"])).map((day) => day.date)).toEqual([
      dateAt(4),
      dateAt(2),
      dateAt(0),
    ]);
  });

  it("offers nothing on the first day, or when today has been trained", () => {
    expect(missedDaysFor(input(0))).toEqual([]);
    expect(missedDaysFor(input(4, ["day-4"]))).toEqual([]);
  });

  it("offers nothing when the plan is not today's", () => {
    expect(missedDaysFor({ ...input(2), today: dateAt(20) })).toEqual([]);
    expect(missedDaysFor({ ...input(2), startsOn: "nonsense" })).toEqual([]);
  });
});
