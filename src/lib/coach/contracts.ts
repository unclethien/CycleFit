import { z } from "zod";

export const COACH_USER_MESSAGE_LIMIT = 4000;
export const COACH_RESPONSE_CHARACTER_LIMIT = 16000;
export const COACH_REQUEST_DEADLINE_MS = 45000;

/**
 * The coach's generation cap. A reply plus a proposal fits comfortably; a
 * model that wants more has wandered, and the truncated answer is rejected.
 */
export const COACH_OUTPUT_TOKEN_CAP = 2_000;

/**
 * What a turn the coach marked off-topic stores and shows, in place of the
 * model's answer. Fixed text, with no coach name and nothing the model wrote,
 * so an answer about something else never reaches the user in any form.
 */
export const COACH_OFF_TOPIC_REPLY =
  "I can only help with your training: your plan, workouts, exercises, and recovery like sleep and food around training. Ask me about any of those.";

export const coachSendSchema = z.strictObject({
  requestId: z.uuid(),
  threadId: z.uuid(),
  text: z.string().trim().min(1).max(COACH_USER_MESSAGE_LIMIT),
});

/**
 * Proposal kinds a client build can display, named by the client that sends.
 *
 * A PWA stays installed across a deployment, so the browser asking this turn is
 * not necessarily the browser the server was built with. An older one parses
 * only the proposal kinds it shipped with and rejects the whole response on any
 * other, which turns a helpful suggestion into a failed send. So the client says
 * what it can render and the server offers nothing else.
 *
 * Deliberately NOT part of `coachSendSchema`: that object is hashed to decide
 * whether a repeated request id is the same request, and an app that updates
 * between a failure and its retry would otherwise look like a different one and
 * be refused. What the client can display is not part of what it asked.
 *
 * This is a compatibility signal and never a permission. Claiming a capability
 * gets a client nothing but the chance to be offered something; every proposal
 * is still validated against the server's own offers and re-derived under the
 * cycle's lock at approval.
 */
export const COACH_CAPABILITIES = [
  "swap_days",
  "reschedule_days",
  "catch_up_day",
  "reset_starts_on",
  "reset_start_with",
  "end_plan",
  "delete_plan",
  "rewrite_days",
  "rewrite_start_with",
  "extend_plan",
  "coach_day_edits",
] as const;

export type CoachClientCapability = (typeof COACH_CAPABILITIES)[number];

/**
 * What THIS build claims on every send: only the behaviours its UI can render
 * and its schemas can parse. Narrower than `COACH_CAPABILITIES`, which is
 * everything the server knows how to gate; a capability joins this list in the
 * change that teaches the client to display it, never before.
 */
export const COACH_CLIENT_CAPABILITIES = [
  "swap_days",
  "reschedule_days",
  "catch_up_day",
  "reset_starts_on",
  "reset_start_with",
  "end_plan",
  "rewrite_days",
  "rewrite_start_with",
  "extend_plan",
  "coach_day_edits",
] as const satisfies readonly CoachClientCapability[];

/**
 * What a client claims, read leniently: any strings, keeping the ones this
 * build knows. A newer bundle talking to an older or rolled-back server names
 * capabilities the server has never heard of, and refusing the whole message
 * for that would cost the user a reply for a claim that grants nothing anyway.
 */
export const coachClientCapabilitiesSchema = z
  .array(z.string())
  .transform((claimed): CoachClientCapability[] =>
    COACH_CAPABILITIES.filter((known) => claimed.includes(known)),
  );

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
