import { describe, expect, it } from "vitest";

import {
  addDays,
  limitToEditWindow,
  remainingCycleDays,
} from "@/lib/coach/plan-window";
import type { CoachActionOffer, CoachEditLimit } from "@/server/ai/gateway/types";
import { buildCoachMessages } from "@/server/ai/prompts/coach-v1";
import {
  OFFER_LEGEND_START,
  offeredAddition,
  offeredCatchUpDate,
  offeredRescheduleDates,
  offeredTargetOptionId,
} from "../../e2e/support/coach-offers.mjs";
import {
  COACH_OPTION_ID,
  COACH_TODAY,
  COACH_PLANNED_EXERCISE_ID,
  COACH_REPLACEMENT_ID,
  coachReplyInput,
} from "../fixtures/coach-reply-input";

/**
 * The model stub's reading of the coach prompt (e2e/support/coach-offers.mjs),
 * held to prompts the real builder writes.
 *
 * The stub may not import from `src/`, so this is where a change to the offers
 * format meets the parser: here, as a failing unit test, rather than as a
 * browser journey waiting a minute for a proposal that never comes.
 */

/** The prompt as the stub receives it: every message's text, joined. */
function promptFor(offers: CoachActionOffer[]): string {
  return buildCoachMessages(coachReplyInput({ offers }))
    .map((message) => message.content)
    .join("\n");
}

const SECOND_ROW_ID = "0192f2c2-9f3a-7000-8000-00000000a002";

function targetOption(
  optionId: string,
  plannedExerciseId: string,
  mode: "keep" | "prescribed",
): CoachActionOffer {
  return {
    kind: "target_option",
    optionId,
    plannedExerciseId,
    exerciseName: "Barbell Back Squat",
    dayOffset: 0,
    mode,
    summary: "3 × 5–8 at 60 kg",
  };
}

describe("offeredTargetOptionId", () => {
  it("reads the option id from the fixture prompt the real builder writes", () => {
    const prompt = buildCoachMessages(coachReplyInput())
      .map((message) => message.content)
      .join("\n");

    expect(offeredTargetOptionId(prompt)).toBe(COACH_OPTION_ID);
  });

  it("takes the first option in row order, skipping rows with none", () => {
    const prompt = promptFor([
      {
        kind: "substitute",
        plannedExerciseId: SECOND_ROW_ID,
        exerciseName: "Romanian Deadlift",
        dayOffset: 1,
        candidates: [{ exerciseId: COACH_REPLACEMENT_ID, name: "Good Morning" }],
      },
      targetOption("opt-keep-first", COACH_PLANNED_EXERCISE_ID, "keep"),
      targetOption("opt-prescribed-second", COACH_PLANNED_EXERCISE_ID, "prescribed"),
    ]);

    expect(offeredTargetOptionId(prompt)).toBe("opt-keep-first");
  });

  it("takes the first option of the mode asked for", () => {
    const prompt = promptFor([
      targetOption("opt-keep-first", COACH_PLANNED_EXERCISE_ID, "keep"),
      targetOption("opt-prescribed-second", COACH_PLANNED_EXERCISE_ID, "prescribed"),
    ]);

    expect(offeredTargetOptionId(prompt, "prescribed")).toBe("opt-prescribed-second");
    expect(offeredTargetOptionId(prompt, "keep")).toBe("opt-keep-first");
  });

  it("throws when no option of the mode asked for was offered", () => {
    const prompt = promptFor([
      targetOption("opt-keep-first", COACH_PLANNED_EXERCISE_ID, "keep"),
    ]);

    expect(() => offeredTargetOptionId(prompt, "prescribed")).toThrow(
      /no prescribed target option/,
    );
  });

  it("reads past a user message that quotes the no-offers line", () => {
    const prompt = buildCoachMessages(
      coachReplyInput({ message: "What does\nOffered actions: none.\nmean?" }),
    )
      .map((message) => message.content)
      .join("\n");

    expect(prompt.split("\n")).toContain("Offered actions: none.");
    expect(offeredTargetOptionId(prompt)).toBe(COACH_OPTION_ID);
  });

  it("throws when the prompt offers nothing at all", () => {
    expect(() => offeredTargetOptionId(promptFor([]))).toThrow(
      /offered no actions at all/,
    );
  });

  it("throws when the offers carry no target option", () => {
    const prompt = promptFor([{ kind: "rest_today", available: true, reason: null }]);

    expect(() => offeredTargetOptionId(prompt)).toThrow(/no target option/);
  });

  it("throws when the offers legend is missing", () => {
    const prompt = promptFor([
      targetOption(COACH_OPTION_ID, COACH_PLANNED_EXERCISE_ID, "keep"),
    ]).replace(OFFER_LEGEND_START, "Offers:");

    expect(() => offeredTargetOptionId(prompt)).toThrow(/prompt format changed/);
  });

  it("throws when the offers object is not JSON", () => {
    const prompt = promptFor([
      targetOption(COACH_OPTION_ID, COACH_PLANNED_EXERCISE_ID, "keep"),
    ]).replace('{"controls":', '{"controls";');

    expect(() => offeredTargetOptionId(prompt)).toThrow(/not JSON/);
  });

  it("throws when a target option is malformed", () => {
    const prompt = promptFor([
      targetOption(COACH_OPTION_ID, COACH_PLANNED_EXERCISE_ID, "keep"),
    ]).replace(`["${COACH_OPTION_ID}",`, "[42,");

    expect(() => offeredTargetOptionId(prompt)).toThrow(/malformed target option/);
  });
});

