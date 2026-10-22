import { z } from "zod";

import { planDiffSchema } from "@/lib/cycles/plan-diff";
import { cyclePlanSchema, MAX_DAY_NAME_LENGTH } from "@/lib/cycles/plan-input";

/**
 * The versioned envelope a rewrite of the rest of a plan is recorded as.
 *
 * It lives in `plan_drafts.payload` beside the edit envelope and is likewise a
 * different document from a first-cycle draft: the replacement days themselves,
 * not a list of changes to apply. Approval writes exactly these days, with
 * these ids, onto the day rows it names, so the plan the user reviewed is the
 * plan that lands. Free of server imports: the plan screen parses the parts it
 * renders with the same schema.
 */

export const REWRITE_PROPOSAL_SCHEMA_VERSION = 1;

/** One day as the plan stores it, which is what approval writes. */
const rewrittenDaySchema = cyclePlanSchema.shape.days.element;

/**
 * An exercise that enters or leaves a rewritten day.
 *
 * Listed apart from the diff because it is the one part of a rewrite that costs
 * the user something they cannot see in a set count: an exercise that is new to
 * a day has no "last time" to show, and one that left takes its place in the
 * end-of-cycle review with it.
 */
export const rewriteChangedExerciseSchema = z.strictObject({
  dayOffset: z.int().nonnegative(),
  exerciseId: z.uuid(),
  name: z.string(),
  change: z.enum(["added", "removed"]),
});
export type RewriteChangedExercise = z.infer<typeof rewriteChangedExerciseSchema>;

export const REWRITE_SOURCES = ["trim", "model"] as const;

/**
 * Set when the rewrite was asked to open on a named session and could not: no
 * redrawn day carried the name, or reordering them broke a check. The days are
 * the planner's own order, and the review says so, as a reset's does. The name
 * asked for and the session the first day it replaces carries instead, or null
 * when there is none.
 */
export const rewriteStartWithUnmetSchema = z.strictObject({
  requested: z.string().min(1).max(MAX_DAY_NAME_LENGTH),
  actual: z.string().max(MAX_DAY_NAME_LENGTH).nullable(),
});
export type RewriteStartWithUnmet = z.infer<typeof rewriteStartWithUnmetSchema>;

export const rewriteProposalSchema = z
  .strictObject({
    kind: z.literal("rewrite_proposal"),
    schemaVersion: z.literal(REWRITE_PROPOSAL_SCHEMA_VERSION),
    cycleId: z.uuid(),
    baseRevision: z.int().nonnegative(),
    /** Today when the rewrite was reviewed; the first day it may replace. */
    requestedDate: z.iso.date(),
    rewritableOffsets: z.array(z.int().nonnegative()).min(1),
    source: z.enum(REWRITE_SOURCES),
    summary: z.string(),
    days: z.array(rewrittenDaySchema).min(1),
    diff: planDiffSchema,
    changedExercises: z.array(rewriteChangedExerciseSchema),
    warnings: z.array(z.string()),
    /** Why the model's rewrite stood down for the trim, when it was asked. */
    fallbackReason: z.string().nullable(),
    /** Optional, so a proposal stored before the field existed still parses. */
    startWithUnmet: rewriteStartWithUnmetSchema.optional(),
  })
  .superRefine((envelope, ctx) => {
    const offsets = new Set(envelope.rewritableOffsets);
    const written = envelope.days.map((day) => day.dayOffset);
    if (
      offsets.size !== envelope.rewritableOffsets.length ||
      written.length !== offsets.size ||
      written.some((offset) => !offsets.has(offset))
    ) {
      ctx.addIssue({
        code: "custom",
        message: "A rewrite carries exactly one replacement for each day it covers.",
      });
    }
  });

export type RewriteProposal = z.infer<typeof rewriteProposalSchema>;

/** One date the rewrite covers, in the owner's calendar. */
export const rewriteDateSchema = z.object({
  dayOffset: z.int().nonnegative(),
  date: z.iso.date(),
  name: z.string().nullable(),
  isRest: z.boolean(),
});
export type RewriteDate = z.infer<typeof rewriteDateSchema>;

/** What the plan screen needs to show a rewrite and nothing it could alter. */
export const rewriteDraftSchema = z.object({
  ok: z.literal(true),
  draftId: z.uuid(),
  source: z.enum(REWRITE_SOURCES),
  summary: z.string(),
  warnings: z.array(z.string()),
  fallbackReason: z.string().nullable(),
  /** Set when the rewrite was asked to open on a named session and does not. */
  startWithUnmet: rewriteStartWithUnmetSchema.optional(),
  diff: planDiffSchema,
  changedExercises: z.array(rewriteChangedExerciseSchema),
  dates: z.array(rewriteDateSchema),
});
export type RewriteDraft = z.infer<typeof rewriteDraftSchema>;
