import { describe, expect, it } from "vitest";

import type { PlanDraftDay } from "@/domain/planning/contract";
import { layWeekOntoCycle } from "@/domain/planning/mirror-week";
import {
  dayNameKey,
  firstTrainingDayName,
  startWithDay,
} from "@/domain/planning/start-with-day";

/**
 * A plan opens on the session the lifter named by rotating the week's training
 * sessions around the days that train. What has to hold: the named session is on
 * the first training day, the rest follow in the order they had, rest days do not
 * move, and every week repeats the same sessions.
 */

const SQUAT = "00000000-0000-4000-8000-000000000001";

function training(dayOffset: number, name: string, groupId?: string): PlanDraftDay {
  return {
    dayOffset,
    name,
    isRest: false,
    exercises: [
      {
        groupId: groupId ?? null,
        exerciseId: SQUAT,
        allowedActionId: null,
        sets: 3,
        repMin: 5,
        repMax: 8,
        targetDurationSeconds: null,
        targetRir: 2,
        targetRpe: null,
        restSeconds: 150,
        progressionStrategy: "double_progression",
        sourceType: "established",
        explanation: name,
      },
    ],
    ...(groupId === undefined
      ? {}
      : {
          groups: [
            {
              id: groupId,
              kind: "superset" as const,
              label: "Legs",
              rounds: 3,
              restSecondsAfter: 60,
            },
          ],
        }),
  };
}

const rest = (dayOffset: number): PlanDraftDay => ({
  dayOffset,
  name: "Rest",
  isRest: true,
  exercises: [],
});

/** A Friday-first week of five sessions, as the push, pull, legs split lays it. */
function pushPullLegsWeek(): PlanDraftDay[] {
  return [
    training(0, "Push"),
    training(1, "Pull"),
    rest(2),
    training(3, "Legs", "d3-legs"),
    training(4, "Push"),
    training(5, "Pull"),
    rest(6),
  ];
}

const namesOf = (days: readonly PlanDraftDay[]) => days.map((day) => day.name);

