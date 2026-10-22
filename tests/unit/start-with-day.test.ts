import { describe, expect, it } from "vitest";

import type { PlanDraftDay } from "@/domain/planning/contract";
import { layWeekOntoCycle } from "@/domain/planning/mirror-week";
import {
  dayNameKey,
  firstTrainingDayName,
  isGenericDayName,
  startWithDay,
  withoutVariantToken,
} from "@/domain/planning/start-with-day";
import type { DayKind } from "@/domain/planning/muscle-coverage";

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

/**
 * A rewrite of the days still ahead opens part way through the cycle. The week is
 * laid across the cycle by weekday, so the order opens on the weekday of the
 * first replaced training offset, and the same session sits on that weekday in
 * every week.
 */
describe("startWithDay from an offset", () => {
  /** Friday-first: Pull, Legs and Push, three rest days, then Thursday's Upper. */
  const week = () => [
    training(0, "Pull A"),
    training(1, "Legs A"),
    training(2, "Push A"),
    rest(3),
    rest(4),
    rest(5),
    training(6, "Upper"),
  ];
  const laid = () => layWeekOntoCycle(week(), 17);

  it("gives the named session to the first training day from the offset, the rest following in the planner's order", () => {
    const result = startWithDay(laid(), "Pull", 6);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Thursday, then Friday on, wrapping round the week.
    expect(namesOf(result.days.slice(0, 7))).toEqual([
      "Legs A",
      "Push A",
      "Upper",
      "Rest",
      "Rest",
      "Rest",
      "Pull A",
    ]);
    // Every later week repeats it, with rest days where they always were.
    expect(namesOf(result.days.slice(7, 14))).toEqual(namesOf(result.days.slice(0, 7)));
    expect(result.days.map((day) => day.isRest)).toEqual(
      laid().map((day) => day.isRest),
    );
    const ids = result.days.flatMap((day) => (day.groups ?? []).map((g) => g.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("reads an offset a week later as the same weekday", () => {
    const early = startWithDay(laid(), "Pull", 6);
    const later = startWithDay(laid(), "Pull", 13);

    expect(early.ok && later.ok).toBe(true);
    if (early.ok && later.ok) expect(namesOf(later.days)).toEqual(namesOf(early.days));
  });

  it("opens on the next training day when the offset is a rest day, wrapping to the week's first", () => {
    const fromRest = startWithDay(laid(), "Pull", 3);
    const fromTraining = startWithDay(laid(), "Pull", 6);
    expect(fromRest.ok && fromTraining.ok).toBe(true);
    if (fromRest.ok && fromTraining.ok)
      expect(namesOf(fromRest.days)).toEqual(namesOf(fromTraining.days));

    const wrapped = layWeekOntoCycle(
      [
        training(0, "Pull A"),
        training(1, "Legs A"),
        training(2, "Push A"),
        rest(3),
        rest(4),
        rest(5),
        rest(6),
      ],
      14,
    );
    const result = startWithDay(wrapped, "Push", 5);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.days[0]?.name).toBe("Push A");
  });

  it("leaves the days alone when the session already opens the order, however the others sit", () => {
    const days = laid();
    const result = startWithDay(days, "Upper", 6);

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.days).toBe(days);

    // Two equally close sessions: the one on the opening day is not moved for
    // the earlier one in the week.
    const twice = layWeekOntoCycle(
      [
        training(0, "Pull A"),
        training(1, "Legs A"),
        rest(2),
        rest(3),
        rest(4),
        rest(5),
        training(6, "Pull B"),
      ],
      14,
    );
    const pull = startWithDay(twice, "Pull", 6);
    expect(pull.ok).toBe(true);
    if (pull.ok) expect(pull.days).toBe(twice);
  });

  it("reports the session on the first training day from the offset when nothing matches", () => {
    expect(startWithDay(laid(), "Arms", 6)).toEqual({
      ok: false,
      firstDayName: "Upper",
    });
    // The first one at or after the offset, by offset in the cycle.
    expect(startWithDay(laid(), "Arms", 7)).toEqual({
      ok: false,
      firstDayName: "Pull A",
    });
  });
});

describe("isGenericDayName", () => {
  it("is true for a name that says no session, in any case", () => {
    for (const name of ["Day", "day", " WORKOUT ", "Session"])
      expect(isGenericDayName(name), name).toBe(true);
  });

  it("is false for a name of a session", () => {
    for (const name of ["Pull", "Day 1", "Leg Day", ""])
      expect(isGenericDayName(name), name).toBe(false);
  });
});

describe("withoutVariantToken", () => {
  it("drops a trailing one-letter or number token", () => {
    expect(withoutVariantToken("Pull A")).toBe("Pull");
    expect(withoutVariantToken("Legs 2")).toBe("Legs");
    expect(withoutVariantToken("Upper Body B")).toBe("Upper Body");
    expect(withoutVariantToken("  Push  b ")).toBe("Push");
  });

  it("leaves a name with no such token, or nothing but one", () => {
    expect(withoutVariantToken("Pull")).toBeNull();
    expect(withoutVariantToken("Upper Body")).toBeNull();
    expect(withoutVariantToken("A")).toBeNull();
    expect(withoutVariantToken("Day 123")).toBeNull();
  });
});

describe("startWithDay for a name the planner was never shown", () => {
  /** Friday-first, as the planner wrote it: no variant letters, one session named its own way. */
  const week = () => [
    training(0, "Pull"),
    training(1, "Legs"),
    training(2, "Back & Biceps"),
    rest(3),
    rest(4),
    rest(5),
    training(6, "Push"),
  ];
  const laid = () => layWeekOntoCycle(week(), 17);
  const kinds: Record<string, DayKind> = {
    Pull: "pull",
    Legs: "legs",
    "Back & Biceps": "pull",
    Push: "push",
  };
  const kind = (wanted: DayKind) => ({
    kind: { wanted, of: (day: PlanDraftDay) => kinds[day.name] ?? null },
  });

  it("does not look past the name without fallbacks", () => {
    expect(startWithDay(laid(), "Pull A", 6)).toMatchObject({ ok: false });
  });

  it("finds the session by the name without its variant token", () => {
    const result = startWithDay(laid(), "Pull A", 6, {});

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.days[6]?.name).toBe("Pull");
  });

  it("prefers a session that carries the whole name to one found without the token", () => {
    const days = layWeekOntoCycle(
      [
        training(0, "Pull"),
        training(1, "Pull B"),
        rest(2),
        rest(3),
        rest(4),
        rest(5),
        training(6, "Push"),
      ],
      14,
    );

    const result = startWithDay(days, "Pull B", 6, {});

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.days[6]?.name).toBe("Pull B");
  });

  it("finds the first session of the same kind when no name matches", () => {
    const result = startWithDay(laid(), "Chest and Back A", 6, kind("pull"));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // From Thursday on, wrapping round the week: Push, then Pull.
    expect(result.days[6]?.name).toBe("Pull");
  });

  it("takes the first of the kind from the opening day, not the first of the week", () => {
    const result = startWithDay(laid(), "Anything", 2, kind("pull"));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Offset 2 is the first training day at or after it: Back & Biceps is a pull.
    expect(result.days[2]?.name).toBe("Back & Biceps");
  });

  it("reports the miss when neither the name nor the kind finds a session", () => {
    const result = startWithDay(laid(), "Mobility", 6, {
      kind: { wanted: "legs", of: () => null },
    });

    expect(result).toEqual({ ok: false, firstDayName: "Push" });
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

  it("reads the first training day at or after an offset", () => {
    const days = layWeekOntoCycle(pushPullLegsWeek(), 14);
    expect(firstTrainingDayName(days, 2)).toBe("Legs");
    expect(firstTrainingDayName(days, 6)).toBe("Push");
    expect(firstTrainingDayName(days, 14)).toBeNull();
  });
});
