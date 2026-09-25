import { describe, expect, it } from "vitest";

import type { CoachActionOffer } from "@/server/ai/gateway/types";
import { buildCoachMessages } from "@/server/ai/prompts/coach-v1";
import {
  OFFER_LEGEND_START,
  offeredTargetOptionId,
} from "../../e2e/support/coach-offers.mjs";
import {
  COACH_OPTION_ID,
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
