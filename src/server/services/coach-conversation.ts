import "server-only";
import { uuidv7 } from "uuidv7";

import {
  COACH_OFF_TOPIC_REPLY,
  COACH_REQUEST_DEADLINE_MS,
  type CoachClientCapability,
  type CoachSend,
} from "@/lib/coach/contracts";
import { coachInputByteBudget, fitHistoryToBudget } from "@/lib/coach/input-budget";
import { numbersWithinLimits } from "@/domain/planning/coach-edit-bounds";
import { limitToEditWindow } from "@/lib/coach/plan-window";
import { withCoachDefaults } from "@/lib/coach/preferences";
import type { EnvelopeItem } from "@/lib/cycles/edit-proposal";
import type { PlanChangeRequest } from "@/lib/cycles/plan-controls";
import { EXTEND_WEEKS } from "@/domain/planning/extend-cycle";
import {
  dayNameKey,
  isGenericDayName,
  withoutVariantToken,
} from "@/domain/planning/start-with-day";
import { resetStartDates, shiftDate } from "@/lib/cycles/start-date";
import { getAiGateway } from "@/server/ai/gateway";
import type {
  AiGateway,
  CoachActionOffer,
  CoachProposal,
  CoachReply,
  CoachEditLimit,
  CoachReplyInput,
  CoachTurn,
} from "@/server/ai/gateway/types";
import { coachInputBytes } from "@/server/ai/prompts/coach-v1";
import {
  coachEditItemsOf,
  MAX_COACH_NOTE_LENGTH,
} from "@/server/ai/schemas/coach-response";
import { env } from "@/server/env";
import {
  beginCoachTurn,
  cancelCoachMessage as cancelCoachMessageRow,
  CoachRepositoryError,
  completeCoachTurn,
  failCoachTurn,
  findCoachThread,
  findPlanChangeRequestById,
  findThreadProposals,
  readCoachMessages,
  recordPlanChangeRequest,
  deleteCoachThread,
  type CoachMessageRow,
} from "@/server/repositories/coach";
import { findPreferences } from "@/server/repositories/profile";
import { assembleCoachContext } from "@/server/services/coach-context";
import { PLAN_MOVED_NOTE, currentCoachText } from "@/server/services/coach-notes";
import {
  computeEditOffers,
  draftCarriesCoachEdits,
  draftEditProposal,
  painRefusalFor,
  type DayEditOffers,
  type PlanEditPreview,
} from "@/server/services/coach-plan-proposal";
import {
  previewPlanControl,
  readCatchUpOffer,
  readSwapDayOptions,
  type PlanControlPreview,
} from "@/server/services/plan-controls";
import type { RecordedPlanChange } from "@/server/services/plan-change-approval";
import { cancelPlanChange } from "@/server/services/plan-replacement";

/**
 * One coach turn, end to end (docs/AI_SAFETY.md "The coach").
 *
 * The turn is claimed durably first, so a second device or a retried request
 * finds it rather than starting another. The model is then shown allowlisted
 * context and the actions the server has already decided are possible, and
 * whatever it proposes is checked against that same list before anything is
 * recorded. A proposal that survives becomes a pending `plan_change_requests`
 * row — intent, not a change — and approval goes through the Phase 2 apply
 * path with its own locks. The coach has no other way to touch a plan.
 *
 * Cancellation is authoritative in the database: the local fetch is aborted
 * when it is reachable, and a late answer is discarded because completion only
 * writes to a turn that is still pending and whose thread still exists.
 */

export type CoachMessageView = {
  id: string;
  threadId: string;
  requestId: string;
  role: "user" | "assistant";
  text: string;
  status: CoachMessageRow["status"];
  deadlineAt: string | null;
  aiRunId: string | null;
  proposalId: string | null;
  createdAt: string;
  completedAt: string | null;
};

/**
 * Every kind a recorded request can have, which is what a replayed turn can
 * show. Wider than what a turn records (a delete is recorded by a later
 * change): the capability gates below decide which of these a given client is
 * told about.
 */
export type CoachProposalKind = RecordedPlanChange["kind"];

/**
 * The capability a client must have claimed before it is offered or shown a
 * kind. A kind missing here is displayable by every client, including one that
 * sends no capabilities at all (an empty set). This table and `clientCanShow`
 * are the one place a kind and its capability are paired: the offers, and so
 * their acceptance and record, and the replay of a recorded request all ask it,
 * so they cannot disagree about who may see a kind.
 */
const KIND_CAPABILITY: Partial<Record<CoachProposalKind, CoachClientCapability>> = {
  swap: "swap_days",
  reschedule: "reschedule_days",
  rewrite: "rewrite_days",
  end: "end_plan",
  delete: "delete_plan",
  extend: "extend_plan",
};

function clientCanShow(
  kind: CoachProposalKind,
  capabilities: ReadonlySet<CoachClientCapability>,
): boolean {
  const required = KIND_CAPABILITY[kind];
  return required === undefined || capabilities.has(required);
}

/** What a client needs to review and approve the proposal, and nothing it could alter. */
export type CoachProposalView = {
  proposalId: string;
  requestId: string;
  kind: CoachProposalKind;
  cycleId: string;
  expectedRevision: number;
  contextHash: string;
  reason: string | null;
  /** What the user asked a reset's new plan to do about its order, when they did. */
  wish?: string;
  /** The session a reset's or a rewrite's new days open with, when it names one. */
  startWith?: string;
  /**
   * The preview the offer was computed from, on the turn that recorded it. A
   * replayed turn carries null: recomputing a preview later could disagree with
   * what was recorded, and approval re-derives everything under the lock anyway.
   */
  preview: PlanControlPreview | PlanEditPreview | null;
};

export type CoachSendFailure =
  | "ai_disabled"
  | "not_found"
  | "conflict"
  | "context_too_large"
  | "failed"
  | "timeout"
  | "cancelled";

export type CoachSendOutcome =
  | {
      ok: true;
      replayed: boolean;
      message: CoachMessageView;
      proposal: CoachProposalView | null;
    }
  | { ok: false; reason: CoachSendFailure; message: string; messageId: string | null };

const FAILURE_MESSAGES: Record<CoachSendFailure, string> = {
  ai_disabled:
    "The coach is not available on this deployment. Plan controls still work.",
  not_found: "That conversation does not exist.",
  conflict: "That conversation already has a reply in progress.",
  context_too_large:
    "Your plan and history are too large to send to the coach in one turn.",
  failed: "The coach could not answer this time. Send the message again to retry.",
  timeout: "The coach took too long to answer. Send the message again to retry.",
  cancelled: "This message was cancelled.",
};

export type CoachConversationDeps = {
  gateway?: AiGateway | null;
  now?: () => Date;
  /**
   * Proposal kinds the client that sent this turn can display.
   *
   * An installed PWA outlives a deployment, so the browser asking is not
   * necessarily the one this server was built with. A kind absent from this
   * list is never offered to the model and never returned, because a build that
   * cannot parse it rejects the whole response — the user would see a failed
   * send where the coach was trying to help.
   *
   * Empty is the honest default: the only client that cannot name a capability
   * is one from before capabilities existed.
   *
   * A compatibility signal, never a permission. What a client claims decides
   * only what it may be OFFERED; every proposal is still checked against the
   * server's own offers here and re-derived under the cycle's lock at approval.
   */
  capabilities?: readonly CoachClientCapability[];
};

/** Upstream calls this process can still reach, by pending assistant message id. */
const inFlight = new Map<string, { threadId: string; controller: AbortController }>();

