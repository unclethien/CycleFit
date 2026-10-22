import type {
  InspirationOfferPrompt,
  PlanGenerationInput,
  PlannerProfile,
  PreviousCyclePromptData,
  RefreshOfferPrompt,
  ReviewPromptData,
} from "@/domain/planning/contract";

import type { ChatMessage } from "@/server/ai/gateway/structured-output";
import { firstCycleProfileData } from "@/server/ai/prompts/first-cycle-v1";
import {
  bodyRules,
  dayStructureRules,
  candidatesBlock,
  COMPACT_JSON_NOTE,
  lengthLimitRules,
  minuteBudgetLine,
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

/**
 * Version ten carries the rewritten rule 16: the muscle groups of a push, pull
 * and leg day, the arm superset as the biceps and triceps work, a core circuit
 * only on a leg day, a full-body, upper or lower day, and the rest in seconds
 * the lifter's rest choice resolves to. Rule 10 still wins over all of it: a
 * group the previous cycle left out is said in warnings, and the gates only
 * report it. The candidate table gains a muscles column, and a candidate's name
 * is stripped of anything that could pass for the fence.
 *
 * Version nine changes two sentences and no gate. Rule 9 stops charging
 * warm-up sets nobody sees: a warm-up costs time only where the plan writes one
 * as a plannedSets item with role warmup, and none is added for a movement
 * pattern. An assisted exercise's candidate line now says it takes no
 * percentage, training-max, volume or wave rule, and the previous cycle's
 * strategies are shown as the next plan will carry them, so an assisted row
 * stored on one of those rules reads as manual.
 *
 * Version eight stops mentioning a scale: the shared rule 5 asks for targetRir
 * and a null targetRpe, and the profile block no longer carries the stored
 * scale. Nothing about how a next cycle picks its targets changed.
 *
 * Version seven carries the new rule 9: a day is measured with a setup
 * allowance per exercise, warm-up sets on the first lift of each main pattern
 * and a default rest where none is written, and is asked to land between 80%
 * and 90% of the budget.
 *
 * Version six adds the shared rule 16, the shape a personal trainer gives a
 * lifting day, with a sentence saying rule 10 wins wherever the previous cycle
 * already fixes an exercise or its targets — the rule orders and groups the
 * day, it does not override an action the progression engine offered. Rule 9
 * asks for a day inside a band of the budget, stated in minutes.
 *
 * Version five fixes the candidate table header to name every column the rows
 * actually carry (laterality was missing), states the schema's own length
 * ceilings so a model can stay inside them instead of paying for a repair,
 * spells out precisely how a unilateral exercise doubles the minute estimate,
 * tidies the rule numbering so every rule carries one number and none are
 * skipped or repeated, and asks for the answer as compact JSON. All of this is
 * the shared rule set in `plan-rules.ts`; nothing about how a next cycle picks
 * its targets changed.
 *
 * Version four shows the model the user's height and their last seven
 * weigh-ins, the same block the first-cycle prompt carries and under the same
 * rule: context for relative strength and a trend, never a basis for a load.
 *
 * Version three asks for one seven-day week rather than a fortnight, and the
 * server repeats it onto offsets 7-13 before any gate runs. The previous cycle
 * travels as one week too: the server folds the fortnight's two weeks onto
 * their shared weekdays first, so a session trained in only one of them is
 * listed where it belongs instead of being left for the model to move.
 *
 * Version two added the refresh block: the review may offer to rotate a stale
 * accessory, which is the second route this prompt has to an exercise the
 * previous fortnight did not carry. The id changes with the words, so a draft
 * in the run history is traced to the prompt that asked for it rather than to
 * whatever this file says today.
 */
export const NEXT_CYCLE_PROMPT_VERSION = "next-cycle-v10";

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
    "You are a strength coach writing the seven-day week that will be someone's next two-week training cycle, repeated: it is adapted from the fortnight they just finished and reviewed.",
    "Their previous cycle, the review of it, and the moves the app's progression engine will allow are given below. You are choosing among those moves and explaining them, not deriving new numbers.",
    "",
    "Rules. Every one of these is checked after you answer, and a plan that breaks any of them is discarded:",
    ...scheduleAndTargetRules(profile),
    "6. Never prescribe a weight, a load, or a distance. The app carries the weight over from the action you name, so a number here would be discarded at best and wrong at worst.",
    ...setAndBudgetRules(
      "Rule 10 wins over the bottom of the band: never add sets, rounds or exercises it does not offer to reach it, and a day may finish short.",
    ),
    "10. Keep the exercises from the previous cycle. For each one, set allowedActionId to one of the ids in that exercise's offeredActions, and copy that action's proposed targets exactly; where the action proposes nothing, repeat the previous cycle's targets unchanged.",
    "Replace an exercise only where its offeredActions include substitute_exercise: name a candidate in its place, set that row's allowedActionId to null, and give it no more sets and no wider a rep range than the exercise it replaces.",
    'Where an inspiration block is given, you may also add one of its exercises to one training day in the week: use its exerciseId, set that row\'s allowedActionId to the actionId in the block, set sourceType to "inspiration", copy the sets and the rep range the block states for it, and give it no duration.',
    "Where a refresh block is given, each of its entries offers to rotate one accessory that has gone stale. To take an offer, drop the entry's exerciseId from every day of the week and put ONE of that entry's candidates in its place: use the candidate's exerciseId, set that row's allowedActionId to the entry's actionId, set sourceType to \"refresh\", copy the sets and the rep range the candidate states, and give it no duration. Take the offer on every day the old exercise appeared, or leave the offer alone and keep the old exercise. Never mix candidates between entries, and never keep an entry's exercise while also planning one of its candidates.",
    'Set sourceType to "progression" when a target moved and "established" when nothing moved. Never state a load or a weight. Use each allowedActionId at most once per day.',
    ...strategyAndLanguageRules(),
    ...lengthLimitRules(),
    ...bodyRules(),
    ...dayStructureRules(
      profile,
      "Where rule 10 keeps an exercise or fixes its targets, rule 10 wins; this rule then decides only the order and grouping of the day. Never add an exercise to reach a muscle group the previous cycle left out, because rule 10 allows no new exercise; say it in warnings instead.",
    ),
    "",
    UNTRUSTED_DATA_NOTE,
    "",
    "Write the summary as one short paragraph addressed to the user, naming what changed and saying that the week repeats for the second week of the fortnight. Each explanation says in one sentence, addressed to the user, why that action was taken. Put anything you could not honour into warnings.",
    COMPACT_JSON_NOTE,
  ].join("\n");
}

