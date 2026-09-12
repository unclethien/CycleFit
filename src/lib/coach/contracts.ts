import { z } from "zod";

export const COACH_USER_MESSAGE_LIMIT = 4000;
export const COACH_RESPONSE_CHARACTER_LIMIT = 16000;
export const COACH_REQUEST_DEADLINE_MS = 45000;

/**
 * The coach's generation cap. A reply plus a proposal fits comfortably; a
 * model that wants more has wandered, and the truncated answer is rejected.
 */
export const COACH_OUTPUT_TOKEN_CAP = 2_000;

export const coachSendSchema = z.strictObject({
  requestId: z.uuid(),
  threadId: z.uuid(),
  text: z.string().trim().min(1).max(COACH_USER_MESSAGE_LIMIT),
});

export const coachCompletionSchema = z.strictObject({
  text: z.string().trim().min(1).max(COACH_RESPONSE_CHARACTER_LIMIT),
  aiRunId: z.uuid().optional(),
  proposalId: z.uuid().optional(),
});

export type CoachSend = z.infer<typeof coachSendSchema>;

// Private text is plain text, not executable HTML or a system instruction.
export const COACH_MESSAGE_STATUSES = [
  "pending",
  "completed",
  "failed",
  "cancelled",
  "timeout",
] as const;