export async function sendCoachMessage(
  userId: string,
  threadId: string,
  send: Omit<CoachSend, "threadId">,
  deps: CoachConversationDeps = {},
): Promise<CoachSendOutcome> {
  const gateway = deps.gateway === undefined ? getAiGateway() : deps.gateway;
  if (gateway === null) return refuse("ai_disabled");
  const now = deps.now ?? (() => new Date());
  const capabilities = new Set(deps.capabilities ?? []);

  const thread = await findCoachThread(userId, threadId);
  if (!thread) return refuse("not_found");

  let turn: Awaited<ReturnType<typeof beginCoachTurn>>;
  try {
    turn = await beginCoachTurn(userId, { ...send, threadId });
  } catch (error) {
    if (error instanceof CoachRepositoryError) return refuse(error.reason);
    throw error;
  }
  if (!turn.message) throw new Error("beginCoachTurn returned no assistant row");
  if (turn.replayed) {
    return {
      ok: true,
      replayed: true,
      message: toView(turn.message),
      proposal: await recordedProposalView(
        userId,
        turn.message.proposalId,
        capabilities,
      ),
    };
  }
  const pending = turn.message;
  const requestId = send.requestId;

  const controller = new AbortController();
  inFlight.set(pending.id, { threadId, controller });
  const deadlineAt =
    pending.deadlineAt?.getTime() ?? now().getTime() + COACH_REQUEST_DEADLINE_MS;
  const timer = setTimeout(
    () => controller.abort(new DOMException("coach deadline", "TimeoutError")),
    Math.max(0, deadlineAt - now().getTime()),
  );

  /**
   * The proposal this turn recorded, until the turn that carries it is stored.
   * A proposal is a row in `plan_change_requests`, not a message, so a turn that
   * fails after recording one would otherwise leave it approvable from a card
   * the user never saw.
   */
  let recordedProposal: { cycleId: string; requestId: string } | null = null;

  try {
    const assembled = await assembleCoachContext(userId, thread.cycleId, now());
    const { offers, limits } = await offersFor(userId, assembled, now(), capabilities);
    const preferences = withCoachDefaults((await findPreferences(userId)) ?? {});
    const turns = (await readCoachMessages(userId, threadId))
      .filter((row) => row.status === "completed" && row.requestId !== requestId)
      .map((row): CoachTurn => ({ role: row.role, text: row.text }));

    const base: Omit<CoachReplyInput, "history" | "historyTrimmed"> = {
      userId,
      preferences,
      context: assembled.context,
      offers: offers.map((offer) => offer.offer),
      editLimits: limits,
      message: send.text,
    };
    const fitted = fitHistoryToBudget(
      turns,
      (history) =>
        coachInputBytes({
          ...base,
          history,
          historyTrimmed: history.length < turns.length,
        }),
      coachInputByteBudget(env.COACH_INPUT_TOKEN_BUDGET),
    );
    if (!fitted.ok) {
      await failCoachTurn(userId, threadId, requestId, "failed");
      return refuse("context_too_large", pending.id);
    }

    const result = await gateway.coachReply(
      { ...base, history: fitted.history, historyTrimmed: fitted.trimmed },
      { signal: controller.signal },
    );

    if (controller.signal.aborted) {
      return await closeAborted(
        userId,
        threadId,
        requestId,
        pending.id,
        controller.signal,
      );
    }
    if (result.outcome !== "ok") {
      const status = result.outcome === "timeout" ? "timeout" : "failed";
      const closed = await failCoachTurn(userId, threadId, requestId, status);
      return refuse(closed ? status : "cancelled", pending.id);
    }

    if (!result.data.onTopic) {
      // The coach judged the message not to be about training. Its whole
      // answer is dropped, proposal and notes too, and the turn keeps only the
      // fixed refusal, so nothing it wrote about something else is shown.
      const refused = await completeCoachTurn(userId, threadId, requestId, {
        text: COACH_OFF_TOPIC_REPLY,
        ...(isUuid(result.runId) ? { aiRunId: result.runId } : {}),
      });
      if (!refused) return refuse("cancelled", pending.id);
      return { ok: true, replayed: false, message: toView(refused), proposal: null };
    }

    const verdict = acceptProposal(
      result.data.proposal,
      offers,
      assembled.context.today,
    );
    // An exercise pain was flagged on is kept out of the offers, so a proposal
    // that names one reads as forged. It is a refusal that says why instead.
    const painNote = verdict.ok
      ? null
      : await painRefusalOf(userId, result.data.proposal, now());
    if (!verdict.ok && painNote === null) {
      await failCoachTurn(userId, threadId, requestId, "failed");
      return refuse("failed", pending.id);
    }
    const accepted = verdict.ok ? verdict : { ok: true as const, offer: null };

    let recorded: RecordedProposal | null = null;
    let refusalNote: string | null = painNote;
    if (accepted.offer !== null && assembled.cycle !== null && result.data.proposal) {
      try {
        recorded = await recordProposal(
          userId,
          assembled.cycle,
          result.data.proposal,
          accepted.offer,
          result.data.proposalReason,
          now(),
        );
        recordedProposal = {
          cycleId: assembled.cycle.id,
          requestId: recorded.request.requestId,
        };
        // The reply may say the new days start with a session the server did
        // not keep, so it is told that it will not be guaranteed.
        const named = result.data.proposal;
        if (
          named.kind === "rewrite_days" &&
          named.startWith &&
          recorded.request.kind === "rewrite" &&
          recorded.request.startWith === undefined
        )
          refusalNote = unmatchedStartNote(named.startWith);
      } catch (error) {
        if (error instanceof EditRefusal) refusalNote = error.message;
        else if (error instanceof CoachRepositoryError)
          // The reply was written about a plan that is no longer the one on
          // screen, so it may promise a card that is not coming.
          refusalNote = PLAN_MOVED_NOTE;
        else if (error instanceof ProposalNotDrafted) refusalNote = NOT_DRAFTED_NOTE;
        else throw error;
        // The plan moved under the conversation, or an edit went past what the
        // coach may set; the reply stands, the proposal does not.
        recorded = null;
      }
    }

    const completed = await completeCoachTurn(userId, threadId, requestId, {
      text: assistantText(result.data, refusalNote),
      ...(isUuid(result.runId) ? { aiRunId: result.runId } : {}),
      ...(recorded ? { proposalId: recorded.id } : {}),
    });
    if (!completed) {
      // Cancelled, expired or deleted while the model answered: nothing is kept.
      if (recorded && assembled.cycle)
        await cancelPlanChange(
          userId,
          assembled.cycle.id,
          recorded.request.requestId,
          now(),
        );
      recordedProposal = null;
      return refuse("cancelled", pending.id);
    }
    // Stored with the turn: the card the user will see now owns the proposal.
    recordedProposal = null;

    return {
      ok: true,
      replayed: false,
      message: toView(completed),
      proposal: recorded
        ? {
            proposalId: recorded.id,
            requestId: recorded.request.requestId,
            kind: recorded.request.kind,
            cycleId: recorded.request.cycleId,
            expectedRevision: recorded.request.expectedRevision,
            contextHash: recorded.request.contextHash,
            reason: result.data.proposalReason,
            ...(recorded.request.wish ? { wish: recorded.request.wish } : {}),
            ...(recorded.request.startWith
              ? { startWith: recorded.request.startWith }
              : {}),
            preview: recorded.preview,
          }
        : null,
    };
  } catch (error) {
    // Whatever stopped the turn, a proposal it recorded must not outlive it.
    if (recordedProposal)
      await cancelPlanChange(
        userId,
        recordedProposal.cycleId,
        recordedProposal.requestId,
        now(),
      ).catch((cause: unknown) => {
        console.warn("could not withdraw the proposal of a failed coach turn", cause);
      });
    if (error instanceof CoachRepositoryError && error.reason === "not_found") {
      // The thread was deleted mid-turn; deletion wins and the answer is dropped.
      return refuse("cancelled", pending.id);
    }
    await failCoachTurn(userId, threadId, requestId, "failed").catch(() => null);
    throw error;
  } finally {
    clearTimeout(timer);
    inFlight.delete(pending.id);
  }
}

