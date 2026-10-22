import { z } from "zod";
import { EXTEND_WEEKS } from "@/domain/planning/extend-cycle";
import { MAX_DAY_NAME_LENGTH, STORED_CYCLE_MAX_DAYS } from "@/lib/cycles/plan-input";

/**
 * The two exact dates a swap exchanges.
 *
 * A tuple rather than an array: a swap is defined by a pair, and a list that
 * could hold one date or five would push "how many" into every branch that
 * reads it. Order is not significant — the server sorts them into calendar
 * order — but both are required, and both are civil dates in the owner's zone.
 */
const swapDates = z.tuple([z.iso.date(), z.iso.date()]);

/**
 * "Put the day that now sits on `from` onto `date`", one entry per date involved.
 *
 * At least two, because a change that moves any day moves at least a pair, and
 * at most one per day of the longest cycle. Whether the entries make a
 * permutation of the plan's real dates is the domain's question, asked against
 * the plan as the server reads it; this is only the shape.
 */
const rescheduleAssignments = z
  .array(z.strictObject({ date: z.iso.date(), from: z.iso.date() }))
  .min(2)
  .max(STORED_CYCLE_MAX_DAYS);

export const SCHEDULE_WISH_MAX_LENGTH = 200;

/**
 * What a lifter asked a fresh plan to do about its order, in their own words
 * ("start with Pull"). Short on purpose: it is a nudge to the planner's
 * ordering, not a second place to describe a plan, and it reaches a model, so
 * every character is one more an instruction could hide in.
 */
export const scheduleWishSchema = z
  .string()
  .trim()
  .min(1)
  .max(SCHEDULE_WISH_MAX_LENGTH);

/**
 * The name of the training day a fresh plan, or the days a rewrite redraws,
 * should open on, as one of the plan's own day names. Matched without regard to case once the server has it;
 * the name itself is structured data chosen from a list the server offered,
 * never a free-text instruction.
 */
export const startWithSchema = z.string().trim().min(1).max(MAX_DAY_NAME_LENGTH);

/*
 * Which optional field belongs to which kind. A field on any other kind is
 * refused, so a request never carries something its approval would ignore.
 *
 * | field            | kinds                              |
 * | ---------------- | ---------------------------------- |
 * | `requestedDate`  | skip, rewrite                      |
 * | `requestedDates` | swap                               |
 * | `assignments`    | reschedule                         |
 * | `catchUpFrom`    | reschedule                         |
 * | `wish`           | reset, rewrite (requests only)     |
 * | `startsOn`       | reset                              |
 * | `startWith`      | reset, rewrite                     |
 * | `weeks`          | extend (required)                  |
 *
 * `end` carries no field at all: what it does is the whole plan, and the
 * revision and context fingerprint pin which plan that is.
 */

/**
 * How many whole weeks an extension adds. A week, because plan weeks are counted
 * back from the last day and any other length would regroup the weeks already
 * trained; two at most, which is as far as one request reaches before the
 * plan's own longest length (`STORED_CYCLE_MAX_DAYS`) decides. The bounds are
 * those of `EXTEND_WEEKS`, so the schema and the domain agree on one set.
 */
export const extendWeeksSchema = z
  .int()
  .min(Math.min(...EXTEND_WEEKS))
  .max(Math.max(...EXTEND_WEEKS));