function userMessage(input: PlanGenerationInput, review: ReviewPromptData): string {
  const { profile, candidates, startsOn } = input;
  const { previousCycle, previousWeeksDiffer, inspiration, refresh, ...summary } =
    review;

  return [
    `The cycle starts on ${startsOn}, which is day offset 0. Write day offsets 0 to 6; the app repeats that week as offsets 7 to 13.`,
    "",
    "Trainable day offsets (every other offset must be a rest day):",
    trainableOffsets(startsOn, profile.availableDays),
    "",
    minuteBudgetLine(profile),
    "",
    `${BLOCK.open} label="profile">`,
    JSON.stringify(firstCycleProfileData(profile), null, 2),
    BLOCK.close,
    "",
    `${BLOCK.open} label="review">`,
    JSON.stringify(summary, null, 2),
    BLOCK.close,
    "",
    "The previous cycle below is shown as one week. A session that fell only in its second week is listed on the same weekday of that week. Keep every exercise listed.",
    ...(previousWeeksDiffer
      ? [
          "Their previous two weeks differed, so the week below merges them; say in the summary that the cycle is now one week repeated.",
        ]
      : []),
    "",
    `${BLOCK.open} label="previous-cycle">`,
    // One line, so a reader — the browser journey's stub included — can take
    // the text between the markers and parse it without unwrapping anything.
    JSON.stringify(fencedPreviousCycle(previousCycle)),
    BLOCK.close,
    "",
    ...inspirationBlock(inspiration),
    ...refreshBlock(refresh),
    ...candidatesBlock(candidates),
  ].join("\n");
}

/**
 * The swaps the review is offering, or nothing at all.
 *
 * Absent rather than empty when it offered none, exactly like the inspiration
 * block: a block saying `[]` invites the model to reason about a route that is
 * closed. On one line, so the browser journey's stub can read the offers back
 * out of the prompt and answer from them.
 *
 * Names are sanitized because two of them are user-authored — an exercise the
 * user created from their own inbox can be a candidate — and the review's `why`
 * sentence quotes an exercise name.
 */
function refreshBlock(offers: readonly RefreshOfferPrompt[]): string[] {
  if (offers.length === 0) return [];

  return [
    `${BLOCK.open} label="refresh">`,
    JSON.stringify(
      offers.map((offer) => ({
        ...offer,
        why: sanitizeUserText(offer.why),
        candidates: offer.candidates.map((candidate) => ({
          ...candidate,
          name: sanitizeUserText(candidate.name),
        })),
      })),
    ),
    BLOCK.close,
    "",
  ];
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
