import { z } from "zod";

import { COACH_RESPONSE_CHARACTER_LIMIT } from "@/lib/coach/contracts";
import {
  extendWeeksSchema,
  SCHEDULE_WISH_MAX_LENGTH,
  scheduleWishSchema,
} from "@/lib/cycles/plan-controls";
import { coachEditItemSchema, type CoachEditItem } from "@/lib/cycles/edit-proposal";
import { MAX_DAY_NAME_LENGTH, STORED_CYCLE_MAX_DAYS } from "@/lib/cycles/plan-input";

import { strictJsonSchemaOf, type JsonSchemaNode } from "./strict-json-schema";

/**
 * The wire contract for one coach turn (docs/AI_SAFETY.md: model output → Zod
 * → domain checks → a proposal a person reviews → the Phase 2 apply path).
 *
 * Shape only. Whether a proposed option id exists, whether the exercise it
 * names is on a future untouched day, whether the user was ever offered a
 * rest-day move — those are the conversation service's questions, answered
 * against the offers it computed before the prompt was built. A schema that
 * needed them could not also be handed to the gateway as a JSON schema.
 *
 * Every field is required and nullable rather than optional, for the same
 * reason the plan draft's are: strict structured output has no optional.
 * `proposal` is a closed set of variants. The model cannot describe a change
 * in its own words; it can only point at something the server already decided
 * was possible.
 */

export const COACH_RESPONSE_SCHEMA_VERSION = 2;

/** A reason or an explanation of a boundary, short enough to sit under a reply. */
export const MAX_COACH_NOTE_LENGTH = 500;

/**
 * The reply itself leaves room for notes: the stored assistant message is the
 * reply with the server's refusal note appended, and the column holds 16,000
 * characters. The room reserved is generous on purpose.
 */
export const MAX_COACH_REPLY_LENGTH =
  COACH_RESPONSE_CHARACTER_LIMIT - 2 * (MAX_COACH_NOTE_LENGTH + 2);

/**
 * A civil date as the model writes it, checked by its shape only.
 *
 * `z.iso.date()` emits the whole calendar as a regular expression, and this
 * schema travels with every turn: spelled out for both sides of every
 * assignment it cost more than the rest of the variant. Nothing is lost by the
 * shorter form — a date has to be one the turn offered, and the preview parses
 * it as a real date before anything is recorded.
 */
const planDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/**
 * A wish as the model writes it, made fit rather than refused.
 *
 * The request schema a person's own call goes through rejects a blank or an
 * over-long wish, and should. A model's reply is different: a stray blank or one
 * sentence too many is not worth failing a whole turn, and the repair attempt
 * costs another call. Blank becomes null (no wish); too long is cut at the last
 * word boundary inside the limit, or at the limit when there is none. The result
 * is checked by the same `scheduleWishSchema`, so nothing reaches a planner that
 * the strict schema would not accept.
 *
 * A preprocess, not a transform, so the JSON schema sent to the provider is
 * still the plain string-or-null it always was.
 */
function fitModelWish(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (trimmed.length <= SCHEDULE_WISH_MAX_LENGTH) return trimmed;

  const head = trimmed.slice(0, SCHEDULE_WISH_MAX_LENGTH);
  // The cut already falls between words when the next character is a space.
  const boundary = /\s/.test(trimmed.charAt(SCHEDULE_WISH_MAX_LENGTH))
    ? head.length
    : head.search(/\s\S*$/);
  const cut = boundary > 0 ? head.slice(0, boundary) : head;
  // Never leave half of a surrogate pair at the end.
  return cut.replace(/[\uD800-\uDBFF]$/, "").trimEnd();
}

/**
 * A training-day name as the model writes it: trimmed, and a blank one or one
 * longer than any day's name becomes null. Unlike the wish it is never cut to
 * fit, because half a name can never match one of the plan's days; a sentence
 * where a name belongs is the same as no name. Whether it is one of the plan's
 * names is the server's question; the offer lists them.
 */
function fitModelStartWith(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  return trimmed === "" || trimmed.length > MAX_DAY_NAME_LENGTH ? null : trimmed;
}

const modelStartWithSchema = z
  .preprocess(fitModelStartWith, z.string().max(MAX_DAY_NAME_LENGTH).nullable())
  .optional();

