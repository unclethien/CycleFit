import { z } from "zod";

import {
  COACH_CLIENT_CAPABILITIES,
  COACH_MESSAGE_STATUSES,
} from "@/lib/coach/contracts";
import {
  editPreviewSchema,
  endPreviewSchema,
  extendPreviewSchema,
  reschedulePreviewSchema,
  resetPreviewSchema,
  restDayPreviewSchema,
  rewritePreviewSchema,
  swapPreviewSchema,
} from "@/lib/cycles/plan-change-client";
import { accountFetch } from "@/lib/query/account-fetch";

/**
 * The client half of a coach conversation.
 *
 * Its own fetch rather than `fetchJson` for one reason: the coach's failures
 * are not interchangeable. "The coach is off on this deployment", "it took too
 * long", "that reply was cancelled" and "another reply is already running" ask
 * different things of the user, and the server already says which in
 * `error.details.reason`. `HttpError` carries only the status, so a screen
 * built on it would have to guess — and would end up offering Retry for a
 * conversation that was deliberately cancelled.
 *
 * Responses are parsed, not cast, like the plan-change client: a message
 * status the client misreads is a pending reply rendered as an answer.
 * Browser-safe — no server imports.
 */

export const COACH_FAILURES = [
  "ai_disabled",
  "not_found",
  "conflict",
  "context_too_large",
  "failed",
  "timeout",
  "cancelled",
] as const;

export type CoachFailure = (typeof COACH_FAILURES)[number];

/** The failures a fresh attempt could plausibly get past. */
const RETRYABLE: ReadonlySet<CoachFailure> = new Set<CoachFailure>([
  "failed",
  "timeout",
]);

const failureSchema = z.object({
  error: z.object({
    message: z.string(),
    details: z
      .object({
        reason: z.enum(COACH_FAILURES).nullish(),
        messageId: z.uuid().nullish(),
      })
      .nullish(),
  }),
});

/**
 * A refusal from the coach endpoints.
 *
 * `reason` is null for the failures that are not the coach's own — a rate
 * limit, an expired session, a proxy's 502 — and those are retryable in the
 * plain sense that nothing was decided.
 */
export class CoachError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly reason: CoachFailure | null,
    readonly messageId: string | null,
  ) {
    super(message);
    this.name = "CoachError";
  }

  get retryable(): boolean {
    if (this.reason === null) return this.status !== 401 && this.status !== 403;
    return RETRYABLE.has(this.reason);
  }
}

