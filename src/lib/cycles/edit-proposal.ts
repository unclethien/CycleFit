import { z } from "zod";

import { PLANNED_TARGET_BOUNDS } from "@/lib/cycles/plan-input";

/**
 * The versioned envelope an edit to an active plan is recorded as.
 *
 * It lives in `plan_drafts.payload` beside first-cycle drafts but is a
 * different document: a list of items, each naming one planned exercise and
 * exactly one provenance. A `permission` item points at a server-computed
 * target bundle by id. A `user_explicit` item carries values a person typed and
 * confirmed. A `substitute` item names a replacement from the candidate pool.
 * Unknown fields are refused, and a coach-sourced envelope cannot carry a
 * `user_explicit` item — the model does not get to call its numbers the user's.
 */

export const EDIT_PROPOSAL_SCHEMA_VERSION = 1;
export const MAX_EDIT_ITEMS = 20;
export const MAX_EDIT_REASON_LENGTH = 500;

const MAX_LOAD_IN_USER_UNIT = 9_999.99;
const uuid = z.uuid();
const bounded = (range: { min: number; max: number }) =>
  z.int().min(range.min).max(range.max);

/** Normalized targets in the user's unit, bounded like the plan editor's. */
export const explicitTargetsSchema = z
  .strictObject({
    sets: bounded(PLANNED_TARGET_BOUNDS.sets).nullable(),
    repMin: bounded(PLANNED_TARGET_BOUNDS.reps).nullable(),
    repMax: bounded(PLANNED_TARGET_BOUNDS.reps).nullable(),
    targetLoad: z.number().min(0).max(MAX_LOAD_IN_USER_UNIT).nullable(),
    targetDurationSeconds: bounded(PLANNED_TARGET_BOUNDS.durationSeconds).nullable(),
    restSeconds: bounded(PLANNED_TARGET_BOUNDS.restSeconds).nullable(),
  })
  .superRefine((targets, ctx) => {
    if (
      targets.repMin !== null &&
      targets.repMax !== null &&
      targets.repMin > targets.repMax
    ) {
      ctx.addIssue({ code: "custom", message: "repMin must not exceed repMax." });
    }
  });

export type ExplicitTargets = z.infer<typeof explicitTargetsSchema>;

export const editProposalItemSchema = z.discriminatedUnion("mode", [
  z.strictObject({
    mode: z.literal("permission"),
    plannedExerciseId: uuid,
    optionId: z.string().min(1).max(200),
  }),
  z.strictObject({
    mode: z.literal("user_explicit"),
    plannedExerciseId: uuid,
    /** The user saw the normalized values and confirmed them. */
    confirmed: z.literal(true),
    targets: explicitTargetsSchema,
  }),
  z.strictObject({
    mode: z.literal("substitute"),
    plannedExerciseId: uuid,
    replacementExerciseId: uuid,
  }),
]);

export type EditProposalItem = z.infer<typeof editProposalItemSchema>;

export const editProposalSchema = z
  .strictObject({
    kind: z.literal("edit_proposal"),
    schemaVersion: z.literal(EDIT_PROPOSAL_SCHEMA_VERSION),
    cycleId: uuid,
    baseRevision: z.int().nonnegative(),
    unit: z.enum(["kg", "lb"]),
    policyVersion: z.string().min(1).max(100),
    source: z.enum(["coach", "user"]),
    reason: z.string().trim().max(MAX_EDIT_REASON_LENGTH).nullable(),
    items: z.array(editProposalItemSchema).min(1).max(MAX_EDIT_ITEMS),
  })
  .superRefine((envelope, ctx) => {
    if (
      envelope.source === "coach" &&
      envelope.items.some((item) => item.mode === "user_explicit")
    ) {
      ctx.addIssue({
        code: "custom",
        message: "A coach proposal cannot carry user-entered targets.",
      });
    }
    const seen = new Set<string>();
    for (const item of envelope.items) {
      if (seen.has(item.plannedExerciseId)) {
        ctx.addIssue({
          code: "custom",
          message: "Each planned exercise may appear once in an edit.",
        });
      }
      seen.add(item.plannedExerciseId);
    }
  });

export type EditProposal = z.infer<typeof editProposalSchema>;

/** What a client sends to draft an edit from its own reviewed values or offers. */
export const editDraftRequestSchema = z.strictObject({
  /** Minted by the client per review, so a retried draft replays instead of duplicating. */
  requestId: z.uuid(),
  expectedRevision: z.int().nonnegative(),
  reason: z.string().trim().max(MAX_EDIT_REASON_LENGTH).optional(),
  items: z.array(editProposalItemSchema).min(1).max(MAX_EDIT_ITEMS),
});

export type EditDraftRequest = z.infer<typeof editDraftRequestSchema>;