/** Marks the turn cancelled and aborts the upstream call when this process holds it. */
export async function cancelCoachMessage(
  userId: string,
  threadId: string,
  messageId: string,
): Promise<CoachMessageView | null> {
  const cancelled = await cancelCoachMessageRow(userId, threadId, messageId);
  inFlight
    .get(messageId)
    ?.controller.abort(new DOMException("cancelled", "AbortError"));
  return cancelled ? toView(cancelled) : null;
}

/** Aborts every upstream call this process holds for a thread being deleted. */
export function abortThreadInFlight(threadId: string): void {
  for (const [messageId, entry] of inFlight) {
    if (entry.threadId !== threadId) continue;
    entry.controller.abort(new DOMException("thread deleted", "AbortError"));
    inFlight.delete(messageId);
  }
}

/**
 * Deletes a conversation and revokes what it proposed.
 *
 * Three things have to end together, because each outlives the other two on its
 * own. The rows go, so the content is gone. Any reply still being generated is
 * aborted, so nothing arrives to complete a message that no longer exists. And
 * every still-open proposal the conversation recorded is withdrawn — a proposal
 * is a row in `plan_change_requests`, not a message, so deleting the thread
 * leaves it approvable from a screen the user believes they closed. Withdrawal
 * runs first: the link to the proposal lives on the message and cascades away
 * with the thread. Cancelling goes through the same path a dismissal from the
 * review card takes, so a drafted replacement cycle is discarded with it.
 */
export async function deleteCoachConversation(
  userId: string,
  threadId: string,
): Promise<void> {
  for (const proposal of await findThreadProposals(userId, threadId))
    await cancelPlanChange(userId, proposal.cycleId, proposal.requestId);
  await deleteCoachThread(userId, threadId);
  abortThreadInFlight(threadId);
}

export function toView(row: CoachMessageRow): CoachMessageView {
  return {
    id: row.id,
    threadId: row.threadId,
    requestId: row.requestId,
    role: row.role,
    text: currentCoachText(row.text),
    status: row.status,
    deadlineAt: row.deadlineAt?.toISOString() ?? null,
    aiRunId: row.aiRunId,
    proposalId: row.proposalId,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
  };
}

// --- offers -----------------------------------------------------------------

type OfferWithPreview = {
  offer: CoachActionOffer;
  /** The preview an available control offer was computed from; null when closed. */
  preview: PlanControlPreview | null;
};

/**
 * The actions the server would let this user take right now, computed by the
 * same read-only previews the manual controls use. An offer the preview refuses
 * is still listed, as unavailable and with the reason, so the coach can say why
 * rather than guess.
 */
async function offersFor(
  userId: string,
  assembled: Awaited<ReturnType<typeof assembleCoachContext>>,
  now: Date,
  capabilities: ReadonlySet<CoachClientCapability>,
): Promise<{ offers: OfferWithPreview[]; limits: CoachEditLimit[] }> {
  const cycle = assembled.cycle;
  if (cycle === null || cycle.status !== "active") return { offers: [], limits: [] };
  const canSwap = clientCanShow("swap", capabilities);
  const canReschedule = clientCanShow("reschedule", capabilities);
  const canChooseStart = capabilities.has("reset_starts_on");
  const startWithDays = capabilities.has("reset_start_with")
    ? assembled.trainingDayNames
    : undefined;
  const rewriteStartWithDays = capabilities.has("rewrite_start_with")
    ? assembled.trainingDayNames
    : undefined;
  const today = assembled.context.today;
  // A kind the client cannot show is not even previewed: an offer nobody can
  // display is budget spent on a proposal the model must be told not to make.
  const exitRequest = { expectedRevision: cycle.revision } as const;
  const [rest, resetNow, resetLater, edits, swap, catchUp, end, rewrite, ...extended] =
    await Promise.all([
      previewPlanControl(
        userId,
        cycle.id,
        {
          kind: "skip",
          expectedRevision: cycle.revision,
          requestedDate: assembled.context.today,
        },
        now,
      ),
      // A client that can show the day a plan starts on is offered the whole
      // window, so today and tomorrow are asked separately: a day trained today
      // closes today only, and the days after it stay open. Any other client's
      // reset opens today, as it always did.
      previewPlanControl(
        userId,
        cycle.id,
        {
          kind: "reset",
          expectedRevision: cycle.revision,
          ...(canChooseStart ? { startsOn: today } : {}),
        },
        now,
      ),
      canChooseStart
        ? previewPlanControl(
            userId,
            cycle.id,
            {
              kind: "reset",
              expectedRevision: cycle.revision,
              startsOn: shiftDate(today, 1),
            },
            now,
          )
        : null,
      computeEditOffers(userId, cycle.id, cycle.revision, now),
      // Not even read for a client that could not show the result: the dates are
      // the offer, and an offer nobody can display is budget spent on a proposal
      // the model must then be told not to make. A reschedule offers the same
      // dates from today on, so one read serves both.
      canSwap || canReschedule
        ? readSwapDayOptions(userId, cycle.id, cycle.revision, now)
        : null,
      // The skipped workouts the Today card and the Plan menu offer, from the
      // same read, so Kai never proposes a day those would refuse.
      capabilities.has("catch_up_day")
        ? readCatchUpOffer(userId, cycle.id, cycle.revision, now)
        : null,
      clientCanShow("end", capabilities)
        ? previewPlanControl(userId, cycle.id, { kind: "end", ...exitRequest }, now)
        : null,
      // The date is the server's today, never a value the model names.
      clientCanShow("rewrite", capabilities)
        ? previewPlanControl(
            userId,
            cycle.id,
            { kind: "rewrite", ...exitRequest, requestedDate: assembled.context.today },
            now,
          )
        : null,
      // Each count the offer may list is previewed on its own, because what a week
      // adds and where the plan then ends are the server's to state, and the model
      // is only ever shown a count that preview accepted.
      ...EXTEND_WEEKS.map((weeks) =>
        clientCanShow("extend", capabilities)
          ? previewPlanControl(
              userId,
              cycle.id,
              { kind: "extend", ...exitRequest, weeks },
              now,
            )
          : null,
      ),
    ]);

  // Edits reach a week ahead; the plan the coach reads is today and what is
  // left, so a row outside the window has neither an offer nor a reason.
  const window = limitToEditWindow(
    [...(edits?.offers ?? [])],
    [...(edits?.explanations.values() ?? [])],
    { startsOn: assembled.context.cycle?.startsOn ?? assembled.context.today },
    assembled.context.today,
  );

  const dayEdits = capabilities.has("coach_day_edits")
    ? dayEditOffer(edits?.dayEdits ?? null, window.offers)
    : null;

  return {
    offers: [
      rest.ok
        ? {
            offer: { kind: "rest_today", available: true, reason: null },
            preview: rest.preview,
          }
        : {
            offer: { kind: "rest_today", available: false, reason: rest.message },
            preview: null,
          },
      resetOffer(resetNow, resetLater, today, canChooseStart, startWithDays),
      ...(end === null ? [] : [controlOffer("end_plan", end)]),
      ...(rewrite === null
        ? []
        : [controlOffer("rewrite_days", rewrite, rewriteStartWithDays)]),
      ...(extended.some((previewed) => previewed === null)
        ? []
        : [
            extendOffer(
              extended.flatMap((previewed) => (previewed ? [previewed] : [])),
            ),
          ]),
      ...(swap === null || !canSwap ? [] : [swapOffer(swap)]),
      ...(swap === null || !canReschedule ? [] : [rescheduleOffer(swap)]),
      ...(catchUp === null ? [] : catchUpOffer(catchUp)),
      // Edit offers carry their whole bundle in the option id; the draft records them.
      ...window.offers.map((offer) => ({ offer, preview: null })),
      ...(dayEdits === null ? [] : [{ offer: dayEdits, preview: null }]),
    ],
    // A row the engine cannot raise yet is not an offer, but the reason is the
    // answer to "why can't I go up?", and only the server knows it.
    limits: window.limits,
  };
}

