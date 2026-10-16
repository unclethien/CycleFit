import { describe, expect, it } from "vitest";
import {
  previewWorkoutDaySwap,
  swapDayOptions,
  type SwapDay,
} from "@/domain/planning/swap-workout-days";

/**
 * Exchanging two exact dates, and nothing else.
 *
 * What this has to prove is mostly about what does *not* happen: twelve other
 * dates keep the day they had, every identity and every name survives the
 * exchange, and a day the user has already trained against can never be one of
 * the two. The past is allowed — a missed workout may move — and the preview
 * has to say when that sends a future workout backwards.
 */

const START = "2026-09-07";
const EVERY_WEEKDAY = [0, 1, 2, 3, 4, 5, 6];

function daysWithWorkouts(offsets: number[], length = 14): SwapDay[] {
  return Array.from({ length }, (_, dayOffset) => ({
    id: `day-${String(dayOffset)}`,
    dayOffset,
    name: offsets.includes(dayOffset) ? `Workout ${String(dayOffset)}` : null,
    isRest: !offsets.includes(dayOffset),
  }));
}

function dateAt(offset: number, startsOn = START) {
  const date = new Date(`${startsOn}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

const WORKOUTS = [0, 1, 3, 7, 8, 10];

function input(overrides: Partial<Parameters<typeof previewWorkoutDaySwap>[0]> = {}) {
  return {
    startsOn: START,
    today: START,
    days: daysWithWorkouts(WORKOUTS),
    availableWeekdays: EVERY_WEEKDAY,
    trainedDayIds: [] as string[],
    dates: [dateAt(0), dateAt(1)] as [string, string],
    ...overrides,
  };
}

/** The schedule the swap would leave behind, sorted the way the plan reads. */
function applied(days: SwapDay[], moves: { workoutDayId: string; toOffset: number }[]) {
  const destinations = new Map(moves.map((move) => [move.workoutDayId, move.toOffset]));
  return days
    .map((day) => ({ ...day, dayOffset: destinations.get(day.id) ?? day.dayOffset }))
    .sort((a, b) => a.dayOffset - b.dayOffset);
}

describe("previewWorkoutDaySwap", () => {
  it("exchanges two workouts and moves nothing else", () => {
    const days = daysWithWorkouts(WORKOUTS);
    const result = previewWorkoutDaySwap(input({ dates: [dateAt(1), dateAt(8)] }));
    if (!result.ok) throw new Error("Expected a swap preview");

    expect(result.preview.moves).toHaveLength(2);
    expect(result.preview.moves.map((move) => move.workoutDayId)).toEqual([
      "day-1",
      "day-8",
    ]);
    expect(result.preview.moves.map((move) => move.toOffset)).toEqual([8, 1]);

    const after = applied(days, result.preview.moves);
    // The twelve dates nobody named keep the day they had.
    for (const offset of [0, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13])
      expect(after[offset]!.id).toBe(`day-${String(offset)}`);
    expect(after[1]!.id).toBe("day-8");
    expect(after[8]!.id).toBe("day-1");
  });

  it("preserves every identity, name and rest flag through the exchange", () => {
    const days = daysWithWorkouts(WORKOUTS);
    const before = structuredClone(days);
    const result = previewWorkoutDaySwap(input({ dates: [dateAt(3), dateAt(10)] }));
    if (!result.ok) throw new Error("Expected a swap preview");

    // The input is read, never rewritten.
    expect(days).toEqual(before);
    const after = applied(days, result.preview.moves);
    expect(after.map((day) => day.dayOffset)).toEqual(
      Array.from({ length: 14 }, (_, offset) => offset),
    );
    expect([...after].map((day) => day.id).sort()).toEqual(
      [...days].map((day) => day.id).sort(),
    );
    expect(after.filter((day) => !day.isRest)).toHaveLength(WORKOUTS.length);
    for (const day of after) {
      const original = days.find((candidate) => candidate.id === day.id)!;
      expect(day.name).toBe(original.name);
      expect(day.isRest).toBe(original.isRest);
    }
  });

  it("exchanges a workout with a rest day", () => {
    const result = previewWorkoutDaySwap(input({ dates: [dateAt(3), dateAt(4)] }));
    if (!result.ok) throw new Error("Expected a swap preview");
    expect(result.preview.moves.map((move) => move.isRest)).toEqual([false, true]);
    expect(result.preview.moves.map((move) => move.toOffset)).toEqual([4, 3]);
  });

  it("swaps across the two plan weeks", () => {
    const result = previewWorkoutDaySwap(input({ dates: [dateAt(1), dateAt(12)] }));
    if (!result.ok) throw new Error("Expected a cross-week swap preview");
    expect(result.preview.moves.map((move) => move.fromOffset)).toEqual([1, 12]);
    expect(result.preview.moves.map((move) => move.toOffset)).toEqual([12, 1]);
  });

  it("reads the pair in calendar order whichever way it is named", () => {
    const forwards = previewWorkoutDaySwap(input({ dates: [dateAt(3), dateAt(10)] }));
    const backwards = previewWorkoutDaySwap(input({ dates: [dateAt(10), dateAt(3)] }));
    expect(forwards).toEqual(backwards);
    if (!forwards.ok) throw new Error("Expected a swap preview");
    expect(forwards.preview.dates).toEqual([dateAt(3), dateAt(10)]);
  });

  it("allows a missed past workout to move and says which workout lands in the past", () => {
    const result = previewWorkoutDaySwap(
      input({ today: dateAt(5), dates: [dateAt(3), dateAt(8)] }),
    );
    if (!result.ok) throw new Error("Expected a past-date swap preview");
    const [past, future] = result.preview.moves;
    expect(past.workoutDayId).toBe("day-3");
    expect(past.landsInPast).toBe(false);
    expect(future.workoutDayId).toBe("day-8");
    expect(future.toDate).toBe(dateAt(3));
    // The consequence the user agreed to, stated rather than discovered.
    expect(future.landsInPast).toBe(true);
  });

  it("does not call a rest day moved into the past a lost workout", () => {
    // Offset 3 is a workout and offset 9 a rest day, so the rest day is the one
    // that travels backwards past today at offset 5.
    const result = previewWorkoutDaySwap(
      input({ today: dateAt(5), dates: [dateAt(3), dateAt(9)] }),
    );
    if (!result.ok) throw new Error("Expected a swap preview");
    expect(result.preview.moves.map((move) => move.isRest)).toEqual([false, true]);
    expect(result.preview.moves.map((move) => move.toOffset)).toEqual([9, 3]);
    expect(result.preview.moves.map((move) => move.landsInPast)).toEqual([
      false,
      false,
    ]);
  });

  it.each([
    ["the earlier date", ["day-3"]],
    ["the later date", ["day-8"]],
    ["both dates", ["day-3", "day-8"]],
  ])("refuses when a session exists on %s", (_case, trainedDayIds) => {
    expect(
      previewWorkoutDaySwap(input({ dates: [dateAt(3), dateAt(8)], trainedDayIds })),
    ).toEqual({ ok: false, reason: "started_workout" });
  });

  it("ignores a session on a date that is not part of the pair", () => {
    const result = previewWorkoutDaySwap(
      input({ dates: [dateAt(3), dateAt(8)], trainedDayIds: ["day-0", "day-1"] }),
    );
    expect(result.ok).toBe(true);
  });

  it("refuses a date paired with itself", () => {
    expect(previewWorkoutDaySwap(input({ dates: [dateAt(3), dateAt(3)] }))).toEqual({
      ok: false,
      reason: "same_date",
    });
  });

  it("refuses two rest days, which would exchange nothing", () => {
    expect(previewWorkoutDaySwap(input({ dates: [dateAt(2), dateAt(4)] }))).toEqual({
      ok: false,
      reason: "rest_to_rest",
    });
  });

  it.each([
    ["before the plan", [-1, 3]],
    ["after the plan", [3, 14]],
  ])("refuses a date %s", (_case, [first, second]) => {
    expect(
      previewWorkoutDaySwap(
        input({ dates: [dateAt(first!), dateAt(second!)] as [string, string] }),
      ),
    ).toEqual({ ok: false, reason: "outside_cycle" });
  });

  it.each([
    ["2026-9-7", "a date that is not zero padded"],
    ["not-a-date", "text"],
    ["2026-02-30", "a day that does not exist"],
  ])("refuses %s (%s)", (date) => {
    expect(
      previewWorkoutDaySwap(input({ dates: [date, dateAt(3)] as [string, string] })),
    ).toEqual({ ok: false, reason: "invalid_schedule" });
  });

  it("refuses a schedule that is not a whole cycle of distinct days", () => {
    for (const length of [10, 29]) {
      expect(
        previewWorkoutDaySwap(input({ days: daysWithWorkouts(WORKOUTS, length) })),
      ).toEqual({ ok: false, reason: "invalid_schedule" });
    }
    const holed = daysWithWorkouts(WORKOUTS).filter((day) => day.dayOffset !== 5);
    expect(previewWorkoutDaySwap(input({ days: holed }))).toEqual({
      ok: false,
      reason: "invalid_schedule",
    });
    const duplicated = daysWithWorkouts(WORKOUTS).map((day) => ({
      ...day,
      id: "day-0",
    }));
    expect(previewWorkoutDaySwap(input({ days: duplicated }))).toEqual({
      ok: false,
      reason: "invalid_schedule",
    });
  });

  it("lists a workout landing on a day the user does not train, and the rest day never", () => {
    const result = previewWorkoutDaySwap(
      // Offset 0 is a Monday, so offset 3 is Thursday and offset 4 Friday. The
      // workout on Thursday lands on the Friday this profile does not train.
      input({ dates: [dateAt(3), dateAt(4)], availableWeekdays: [1, 4] }),
    );
    if (!result.ok) throw new Error("Expected a swap preview");
    expect(result.preview.unavailableDates).toEqual([dateAt(4)]);
  });

  it.each(["2026-03-07", "2026-10-31", "2028-02-28", "2026-12-31"])(
    "uses civil dates across DST and year boundaries from %s",
    (startsOn) => {
      const result = previewWorkoutDaySwap(
        input({
          startsOn,
          today: startsOn,
          dates: [dateAt(1, startsOn), dateAt(8, startsOn)],
        }),
      );
      if (!result.ok) throw new Error("Expected a swap preview");
      expect(result.preview.moves.map((move) => move.fromDate)).toEqual([
        dateAt(1, startsOn),
        dateAt(8, startsOn),
      ]);
      expect(result.preview.moves.map((move) => move.toDate)).toEqual([
        dateAt(8, startsOn),
        dateAt(1, startsOn),
      ]);
    },
  );

  it("permutes exactly two offsets for every pair in the fortnight", () => {
    const days = daysWithWorkouts(WORKOUTS);
    for (let first = 0; first < 14; first += 1) {
      for (let second = first + 1; second < 14; second += 1) {
        const result = previewWorkoutDaySwap(
          input({ dates: [dateAt(first), dateAt(second)] }),
        );
        if (days[first]!.isRest && days[second]!.isRest) {
          expect(result).toEqual({ ok: false, reason: "rest_to_rest" });
          continue;
        }
        if (!result.ok) throw new Error(`Expected a swap for ${first}/${second}`);
        const after = applied(days, result.preview.moves);
        expect(after.map((day) => day.dayOffset)).toEqual(
          Array.from({ length: 14 }, (_, offset) => offset),
        );
        const moved = after.filter((day, offset) => day.id !== `day-${String(offset)}`);
        expect(moved).toHaveLength(2);
        expect(after[first]!.id).toBe(`day-${String(second)}`);
        expect(after[second]!.id).toBe(`day-${String(first)}`);
      }
    }
  });
});

describe("swapDayOptions", () => {
  it("offers all fourteen dates, marking the started ones rather than hiding them", () => {
    const options = swapDayOptions({
      startsOn: START,
      today: dateAt(5),
      days: daysWithWorkouts(WORKOUTS),
      trainedDayIds: ["day-0", "day-3"],
    });
    expect(options).toHaveLength(14);
    expect(options.map((option) => option.date)).toEqual(
      Array.from({ length: 14 }, (_, offset) => dateAt(offset)),
    );
    expect(
      options.filter((option) => option.trained).map((option) => option.dayOffset),
    ).toEqual([0, 3]);
  });

  it("marks the dates that have already passed without withholding them", () => {
    const options = swapDayOptions({
      startsOn: START,
      today: dateAt(5),
      days: daysWithWorkouts(WORKOUTS),
      trainedDayIds: [],
    });
    expect(
      options.filter((option) => option.inPast).map((option) => option.dayOffset),
    ).toEqual([0, 1, 2, 3, 4]);
  });

  it("carries each day's own name and rest flag", () => {
    const options = swapDayOptions({
      startsOn: START,
      today: START,
      days: daysWithWorkouts(WORKOUTS),
      trainedDayIds: [],
    });
    expect(options[1]).toMatchObject({ name: "Workout 1", isRest: false });
    expect(options[2]).toMatchObject({ name: null, isRest: true });
  });

  it("offers nothing for a schedule it cannot index by date", () => {
    expect(
      swapDayOptions({
        startsOn: START,
        today: START,
        days: daysWithWorkouts(WORKOUTS).slice(0, 10),
        trainedDayIds: [],
      }),
    ).toEqual([]);
  });
});

describe("swaps on a first cycle's length", () => {
  // Thursday starts eleven days and Friday seventeen, both ending on a Sunday.
  it.each([
    { startsOn: "2026-09-10", length: 11 },
    { startsOn: "2026-09-11", length: 17 },
  ])(
    "exchanges the cycle's last date and refuses the day after ($length days)",
    ({ startsOn, length }) => {
      const days = daysWithWorkouts([0, 2, 4], length);
      const within = previewWorkoutDaySwap(
        input({
          startsOn,
          today: startsOn,
          days,
          dates: [dateAt(0, startsOn), dateAt(length - 1, startsOn)],
        }),
      );
      expect(within).toMatchObject({ ok: true });
      if (!within.ok) throw new Error("Expected a swap preview");
      expect(within.preview.moves).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ workoutDayId: "day-0", toOffset: length - 1 }),
        ]),
      );

      expect(
        previewWorkoutDaySwap(
          input({
            startsOn,
            today: startsOn,
            days,
            dates: [dateAt(0, startsOn), dateAt(length, startsOn)],
          }),
        ),
      ).toEqual({ ok: false, reason: "outside_cycle" });
    },
  );

  it("exchanges the last date of a nineteen-day cycle and refuses the day after", () => {
    // Wednesday: the longest first cycle, a five-day lead-in and two full weeks.
    const startsOn = "2026-09-09";
    const days = daysWithWorkouts([0, 2, 4], 19);
    const within = previewWorkoutDaySwap(
      input({
        startsOn,
        today: startsOn,
        days,
        dates: [dateAt(0, startsOn), dateAt(18, startsOn)],
      }),
    );
    expect(within).toMatchObject({ ok: true });
    expect(
      previewWorkoutDaySwap(
        input({
          startsOn,
          today: startsOn,
          days,
          dates: [dateAt(0, startsOn), dateAt(19, startsOn)],
        }),
      ),
    ).toEqual({ ok: false, reason: "outside_cycle" });
    expect(
      swapDayOptions({ startsOn, today: startsOn, days, trainedDayIds: [] }),
    ).toHaveLength(19);
  });

  it("swaps across a twenty-eight-day cycle and refuses one day longer", () => {
    const startsOn = START;
    const swap = (length: number) =>
      previewWorkoutDaySwap(
        input({
          startsOn,
          today: startsOn,
          days: daysWithWorkouts([0, 2, 4], length),
          dates: [dateAt(0, startsOn), dateAt(27, startsOn)],
        }),
      );
    expect(swap(28)).toMatchObject({ ok: true });
    expect(swap(29)).toEqual({ ok: false, reason: "invalid_schedule" });
    expect(
      swapDayOptions({
        startsOn,
        today: startsOn,
        days: daysWithWorkouts([0, 2, 4], 28),
        trainedDayIds: [],
      }),
    ).toHaveLength(28);
  });

  it("offers every date of a seventeen-day cycle", () => {
    const options = swapDayOptions({
      startsOn: "2026-09-11",
      today: "2026-09-11",
      days: daysWithWorkouts([0, 2, 4], 17),
      trainedDayIds: [],
    });
    expect(options).toHaveLength(17);
    expect(options.at(-1)).toMatchObject({ dayOffset: 16, date: "2026-09-27" });
  });
});
