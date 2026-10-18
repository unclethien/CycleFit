import { describe, expect, it } from "vitest";
import {
  previewWorkoutDayReschedule,
  type RescheduleAssignment,
} from "@/domain/planning/reschedule-workout-days";
import type { SwapDay } from "@/domain/planning/swap-workout-days";
import { STORED_CYCLE_MAX_DAYS, STORED_CYCLE_MIN_DAYS } from "@/lib/cycles/plan-input";

/**
 * Putting the day that sits on one date onto another, for many dates at once.
 *
 * What has to hold is the invariant a person cares about: after the change the
 * plan has every day it had before, once each. So most of these are about what
 * is refused, and about the days that must not move — anything already trained,
 * anything before today.
 */

const START = "2026-10-15"; // a Thursday
const EVERY_WEEKDAY = [0, 1, 2, 3, 4, 5, 6];

/** The real plan this was written for, as a user would read it. */
const REAL_SHAPE = [
  "Push",
  "Pull",
  null,
  null,
  "Legs",
  "Push",
  "Pull",
  "Push",
  "Pull",
  null,
  null,
] as const;

function days(names: readonly (string | null)[]): SwapDay[] {
  return names.map((name, dayOffset) => ({
    id: `day-${String(dayOffset)}`,
    dayOffset,
    name,
    isRest: name === null,
  }));
}