/**
 * The direct edits Kai may propose, as one offer.
 *
 * An exercise may be added only from the candidates the substitute offers
 * already list, so the pool is written once in the prompt and a proposal that
 * names an exercise outside it is forged. With no such candidates there is
 * nothing to add, and the days are not offered either.
 */
function dayEditOffer(
  dayEdits: DayEditOffers | null,
  windowed: readonly CoachActionOffer[],
): Extract<CoachActionOffer, { kind: "day_edits" }> | null {
  if (dayEdits === null) return null;
  const addExerciseIds = [
    ...new Set(
      windowed.flatMap((offer) =>
        offer.kind === "substitute"
          ? offer.candidates.map((candidate) => candidate.exerciseId)
          : [],
      ),
    ),
  ];
  const addDays = addExerciseIds.length > 0 ? dayEdits.addDays : [];
  if (dayEdits.rows.length === 0 && addDays.length === 0) return null;
  return { kind: "day_edits", rows: dayEdits.rows, addDays, addExerciseIds };
}

/**
 * The reset offer, with the days a fresh plan may start on when the client can
 * show the day, and the training days it may open with when the client can show
 * that.
 *
 * Such a client may follow training, because its card says what archiving costs
 * and which day the plan starts. One that cannot is not offered a reset of a
 * plan with workouts logged, where an unlabelled card would archive training
 * without saying so, and never names a start day.
 */
function resetOffer(
  now: Awaited<ReturnType<typeof previewPlanControl>>,
  later: Awaited<ReturnType<typeof previewPlanControl>> | null,
  today: string,
  canChooseStart: boolean,
  startWithDays: string[] | undefined,
): OfferWithPreview {
  // Listed on every reset offer a capable client gets, available or not: a
  // name the offer lists but cannot honour right now drops the proposal and
  // keeps the reply, where a name it never listed is a forgery.
  const withDays = startWithDays === undefined ? {} : { startWithDays };
  if (!canChooseStart) {
    if (!now.ok)
      return {
        offer: {
          kind: "reset_plan",
          available: false,
          reason:
            now.reason === "trained_today"
              ? "You already trained today, so a new plan can start tomorrow at the earliest."
              : now.message,
          ...withDays,
        },
        preview: null,
      };
    if (now.preview.kind === "reset" && now.preview.loggedWorkouts > 0)
      return {
        offer: {
          kind: "reset_plan",
          available: false,
          reason:
            "A fresh plan after training needs a newer version of the app. Update it, then ask again.",
          ...withDays,
        },
        preview: null,
      };
    return {
      offer: { kind: "reset_plan", available: true, reason: null, ...withDays },
      preview: now.preview,
    };
  }

  // Tomorrow is open exactly when nothing but the date stands in the way, and
  // so is every day after it.
  const startDates = [
    ...(now.ok ? [today] : []),
    ...(later?.ok ? resetStartDates(today, shiftDate(today, 1)) : []),
  ];
  const open = now.ok ? now : later?.ok ? later : null;
  if (open === null) {
    const refused = later ?? now;
    return {
      offer: {
        kind: "reset_plan",
        available: false,
        reason: refused.ok ? null : refused.message,
        startDates: [],
        ...withDays,
      },
      preview: null,
    };
  }
  return {
    offer: {
      kind: "reset_plan",
      available: true,
      reason: null,
      startDates,
      ...withDays,
    },
    preview: open.preview,
  };
}

/**
 * A whole-plan control as an offer, available exactly when the same read-only
 * preview the Plan page's flow starts from accepts it, and otherwise listed with
 * the server's reason so the coach can say why rather than guess.
 */
function controlOffer(
  kind: "end_plan" | "rewrite_days",
  previewed: Awaited<ReturnType<typeof previewPlanControl>>,
  startWithDays?: string[],
): OfferWithPreview {
  // Listed on available and unavailable offers alike, as a reset's are: a name
  // the offer lists but cannot honour right now drops the proposal and keeps
  // the reply, where a name it never listed is a forgery. Only a rewrite names
  // a session to open with.
  const withDays =
    kind === "rewrite_days" && startWithDays !== undefined ? { startWithDays } : {};
  return previewed.ok
    ? {
        offer: { kind, available: true, reason: null, ...withDays },
        preview: previewed.preview,
      }
    : {
        offer: { kind, available: false, reason: previewed.message, ...withDays },
        preview: null,
      };
}

/**
 * The extend offer: the counts of weeks the server would add right now, each
 * with the day the plan would then end on. Available when any count is; when
 * none is, the offer is listed with the reason the shortest extension was
 * refused for, so the coach can say why a plan cannot grow.
 *
 * It carries no preview. The weeks the model names pick one of these, and
 * `recordProposal` previews that exact count again before anything is recorded.
 */
function extendOffer(
  previews: Awaited<ReturnType<typeof previewPlanControl>>[],
): OfferWithPreview {
  const options = previews.flatMap((previewed) =>
    previewed.ok && previewed.preview.kind === "extend"
      ? [{ weeks: previewed.preview.weeks, endsOn: previewed.preview.endsOn }]
      : [],
  );
  const refused = previews.find((previewed) => !previewed.ok);
  return {
    offer: {
      kind: "extend_plan",
      available: options.length > 0,
      reason: options.length > 0 || !refused || refused.ok ? null : refused.message,
      options,
    },
    preview: null,
  };
}

/**
 * The dates a swap may name, as one offer.
 *
 * The eligible dates rather than the pairs they make: a fortnight's fourteen
 * dates are ninety-one pairs, and the two rules that decide a legal pair — two
 * different dates, not both rest days — are shorter than the enumeration by
 * three orders of magnitude. A date already trained on is listed separately rather
 * than dropped, so a coach asked about it can say why instead of pretending the
 * date is not there.
 *
 * It carries no preview. A swap's preview is a fact about a pair, and no pair
 * exists until the model names one — which is why `recordProposal` previews the
 * proposed dates against the live plan before anything is recorded.
 */
function swapOffer(
  swap: Awaited<ReturnType<typeof readSwapDayOptions>>,
): OfferWithPreview {
  if (!swap.ok)
    return {
      offer: {
        kind: "swap_days",
        available: false,
        reason: swap.message,
        eligibleDates: [],
        trainedDates: [],
      },
      preview: null,
    };

  const eligible = swap.options.filter((option) => !option.trained);
  // One date cannot be swapped with itself, and two rest days exchange nothing.
  const available = eligible.length >= 2 && eligible.some((option) => !option.isRest);
  return {
    offer: {
      kind: "swap_days",
      available,
      reason: available
        ? null
        : "There are not two days left in this plan that could be exchanged.",
      eligibleDates: eligible.map((option) => ({
        date: option.date,
        name: option.name,
        isRest: option.isRest,
      })),
      trainedDates: swap.options
        .filter((option) => option.trained)
        .map((option) => option.date),
    },
    preview: null,
  };
}

