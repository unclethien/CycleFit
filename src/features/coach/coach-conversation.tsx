"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { Button, TextArea } from "@/components/controls";
import { Icon } from "@/components/icon";
import { setCoachProposalPending } from "@/features/coach/coach-panel-store";
import { CoachProposalReview } from "@/features/coach/coach-proposal-review";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import {
  cancelCoachReply,
  CoachError,
  createCoachThread,
  deleteCoachThread,
  listCoachThreads,
  readCoachThread,
  sendCoachMessage,
  type CoachFailure,
  type CoachMessage,
  type CoachProposal,
} from "@/lib/coach/coach-client";
import { COACH_USER_MESSAGE_LIMIT } from "@/lib/coach/contracts";
import { planControlAvailability } from "@/lib/cycles/plan-change-client";
import { newOperationId } from "@/lib/offline/uuid";
import { coachKeys } from "@/lib/query/keys";

/**
 * The conversation itself: disclosure, status, history, starters, composer,
 * failure and retry, deletion, and the review card for anything the coach
 * proposes.
 *
 * One conversation at a time: the newest thread, its whole recent history, and
 * a delete that takes the content with it. It is deliberately literal about
 * state, because every one of these is a different thing to a person waiting
 * for an answer — a reply still being generated (and stoppable), a reply that
 * timed out, a reply that was cancelled, a deployment with no model behind it
 * at all, and a device with no connection. None of them is "something went
 * wrong".
 *
 * What the user typed is cleared only after a reply is stored. A failed attempt
 * leaves the message in the box, and the question itself is already recorded in
 * the thread by the server, so nothing a person wrote is thrown away by a
 * failure they did not cause.
 *
 * The coach cannot change anything here. A proposal is reviewed and approved
 * through the same plan-control path the manual controls use.
 *
 * One instance renders it, mounted by `CoachHost` and never moved: the panel
 * and the `/coach` route are two framings of the same subtree, so every piece
 * of conversation state can live here as ordinary React state and survive both
 * a minimize and an expansion. Nothing below is copied out to be restored.
 *
 * Every query it makes is keyed to the account it belongs to. The host discards
 * that key on an identity change, so a reply still in flight when someone else
 * signs in lands on a cache nothing reads.
 */

const STARTERS = [
  "What should I focus on in today’s workout?",
  "I’m short on time today — what should I cut?",
  "My shoulder feels off. What can I train instead?",
  "Am I ready to go heavier on my main lift?",
] as const;

/** How a stored assistant row reads when it holds no reply. */
const STATUS_NOTES: Record<Exclude<CoachMessage["status"], "completed">, string> = {
  pending: "Still thinking…",
  failed: "No reply — this turn failed.",
  cancelled: "You stopped this reply.",
  timeout: "No reply — this one took too long.",
};

type Failure = {
  message: string;
  reason: CoachFailure | null;
  retryable: boolean;
  text: string;
};