/** The server derives mapping and context; clients cannot submit either as a preview. */
export const planControlPreviewSchema = z
  .strictObject({
    kind: z.enum(["reset", "skip", "swap", "reschedule", "rewrite", "end", "extend"]),
    expectedRevision: z.int().nonnegative(),
    requestedDate: z.iso.date().optional(),
    requestedDates: swapDates.optional(),
    assignments: rescheduleAssignments.optional(),
    /**
     * The skipped day to bring to today, which the server arranges itself: the
     * days from today slide one date later up to the first rest day, and that
     * rest day takes the missed date. Stands in for the assignments, and any
     * sent beside it are ignored.
     */
    catchUpFrom: z.iso.date().optional(),
    /** The day a reset's replacement opens on; today when absent. */
    startsOn: z.iso.date().optional(),
    /**
     * The training day a reset's replacement opens on, or the session the first
     * day a rewrite replaces carries; the plan's own order when absent.
     */
    startWith: startWithSchema.optional(),
    /** The whole weeks an extension adds. */
    weeks: extendWeeksSchema.optional(),
  })
  .superRefine((input, ctx) => {
    if (input.kind === "extend" && input.weeks === undefined) {
      ctx.addIssue({ code: "custom", message: "An extension names its whole weeks." });
    }
    if (input.kind !== "extend" && input.weeks !== undefined) {
      ctx.addIssue({ code: "custom", message: "Only an extension accepts weeks." });
    }
    if (
      input.kind !== "reset" &&
      input.kind !== "rewrite" &&
      input.startWith !== undefined
    ) {
      ctx.addIssue({
        code: "custom",
        message: "Only a reset or a rewrite accepts a starting day.",
      });
    }
    if (input.kind === "reset" && input.requestedDate !== undefined) {
      ctx.addIssue({ code: "custom", message: "Reset does not accept a target date." });
    }
    if (input.kind !== "reset" && input.startsOn !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: "Only a reset accepts a start date.",
      });
    }
    if (
      (input.kind === "end" || input.kind === "extend") &&
      (input.requestedDate !== undefined ||
        input.requestedDates !== undefined ||
        input.assignments !== undefined)
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          input.kind === "end"
            ? "Ending a plan takes no other field."
            : "An extension takes only its weeks.",
      });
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
    if (
      input.kind === "reschedule" &&
      input.assignments === undefined &&
      input.catchUpFrom === undefined
    ) {
      ctx.addIssue({
        code: "custom",
        message: "A reschedule names the date each day moves to.",
      });
    }
    if (input.kind !== "reschedule" && input.assignments !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: "Only a reschedule accepts assignments.",
      });
    }
    if (input.kind !== "reschedule" && input.catchUpFrom !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: "Only a reschedule accepts a day to catch up.",
      });
    }
    if (input.kind === "reschedule" && input.requestedDate !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: "A reschedule names its dates as assignments, not as a single date.",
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
    kind: z.enum([
      "reset",
      "skip",
      "edit",
      "swap",
      "reschedule",
      "rewrite",
      "end",
      "extend",
    ]),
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
    /**
     * The arrangement a reschedule puts the remaining days into, recorded with
     * the intent for the same reason a swap records its pair: approval must
     * apply what the user reviewed, not whatever the same reasoning would
     * propose later.
     */
    assignments: rescheduleAssignments.optional(),
    /**
     * The skipped day a reschedule brings to today, recorded beside the
     * assignments the server computed for it. Approval recomputes the
     * arrangement from this date under the cycle's lock and refuses when it no
     * longer matches the recorded assignments, so what is applied is what was
     * reviewed and a hand-written list cannot stand in for it.
     */
    catchUpFrom: z.iso.date().optional(),
    /**
     * The wish a reset or a rewrite carries to the planner, recorded with the
     * intent so drafting, and drafting again, plans the same request the user
     * saw rather than whatever the conversation says later.
     */
    wish: scheduleWishSchema.optional(),
    /**
     * The day a reset's replacement opens on, recorded with the intent so
     * drafting and approval plan and activate the day the user reviewed, and
     * check it against today each time. Absent means the day it is drafted.
     */
    startsOn: z.iso.date().optional(),
    /**
     * The training day a reset's replacement should open on, or the session the
     * first day a rewrite replaces should carry, recorded with the intent so
     * drafting, and drafting again, plans the order the user reviewed. Absent
     * means the plan keeps its own order.
     */
    startWith: startWithSchema.optional(),
    /**
     * The whole weeks an extension adds, recorded with the intent so approval
     * adds the weeks the user reviewed and re-checks them against the plan it
     * finds, not the number a later conversation might name.
     */
    weeks: extendWeeksSchema.optional(),
  })
  .superRefine((request, ctx) => {
    if (request.kind === "extend" && (request.weeks === undefined || request.draftId)) {
      ctx.addIssue({
        code: "custom",
        message: "An extension names its whole weeks, not a draft.",
      });
    }
    if (request.kind !== "extend" && request.weeks !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: "Only an extension accepts weeks.",
      });
    }
    if (
      request.kind !== "reset" &&
      request.kind !== "rewrite" &&
      request.startWith !== undefined
    ) {
      ctx.addIssue({
        code: "custom",
        message: "Only a reset or a rewrite accepts a starting day.",
      });
    }
    if (request.kind !== "reset" && request.startsOn !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: "Only a reset accepts a start date.",
      });
    }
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
    if (request.kind === "reschedule" && (!request.assignments || request.draftId)) {
      ctx.addIssue({
        code: "custom",
        message: "A reschedule requires its assignments, not a draft.",
      });
    }
    if (request.kind !== "reschedule" && request.assignments) {
      ctx.addIssue({
        code: "custom",
        message: "Only a reschedule accepts assignments.",
      });
    }
    if (request.kind !== "reschedule" && request.catchUpFrom !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: "Only a reschedule accepts a day to catch up.",
      });
    }
    if (
      request.kind !== "reset" &&
      request.kind !== "rewrite" &&
      request.wish !== undefined
    ) {
      ctx.addIssue({
        code: "custom",
        message: "Only a reset or a rewrite accepts a schedule wish.",
      });
    }
    if (request.kind === "end" && request.draftId) {
      ctx.addIssue({
        code: "custom",
        message: "Ending a plan has no draft.",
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
  /**
   * The replacement draft the user reviewed, for a reset. A replacement can be
   * swapped for another while the screen shows the first (a "Plan again" whose
   * connection was cut finishes on the server), so approval names the one on
   * screen and the server refuses if a different one is bound. Optional so a
   * client still running an older build keeps working.
   */
  replacementCycleId: z.uuid().optional(),
});

export type PlanChangeApproval = z.infer<typeof planChangeApprovalSchema>;