/**
 * The dates a rearrangement of the remaining days may name, as one offer.
 *
 * The swap's dates without the ones behind us: a rearrangement moves today and
 * what follows, so a date before today is neither offered nor accepted. A day
 * already trained is listed apart for the same reason the swap lists it — the
 * coach should be able to say why a date cannot move. Like the swap it carries
 * no preview, because the preview is a fact about the arrangement the model
 * proposes, and `recordProposal` runs it before anything is recorded.
 */
function rescheduleOffer(
  swap: Awaited<ReturnType<typeof readSwapDayOptions>>,
): OfferWithPreview {
  if (!swap.ok)
    return {
      offer: {
        kind: "reschedule_days",
        available: false,
        reason: swap.message,
        eligibleDates: [],
        trainedDates: [],
      },
      preview: null,
    };

  const ahead = swap.options.filter((option) => !option.inPast);
  const movable = ahead.filter((option) => !option.trained);
  // Rest days are interchangeable, so a plan whose movable days are all rest
  // days has nothing to rearrange.
  const available = movable.length >= 2 && movable.some((option) => !option.isRest);
  return {
    offer: {
      kind: "reschedule_days",
      available,
      reason: available
        ? null
        : "There are not two days left in this plan that could be rearranged.",
      eligibleDates: movable.map((option) => ({
        date: option.date,
        name: option.name,
        isRest: option.isRest,
      })),
      trainedDates: ahead
        .filter((option) => option.trained)
        .map((option) => option.date),
    },
    preview: null,
  };
}

/**
 * The skipped workouts a catch-up could bring to today, as one offer.
 *
 * Listed only when there is something to say: a day to propose, or the one
 * reason worth explaining (a workout left open, which the user can end). A plan
 * with nothing skipped, or one already trained today, has no offer rather than
 * an unavailable one, so an ordinary turn carries no extra words. Like the swap
 * it carries no preview: the preview is a fact about the day the model names,
 * and `recordProposal` runs it before anything is recorded.
 */
function catchUpOffer(
  catchUp: Awaited<ReturnType<typeof readCatchUpOffer>>,
): OfferWithPreview[] {
  if (!catchUp.ok) {
    return catchUp.reason === "catch_up_workout_open"
      ? [
          {
            offer: {
              kind: "catch_up_day",
              available: false,
              reason: catchUp.message,
              missed: [],
            },
            preview: null,
          },
        ]
      : [];
  }
  if (catchUp.missed.length === 0) return [];
  return [
    {
      offer: {
        kind: "catch_up_day",
        available: true,
        reason: null,
        missed: catchUp.missed.map(({ date, name }) => ({ date, name })),
      },
      preview: null,
    },
  ];
}

/**
 * A proposal is accepted only when it names an offer that was made and is
 * available. Anything else — a kind nobody offered, an id that matches nothing,
 * an unavailable swap, reschedule or rest day — is a forged or stale action and
 * fails the turn.
 *
 * The one softer case is a whole-plan control (`reset_plan`, `end_plan`,
 * `rewrite_days`, `extend_plan`) that was offered and is currently unavailable.
 * The model was shown the server's reason and is told to explain it, so naming
 * the control anyway is a refusal rather than a forgery: the proposal is dropped,
 * the reply stays, and nothing is recorded. An extension whose weeks the offer
 * did not list (two weeks on a plan with room for one) is the same refusal. A reset's start day follows the same line: a
 * day the turn listed is accepted, a day inside the window that was not listed
 * (today, after a workout today) drops the proposal, and a day outside the
 * window, or any day for a client that was never shown one, is forged. So is
 * a name to open with that the offer did not list, or any name for a client that
 * was never shown the list; a listed name on an offer that is closed drops the
 * proposal like any other reset the server cannot honour.
 */
function acceptProposal(
  proposal: CoachProposal | null,
  offers: OfferWithPreview[],
  today: string,
): { ok: true; offer: OfferWithPreview | null } | { ok: false } {
  if (proposal === null) return { ok: true, offer: null };

  const match = offers.find(({ offer }) => {
    switch (proposal.kind) {
      case "rest_today":
        return offer.kind === "rest_today" && offer.available;
      case "reset_plan":
        return (
          offer.kind === "reset_plan" &&
          offer.available &&
          resetVerdict(proposal, offer, today) === "ok"
        );
      case "end_plan":
        return offer.kind === "end_plan" && offer.available;
      case "rewrite_days":
        // The session it opens with is not judged here: a name the offer does
        // not list is dropped by `canonicalStartWith`, and the rewrite stays.
        return offer.kind === "rewrite_days" && offer.available;
      case "extend_plan":
        return (
          offer.kind === "extend_plan" &&
          offer.available &&
          offer.options.some((option) => option.weeks === proposal.weeks)
        );
      case "apply_target_option":
        return offer.kind === "target_option" && offer.optionId === proposal.optionId;
      case "substitute_exercise":
        return (
          offer.kind === "substitute" &&
          offer.plannedExerciseId === proposal.plannedExerciseId &&
          offer.candidates.some((c) => c.exerciseId === proposal.replacementExerciseId)
        );
      case "edit_days":
        return offer.kind === "day_edits" && dayEditVerdict(proposal, offer) === "ok";
      case "swap_days": {
        if (offer.kind !== "swap_days" || !offer.available) return false;
        // Both dates must be ones this turn offered, and they must be two.
        // The pair itself is checked again by the preview, under the plan the
        // server reads rather than the one the model was shown.
        const offered = new Set(offer.eligibleDates.map((entry) => entry.date));
        return (
          proposal.firstDate !== proposal.secondDate &&
          offered.has(proposal.firstDate) &&
          offered.has(proposal.secondDate)
        );
      }
      case "catch_up_day":
        // One of the dates this turn listed; whether the slide fits is the
        // preview's question, asked against the plan the server reads.
        return (
          offer.kind === "catch_up_day" &&
          offer.available &&
          offer.missed.some((day) => day.date === proposal.missedDate)
        );
      case "reschedule_days": {
        if (offer.kind !== "reschedule_days" || !offer.available) return false;
        // Every date on either side must be one this turn showed the model:
        // the dates it may move, the ones blocked, and, for a build that also
        // offers a swap, that offer's dates, which reach back before today. A
        // date it was shown but may not use — behind today, or already
        // trained — is a refusal for the preview to make against the plan the
        // server reads, and it drops the proposal. A date it was never shown
        // is forged. Whether the list is a permutation is the response
        // schema's question.
        const shown = new Set<string>();
        for (const { offer: other } of offers) {
          if (other.kind !== "reschedule_days" && other.kind !== "swap_days") continue;
          for (const entry of other.eligibleDates) shown.add(entry.date);
          for (const date of other.trainedDates) shown.add(date);
        }
        return proposal.assignments.every(
          (entry) => shown.has(entry.date) && shown.has(entry.from),
        );
      }
    }
  });

  if (match) return { ok: true, offer: match };
  if (proposal.kind === "reset_plan") {
    const offered = offers.find(({ offer }) => offer.kind === "reset_plan")?.offer;
    if (
      offered?.kind === "reset_plan" &&
      resetVerdict(proposal, offered, today) !== "forged"
    )
      return { ok: true, offer: null };
    return { ok: false };
  }
  if (proposal.kind === "edit_days") {
    const offered = offers.find(({ offer }) => offer.kind === "day_edits")?.offer;
    if (offered?.kind === "day_edits" && dayEditVerdict(proposal, offered) !== "forged")
      return { ok: true, offer: null };
    return { ok: false };
  }
  if (proposal.kind === "rewrite_days") {
    // Offered but not available: the reply stays and the proposal goes.
    return offers.some(({ offer }) => offer.kind === "rewrite_days")
      ? { ok: true, offer: null }
      : { ok: false };
  }
  if (
    (proposal.kind === "end_plan" || proposal.kind === "extend_plan") &&
    offers.some(({ offer }) => offer.kind === proposal.kind)
  )
    return { ok: true, offer: null };
  return { ok: false };
}

