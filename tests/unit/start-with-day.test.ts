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
