import { z } from "zod";

/**
 * The two exact dates a swap exchanges.
 *
 * A tuple rather than an array: a swap is defined by a pair, and a list that
 * could hold one date or five would push "how many" into every branch that
 * reads it. Order is not significant — the server sorts them into calendar
 * order — but both are required, and both are civil dates in the owner's zone.
 */
const swapDates = z.tuple([z.iso.date(), z.iso.date()]);

/** The server derives mapping and context; clients cannot submit either as a preview. */
export const planControlPreviewSchema = z
  .strictObject({
    kind: z.enum(["reset", "skip", "swap", "rewrite"]),
    expectedRevision: z.int().nonnegative(),
    requestedDate: z.iso.date().optional(),
    requestedDates: swapDates.optional(),
  })
  .superRefine((input, ctx) => {
    if (input.kind === "reset" && input.requestedDate !== undefined) {
      ctx.addIssue({ code: "custom", message: "Reset does not accept a target date." });
    }
    if (input.kind === "rewrite" && input.requestedDate === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "A rewrite names today's date, the first day it may replace.",
      });
    }
    if (input.kind === "swap" && input.requestedDates === undefined) {
      ctx.addIssue({ code: "custom", message: "A swap names two exact dates." });
    }
    if (input.kind !== "swap" && input.requestedDates !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: "Only a swap accepts a pair of dates.",
      });
    }
    if (input.kind === "swap" && input.requestedDate !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: "A swap names its dates as a pair, not as a single date.",
      });
    }
  });
export type PlanControlPreviewInput = z.infer<typeof planControlPreviewSchema>;

/** A preview references existing validated drafts; it does not duplicate their schema. */
export const planChangeRequestSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    requestId: z.uuid(),
    cycleId: z.uuid(),
    kind: z.enum(["reset", "skip", "edit", "swap", "rewrite"]),
    expectedRevision: z.int().nonnegative(),
    contextHash: z.string().regex(/^[a-f0-9]{64}$/),
    draftId: z.uuid().optional(),
    requestedDate: z.iso.date().optional(),
    /**
     * The pair a swap exchanges, recorded with the intent.
     *
     * Part of the request rather than re-derived at approval: a swap approved
     * tonight must exchange the dates the user reviewed, not whichever pair the
     * same reasoning would pick tomorrow.
     */
    requestedDates: swapDates.optional(),
  })
  .superRefine((request, ctx) => {
    if (request.kind === "skip" && (!request.requestedDate || request.draftId)) {
      ctx.addIssue({
        code: "custom",
        message: "Rest-day previews require a date, not a draft.",
      });
    }
    if (
      request.kind !== "skip" &&
      request.kind !== "rewrite" &&
      request.requestedDate
    ) {
      ctx.addIssue({
        code: "custom",
        message: "Only rest-day and rewrite previews accept a requested date.",
      });
    }
    // The date is the day the rewrite starts from, recorded with the intent so
    // an approval on a later day is refused rather than rewriting a different
    // set of days. The draft it produces is bound by the server afterwards.
    if (request.kind === "rewrite" && (!request.requestedDate || request.draftId)) {
      ctx.addIssue({
        code: "custom",
        message: "A rewrite requires today's date, not a draft.",
      });
    }
    if (request.kind === "swap" && (!request.requestedDates || request.draftId)) {
      ctx.addIssue({
        code: "custom",
        message: "A swap requires two exact dates, not a draft.",
      });
    }
    if (request.kind !== "swap" && request.requestedDates) {
      ctx.addIssue({
        code: "custom",
        message: "Only a swap accepts a pair of dates.",
      });
    }
    if (request.kind === "edit" && !request.draftId) {
      ctx.addIssue({
        code: "custom",
        message: "Edits must reference a validated draft.",
      });
    }
  });

export type PlanChangeRequest = z.infer<typeof planChangeRequestSchema>;

/** Approval names an already-recorded request; it never describes the change. */
export const planChangeApprovalSchema = z.strictObject({
  requestId: z.uuid(),
  expectedRevision: z.int().nonnegative(),
  contextHash: z.string().regex(/^[a-f0-9]{64}$/),
  acknowledgeAvailabilityException: z.boolean().default(false),
});

export type PlanChangeApproval = z.infer<typeof planChangeApprovalSchema>;