/**
 * Whether a list of day edits names only what this turn offered.
 *
 * A row or day the offer never listed, an exercise outside the add pool, or any
 * edit for a client that was shown none, is forged. An edit the offer did list
 * but does not allow (a weight edit past the target window, a number outside
 * the limits, a list that is not a well-formed edit) is a refusal: the proposal
 * is dropped and the reply stays. The limits that need the plan itself (volume,
 * minutes, the weight band) are judged against the plan the server reads when
 * the edit is drafted.
 */
function dayEditVerdict(
  proposal: Extract<CoachProposal, { kind: "edit_days" }>,
  offer: Extract<CoachActionOffer, { kind: "day_edits" }>,
): "ok" | "unavailable" | "forged" {
  const items = coachEditItemsOf(proposal.items);
  const rows = new Map(offer.rows.map((row) => [row.plannedExerciseId, row]));
  let verdict: "ok" | "unavailable" = items === null ? "unavailable" : "ok";

  for (const item of items ?? []) {
    if (item.mode === "add_exercise") {
      if (
        !offer.addDays.includes(item.dayOffset) ||
        !offer.addExerciseIds.includes(item.exerciseId)
      )
        return "forged";
    } else {
      const row = rows.get(item.plannedExerciseId);
      if (row === undefined) return "forged";
      if (item.mode === "remove_exercise" ? !row.remove : !row.targets)
        verdict = "unavailable";
    }
    if (item.mode !== "remove_exercise" && numbersWithinLimits(item) !== null)
      verdict = "unavailable";
  }
  return verdict;
}

/**
 * Whether the start day a reset proposal names is one this turn offered.
 *
 * No day means today, which is offered unless a workout today closed it. A
 * client that was shown no days (`startDates` absent) can only mean today.
 */
function resetStartVerdict(
  startsOn: string | null | undefined,
  offer: Extract<CoachActionOffer, { kind: "reset_plan" }>,
  today: string,
): "ok" | "unavailable" | "forged" {
  if (startsOn === null || startsOn === undefined)
    return offer.startDates === undefined || offer.startDates.includes(today)
      ? "ok"
      : "unavailable";
  if (offer.startDates === undefined || !resetStartDates(today).includes(startsOn))
    return "forged";
  return offer.startDates.includes(startsOn) ? "ok" : "unavailable";
}

/**
 * Whether a reset proposal names only what this turn offered: its start day
 * (`resetStartVerdict`) and the training day it opens with. Either one forged
 * makes the whole proposal forged.
 */
function resetVerdict(
  proposal: Extract<CoachProposal, { kind: "reset_plan" }>,
  offer: Extract<CoachActionOffer, { kind: "reset_plan" }>,
  today: string,
): "ok" | "unavailable" | "forged" {
  const startWith = proposal.startWith;
  if (
    startWith !== null &&
    startWith !== undefined &&
    !offer.startWithDays?.some((name) => dayNameKey(name) === dayNameKey(startWith))
  )
    return "forged";
  return resetStartVerdict(proposal.startsOn, offer, today);
}

/**
 * The listed session a rewrite proposal's name stands for, in the plan's own
 * spelling, or null when it stands for none or for more than one.
 *
 * The model copies names from the plan ("Pull A") but may drop or add the
 * variant token ("Pull"), so a name that is not listed is taken for the listed
 * names that differ from it only by that token. When those are one session
 * under several variants ("Pull A" and "Pull B" for "Pull"), the one the
 * rewrite meets first stands for it: the first of them among `upcoming`, the
 * names of the days the rewrite replaces in order, or the first in plan order
 * when none of them is there. The planner's own names are matched from there
 * (`startWithDay`). A generic stem ("Day" for "Day 1" and "Day 2") is no
 * variant group, since those are separate sessions. A name that names nothing,
 * or fits listed names that are not variants of one another, is dropped: it
 * grants nothing, only drives a reorder and escaped text, and the preview
 * checks the name again, so the proposal and the reply stay without it, and the
 * reply says so (`unmatchedStartNote`).
 *
 * A reset keeps its strictness (`resetVerdict`): an unlisted name there is a
 * forged one and fails the turn.
 */
function resolveRewriteStartWith(
  wanted: string,
  names: readonly string[] | undefined,
  upcoming: readonly string[],
): string | null {
  if (names === undefined) return null;
  const key = dayNameKey(wanted);
  const exact = names.find((name) => dayNameKey(name) === key);
  if (exact !== undefined) return exact;
  const stem = (name: string) => dayNameKey(withoutVariantToken(name) ?? name);
  const near = names.filter(
    (name) => dayNameKey(name) === stem(wanted) || stem(name) === key,
  );
  const [first] = near;
  if (first === undefined) return null;
  if (near.length === 1) return first;
  if (isGenericDayName(stem(first))) return null;
  if (!near.every((name) => stem(name) === stem(first))) return null;
  const nearKeys = new Set(near.map(dayNameKey));
  const next = upcoming.find((name) => nearKeys.has(dayNameKey(name)));
  return near.find((name) => dayNameKey(name) === dayNameKey(next ?? first)) ?? first;
}

/**
 * The plan's own spelling of the training day a reset or rewrite proposal opens
 * with. The offer holds the names the server read; the model's casing and
 * padding never reach the preview, the recorded request or the card. Null when
 * the proposal names none, or none the offer lists (a rewrite's near miss is
 * resolved to the one name it stands for).
 */
function canonicalStartWith(
  proposal: Extract<CoachProposal, { kind: "reset_plan" | "rewrite_days" }>,
  offer: OfferWithPreview,
): string | null {
  const wanted = proposal.startWith;
  if (!wanted) return null;
  if (offer.offer.kind === "rewrite_days")
    return resolveRewriteStartWith(
      wanted,
      offer.offer.startWithDays,
      // The days the rewrite replaces, in order: the offer's own preview.
      offer.preview?.kind === "rewrite"
        ? [...offer.preview.dates]
            .sort((a, b) => a.dayOffset - b.dayOffset)
            .flatMap((day) => (day.name === null ? [] : [day.name]))
        : [],
    );
  if (offer.offer.kind !== "reset_plan") return null;
  return (
    offer.offer.startWithDays?.find(
      (name) => dayNameKey(name) === dayNameKey(wanted),
    ) ?? null
  );
}

/**
 * A direct edit the plan's limits refuse, with the reason the server wrote. The
 * proposal is dropped and the reason is appended to the reply.
 */
class EditRefusal extends Error {}

/**
 * The server could not turn an accepted proposal into a card for a reason that
 * is not the plan having moved: the live plan refuses the move, or the offer was
 * not the kind the proposal needs. The reply stands and the proposal does not.
 */
class ProposalNotDrafted extends Error {}

/**
 * What a failed preview or draft means for the proposal: the plan moved under
 * the reply (a stale revision or context), which is the one case "ask me again"
 * is true for, or the server declined the change itself.
 */