describe("startWithDay", () => {
  it("puts the named session on the first training day and keeps rest days where they were", () => {
    const days = layWeekOntoCycle(pushPullLegsWeek(), 17);
    const result = startWithDay(days, "Legs");

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.days).toHaveLength(17);
    expect(namesOf(result.days.slice(0, 7))).toEqual([
      "Legs",
      "Push",
      "Rest",
      "Pull",
      "Push",
      "Pull",
      "Rest",
    ]);
    // Rest days are exactly where the layout had them, in every week.
    expect(result.days.map((day) => day.isRest)).toEqual(days.map((day) => day.isRest));
  });

  it("rotates the week's own order rather than reshuffling it", () => {
    const days = layWeekOntoCycle(pushPullLegsWeek(), 14);
    const result = startWithDay(days, "Pull");

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(namesOf(result.days.filter((day) => !day.isRest).slice(0, 5))).toEqual([
      "Pull",
      "Legs",
      "Push",
      "Pull",
      "Push",
    ]);
  });

  it("repeats the reordered week on every later date, with its own group ids", () => {
    const days = layWeekOntoCycle(pushPullLegsWeek(), 17);
    const result = startWithDay(days, "Legs");

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    for (let offset = 7; offset < 17; offset += 1) {
      const earlier = result.days[offset - 7] as PlanDraftDay;
      const day = result.days[offset] as PlanDraftDay;
      expect(day.name).toBe(earlier.name);
      expect(day.dayOffset).toBe(offset);
    }
    const ids = result.days.flatMap((day) => (day.groups ?? []).map((g) => g.id));
    expect(new Set(ids).size).toBe(ids.length);
    // The leg day's superset moved with it, and its rows still point at it.
    const legs = result.days[0] as PlanDraftDay;
    expect(legs.groups?.map((group) => group.id)).toEqual(["d3-legs"]);
    expect(legs.exercises.map((row) => row.groupId)).toEqual(["d3-legs"]);
  });

  it("returns the days untouched when the named session already opens the plan", () => {
    const days = layWeekOntoCycle(pushPullLegsWeek(), 14);
    const result = startWithDay(days, "Push");

    expect(result).toEqual({ ok: true, days });
    if (result.ok) expect(result.days).toBe(days);
  });

  it("matches the name trimmed and without regard to case", () => {
    const days = layWeekOntoCycle(pushPullLegsWeek(), 14);
    const result = startWithDay(days, "  lEgS ");

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.days[0]?.name).toBe("Legs");
  });

  it("finds the session under the planner's own name for it", () => {
    const week = [
      training(0, "Chest & Triceps"),
      training(1, "Back & Biceps"),
      rest(2),
      training(3, "Legs A: Sumo Deadlift & Squat"),
      training(4, "Shoulders"),
      rest(5),
      training(6, "Leg Day"),
    ];
    const days = layWeekOntoCycle(week, 14);

    const legs = startWithDay(days, "Legs");
    expect(legs.ok).toBe(true);
    if (legs.ok) expect(legs.days[0]?.name).toBe("Legs A: Sumo Deadlift & Squat");

    const leg = startWithDay(days, "leg day");
    expect(leg.ok).toBe(true);
    if (leg.ok) expect(leg.days[0]?.name).toBe("Leg Day");
  });

  it("prefers the same name, then a name that opens with it, over one that only carries it", () => {
    const week = [
      training(0, "Lower Body (Legs)"),
      training(1, "Legs B"),
      rest(2),
      training(3, "Upper"),
      training(4, "Legs"),
      rest(5),
      rest(6),
    ];
    const days = layWeekOntoCycle(week, 14);

    const exact = startWithDay(days, "Legs");
    expect(exact.ok).toBe(true);
    if (exact.ok) expect(exact.days[0]?.name).toBe("Legs");

    const withoutExact = week.map((day) =>
      day.name === "Legs" ? rest(day.dayOffset) : day,
    );
    const opening = startWithDay(layWeekOntoCycle(withoutExact, 14), "Legs");
    expect(opening.ok).toBe(true);
    if (opening.ok) expect(opening.days[0]?.name).toBe("Legs B");
  });

  it("does not take part of a word for the name", () => {
    const week = [
      training(0, "Pushups & Core"),
      training(1, "Pull"),
      rest(2),
      training(3, "Legs"),
      rest(4),
      rest(5),
      rest(6),
    ];

    expect(startWithDay(layWeekOntoCycle(week, 14), "Push")).toEqual({
      ok: false,
      firstDayName: "Pushups & Core",
    });

    const hyphenated = week.map((day) =>
      day.name === "Pushups & Core" ? { ...day, name: "Push-ups & Core" } : day,
    );
    expect(startWithDay(layWeekOntoCycle(hyphenated, 14), "Push")).toEqual({
      ok: false,
      firstDayName: "Push-ups & Core",
    });
  });

  it('looks past filler such as "Day" in the name asked for', () => {
    const week = [
      training(0, "Upper"),
      training(1, "Legs A: Sumo Deadlift & Squat"),
      rest(2),
      training(3, "Upper"),
      training(4, "Legs B"),
      rest(5),
      rest(6),
    ];

    const result = startWithDay(layWeekOntoCycle(week, 14), "Leg Day");

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.days[0]?.name).toBe("Legs A: Sumo Deadlift & Squat");
  });

  it("opens on the first training day by offset when the plan starts on a rest day", () => {
    const week = [
      rest(0),
      training(1, "Upper"),
      training(2, "Lower"),
      rest(3),
      training(4, "Upper"),
      training(5, "Lower"),
      rest(6),
    ];
    const result = startWithDay(layWeekOntoCycle(week, 14), "Lower");

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(namesOf(result.days.slice(0, 7))).toEqual([
      "Rest",
      "Lower",
      "Upper",
      "Rest",
      "Lower",
      "Upper",
      "Rest",
    ]);
  });

  it("reports the day the plan opens on when no day carries the name", () => {
    const days = layWeekOntoCycle(pushPullLegsWeek(), 14);

    expect(startWithDay(days, "Arms")).toEqual({ ok: false, firstDayName: "Push" });
  });

  it("never matches a rest day", () => {
    const days = layWeekOntoCycle(pushPullLegsWeek(), 14);

    expect(startWithDay(days, "Rest")).toEqual({ ok: false, firstDayName: "Push" });
  });

  it("reports no day at all for a plan that never trains", () => {
    const days = layWeekOntoCycle(
      [0, 1, 2, 3, 4, 5, 6].map((offset) => rest(offset)),
      14,
    );

    expect(startWithDay(days, "Legs")).toEqual({ ok: false, firstDayName: null });
  });

  it("declines a plan that is not laid out from a whole week", () => {
    const days = pushPullLegsWeek().slice(0, 5);

    expect(startWithDay(days, "Legs")).toEqual({ ok: false, firstDayName: "Push" });
  });
});

describe("day names", () => {
  it("compares trimmed and lower-cased", () => {
    expect(dayNameKey("  Full Body A ")).toBe("full body a");
  });

  it("reads the first training day by offset", () => {
    expect(firstTrainingDayName(pushPullLegsWeek().reverse())).toBe("Push");
    expect(firstTrainingDayName([rest(0)])).toBeNull();
  });
});
