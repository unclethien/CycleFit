import { z } from "zod";
import { workoutOperationSchema } from "./operations";

const plannedStart = workoutOperationSchema.options[0].refine(
  (operation) =>
    operation.payload.cycleId != null && operation.payload.workoutDayId != null,
  "Recovery requires the original planned workout identifiers.",
);

export const workoutRecoveryRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("preview"), operation: plannedStart }),
  z.strictObject({
    action: z.literal("recover"),
    operation: plannedStart,
    token: z.string().min(1).max(4096),
  }),
]);

export const recoveryCandidateSchema = z.object({
  revision: z.int().nonnegative(),
  plannedFor: z.iso.date(),
  dayName: z.string().nullable(),
  token: z.string().min(1).max(4096),
});
export type RecoveryCandidate = z.infer<typeof recoveryCandidateSchema>;

export const workoutRecoveryResultSchema = z.object({
  kind: z.literal("start_session"),
  entityId: z.uuid(),
  appliedAt: z.iso.datetime({ offset: true }),
  detail: z.record(z.string(), z.unknown()),
});
export const workoutRecoveryPreviewSchema = z.object({
  candidates: z.array(recoveryCandidateSchema),
  alreadyApplied: workoutRecoveryResultSchema.optional(),
});