function dateAt(offset: number, startsOn = START): string {
  const date = new Date(`${startsOn}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

function input(
  assignments: readonly RescheduleAssignment[],
  overrides: Partial<Parameters<typeof previewWorkoutDayReschedule>[0]> = {},
) {
  return {
    startsOn: START,
    today: START,
    days: days(REAL_SHAPE),
    availableWeekdays: EVERY_WEEKDAY,
    trainedDayIds: [] as string[],
    assignments,
    ...overrides,
  };
}

/** `date <- from` by offsets, so a test reads like the plan it describes. */
function put(entries: readonly (readonly [number, number])[]): RescheduleAssignment[] {
  return entries.map(([to, from]) => ({ date: dateAt(to), from: dateAt(from) }));
}

/** The plan as it reads once the moves are applied. */
function applied(
  source: SwapDay[],
  moves: readonly { workoutDayId: string; toOffset: number }[],
): (string | null)[] {
  const destinations = new Map(moves.map((move) => [move.workoutDayId, move.toOffset]));
  return source
    .map((day) => ({ ...day, dayOffset: destinations.get(day.id) ?? day.dayOffset }))
    .sort((a, b) => a.dayOffset - b.dayOffset)
    .map((day) => day.name);
}

function refusal(
  assignments: readonly RescheduleAssignment[],
  overrides: Partial<Parameters<typeof previewWorkoutDayReschedule>[0]> = {},
) {
  const result = previewWorkoutDayReschedule(input(assignments, overrides));
  if (result.ok) throw new Error("Expected a refusal");
  return result.reason;
}

describe("previewWorkoutDayReschedule", () => {
  it("puts Pull on today and leaves every other day where it was", () => {
    // "Pull today, then the rest in order": Push follows it, everything after keeps its date.
    const result = previewWorkoutDayReschedule(
      input(
        put([
          [0, 1],
          [1, 0],
        ]),
      ),
    );
    if (!result.ok) throw new Error("Expected a preview");

    expect(result.preview.moves.map((move) => move.workoutDayId)).toEqual([
      "day-1",
      "day-0",
    ]);
    expect(result.preview.moves.map((move) => [move.fromDate, move.toDate])).toEqual([
      [dateAt(1), dateAt(0)],
      [dateAt(0), dateAt(1)],
    ]);
    expect(applied(days(REAL_SHAPE), result.preview.moves)).toEqual([
      "Pull",
      "Push",
      null,
      null,
      "Legs",
      "Push",
      "Pull",
      "Push",
      "Pull",
      null,
      null,
    ]);
    expect(result.preview.unavailableDates).toEqual([]);
  });

  it("shifts a run of days forward to make room, as one change", () => {
    // Pull (day 6) to today; Push..Push (days 0-5) each move one date later.
    const result = previewWorkoutDayReschedule(
      input(
        put([
          [0, 6],
          [1, 0],
          [2, 1],
          [3, 2],
          [4, 3],
          [5, 4],
          [6, 5],
        ]),
      ),
    );
    if (!result.ok) throw new Error("Expected a preview");

    expect(result.preview.moves).toHaveLength(7);
    expect(applied(days(REAL_SHAPE), result.preview.moves)).toEqual([
      "Pull",
      "Push",
      "Pull",
      null,
      null,
      "Legs",
      "Push",
      "Push",
      "Pull",
      null,
      null,
    ]);
  });

  it("lists the moves in calendar order whatever order the assignments came in", () => {
    const result = previewWorkoutDayReschedule(
      input(
        put([
          [4, 1],
          [1, 4],
        ]),
      ),
    );
    if (!result.ok) throw new Error("Expected a preview");
    expect(result.preview.moves.map((move) => move.toDate)).toEqual([
      dateAt(1),
      dateAt(4),
    ]);
  });

  it("keeps every identity, name and rest flag, and changes only the offset", () => {
    const source = days(REAL_SHAPE);
    const result = previewWorkoutDayReschedule(
      input(
        put([
          [0, 2],
          [2, 0],
        ]),
      ),
    );
    if (!result.ok) throw new Error("Expected a preview");

    for (const move of result.preview.moves) {
      const original = source.find((day) => day.id === move.workoutDayId)!;
      expect(move.name).toBe(original.name);
      expect(move.isRest).toBe(original.isRest);
      expect(move.fromOffset).toBe(original.dayOffset);
    }
    expect(new Set(result.preview.moves.map((move) => move.toOffset)).size).toBe(2);
  });

  it("lets a rest day move, and counts only workouts for availability", () => {
    // Day 0 is a Thursday workout; moving it onto Saturday (offset 2, a rest day today).
    const result = previewWorkoutDayReschedule(
      input(
        put([
          [2, 0],
          [0, 2],
        ]),
        { availableWeekdays: [4] },
      ),
    );
    if (!result.ok) throw new Error("Expected a preview");
    const rest = result.preview.moves.find((move) => move.isRest);
    expect(rest?.toDate).toBe(dateAt(0));
    // The workout lands on a Saturday the profile does not train on; the rest
    // day landing on a Thursday is nobody's concern.
    expect(result.preview.unavailableDates).toEqual([dateAt(2)]);
  });

  it("ignores assignments that leave a date where it is, as long as something moves", () => {
    const result = previewWorkoutDayReschedule(
      input(
        put([
          [0, 0],
          [1, 2],
          [2, 1],
        ]),
      ),
    );
    if (!result.ok) throw new Error("Expected a preview");
    expect(result.preview.moves.map((move) => move.workoutDayId).sort()).toEqual([
      "day-1",
      "day-2",
    ]);
  });

  it("never marks a move as landing in the past", () => {
    const result = previewWorkoutDayReschedule(
      input(
        put([
          [0, 1],
          [1, 0],
        ]),
      ),
    );
    if (!result.ok) throw new Error("Expected a preview");
    expect(result.preview.moves.every((move) => !move.landsInPast)).toBe(true);
  });

  describe("refusals", () => {
    it("refuses a list that loses a day", () => {
      // Pull to today, but nothing says where today's Push goes.
      expect(refusal(put([[0, 1]]))).toBe("not_a_permutation");
      expect(
        refusal(
          put([
            [0, 1],
            [1, 2],
          ]),
        ),
      ).toBe("not_a_permutation");
    });

    it("refuses a list that doubles a day", () => {
      expect(
        refusal(
          put([
            [0, 1],
            [1, 1],
          ]),
        ),
      ).toBe("not_a_permutation");
    });

    it("refuses a date named twice", () => {
      expect(
        refusal(
          put([
            [0, 1],
            [0, 0],
          ]),
        ),
      ).toBe("not_a_permutation");
    });

    it("refuses when nothing would change", () => {
      expect(
        refusal(
          put([
            [0, 0],
            [1, 1],
          ]),
        ),
      ).toBe("no_change");
      expect(refusal([])).toBe("no_change");
    });

    it("refuses when only rest days would move", () => {
      // Offsets 2 and 3 are both rest days: exchanging them changes nothing.
      expect(
        refusal(
          put([
            [2, 3],
            [3, 2],
          ]),
        ),
      ).toBe("no_change");
    });

    it("refuses a date outside the cycle", () => {
      expect(
        refusal([
          { date: dateAt(0), from: dateAt(11) },
          { date: dateAt(11), from: dateAt(0) },
        ]),
      ).toBe("outside_cycle");
      expect(
        refusal([
          { date: dateAt(0), from: dateAt(-1) },
          { date: dateAt(-1), from: dateAt(0) },
        ]),
      ).toBe("outside_cycle");
    });

    it("refuses a date before today", () => {
      expect(
        refusal(
          put([
            [1, 2],
            [2, 1],
          ]),
          { today: dateAt(2) },
        ),
      ).toBe("in_past");
      // Today itself is the first day that may move.
      const result = previewWorkoutDayReschedule(
        input(
          put([
            [2, 4],
            [4, 2],
          ]),
          { today: dateAt(2) },
        ),
      );
      expect(result.ok).toBe(true);
    });

    it("refuses to move a day that was trained, in either direction", () => {
      const trained = { trainedDayIds: ["day-1"] };
      // Moving the trained day away.
      expect(
        refusal(
          put([
            [1, 2],
            [2, 1],
          ]),
          trained,
        ),
      ).toBe("started_workout");
      // Moving another day onto the trained day's date.
      expect(
        refusal(
          put([
            [1, 4],
            [4, 1],
          ]),
          trained,
        ),
      ).toBe("started_workout");
    });

    it("lets a trained day stay where it is while others move", () => {
      const result = previewWorkoutDayReschedule(
        input(
          put([
            [0, 0],
            [1, 1],
            [2, 4],
            [4, 2],
          ]),
          { trainedDayIds: ["day-1"] },
        ),
      );
      expect(result.ok).toBe(true);
    });

    it("refuses a malformed or impossible date", () => {
      expect(
        refusal([
          { date: "2026-02-31", from: dateAt(1) },
          { date: dateAt(1), from: "2026-02-31" },
        ]),
      ).toBe("invalid_schedule");
      expect(
        refusal([
          { date: "tomorrow", from: dateAt(1) },
          { date: dateAt(1), from: "tomorrow" },
        ]),
      ).toBe("invalid_schedule");
    });

    it("refuses a schedule with a missing or repeated offset", () => {
      const broken = days(REAL_SHAPE).filter((day) => day.dayOffset !== 3);
      expect(
        refusal(
          put([
            [0, 1],
            [1, 0],
          ]),
          { days: broken },
        ),
      ).toBe("invalid_schedule");
    });

    it("refuses an unrecognised weekday in the profile", () => {
      expect(
        refusal(
          put([
            [0, 1],
            [1, 0],
          ]),
          { availableWeekdays: [7] },
        ),
      ).toBe("invalid_schedule");
    });
  });

  describe("cycle lengths", () => {
    // The bounds are the shared stored-cycle constants, so this follows whatever
    // widening they get rather than restating a number.
    const lengths = [STORED_CYCLE_MIN_DAYS, 14, STORED_CYCLE_MAX_DAYS];

    it.each(lengths)("reschedules a %i-day cycle", (length) => {
      const names = Array.from({ length }, (_, offset) =>
        offset % 3 === 2 ? null : `Workout ${String(offset)}`,
      );
      const last = length - 1;
      const result = previewWorkoutDayReschedule(
        input(
          put([
            [0, last],
            [last, 0],
          ]),
          { days: days(names) },
        ),
      );
      expect(result.ok).toBe(true);
    });

    it("refuses a schedule one day outside the bounds", () => {
      const names = (length: number) =>
        Array.from({ length }, (_, offset) => `Workout ${String(offset)}`);
      for (const length of [STORED_CYCLE_MIN_DAYS - 1, STORED_CYCLE_MAX_DAYS + 1]) {
        expect(
          refusal(
            put([
              [0, 1],
              [1, 0],
            ]),
            { days: days(names(length)) },
          ),
        ).toBe("invalid_schedule");
      }
    });
  });
});

describe("a catch-up", () => {
  // Today is offset 2 (Saturday the 17th), so offsets 0 and 1 have passed.
  const TODAY_OFFSET = 2;
  const names = ["Push", "Pull", "Legs", null, "Push", null, null] as const;
  const plan = (
    overrides: Partial<Parameters<typeof previewWorkoutDayReschedule>[0]> = {},
  ) =>
    input(
      put([
        [2, 1],
        [3, 2],
        [1, 3],
      ]),
      {
        today: dateAt(TODAY_OFFSET),
        days: days([...names, ...names]),
        ...overrides,
      },
    );

  it("refuses the same arrangement without saying it is a catch-up", () => {
    expect(previewWorkoutDayReschedule(plan())).toEqual({
      ok: false,
      reason: "in_past",
    });
  });

  it("lets the missed day arrive on today and a later day land on the missed date", () => {
    const result = previewWorkoutDayReschedule(plan({ catchUp: { missedOffset: 1 } }));
    if (!result.ok) throw new Error(result.reason);

    expect(
      result.preview.moves.map((move) => [move.name, move.fromOffset, move.toOffset]),
    ).toEqual([
      [null, 3, 1],
      ["Pull", 1, 2],
      ["Legs", 2, 3],
    ]);
    expect(result.preview.moves.some((move) => move.landsInPast)).toBe(false);
  });

  it("flags the workout that is sent back to the missed date when no rest day absorbed it", () => {
    const noRest = [
      "Push",
      "Pull",
      "Legs",
      "Push",
      "Pull",
      "Legs",
      "Push",
      "Pull",
      "Legs",
      "Push",
      "Pull",
    ];
    const result = previewWorkoutDayReschedule({
      startsOn: START,
      today: dateAt(9),
      days: days(noRest),
      availableWeekdays: EVERY_WEEKDAY,
      trainedDayIds: [],
      assignments: put([
        [9, 7],
        [10, 9],
        [7, 10],
      ]),
      catchUp: { missedOffset: 7 },
    });
    if (!result.ok) throw new Error(result.reason);

    expect(result.preview.moves.filter((move) => move.landsInPast)).toHaveLength(1);
    expect(result.preview.moves.find((move) => move.landsInPast)?.toDate).toBe(
      dateAt(7),
    );
  });

  it("does not ask for consent to train on today, or for a workout sent into the past", () => {
    // Only Mondays are training days; today (offset 2) is a Saturday.
    const result = previewWorkoutDayReschedule(
      plan({
        availableWeekdays: [1],
        catchUp: { missedOffset: 1 },
      }),
    );
    if (!result.ok) throw new Error(result.reason);

    // Legs lands on offset 3, a Sunday, so it still needs consent; the missed
    // day on today does not.
    expect(result.preview.unavailableDates).toEqual([dateAt(3)]);
  });

  it("still refuses any other move into or out of the past", () => {
    // The catch-up legs plus one more past date moved onto the missed date's neighbour.
    const extra = previewWorkoutDayReschedule(
      plan({
        assignments: put([
          [2, 1],
          [3, 2],
          [1, 3],
          [0, 0],
        ]),
        catchUp: { missedOffset: 1 },
      }),
    );
    expect(extra).toEqual({ ok: false, reason: "in_past" });

    const otherPast = previewWorkoutDayReschedule(
      plan({
        assignments: put([
          [0, 1],
          [1, 0],
        ]),
        catchUp: { missedOffset: 1 },
      }),
    );
    expect(otherPast).toEqual({ ok: false, reason: "invalid_schedule" });

    // A later day sent to a past date that is not the missed one.
    const wrongDate = previewWorkoutDayReschedule(
      plan({
        assignments: put([
          [2, 1],
          [3, 2],
          [1, 4],
          [0, 3],
          [4, 0],
        ]),
        catchUp: { missedOffset: 1 },
      }),
    );
    expect(wrongDate).toEqual({ ok: false, reason: "in_past" });
  });

  it("refuses a catch-up where the missed date is claimed twice, or by a day from the past", () => {
    // Two days both landing on the missed date.
    expect(
      previewWorkoutDayReschedule(
        plan({
          assignments: put([
            [2, 1],
            [1, 3],
            [1, 4],
            [3, 2],
            [4, 2],
          ]),
          catchUp: { missedOffset: 1 },
        }),
      ),
    ).toEqual({ ok: false, reason: "invalid_schedule" });

    // The missed date filled by an earlier skipped day instead of a later one.
    expect(
      previewWorkoutDayReschedule(
        plan({
          assignments: put([
            [2, 1],
            [1, 0],
            [0, 3],
            [3, 2],
          ]),
          catchUp: { missedOffset: 1 },
        }),
      ),
    ).toEqual({ ok: false, reason: "invalid_schedule" });
  });

  it("refuses a catch-up whose arrangement does not bring the missed day to today", () => {
    expect(
      previewWorkoutDayReschedule(
        plan({
          assignments: put([
            [3, 4],
            [4, 3],
          ]),
          catchUp: { missedOffset: 1 },
        }),
      ),
    ).toEqual({ ok: false, reason: "invalid_schedule" });
  });

  it("refuses a missed date that is today or later", () => {
    expect(
      previewWorkoutDayReschedule(
        plan({
          assignments: put([
            [3, 4],
            [4, 3],
          ]),
          catchUp: { missedOffset: 2 },
        }),
      ),
    ).toEqual({ ok: false, reason: "invalid_schedule" });
  });

  it("still refuses when a day it moves has been trained", () => {
    expect(
      previewWorkoutDayReschedule(
        plan({ trainedDayIds: ["day-2"], catchUp: { missedOffset: 1 } }),
      ),
    ).toEqual({ ok: false, reason: "started_workout" });
  });
});