describe("offeredRescheduleDates", () => {
  const dates = (...offsets: number[]) =>
    offsets.map((offset) => ({
      date: addDays(COACH_TODAY, offset),
      name: "Full body A",
      isRest: false,
    }));
  const swap = (eligibleDates: ReturnType<typeof dates>): CoachActionOffer => ({
    kind: "swap_days",
    available: true,
    reason: null,
    eligibleDates,
    trainedDates: [],
  });
  const reschedule = (
    eligibleDates: ReturnType<typeof dates>,
    overrides: Partial<Extract<CoachActionOffer, { kind: "reschedule_days" }>> = {},
  ): CoachActionOffer => ({
    kind: "reschedule_days",
    available: true,
    reason: null,
    eligibleDates,
    trainedDates: [],
    ...overrides,
  });

  it("reads the swap's dates from today on when the two are offered together", () => {
    const prompt = promptFor([swap(dates(-1, 0, 1, 2)), reschedule(dates(0, 1, 2))]);

    expect(offeredRescheduleDates(prompt)).toEqual([
      COACH_TODAY,
      addDays(COACH_TODAY, 1),
      addDays(COACH_TODAY, 2),
    ]);
  });

  it("reads the reschedule's own dates when no swap is offered beside it", () => {
    const prompt = promptFor([
      reschedule(dates(0, 1, 2), { trainedDates: [addDays(COACH_TODAY, 1)] }),
    ]);

    expect(offeredRescheduleDates(prompt)).toEqual([
      COACH_TODAY,
      addDays(COACH_TODAY, 2),
    ]);
  });

  it("throws when there is no reschedule, or it is not available", () => {
    expect(() => offeredRescheduleDates(promptFor([swap(dates(0, 1))]))).toThrow(
      /offered no reschedule/,
    );
    expect(() =>
      offeredRescheduleDates(
        promptFor([reschedule([], { available: false, reason: "Nothing to move." })]),
      ),
    ).toThrow(/unavailable/);
  });
});

describe("offeredCatchUpDate", () => {
  const catchUp = (
    overrides: Partial<Extract<CoachActionOffer, { kind: "catch_up_day" }>> = {},
  ): CoachActionOffer => ({
    kind: "catch_up_day",
    available: true,
    reason: null,
    missed: [
      { date: addDays(COACH_TODAY, -1), name: "Pull" },
      { date: addDays(COACH_TODAY, -2), name: "Push" },
    ],
    ...overrides,
  });

  it("reads the most recent skipped day the prompt lists", () => {
    expect(offeredCatchUpDate(promptFor([catchUp()]))).toBe(addDays(COACH_TODAY, -1));
  });

  it("throws when there is no catch-up, it is closed, or it lists no day", () => {
    expect(() =>
      offeredCatchUpDate(promptFor([targetOption("a", "b", "keep")])),
    ).toThrow(/offered no catch-up/);
    expect(() =>
      offeredCatchUpDate(
        promptFor([catchUp({ available: false, reason: "Workout open.", missed: [] })]),
      ),
    ).toThrow(/unavailable/);
    expect(() => offeredCatchUpDate(promptFor([catchUp({ missed: [] })]))).toThrow(
      /lists no skipped day/,
    );
  });
});

/**
 * What the coach is offered to edit, and what it is shown of the plan, is
 * bounded by the day: edits reach a week ahead, and earlier days are the
 * history's to tell.
 */

const START = "2026-10-05";
const CYCLE = { status: "active", startsOn: START, endsOn: addDays(START, 13) };

const offerOn = (dayOffset: number): CoachActionOffer => ({
  kind: "target_option",
  optionId: `opt-${String(dayOffset)}`,
  plannedExerciseId: `row-${String(dayOffset)}`,
  exerciseName: "Barbell Back Squat",
  dayOffset,
  mode: "keep",
  summary: "3 sets",
});

const substituteOn = (dayOffset: number): CoachActionOffer => ({
  kind: "substitute",
  plannedExerciseId: `row-${String(dayOffset)}`,
  exerciseName: "Barbell Back Squat",
  dayOffset,
  candidates: [{ exerciseId: "ex-1", name: "Goblet Squat" }],
});

const limitOn = (dayOffset: number): CoachEditLimit => ({
  plannedExerciseId: `row-${String(dayOffset)}`,
  exerciseName: "Barbell Back Squat",
  dayOffset,
  reason: "No completed working set is recorded yet.",
});

const controls: CoachActionOffer[] = [
  { kind: "rest_today", available: true, reason: null },
  { kind: "reset_plan", available: true, reason: null },
];
const everyDay = Array.from({ length: 14 }, (_unused, offset) => offset);