export function CoachConversation({
  userId,
  coachName,
  aiEnabled,
  cycleId,
}: {
  /** The account this conversation belongs to; every cache key carries it. */
  userId: string;
  coachName: string;
  /** Whether this deployment has a model behind the coach at all. */
  aiEnabled: boolean;
  /** The cycle the conversation was opened from, recorded as thread context. */
  cycleId?: string | null;
}) {
  const queryClient = useQueryClient();
  const { state } = useSyncEngine();
  const composer = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState<{ requestId: string; text: string } | null>(
    null,
  );
  const [failure, setFailure] = useState<Failure | null>(null);
  const [proposal, setProposal] = useState<CoachProposal | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);

  const threads = useQuery({
    queryKey: coachKeys.lists(userId),
    queryFn: listCoachThreads,
    enabled: aiEnabled,
    retry: false,
  });
  const threadId = selected ?? threads.data?.[0]?.id ?? null;

  const conversation = useQuery({
    queryKey: coachKeys.thread(userId, threadId ?? "none"),
    queryFn: () => readCoachThread(threadId!),
    enabled: aiEnabled && threadId !== null,
    retry: false,
  });

  /*
   * A review the user has not settled is the one thing the minimized panel has
   * to say from the outside, so the bubble can offer to bring it back instead
   * of leaving it out of sight. There is one conversation now, so it reports
   * whatever it is holding and the bubble decides whether it is on screen to
   * say so.
   */
  useEffect(() => {
    setCoachProposalPending(proposal !== null);
  }, [proposal]);
  useEffect(() => () => setCoachProposalPending(false), []);

  const messages = conversation.data?.messages ?? [];
  const pending =
    [...messages]
      .reverse()
      .find((m) => m.role === "assistant" && m.status === "pending") ?? null;
  // Until the thread read comes back, the question is only on this device.
  const localQuestion =
    sending !== null && !messages.some((m) => m.requestId === sending.requestId)
      ? sending
      : null;

  const availability = planControlAvailability(state);
  const offline = availability === "offline" || availability === "reauth";
  const busy = sending !== null;
  const canSend = aiEnabled && !offline && !busy && draft.trim().length > 0;

  async function send(text: string): Promise<void> {
    const trimmed = text.trim();
    if (trimmed.length === 0 || busy) return;
    setFailure(null);
    setProposal(null);
    const requestId = newOperationId();
    setSending({ requestId, text: trimmed });
    let id = threadId;
    try {
      if (id === null) {
        const thread = await createCoachThread(cycleId ?? undefined);
        id = thread.id;
        setSelected(thread.id);
        void queryClient.invalidateQueries({ queryKey: coachKeys.lists(userId) });
      }
      const reply = sendCoachMessage(id, { requestId, text: trimmed });
      // The turn is claimed in the database before the model is called, so a
      // read now shows the question and names the row Stop would cancel.
      void queryClient.invalidateQueries({ queryKey: coachKeys.thread(userId, id) });
      const outcome = await reply;
      setProposal(outcome.proposal);
      setDraft("");
      await queryClient.invalidateQueries({
        queryKey: coachKeys.thread(userId, id),
      });
    } catch (caught) {
      const refusal = caught instanceof CoachError ? caught : null;
      setFailure({
        message:
          refusal?.message ??
          "The coach could not be reached. Your message is still here.",
        reason: refusal?.reason ?? null,
        retryable: refusal?.retryable ?? true,
        text: trimmed,
      });
      if (id !== null)
        void queryClient.invalidateQueries({
          queryKey: coachKeys.thread(userId, id),
        });
    } finally {
      setSending(null);
    }
  }

  /**
   * Takes a settled review off screen — and only the one that settled.
   *
   * Settling a swap is asynchronous now: the review waits for this device to
   * hold the changed plan before it says it is done, and its retry can be
   * pressed long after. The composer stays usable throughout, deliberately, so
   * by the time a late settlement arrives the conversation may already be
   * holding a newer proposal from a newer turn. Clearing whatever is current
   * would take that newer review off screen unapproved, and the user would
   * never see the change the coach had just offered them.
   *
   * So the settlement names the proposal it belongs to, and is ignored unless
   * that is still the one on screen. `proposalId` is the server's own identity
   * for the offer, unique per recorded proposal, so this also covers a reply
   * that arrived on a different thread.
   */
  function settle(settledProposalId: string): void {
    setProposal((current) =>
      current?.proposalId === settledProposalId ? null : current,
    );
  }

  async function stop(): Promise<void> {
    if (pending === null || threadId === null) return;
    try {
      await cancelCoachReply(threadId, pending.id);
    } catch {
      // It may have just finished; the thread read below says which.
    }
    await queryClient.invalidateQueries({
      queryKey: coachKeys.thread(userId, threadId),
    });
  }

  async function remove(): Promise<void> {
    if (threadId === null) return;
    try {
      await deleteCoachThread(threadId);
    } catch (caught) {
      setFailure({
        message:
          caught instanceof Error
            ? caught.message
            : "The conversation could not be deleted.",
        reason: null,
        retryable: true,
        text: draft,
      });
      return;
    }
    queryClient.removeQueries({ queryKey: coachKeys.thread(userId, threadId) });
    setSelected(null);
    setProposal(null);
    setFailure(null);
    setConfirmDelete(false);
    await queryClient.invalidateQueries({ queryKey: coachKeys.lists(userId) });
  }

  function applyStarter(text: string): void {
    setDraft(text);
    composer.current?.focus();
  }

  const status = statusLine({ coachName, sending, pending, offline, aiEnabled });

  return (
    <>
      {/*
        The transcript scrolls; the box you type in does not. Keeping the
        composer out of this scroller is what puts it on screen the moment the
        panel opens, however long the conversation above it has grown.
      */}
      <div className="coach-scroll">
        <section className="card" data-testid="coach-disclosure">
          <p className="small">
            <Icon name="info" /> {coachName} is an AI, not a coach, physiotherapist or
            doctor. It only knows what this app has recorded, it can be wrong, and it
            cannot change your plan — anything it suggests comes to you to approve.
          </p>
        </section>

        {!aiEnabled ? (
          <section className="card" data-testid="coach-unavailable">
            <p className="small">
              The coach is not available on this deployment. Your plan, your workouts
              and the rest-day and reset controls all still work.
            </p>
          </section>
        ) : null}

        {offline ? (
          <p className="muted small" data-testid="coach-offline">
            {availability === "reauth"
              ? "Sign in again to talk to the coach. Your workouts still log offline."
              : "The coach needs a connection. Your workouts still log offline."}
          </p>
        ) : null}

        {aiEnabled ? (
          <section
            className="coach-log"
            aria-label={`Conversation with ${coachName}`}
            data-testid="coach-messages"
          >
            {conversation.isPending && threadId !== null ? (
              <p className="muted small">Loading your conversation…</p>
            ) : null}

            {messages.length === 0 && localQuestion === null ? (
              <p className="muted small" data-testid="coach-empty">
                Nothing asked yet. Only you can see this conversation.
              </p>
            ) : null}

            {messages.map((message) => (
              <Bubble key={message.id} message={message} coachName={coachName} />
            ))}

            {localQuestion !== null ? (
              <div className="bub me" data-testid="coach-local-question">
                {localQuestion.text}
              </div>
            ) : null}

            {sending !== null || pending !== null ? (
              <div className="bub coach thinking" aria-busy="true">
                {coachName} is thinking…
              </div>
            ) : null}
          </section>
        ) : null}

        {/*
        Announced, not focused: a reply arriving must not take the caret out of
        the box someone is typing the next question into.
      */}
        <p
          role="status"
          aria-live="polite"
          className="small dim"
          data-testid="coach-status"
        >
          {status}
        </p>

        {pending !== null ? (
          <Button size="sm" onClick={() => void stop()} data-testid="coach-stop">
            Stop
          </Button>
        ) : null}

        {failure !== null ? (
          <div
            className="card"
            role={failure.reason === "cancelled" ? "status" : "alert"}
            data-testid="coach-failure"
          >
            <p className={failure.reason === "cancelled" ? "small" : "small err"}>
              {failure.message}
            </p>
            {failure.retryable ? (
              <Button
                size="sm"
                disabled={busy}
                onClick={() => void send(failure.text)}
                data-testid="coach-retry"
              >
                Try again
              </Button>
            ) : null}
          </div>
        ) : null}

        {proposal !== null ? (
          <CoachProposalReview
            proposal={proposal}
            coachName={coachName}
            onSettled={() => settle(proposal.proposalId)}
          />
        ) : null}

        {aiEnabled && messages.length === 0 ? (
          <div className="coach-starters" data-testid="coach-starters">
            {STARTERS.map((starter) => (
              <button
                key={starter}
                type="button"
                className="starter"
                onClick={() => applyStarter(starter)}
              >
                {starter}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="coach-foot">
        <form
          className="coach-composer"
          onSubmit={(event) => {
            event.preventDefault();
            void send(draft);
          }}
        >
          <label className="small dim" htmlFor="coach-message">
            Your message
          </label>
          <TextArea
            id="coach-message"
            ref={composer}
            rows={3}
            value={draft}
            maxLength={COACH_USER_MESSAGE_LIMIT}
            disabled={!aiEnabled || offline || busy}
            placeholder={`Ask ${coachName} about your plan`}
            onChange={(event) => setDraft(event.target.value)}
            data-testid="coach-input"
          />
          <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: "wrap" }}>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              icon="sparkles"
              disabled={!canSend}
              data-testid="coach-send"
            >
              {busy ? "Asking…" : "Ask"}
            </Button>
            {threadId !== null && !confirmDelete ? (
              <Button
                size="sm"
                icon="trash"
                disabled={busy}
                onClick={() => setConfirmDelete(true)}
                data-testid="coach-delete"
              >
                Delete conversation
              </Button>
            ) : null}
          </div>
        </form>

        {confirmDelete ? (
          <section className="card" data-testid="coach-delete-confirm">
            <p className="small">
              Delete this conversation and every message in it? Your plan, your workouts
              and any change you already approved stay exactly as they are.
            </p>
            <div className="row" style={{ gap: 8, marginTop: 8 }}>
              <Button
                variant="danger"
                size="sm"
                onClick={() => void remove()}
                data-testid="coach-delete-confirm-button"
              >
                Delete
              </Button>
              <Button
                size="sm"
                onClick={() => setConfirmDelete(false)}
                data-testid="coach-delete-keep"
              >
                Keep it
              </Button>
            </div>
          </section>
        ) : null}
      </div>
    </>
  );
}

function Bubble({ message, coachName }: { message: CoachMessage; coachName: string }) {
  const mine = message.role === "user";
  if (message.status !== "completed" && !mine)
    return (
      <div className="bub coach note" data-testid={`coach-message-${message.status}`}>
        {STATUS_NOTES[message.status]}
      </div>
    );

  return (
    <div
      className={mine ? "bub me" : "bub coach"}
      data-testid={mine ? "coach-question" : "coach-reply"}
    >
      {!mine ? <span className="who small dim">{coachName}</span> : null}
      {/* Plain text by contract: rendered as text, never as HTML or markdown. */}
      <span className="txt">{message.text}</span>
    </div>
  );
}

function statusLine({
  coachName,
  sending,
  pending,
  offline,
  aiEnabled,
}: {
  coachName: string;
  sending: { text: string } | null;
  pending: CoachMessage | null;
  offline: boolean;
  aiEnabled: boolean;
}): string {
  if (!aiEnabled) return "The coach is off on this deployment.";
  if (offline) return "Offline — the coach cannot be reached.";
  if (sending !== null || pending !== null)
    return `${coachName} is working on an answer. You can stop waiting at any time.`;
  return "";
}