export const coachThreadSchema = z.object({
  id: z.uuid(),
  cycleId: z.uuid().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type CoachThread = z.infer<typeof coachThreadSchema>;

export const coachMessageSchema = z.object({
  id: z.uuid(),
  threadId: z.uuid(),
  requestId: z.uuid(),
  role: z.enum(["user", "assistant"]),
  /** Plain text. Rendered as text — never as HTML, markdown or a link. */
  text: z.string(),
  status: z.enum(COACH_MESSAGE_STATUSES),
  deadlineAt: z.iso.datetime({ offset: true }).nullable(),
  aiRunId: z.uuid().nullable(),
  proposalId: z.uuid().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  completedAt: z.iso.datetime({ offset: true }).nullable(),
});
export type CoachMessage = z.infer<typeof coachMessageSchema>;

/** The proposal kinds this build can review. */
export const KNOWN_COACH_PROPOSAL_KINDS = [
  "skip",
  "reset",
  "edit",
  "swap",
  "reschedule",
  "rewrite",
  "end",
  "extend",
] as const;
export type KnownCoachProposalKind = (typeof KNOWN_COACH_PROPOSAL_KINDS)[number];

function isKnownKind(kind: string): kind is KnownCoachProposalKind {
  return (KNOWN_COACH_PROPOSAL_KINDS as readonly string[]).includes(kind);
}

const knownCoachProposalSchema = z.object({
  proposalId: z.uuid(),
  requestId: z.uuid(),
  kind: z.enum(KNOWN_COACH_PROPOSAL_KINDS),
  cycleId: z.uuid(),
  expectedRevision: z.int().min(0),
  contextHash: z.string().regex(/^[a-f0-9]{64}$/),
  reason: z.string().nullable(),
  /** What the user asked a reset's or a rewrite's new days to do. */
  wish: z.string().optional(),
  /** The session a reset's or a rewrite's new days were asked to open with. */
  startWith: z.string().optional(),
  /**
   * What the offer was computed from on the turn that recorded it. Null on a
   * replayed turn — approval re-derives everything under the cycle's lock, so
   * a preview recomputed later could only disagree with what was recorded.
   */
  preview: z
    .discriminatedUnion("kind", [
      restDayPreviewSchema,
      resetPreviewSchema,
      editPreviewSchema,
      swapPreviewSchema,
      reschedulePreviewSchema,
      rewritePreviewSchema,
      endPreviewSchema,
      extendPreviewSchema,
    ])
    .nullable(),
});
export type KnownCoachProposal = z.infer<typeof knownCoachProposalSchema>;

/**
 * A proposal of a kind a newer server recorded and this build cannot review.
 * It parses so the reply is not lost, and it renders as "update the app" with
 * nothing to approve. It stays pending on the server, approvable from a build
 * that knows it.
 */
const unknownCoachProposalSchema = z.object({
  proposalId: z.uuid(),
  requestId: z.uuid(),
  kind: z.string().refine((kind) => !isKnownKind(kind)),
});
export type UnknownCoachProposal = z.infer<typeof unknownCoachProposalSchema>;

/**
 * Tried in order, so a known kind with a malformed body still fails the parse
 * (it falls through to the second branch, which refuses a known kind) rather
 * than being shown as something this build cannot read.
 */
export const coachProposalSchema = z.union([
  knownCoachProposalSchema,
  unknownCoachProposalSchema,
]);
export type CoachProposal = KnownCoachProposal | UnknownCoachProposal;

export function isKnownCoachProposal(
  proposal: CoachProposal,
): proposal is KnownCoachProposal {
  return isKnownKind(proposal.kind);
}

const threadResponseSchema = z.object({ thread: coachThreadSchema });
const threadsResponseSchema = z.object({ threads: z.array(coachThreadSchema) });
const conversationSchema = z.object({
  thread: coachThreadSchema,
  messages: z.array(coachMessageSchema),
});
export type CoachConversation = z.infer<typeof conversationSchema>;

const sendResponseSchema = z.object({
  replayed: z.boolean(),
  message: coachMessageSchema,
  proposal: coachProposalSchema.nullable(),
});
export type CoachSendResponse = z.infer<typeof sendResponseSchema>;

const cancelResponseSchema = z.object({ message: coachMessageSchema });

const threads = (path = "") => `/api/coach/threads${path}`;

async function refusal(response: Response): Promise<CoachError> {
  let message = `Request failed (${String(response.status)})`;
  let reason: CoachFailure | null = null;
  let messageId: string | null = null;
  try {
    const parsed = failureSchema.safeParse(await response.json());
    if (parsed.success) {
      message = parsed.data.error.message;
      reason = parsed.data.error.details?.reason ?? null;
      messageId = parsed.data.error.details?.messageId ?? null;
    }
  } catch {
    // A non-JSON body (a proxy's HTML error) — the status is all there is.
  }
  return new CoachError(response.status, message, reason, messageId);
}

async function request<T>(
  schema: z.ZodType<T>,
  url: string,
  init?: RequestInit,
): Promise<T> {
  const response = await accountFetch(url, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });
  if (!response.ok) throw await refusal(response);
  return schema.parse(await response.json());
}

export async function createCoachThread(cycleId?: string): Promise<CoachThread> {
  const { thread } = await request(threadResponseSchema, threads(), {
    method: "POST",
    body: JSON.stringify(cycleId ? { cycleId } : {}),
  });
  return thread;
}

export async function listCoachThreads(): Promise<CoachThread[]> {
  return (await request(threadsResponseSchema, threads())).threads;
}

export async function readCoachThread(threadId: string): Promise<CoachConversation> {
  return request(conversationSchema, threads(`/${threadId}`));
}

/**
 * Sends one message and waits for the reply.
 *
 * The request id is the client's, minted once per attempt: sending the same id
 * again returns the saved reply instead of asking a second time, and a
 * deliberate retry after a failure mints a new one.
 *
 * `capabilities` is what THIS build can render. `coachProposalSchema` above
 * rejects the whole response on a kind it does not know, so a server that has
 * shipped a new proposal kind must be told what the installed app understands
 * before it offers one. Sent on every turn rather than negotiated once: an app
 * updates between turns, and there is nowhere durable to record the answer.
 */
export async function sendCoachMessage(
  threadId: string,
  send: { requestId: string; text: string },
  signal?: AbortSignal,
): Promise<CoachSendResponse> {
  return request(sendResponseSchema, threads(`/${threadId}/messages`), {
    method: "POST",
    body: JSON.stringify({ ...send, capabilities: [...COACH_CLIENT_CAPABILITIES] }),
    ...(signal ? { signal } : {}),
  });
}

/** Stops a reply still being generated. The database decides whether it was still pending. */
export async function cancelCoachReply(
  threadId: string,
  messageId: string,
): Promise<CoachMessage> {
  const { message } = await request(
    cancelResponseSchema,
    threads(`/${threadId}/messages/${messageId}/cancel`),
    { method: "POST" },
  );
  return message;
}

/** Deletes the conversation and every message in it. */
export async function deleteCoachThread(threadId: string): Promise<void> {
  const response = await accountFetch(threads(`/${threadId}`), { method: "DELETE" });
  if (!response.ok) throw await refusal(response);
}
