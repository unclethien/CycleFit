import { z } from "zod";

import { COACH_RESPONSE_CHARACTER_LIMIT } from "@/lib/coach/contracts";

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
 * The reply itself leaves room for both notes: the stored assistant message is
 * the reply with the notes appended, and the column holds 16,000 characters.
 */
export const MAX_COACH_REPLY_LENGTH =
  COACH_RESPONSE_CHARACTER_LIMIT - 2 * (MAX_COACH_NOTE_LENGTH + 2);

export const coachProposalSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("rest_today") }),
  z.strictObject({ kind: z.literal("reset_plan") }),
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

export type CoachResponse = z.infer<typeof coachResponseSchema>;
export type CoachProposal = z.infer<typeof coachProposalSchema>;

export const coachResponseJsonSchema: JsonSchemaNode =
  strictJsonSchemaOf(coachResponseSchema);