function notRecorded(reason: string): CoachRepositoryError | ProposalNotDrafted {
  return reason === "stale_revision" || reason === "context_changed"
    ? new CoachRepositoryError("conflict")
    : new ProposalNotDrafted();
}

/**
 * The refusal sentence for a proposal that names an exercise pain was flagged
 * on as an addition or a replacement, or null when it names none.
 */
async function painRefusalOf(
  userId: string,
  proposal: CoachProposal | null,
  now: Date,
): Promise<string | null> {
  if (proposal?.kind === "edit_days") {
    const added = (coachEditItemsOf(proposal.items) ?? []).flatMap((item) =>
      item.mode === "add_exercise" ? [item.exerciseId] : [],
    );
    return painRefusalFor(userId, added, "add", now);
  }
  if (proposal?.kind === "substitute_exercise")
    return painRefusalFor(userId, [proposal.replacementExerciseId], "replace", now);
  return null;
}

type RecordedProposal = {
  id: string;
  request: PlanChangeRequest;
  preview: PlanControlPreview | PlanEditPreview;
};

/**
 * Records the accepted offer as intent, exactly as the manual control would.
 * An edit goes through the same drafting path a user's explicit edit does, with
 * the coach as its source; the item names an option id or a listed candidate,
 * never a number.
 */
async function recordProposal(
  userId: string,
  cycle: { id: string; revision: number },
  proposal: CoachProposal,
  accepted: OfferWithPreview,
  reason: string | null,
  now: Date,
): Promise<RecordedProposal> {
  const cycleId = cycle.id;
  if (
    proposal.kind === "apply_target_option" ||
    proposal.kind === "substitute_exercise" ||
    proposal.kind === "edit_days"
  ) {
    let items: EnvelopeItem[];
    if (proposal.kind === "edit_days") {
      if (accepted.offer.kind !== "day_edits") throw new ProposalNotDrafted();
      // Well-formed by the time it is accepted; a list that is not is a refusal.
      const edits = coachEditItemsOf(proposal.items);
      if (edits === null) throw new ProposalNotDrafted();
      items = edits;
    } else {
      if (
        accepted.offer.kind !== "target_option" &&
        accepted.offer.kind !== "substitute"
      )
        throw new ProposalNotDrafted();
      items = [
        proposal.kind === "apply_target_option"
          ? {
              mode: "permission",
              plannedExerciseId: accepted.offer.plannedExerciseId,
              optionId: proposal.optionId,
            }
          : {
              mode: "substitute",
              plannedExerciseId: proposal.plannedExerciseId,
              replacementExerciseId: proposal.replacementExerciseId,
            },
      ];
    }
    const drafted = await draftEditProposal(userId, cycleId, {
      expectedRevision: cycle.revision,
      source: "coach",
      reason,
      items,
    });
    if (!drafted.ok) {
      if (drafted.reason === "out_of_bounds") throw new EditRefusal(drafted.message);
      throw notRecorded(drafted.reason);
    }
    return {
      id: drafted.proposalId,
      request: {
        schemaVersion: 1,
        requestId: drafted.requestId,
        cycleId,
        kind: "edit",
        expectedRevision: drafted.preview.expectedRevision,
        contextHash: drafted.preview.contextHash,
        draftId: drafted.draftId,
      },
      preview: drafted.preview,
    };
  }

  /*
   * A swap is previewed here rather than before the prompt.
   *
   * The other controls have one preview each, computed for the turn; a swap has
   * one per pair, and which pair only exists once the model has named it. So
   * the exact dates proposed are run through the same read-only preview the
   * manual picker uses, against the live plan — and a pair that plan refuses is
   * a proposal that is never recorded.
   */
  if (proposal.kind === "swap_days") {
    const previewed = await previewPlanControl(userId, cycleId, {
      kind: "swap",
      expectedRevision: cycle.revision,
      requestedDates: [proposal.firstDate, proposal.secondDate],
    });
    if (!previewed.ok) throw notRecorded(previewed.reason);
    if (previewed.preview.kind !== "swap") throw new ProposalNotDrafted();
    const swapPreview = previewed.preview;
    const swapRequest: PlanChangeRequest = {
      schemaVersion: 1,
      requestId: uuidv7(),
      cycleId,
      kind: "swap",
      expectedRevision: swapPreview.expectedRevision,
      contextHash: swapPreview.contextHash,
      requestedDates: swapPreview.dates,
    };
    const recordedSwap = await recordPlanChangeRequest(userId, swapRequest);
    return {
      id: recordedSwap.request.id,
      request: swapRequest,
      preview: swapPreview,
    };
  }

  /*
   * A reschedule is previewed here for the same reason a swap is: the
   * arrangement only exists once the model has named it. A list the live plan
   * refuses is a proposal that is never recorded.
   */
  if (proposal.kind === "reschedule_days") {
    const previewed = await previewPlanControl(userId, cycleId, {
      kind: "reschedule",
      expectedRevision: cycle.revision,
      assignments: proposal.assignments,
    });
    if (!previewed.ok) throw notRecorded(previewed.reason);
    if (previewed.preview.kind !== "reschedule") throw new ProposalNotDrafted();
    const reschedulePreview = previewed.preview;
    const rescheduleRequest: PlanChangeRequest = {
      schemaVersion: 1,
      requestId: uuidv7(),
      cycleId,
      kind: "reschedule",
      expectedRevision: reschedulePreview.expectedRevision,
      contextHash: reschedulePreview.contextHash,
      assignments: proposal.assignments,
    };
    const recordedReschedule = await recordPlanChangeRequest(userId, rescheduleRequest);
    return {
      id: recordedReschedule.request.id,
      request: rescheduleRequest,
      preview: reschedulePreview,
    };
  }

  /*
   * A catch-up is previewed here because the day is the model's choice among
   * the listed ones and the slide it implies is the server's to work out. The
   * recorded request carries the date and the arrangement the preview computed,
   * which approval works out again under the lock.
   */
  if (proposal.kind === "catch_up_day") {
    const previewed = await previewPlanControl(
      userId,
      cycleId,
      {
        kind: "reschedule",
        expectedRevision: cycle.revision,
        catchUpFrom: proposal.missedDate,
      },
      now,
    );
    if (!previewed.ok) throw notRecorded(previewed.reason);
    if (previewed.preview.kind !== "reschedule") throw new ProposalNotDrafted();
    const catchUpPreview = previewed.preview;
    const catchUpDetails = catchUpPreview.catchUp;
    if (catchUpDetails === undefined) throw new ProposalNotDrafted();
    const catchUpRequest: PlanChangeRequest = {
      schemaVersion: 1,
      requestId: uuidv7(),
      cycleId,
      kind: "reschedule",
      expectedRevision: catchUpPreview.expectedRevision,
      contextHash: catchUpPreview.contextHash,
      assignments: catchUpDetails.assignments,
      catchUpFrom: catchUpDetails.missedDate,
    };
    const recordedCatchUp = await recordPlanChangeRequest(userId, catchUpRequest);
    return {
      id: recordedCatchUp.request.id,
      request: catchUpRequest,
      preview: catchUpPreview,
    };
  }

  /*
   * An extension is previewed here for the same reason a swap is: the count of
   * weeks is the model's choice among the offered ones, and the card must show
   * what that count adds. A count the live plan refuses is never recorded.
   */
  if (proposal.kind === "extend_plan") {
    const previewed = await previewPlanControl(
      userId,
      cycleId,
      { kind: "extend", expectedRevision: cycle.revision, weeks: proposal.weeks },
      now,
    );
    if (!previewed.ok) throw notRecorded(previewed.reason);
    if (previewed.preview.kind !== "extend") throw new ProposalNotDrafted();
    const extendPreview = previewed.preview;
    const extendRequest: PlanChangeRequest = {
      schemaVersion: 1,
      requestId: uuidv7(),
      cycleId,
      kind: "extend",
      expectedRevision: extendPreview.expectedRevision,
      contextHash: extendPreview.contextHash,
      weeks: extendPreview.weeks,
    };
    const recordedExtend = await recordPlanChangeRequest(userId, extendRequest);
    return {
      id: recordedExtend.request.id,
      request: extendRequest,
      preview: extendPreview,
    };
  }

  let preview = accepted.preview;
  if (preview === null) throw new ProposalNotDrafted();
  // A named start day or opening session is previewed on its own, as a swap's
  // pair is: the card must show what the proposal names, and the server judges
  // that exact day against the plan it reads now.
  const openingSession =
    proposal.kind === "reset_plan" || proposal.kind === "rewrite_days"
      ? canonicalStartWith(proposal, accepted)
      : null;
  const resetStartWith = proposal.kind === "reset_plan" ? openingSession : null;
  if (proposal.kind === "reset_plan" && (proposal.startsOn || resetStartWith)) {
    const previewed = await previewPlanControl(
      userId,
      cycleId,
      {
        kind: "reset",
        expectedRevision: cycle.revision,
        ...(proposal.startsOn ? { startsOn: proposal.startsOn } : {}),
        ...(resetStartWith ? { startWith: resetStartWith } : {}),
      },
      now,
    );
    if (!previewed.ok) throw notRecorded(previewed.reason);
    preview = previewed.preview;
  }
  if (
    proposal.kind === "rewrite_days" &&
    openingSession &&
    preview.kind === "rewrite"
  ) {
    // The date is the offer preview's, which the server read from the user's
    // zone; only the session the model named is added.
    const previewed = await previewPlanControl(
      userId,
      cycleId,
      {
        kind: "rewrite",
        expectedRevision: cycle.revision,
        requestedDate: preview.today,
        startWith: openingSession,
      },
      now,
    );
    if (!previewed.ok) throw notRecorded(previewed.reason);
    preview = previewed.preview;
  }

  const base = {
    schemaVersion: 1,
    requestId: uuidv7(),
    cycleId,
    expectedRevision: preview.expectedRevision,
    contextHash: preview.contextHash,
  } as const;
  const wish =
    (proposal.kind === "reset_plan" || proposal.kind === "rewrite_days") &&
    proposal.wish
      ? { wish: proposal.wish }
      : {};
  const startsOn =
    proposal.kind === "reset_plan" && proposal.startsOn
      ? { startsOn: proposal.startsOn }
      : {};
  const startWith = openingSession ? { startWith: openingSession } : {};
  let request: PlanChangeRequest;
  switch (preview.kind) {
    case "skip":
      request = { ...base, kind: "skip", requestedDate: preview.today };
      break;
    case "reset":
      // The wish rides on the recorded intent, where drafting reads it.
      request = { ...base, kind: "reset", ...wish, ...startsOn, ...startWith };
      break;
    case "end":
      request = { ...base, kind: "end" };
      break;
    case "rewrite":
      // The date is the preview's, which the server read from the user's zone;
      // nothing the model wrote reaches it.
      request = {
        ...base,
        kind: "rewrite",
        requestedDate: preview.today,
        ...wish,
        ...startWith,
      };
      break;
    default:
      // A swap or a reschedule was recorded above; no other offer has a preview.
      throw new ProposalNotDrafted();
  }
  const recorded = await recordPlanChangeRequest(userId, request);
  return { id: recorded.request.id, request, preview };
}