const modelWishSchema = z
  .preprocess(fitModelWish, scheduleWishSchema.nullable())
  .optional();

/** The most direct edits one proposal can carry; the reply says the rest in words. */
export const MAX_COACH_DAY_EDIT_ITEMS = 8;

/**
 * One direct day edit as the model writes it: every field required and nullable,
 * a null meaning "leave it". The wide bounds are the plan's own; whether a number
 * is inside what the coach may set is the server's question, answered against the
 * live plan, so a request one set too long is dropped with the reply kept rather
 * than failing the turn.
 */
const modelDayEditItemSchema = z.discriminatedUnion("mode", [
  z.strictObject({
    mode: z.literal("coach_targets"),
    plannedExerciseId: z.uuid(),
    sets: z.int().nullable(),
    repMin: z.int().nullable(),
    repMax: z.int().nullable(),
    targetLoad: z.number().nullable(),
  }),
  z.strictObject({
    mode: z.literal("add_exercise"),
    /** Days after the plan's first day, one of the day-edit offer's `add` days. */
    dayOffset: z.int(),
    exerciseId: z.uuid(),
    sets: z.int(),
    repMin: z.int().nullable(),
    repMax: z.int().nullable(),
    targetLoad: z.number().nullable(),
  }),
  z.strictObject({
    mode: z.literal("remove_exercise"),
    plannedExerciseId: z.uuid(),
  }),
]);

export const coachProposalSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("rest_today") }),
  z.strictObject({
    kind: z.literal("reset_plan"),
    /**
     * What the user asked a fresh plan to do about its order ("start with
     * Pull"), in their words and at most 200 characters, or null; a blank one
     * becomes null and a longer one is cut to fit. Passed to the planner as an
     * untrusted request about ordering only; the proposal is the same reset
     * either way. Strict structured output has no optional field, so the model
     * always writes it, and an older stored proposal without it still parses.
     */
    wish: modelWishSchema,
    /**
     * The day the fresh plan starts on, one of the dates the reset offer lists,
     * or null to start today. Checked against that list by the server; a date
     * it never listed is a forgery. Strict structured output has no optional
     * field, so the model always writes it, and an older stored proposal
     * without it still parses.
     */
    startsOn: planDate.nullable().optional(),
    /**
     * The training day the fresh plan opens with ("Legs first"), one of the
     * names the reset offer lists, or null to keep the plan's own order.
     * Checked against that list by the server; a name it never listed is a
     * forgery. Strict structured output has no optional field, so the model
     * always writes it, and an older stored proposal without it still parses.
     */
    startWith: modelStartWithSchema,
  }),
  z.strictObject({ kind: z.literal("end_plan") }),
  z.strictObject({
    kind: z.literal("extend_plan"),
    /**
     * Whole weeks to add to the end of the plan, one of the counts the extend
     * offer lists (each with the day the plan then ends on). Checked against
     * that list by the server; a count it never listed is not recorded.
     */
    weeks: extendWeeksSchema,
  }),
  z.strictObject({
    kind: z.literal("rewrite_days"),
    /**
     * What the user asked the rewritten days to emphasise or how to order them
     * ("more legs"), in their words and at most 200 characters, or null. Passed
     * to the planner as an untrusted request, under the same fit-to-length rule
     * as a reset's wish. The session to open with goes in `startWith` instead.
     */
    wish: modelWishSchema,
    /**
     * The training day the first rewritten day carries ("start with Pull"),
     * one of the names the rewrite offer lists, or null to keep the planner's
     * own order. Checked against that list by the server; a name it never
     * listed is a forgery. Strict structured output has no optional field, so
     * the model always writes it, and an older stored proposal without it
     * still parses.
     */
    startWith: modelStartWithSchema,
  }),
  z.strictObject({
    kind: z.literal("apply_target_option"),
    /** One of the `target_option` offers, by its server-minted id. */
    optionId: z.string().min(1).max(200),
  }),
  z.strictObject({
    kind: z.literal("substitute_exercise"),
    plannedExerciseId: z.uuid(),
    /** One of the candidates the offer for that planned exercise listed. */
    replacementExerciseId: z.uuid(),
  }),
  z.strictObject({
    kind: z.literal("swap_days"),
    /**
     * Two exact dates from the `swap_days` offer's eligible list.
     *
     * Dates, not weekdays: "Tuesday" names two days of an active cycle, and
     * a proposal that resolved one of them here would be the server guessing
     * which the user meant. The prompt tells the coach to ask instead.
     */
    firstDate: z.iso.date(),
    secondDate: z.iso.date(),
  }),
  z.strictObject({
    kind: z.literal("edit_days"),
    /** Add, remove or retarget exercises on days the day-edit offer lists. */
    items: z.array(modelDayEditItemSchema).min(1).max(MAX_COACH_DAY_EDIT_ITEMS),
  }),
  z
    .strictObject({
      kind: z.literal("reschedule_days"),
      /**
       * Put the day that now sits on `from` onto `date`, for every date that
       * changes.
       *
       * The whole arrangement rather than the one day the user named: the days it
       * displaces have to go somewhere, and a list that left them out is refused
       * as not a permutation rather than completed on the model's behalf. Two
       * entries is the least that moves anything; one per day of the longest
       * cycle is the most there is.
       */
      assignments: z
        .array(z.strictObject({ date: planDate, from: planDate }))
        .min(2)
        .max(STORED_CYCLE_MAX_DAYS),
    })
    .superRefine((proposal, ctx) => {
      // A shape rule, so a partial list is sent back for one repair rather than
      // failing the turn: the dates that receive a day are exactly the dates that
      // give one up, each once, and at least one day changes date.
      const { assignments } = proposal;
      const receiving = new Set(assignments.map((entry) => entry.date));
      const giving = new Set(assignments.map((entry) => entry.from));
      if (
        receiving.size !== assignments.length ||
        giving.size !== assignments.length ||
        [...receiving].some((date) => !giving.has(date))
      )
        ctx.addIssue({
          code: "custom",
          path: ["assignments"],
          message:
            "Every date that receives a day must also give one up, each exactly once: list every date that changes as a date and as a from, so no day is lost or doubled.",
        });
      else if (assignments.every((entry) => entry.date === entry.from))
        ctx.addIssue({
          code: "custom",
          path: ["assignments"],
          message: "At least one day has to move to a different date.",
        });
    }),
  z.strictObject({
    kind: z.literal("catch_up_day"),
    /**
     * The skipped workout to bring to today, one of the dates the `catch_up_day`
     * offer lists. The model names the day and never the arrangement: the server
     * slides the days after it and shows every move before anything is approved.
     */
    missedDate: planDate,
  }),
]);

