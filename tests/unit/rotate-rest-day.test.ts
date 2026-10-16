import { describe, expect, it } from "vitest";
import { previewRestDayRotation } from "@/domain/planning/rotate-rest-day";

type Day = { id: string; dayOffset: number; name: string | null; isRest: boolean };
const START = "2026-09-07";
const EVERY_WEEKDAY = [0, 1, 2, 3, 4, 5, 6];

function daysWithWorkouts(offsets: number[], length = 14): Day[] {
  return Array.from({ length }, (_, dayOffset) => ({
    id: `day-${dayOffset}`,
    dayOffset,
    name: dayOffset === 0 ? null : `Workout ${dayOffset}`,
    isRest: !offsets.includes(dayOffset),
  }));
}

function dateAt(offset: number, startsOn = START) {
  const date = new Date(`${startsOn}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

function input(days = daysWithWorkouts([0, 1, 3, 7, 8, 10])) {
  return {
    startsOn: START,
    today: START,
    days,
    availableWeekdays: EVERY_WEEKDAY,
    trainedDayIds: [] as string[],
  };
}

describe("same-week rest-day rotation", () => {
  const positions = [0, 7].flatMap((weekStart) =>
    Array.from({ length: 7 }, (_, position) => ({ weekStart, position })),
  );

  it.each(positions)(
    "uses the nearest future rest at week $weekStart position $position",
    ({ weekStart, position }) => {
      const todayOffset = weekStart + position;
      const days = daysWithWorkouts(
        Array.from({ length: 14 }, (_, offset) => offset).filter(
          (offset) => offset !== todayOffset + 1 && offset !== todayOffset + 3,
        ),
      );
      const result = previewRestDayRotation({
        ...input(days),
        today: dateAt(todayOffset),
      });
      if (position === 6) {
        expect(result).toEqual({ ok: false, reason: "no_future_rest" });
        return;
      }
      expect(result).toMatchObject({
        ok: true,
        preview: {
          today: dateAt(todayOffset),
          weekStartOffset: weekStart,
          restDayId: `day-${todayOffset + 1}`,
        },
      });
      if (!result.ok) throw new Error("Expected a rotation preview");
      expect(result.preview.moves).toHaveLength(2);
      expect(result.preview.moves).toEqual(
        expect.arrayContaining([
          {
            workoutDayId: `day-${todayOffset}`,
            name: days[todayOffset]!.name,
            isRest: false,
            fromOffset: todayOffset,
            toOffset: todayOffset + 1,
            fromDate: dateAt(todayOffset),
            toDate: dateAt(todayOffset + 1),
          },
          {
            workoutDayId: `day-${todayOffset + 1}`,
            name: days[todayOffset + 1]!.name,
            isRest: true,
            fromOffset: todayOffset + 1,
            toOffset: todayOffset,
            fromDate: dateAt(todayOffset + 1),
            toDate: dateAt(todayOffset),
          },
        ]),
      );
    },
  );

  it.each([2, 3, 4, 5, 6, 7])(
    "preserves all schedule identities and workout order at weekly frequency %i",
    (frequency) => {
      const days = daysWithWorkouts(
        Array.from({ length: 14 }, (_, offset) => offset).filter(
          (offset) => offset % 7 < frequency,
        ),
      );
      for (let todayOffset = 0; todayOffset < 14; todayOffset += 1) {
        const before = structuredClone(days);
        const result = previewRestDayRotation({
          ...input(days),
          today: dateAt(todayOffset),
        });
        expect(days).toEqual(before);
        if (todayOffset % 7 >= frequency) {
          expect(result).toEqual({ ok: false, reason: "already_rest" });
          continue;
        }
        if (frequency === 7) {
          expect(result).toEqual({ ok: false, reason: "no_future_rest" });
          continue;
        }
        if (!result.ok) throw new Error(`Expected a rotation for day ${todayOffset}`);
        const weekStart = todayOffset < 7 ? 0 : 7;
        const restOffset = weekStart + frequency;
        const expectedOrder = [...days];
        const [rest] = expectedOrder.splice(restOffset, 1);
        expectedOrder.splice(todayOffset, 0, rest!);
        const destinations = new Map(
          result.preview.moves.map((move) => [move.workoutDayId, move.toOffset]),
        );
        const rotated = days
          .map((day) => ({
            ...day,
            dayOffset: destinations.get(day.id) ?? day.dayOffset,
          }))
          .sort((a, b) => a.dayOffset - b.dayOffset);
        expect(rotated.map((day) => day.id)).toEqual(
          expectedOrder.map((day) => day.id),
        );
        expect(rotated.map((day) => day.dayOffset)).toEqual(
          Array.from({ length: 14 }, (_, offset) => offset),
        );
        expect(rotated.filter((day) => !day.isRest).map((day) => day.id)).toEqual(
          days.filter((day) => !day.isRest).map((day) => day.id),
        );
        expect(rotated.filter((day) => !day.isRest)).toHaveLength(frequency * 2);
        expect(result.preview.moves).toHaveLength(restOffset - todayOffset + 1);
        for (const move of result.preview.moves) {
          expect(move.fromOffset).toBeGreaterThanOrEqual(weekStart);
          expect(move.toOffset).toBeLessThan(weekStart + 7);
          expect(move.fromDate).toBe(dateAt(move.fromOffset));
          expect(move.toDate).toBe(dateAt(move.toOffset));
        }
      }
    },
  );

  it("reports every consecutive workout run, including neighbors across the week boundary", () => {
    const result = previewRestDayRotation({
      ...input(daysWithWorkouts([0, 1, 4, 5, 7, 8, 12, 13])),
      today: dateAt(4),
    });
    if (!result.ok) throw new Error("Expected a rotation preview");
    expect(result.preview.consecutiveWorkouts).toEqual([
      {
        startsOn: dateAt(0),
        endsOn: dateAt(1),
        days: 2,
        workoutDayIds: ["day-0", "day-1"],
      },
      {
        startsOn: dateAt(5),
        endsOn: dateAt(8),
        days: 4,
        workoutDayIds: ["day-4", "day-5", "day-7", "day-8"],
      },
      {
        startsOn: dateAt(12),
        endsOn: dateAt(13),
        days: 2,
        workoutDayIds: ["day-12", "day-13"],
      },
    ]);
  });

  it("lists all moved workouts on unavailable dates without changing recurring availability", () => {
    const availableWeekdays = [1];
    const request = { ...input(), availableWeekdays };
    const result = previewRestDayRotation(request);
    if (!result.ok) throw new Error("Expected a preview with availability exceptions");
    expect(result.preview.unavailableDates).toEqual(["2026-09-08", "2026-09-09"]);
    expect(availableWeekdays).toEqual([1]);
  });

  it("does not flag the moved rest day as an unavailable workout", () => {
    const result = previewRestDayRotation({ ...input(), availableWeekdays: [2, 3] });
    if (!result.ok) throw new Error("Expected a rotation preview");
    expect(result.preview.unavailableDates).toEqual([]);
  });

  it.each(["2026-03-07", "2026-10-31", "2028-02-28", "2026-12-31"])(
    "uses consecutive calendar dates across DST and boundaries from %s",
    (startsOn) => {
      const result = previewRestDayRotation({ ...input(), startsOn, today: startsOn });
      if (!result.ok) throw new Error("Expected a rotation preview");
      expect(
        result.preview.moves.map((move) => ({ from: move.fromDate, to: move.toDate })),
      ).toEqual(
        expect.arrayContaining([
          { from: startsOn, to: dateAt(1, startsOn) },
          { from: dateAt(1, startsOn), to: dateAt(2, startsOn) },
          { from: dateAt(2, startsOn), to: startsOn },
        ]),
      );
    },
  );

  it.each(["day-0", "day-1", "day-2"])(
    "rejects any affected started day: %s",
    (trainedDayId) => {
      expect(
        previewRestDayRotation({ ...input(), trainedDayIds: [trainedDayId] }),
      ).toEqual({ ok: false, reason: "started_workout" });
    },
  );

  it("allows started workouts outside the affected range and preserves unsorted input", () => {
    const days = input().days.reverse();
    const before = structuredClone(days);
    expect(
      previewRestDayRotation({ ...input(days), trainedDayIds: ["day-3", "day-8"] }),
    ).toMatchObject({ ok: true });
    expect(days).toEqual(before);
  });

  it.each([dateAt(-1), dateAt(14)])(
    "rejects a requested day outside the cycle: %s",
    (today) => {
      expect(previewRestDayRotation({ ...input(), today })).toEqual({
        ok: false,
        reason: "outside_cycle",
      });
    },
  );

  it("does not borrow a rest day from the next plan week", () => {
    expect(
      previewRestDayRotation({
        ...input(daysWithWorkouts([0, 1, 2, 3, 4, 5, 6])),
        today: dateAt(5),
      }),
    ).toEqual({ ok: false, reason: "no_future_rest" });
  });

  it.each([
    { startsOn: "2026-02-30" },
    { today: "not-a-date" },
    // Shorter than any stored cycle, and longer than any.
    { days: input().days.slice(0, 10) },
    { days: daysWithWorkouts([0, 1, 3], 29) },
    {
      days: [...input().days, { id: "extra", dayOffset: 15, name: null, isRest: true }],
    },
    {
      days: input().days.map((day) => ({
        ...day,
        dayOffset: day.dayOffset === 13 ? 12 : day.dayOffset,
      })),
    },
    {
      days: input().days.map((day) => ({
        ...day,
        id: day.dayOffset === 13 ? "day-0" : day.id,
      })),
    },
    {
      days: input().days.map((day) => ({
        ...day,
        dayOffset: day.dayOffset === 13 ? 0.5 : day.dayOffset,
      })),
    },
    {
      days: input().days.map((day) => ({
        ...day,
        dayOffset: day.dayOffset === 13 ? -1 : day.dayOffset,
      })),
    },
  ])("rejects malformed calendars or schedules (%#)", (overrides) => {
    expect(previewRestDayRotation({ ...input(), ...overrides })).toEqual({
      ok: false,
      reason: "invalid_schedule",
    });
  });
});

describe("rest-day rotation on a first cycle's length", () => {
  // Wednesday: a twelve-day first cycle, a five-day lead-in week (offsets 0-4,
  // Wednesday to Sunday) and one full week (5-11).
  const WEDNESDAY = "2026-09-09";
  // Friday: seventeen days, a three-day lead-in (0-2) and two full weeks.
  const FRIDAY = "2026-09-11";

  function firstCycle(startsOn: string, length: number, workouts: number[]) {
    return {
      startsOn,
      days: daysWithWorkouts(workouts, length),
      availableWeekdays: EVERY_WEEKDAY,
      trainedDayIds: [] as string[],
    };
  }

  it("keeps the lead-in Friday's rest day inside its short week", () => {
    const result = previewRestDayRotation({
      ...firstCycle(WEDNESDAY, 12, [0, 2, 3, 5, 7, 9]),
      today: dateAt(2, WEDNESDAY),
    });
    expect(result).toMatchObject({
      ok: true,
      preview: { weekStartOffset: 0, restDayId: "day-4" },
    });
  });

  it("does not borrow the Monday after the lead-in week", () => {
    expect(
      previewRestDayRotation({
        ...firstCycle(WEDNESDAY, 12, [0, 1, 2, 3, 4, 5, 7, 9]),
        today: dateAt(3, WEDNESDAY),
      }),
    ).toEqual({ ok: false, reason: "no_future_rest" });
  });

  it("counts the full week from its Monday", () => {
    expect(
      previewRestDayRotation({
        ...firstCycle(WEDNESDAY, 12, [0, 2, 5, 7, 9]),
        today: dateAt(5, WEDNESDAY),
      }),
    ).toMatchObject({ ok: true, preview: { weekStartOffset: 5, restDayId: "day-6" } });
  });

  it("uses a seventeen-day cycle's last week, which ends on its own last date", () => {
    expect(
      previewRestDayRotation({
        ...firstCycle(FRIDAY, 17, [0, 3, 5, 10, 11, 12, 14]),
        today: dateAt(14, FRIDAY),
      }),
    ).toMatchObject({
      ok: true,
      preview: { weekStartOffset: 10, restDayId: "day-15" },
    });
  });

  it("keeps a nineteen-day cycle's lead-in week to its five days", () => {
    // Wednesday 9 September to Sunday 27 September: offsets 0-4 lead in, 5-11
    // and 12-18 are the full weeks.
    expect(
      previewRestDayRotation({
        ...firstCycle(WEDNESDAY, 19, [0, 2, 3, 12, 14, 16]),
        today: dateAt(2, WEDNESDAY),
      }),
    ).toMatchObject({
      ok: true,
      preview: { weekStartOffset: 0, restDayId: "day-4" },
    });
    expect(
      previewRestDayRotation({
        ...firstCycle(WEDNESDAY, 19, [0, 2, 3, 12, 14, 16]),
        today: dateAt(16, WEDNESDAY),
      }),
    ).toMatchObject({
      ok: true,
      preview: { weekStartOffset: 12, restDayId: "day-17" },
    });
  });

  it("rotates inside a twenty-eight-day cycle and refuses one day longer", () => {
    const workouts = [0, 2, 3, 12, 14, 24, 26];
    expect(
      previewRestDayRotation({
        ...firstCycle(START, 28, workouts),
        today: dateAt(24),
      }),
    ).toMatchObject({
      ok: true,
      preview: { weekStartOffset: 21, restDayId: "day-25" },
    });
    expect(
      previewRestDayRotation({
        ...firstCycle(START, 29, workouts),
        today: dateAt(24),
      }),
    ).toEqual({ ok: false, reason: "invalid_schedule" });
  });

  it.each([
    { startsOn: WEDNESDAY, length: 12 },
    { startsOn: WEDNESDAY, length: 19 },
    { startsOn: FRIDAY, length: 17 },
  ])("refuses the day after a $length-day cycle ends", ({ startsOn, length }) => {
    expect(
      previewRestDayRotation({
        ...firstCycle(startsOn, length, [0]),
        today: dateAt(length, startsOn),
      }),
    ).toEqual({ ok: false, reason: "outside_cycle" });
  });
});