/**
 * On replay, the request a completed turn recorded, as it stands now.
 *
 * A kind this client cannot display is withheld exactly as it would have been
 * withheld from the original turn. The recorded request is untouched — it stays
 * pending and approvable from a client that can show it — because a replay is a
 * re-read of a decision already made, and nothing here may decide it.
 */
async function recordedProposalView(
  userId: string,
  proposalId: string | null,
  capabilities: ReadonlySet<CoachClientCapability>,
): Promise<CoachProposalView | null> {
  if (proposalId === null) return null;
  const recorded = await findPlanChangeRequestById(userId, proposalId);
  if (!recorded) return null;
  if (!clientCanShow(recorded.kind, capabilities)) return null;
  // A direct day edit is withheld from a client that cannot show one.
  if (
    recorded.kind === "edit" &&
    !capabilities.has("coach_day_edits") &&
    recorded.draftId !== null &&
    (await draftCarriesCoachEdits(userId, recorded.draftId))
  )
    return null;
  // A reset that names its start day is withheld from a client that cannot
  // show the day, as a kind it cannot display is.
  if (
    recorded.kind === "reset" &&
    recorded.payload.startsOn !== undefined &&
    !capabilities.has("reset_starts_on")
  )
    return null;
  // The same for the session it opens with.
  if (
    recorded.kind === "reset" &&
    recorded.payload.startWith !== undefined &&
    !capabilities.has("reset_start_with")
  )
    return null;
  // A rewrite that names its opening session is withheld the same way: the
  // review is where its miss is said.
  if (
    recorded.kind === "rewrite" &&
    recorded.payload.startWith !== undefined &&
    !capabilities.has("rewrite_start_with")
  )
    return null;
  return {
    proposalId: recorded.id,
    requestId: recorded.requestId,
    kind: recorded.kind,
    cycleId: recorded.cycleId,
    expectedRevision: recorded.baseRevision,
    contextHash: recorded.contextHash,
    reason: null,
    ...(recorded.payload.wish ? { wish: recorded.payload.wish } : {}),
    ...(recorded.payload.startWith ? { startWith: recorded.payload.startWith } : {}),
    preview: null,
  };
}

// --- text -------------------------------------------------------------------

/** Said after a reply whose proposal the server could not turn into a card. */
const NOT_DRAFTED_NOTE = "I could not draft that change.";

/**
 * Said after a reply whose rewrite named a session the server could not match
 * to a day of the plan: the rewrite stands, but nothing guarantees its order.
 * The name is the model's own words, shown as text and cut short.
 */
function unmatchedStartNote(name: string): string {
  return `I couldn't match "${name.trim().slice(0, 40)}" to a day in your plan, so the new days start wherever the planner puts them.`;
}

/**
 * The stored message is what the coach said, as one message. The proposal's
 * reason is shown on the review card, and the boundary sentence is validated
 * and logged but not repeated here: the coach says the boundary inside its
 * reply.
 */
function assistantText(reply: CoachReply, refusalNote: string | null): string {
  const parts = [reply.reply];
  // The server's own words for why an edit was not drafted, so the boundary is
  // said rather than a change quietly not appearing.
  if (refusalNote) parts.push(refusalNote.slice(0, MAX_COACH_NOTE_LENGTH));
  return parts.join("\n\n");
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value: string): boolean => UUID.test(value);

async function closeAborted(
  userId: string,
  threadId: string,
  requestId: string,
  messageId: string,
  signal: AbortSignal,
): Promise<CoachSendOutcome> {
  const reason = signal.reason as { name?: string } | undefined;
  if (reason?.name === "TimeoutError") {
    const closed = await failCoachTurn(userId, threadId, requestId, "timeout");
    return refuse(closed ? "timeout" : "cancelled", messageId);
  }
  // A cancel or a deletion already wrote the terminal status.
  return refuse("cancelled", messageId);
}

function refuse(
  reason: CoachSendFailure,
  messageId: string | null = null,
): CoachSendOutcome {
  return { ok: false, reason, message: FAILURE_MESSAGES[reason], messageId };
}