export const coachResponseSchema = z.strictObject({
  schemaVersion: z.literal(COACH_RESPONSE_SCHEMA_VERSION),
  /** Plain text. Rendered as text, never as HTML or markdown with links. */
  reply: z.string().trim().min(1).max(MAX_COACH_REPLY_LENGTH),
  /**
   * Whether the message was about training, as the coach judged it. False
   * means the server stores the fixed refusal in place of this whole answer,
   * proposal and notes included; true is the model's word, not a guarantee.
   */
  onTopic: z.boolean(),
  proposal: coachProposalSchema.nullable(),
  /** Why the proposal, in the coach's words; null when there is none. */
  proposalReason: z.string().trim().max(MAX_COACH_NOTE_LENGTH).nullable(),
  /**
   * What the user asked for that no offered action covers, so the boundary is
   * said out loud rather than a change quietly not happening.
   */
  unsupportedRequest: z.string().trim().max(MAX_COACH_NOTE_LENGTH).nullable(),
});

/**
 * The model's day edits as the plan's own edit items: nulls become absent
 * fields, and an item that is not a well-formed edit (a target edit that names
 * nothing, a day beyond any plan) refuses the whole list rather than repairing it.
 */
export function coachEditItemsOf(
  items: readonly z.infer<typeof modelDayEditItemSchema>[],
): CoachEditItem[] | null {
  const parsed: CoachEditItem[] = [];
  for (const item of items) {
    const present = Object.fromEntries(
      Object.entries(item).filter(([, value]) => value !== null),
    );
    const result = coachEditItemSchema.safeParse(present);
    if (!result.success) return null;
    parsed.push(result.data);
  }
  return parsed;
}

export type CoachResponse = z.infer<typeof coachResponseSchema>;
export type CoachProposal = z.infer<typeof coachProposalSchema>;

export const coachResponseJsonSchema: JsonSchemaNode =
  strictJsonSchemaOf(coachResponseSchema);