describe("limitToEditWindow", () => {
  it("offers no edit past today plus six, and none before today", () => {
    const today = addDays(START, 3);
    const narrowed = limitToEditWindow(
      [...controls, ...everyDay.flatMap((day) => [offerOn(day), substituteOn(day)])],
      everyDay.map(limitOn),
      CYCLE,
      today,
    );

    const days = (offers: CoachActionOffer[]) => [
      ...new Set(
        offers.flatMap((offer) => ("dayOffset" in offer ? [offer.dayOffset] : [])),
      ),
    ];
    // Today is day 3, so the window is days 3 to 9 and nothing else.
    expect(days(narrowed.offers)).toEqual([3, 4, 5, 6, 7, 8, 9]);
    expect(narrowed.limits.map((limit) => limit.dayOffset)).toEqual([
      3, 4, 5, 6, 7, 8, 9,
    ]);
  });

  it("keeps every control and the swap, which are not about one day's targets", () => {
    const swap: CoachActionOffer = {
      kind: "swap_days",
      available: true,
      reason: null,
      eligibleDates: [{ date: START, name: "Rest", isRest: true }],
      trainedDates: [],
    };
    const narrowed = limitToEditWindow(
      [...controls, swap, offerOn(13)],
      [],
      CYCLE,
      addDays(START, 2),
    );

    expect(narrowed.offers.map((offer) => offer.kind)).toEqual([
      "rest_today",
      "reset_plan",
      "swap_days",
    ]);
  });

  it("starts the window at the first day for a plan that has not begun", () => {
    const narrowed = limitToEditWindow(
      everyDay.map(offerOn),
      [],
      CYCLE,
      addDays(START, -10),
    );

    // Ten days before the plan, "today plus six" would offer nothing at all.
    expect(
      narrowed.offers.map((offer) => ("dayOffset" in offer ? offer.dayOffset : -1)),
    ).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
});

describe("remainingCycleDays", () => {
  const days = everyDay.map((offset) => ({ date: addDays(START, offset), offset }));

  it("keeps today and the days after it in an active plan", () => {
    const left = remainingCycleDays(days, CYCLE, addDays(START, 9));

    expect(left.map((day) => day.offset)).toEqual([9, 10, 11, 12, 13]);
  });

  it("leaves a plan that is not the one being lived alone", () => {
    const today = addDays(START, 9);

    expect(remainingCycleDays(days, { ...CYCLE, status: "archived" }, today)).toEqual(
      days,
    );
    // A finished plan has no days left; the whole of it is what happened.
    expect(remainingCycleDays(days, CYCLE, addDays(START, 20))).toEqual(days);
    expect(remainingCycleDays(days, CYCLE, addDays(START, -2))).toEqual(days);
  });
});

describe("offeredAddition", () => {
  const dayEdits = (
    addDays: number[],
    addExerciseIds: string[],
    sets = true,
  ): CoachActionOffer => ({
    kind: "day_edits",
    rows: [
      {
        plannedExerciseId: COACH_PLANNED_EXERCISE_ID,
        exerciseName: "Barbell Back Squat",
        dayOffset: 0,
        targets: true,
        sets,
        remove: true,
      },
    ],
    addDays,
    addExerciseIds,
  });
  const substituteOf = (
    candidates: { exerciseId: string; name: string }[],
  ): CoachActionOffer => ({
    kind: "substitute",
    plannedExerciseId: COACH_PLANNED_EXERCISE_ID,
    exerciseName: "Barbell Back Squat",
    dayOffset: 0,
    candidates,
  });
  const goblet = { exerciseId: COACH_REPLACEMENT_ID, name: "Goblet Squat" };
  const substitute = substituteOf([goblet]);

  it("reads the first day and the first pooled exercise, with its name", () => {
    const prompt = promptFor([substitute, dayEdits([2, 3], [COACH_REPLACEMENT_ID])]);

    expect(offeredAddition(prompt)).toEqual({
      dayOffset: 2,
      exerciseId: COACH_REPLACEMENT_ID,
      name: "Goblet Squat",
    });
  });

  it("skips an exercise the day already holds", () => {
    const held = {
      exerciseId: "0192f2c2-9f3a-7000-8000-00000000e003",
      name: "Barbell Back Squat",
    };
    const prompt = promptFor([
      substituteOf([held, goblet]),
      dayEdits([0], [held.exerciseId, goblet.exerciseId]),
    ]);

    expect(offeredAddition(prompt).name).toBe("Goblet Squat");
  });

  it("takes candidates only from a row whose sets and reps may change", () => {
    const prompt = promptFor([
      substitute,
      dayEdits([2], [COACH_REPLACEMENT_ID], false),
    ]);

    expect(() => offeredAddition(prompt)).toThrow(/no exercise to add/);
  });

  it("throws when no day takes an addition", () => {
    const prompt = promptFor([substitute, dayEdits([], [COACH_REPLACEMENT_ID])]);

    expect(() => offeredAddition(prompt)).toThrow(/no day to add/);
  });

  it("throws when the offers carry no pool to draw from", () => {
    expect(() => offeredAddition(promptFor([dayEdits([2], [])]))).toThrow(
      /no exercise to add/,
    );
  });
});
