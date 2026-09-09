import type {
  InspirationOfferPrompt,
  PlanGenerationInput,
  PlannerProfile,
  PreviousCyclePromptData,
  ReviewPromptData,
} from "@/domain/planning/contract";

import type { ChatMessage } from "@/server/ai/gateway/structured-output";
import { firstCycleProfileData } from "@/server/ai/prompts/first-cycle-v1";
import {
  candidatesBlock,
  scheduleAndTargetRules,
  setAndBudgetRules,
  strategyAndLanguageRules,
  trainableOffsets,
  UNTRUSTED_DATA_NOTE,
} from "@/server/ai/prompts/plan-rules";
import { BLOCK, sanitizeUserText } from "@/server/ai/prompts/user-data-block";

/**
 * The prompt for the fortnight after a review, versioned for the same reason
 * the first-cycle one is: `ai_runs.prompt_version` is how a draft that failed a
 * gate is traced back to the words that asked for it.
 *
 * It differs from the first-cycle prompt in one idea. There, the model chose
 * work from a pool; here the previous cycle is the plan and the engine has
 * already decided which moves are legal, so the model's whole job is to pick
 * one offered action per exercise, copy the targets that action proposes, and
 * say why in a sentence the user will read. Nothing about progression is left
 * to it — every number it may write is already in the block below — which is
 * what makes the gates a check rather than a negotiation.
 *
 * The previous cycle travels as JSON on a single line inside the untrusted
 * fence. That is deliberate and load-bearing: the browser journey's model stub
 * reads the block back out of the prompt and answers from it, so a reformat
 * that breaks the parse fails that journey loudly instead of quietly turning it
 * into a test of a hard-coded fixture.
 */

export const NEXT_CYCLE_PROMPT_VERSION = "next-cycle-v1";

export function buildNextCycleMessages(input: PlanGenerationInput): ChatMessage[] {
  const { review } = input;

  if (review === undefined) {
    throw new Error(
      "The next-cycle prompt needs the `review` block on its input; there is nothing to adapt without it.",
    );
  }

  return [
    { role: "system", content: systemMessage(input.profile) },
    { role: "user", content: userMessage(input, review) },
  ];
}

function systemMessage(profile: PlannerProfile): string {
  return [
    "You are a strength coach writing someone's next two-week training cycle, adapted from the fortnight they just finished and reviewed.",
    "Their previous cycle, the review of it, and the moves the app's progression engine will allow are given below. You are choosing among those moves and explaining them, not deriving new numbers.",
    "",
    "Rules. Every one of these is checked after you answer, and a plan that breaks any of them is discarded:",
    ...scheduleAndTargetRules(profile),
    "6. Never prescribe a weight, a load, or a distance. The app carries the weight over from the action you name, so a number here would be discarded at best and wrong at worst.",
    ...setAndBudgetRules(),
    "8. Keep the exercises from the previous cycle. For each one, set allowedActionId to one of the ids in that exercise's offeredActions, and copy that action's proposed targets exactly; where the action proposes nothing, repeat the previous cycle's targets unchanged.",
    "Replace an exercise only where its offeredActions include substitute_exercise: name a candidate in its place, set that row's allowedActionId to null, and give it no more sets and no wider a rep range than the exercise it replaces.",
    'Where an inspiration block is given, you may also add one of its exercises to one training day in each week of the fortnight: use its exerciseId, set that row\'s allowedActionId to the actionId in the block, set sourceType to "inspiration", copy the sets and the rep range the block states for it, and give it no duration.',
    'Set sourceType to "progression" when a target moved and "established" when nothing moved. Never state a load or a weight. Use each allowedActionId at most once per day.',
    ...strategyAndLanguageRules(),
    "",
    UNTRUSTED_DATA_NOTE,
    "",
    "Write the summary as one short paragraph addressed to the user, naming what changed for the fortnight. Each explanation says in one sentence, addressed to the user, why that action was taken. Put anything you could not honour into warnings.",
  ].join("\n");
}

function userMessage(input: PlanGenerationInput, review: ReviewPromptData): string {
  const { profile, candidates, startsOn } = input;
  const { previousCycle, inspiration, ...summary } = review;

  return [
    `The cycle starts on ${startsOn}, which is day offset 0.`,
    "",
    "Trainable day offsets (every other offset must be a rest day):",
    trainableOffsets(startsOn, profile.availableDays),
    "",
    `Minute budget for a training day: ${String(profile.maxWorkoutMinutes)}.`,
    "",
    `${BLOCK.open} label="profile">`,
    JSON.stringify(firstCycleProfileData(profile), null, 2),
    BLOCK.close,
    "",
    `${BLOCK.open} label="review">`,
    JSON.stringify(summary, null, 2),
    BLOCK.close,
    "",
    `${BLOCK.open} label="previous-cycle">`,
    // One line, so a reader — the browser journey's stub included — can take
    // the text between the markers and parse it without unwrapping anything.
    JSON.stringify(fencedPreviousCycle(previousCycle)),
    BLOCK.close,
    "",
    ...inspirationBlock(inspiration),
    ...candidatesBlock(candidates),
  ].join("\n");
}

/**
 * The approved inspiration exercises, or nothing at all.
 *
 * Absent rather than empty when the inbox has nothing approved: a block saying
 * `[]` invites the model to reason about a route that is closed, and the gates
 * refuse an inspiration row either way. On one line, like the previous cycle,
 * so the browser journey's stub can read the offer back out of the prompt.
 */
function inspirationBlock(offers: readonly InspirationOfferPrompt[]): string[] {
  if (offers.length === 0) return [];

  return [
    `${BLOCK.open} label="inspiration">`,
    JSON.stringify(
      offers.map((offer) => ({ ...offer, name: sanitizeUserText(offer.name) })),
    ),
    BLOCK.close,
    "",
  ];
}

/**
 * The previous cycle with its user-authored names stripped of anything that
 * could pass for the fence.
 *
 * Names are the only free text in this block — a user renames a day and an
 * exercise — and `JSON.stringify` escapes quotes, not markers. Sanitized field
 * by field rather than over the rendered JSON: the marker pattern runs to the
 * next `>`, so stripping it from the whole document could swallow the structure
 * between two names and leave the block unparseable.
 */
function fencedPreviousCycle(
  previous: PreviousCyclePromptData,
): PreviousCyclePromptData {
  return {
    days: previous.days.map((day) => ({
      ...day,
      name: sanitizeUserText(day.name),
      exercises: day.exercises.map((exercise) => ({
        ...exercise,
        name: sanitizeUserText(exercise.name),
      })),
    })),
  };
}
