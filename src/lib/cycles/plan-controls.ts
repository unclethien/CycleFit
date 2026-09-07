import { z } from "zod";

/** A preview references existing validated drafts; it does not duplicate their schema. */
export const planChangeRequestSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    requestId: z.uuid(),
    cycleId: z.uuid(),
    kind: z.enum(["reset", "skip", "edit"]),
    expectedRevision: z.int().nonnegative(),
    contextHash: z.string().regex(/^[a-f0-9]{64}$/),
    draftId: z.uuid().optional(),
    requestedDate: z.iso.date().optional(),
  })
  .superRefine((request, ctx) => {
    if (request.kind === "skip" && (!request.requestedDate || request.draftId)) {
      ctx.addIssue({
        code: "custom",
        message: "Rest-day previews require a date, not a draft.",
      });
    }
    if (request.kind !== "skip" && request.requestedDate) {
      ctx.addIssue({
        code: "custom",
        message: "Only rest-day previews accept a requested date.",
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

export const planChangeApprovalSchema = z.strictObject({
  requestId: z.uuid(),
  expectedRevision: z.int().nonnegative(),
  contextHash: z.string().regex(/^[a-f0-9]{64}$/),
  acknowledgeAvailabilityException: z.boolean().default(false),
});
