"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { Button, TextArea } from "@/components/nx";
import { Icon } from "@/components/icon";
import { setCoachProposalPending } from "@/features/coach/coach-panel-store";
import { CoachProposalReview } from "@/features/coach/coach-proposal-review";
import { visibleCoachMessages } from "@/features/coach/visible-messages";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import {
  cancelCoachReply,
  CoachError,
  createCoachThread,
  deleteCoachThread,
  isKnownCoachProposal,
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

/** Room left above the latest question once it is scrolled to the top. */
const QUESTION_MARGIN = 12;
/** How near the foot of the transcript still counts as following it. */
const FOLLOW_DISTANCE = 48;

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
  /** The assistant row the failed turn left behind, when the server named one. */
  messageId: string | null;
  retryable: boolean;
  text: string;
};

/**
 * The failures the model itself caused, in the coach's own name. The server
 * words them generically because the name is the owner's choice, held here.
 */
const NAMED_FAILURES: Partial<Record<CoachFailure, (name: string) => string>> = {
  failed: (name) =>
    `${name} could not answer this time. Send the message again to retry.`,
  timeout: (name) =>
    `${name} took too long to answer. Send the message again to retry.`,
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
  const transcript = useRef<HTMLDivElement>(null);
  // Whether the transcript should move to the newest exchange. It starts true
  // so opening the coach lands there, sending sets it again, and scrolling
  // away from the foot to read something older clears it.
  const follow = useRef(true);
  // The position this component last scrolled to, so the scroll event that
  // move raises is not read as the user scrolling.
  const placed = useRef<number | null>(null);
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
    // An unknown kind has nothing to approve, so there is no review to bring back.
    setCoachProposalPending(proposal !== null && isKnownCoachProposal(proposal));
  }, [proposal]);
  useEffect(() => () => setCoachProposalPending(false), []);

  const messages = visibleCoachMessages(conversation.data?.messages ?? []);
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
    follow.current = true;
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
      const named = refusal?.reason ? NAMED_FAILURES[refusal.reason] : undefined;
      setFailure({
        message:
          named?.(coachName) ??
          refusal?.message ??
          `${coachName} could not be reached. Your message is still here.`,
        reason: refusal?.reason ?? null,
        messageId: refusal?.messageId ?? null,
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
        messageId: null,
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
  const reportedId =
    failure !== null && (failure.reason === "failed" || failure.reason === "timeout")
      ? failure.messageId
      : null;

  /*
   * A reply arrives under the question it answers, and in a long conversation
   * that is below the fold. So each time the turn changes, the transcript puts
   * the latest question at its top, as a chat does, with the reply, a failure
   * or a proposal reading on from there. It only ever moves down, so a proposal
   * landing under a long reply leaves the reader where they are, and it leaves
   * alone someone who has scrolled up to read something older.
   */
  const lastMessage = messages.at(-1);
  const turn = [
    threadId,
    messages.length,
    lastMessage?.status,
    localQuestion?.requestId,
    sending !== null,
    failure?.message,
    proposal?.proposalId,
  ].join("|");
  useLayoutEffect(() => {
    const scroller = transcript.current;
    if (scroller === null || !follow.current) return;
    const questions = scroller.querySelectorAll('[data-author="you"]');
    const latest = questions[questions.length - 1];
    if (latest === undefined) return;
    const top =
      latest.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top +
      scroller.scrollTop -
      QUESTION_MARGIN;
    const next = Math.min(scroller.scrollHeight - scroller.clientHeight, top);
    if (next <= scroller.scrollTop) return;
    scroller.scrollTop = next;
    placed.current = scroller.scrollTop;
  }, [turn]);

  function onTranscriptScroll(): void {
    const scroller = transcript.current;
    if (scroller === null) return;
    if (placed.current !== null && Math.abs(scroller.scrollTop - placed.current) < 2)
      return;
    placed.current = null;
    follow.current =
      scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <
      FOLLOW_DISTANCE;
  }

  return (
    <>
      {/*
        The transcript scrolls; the box you type in does not. Keeping the
        composer out of this scroller is what puts it on screen the moment the
        panel opens, however long the conversation above it has grown.
      */}
      <div
        ref={transcript}
        className="nx-coach-scroll"
        onScroll={onTranscriptScroll}
        data-testid="coach-transcript"
      >
        <p className="nx-coach-disclosure" data-testid="coach-disclosure">
          <Icon name="info" />
          <span>
            {coachName} is an AI, not a coach, physiotherapist or doctor. It only knows
            what this app has recorded, it can be wrong, and it cannot change your plan
            — anything it suggests comes to you to approve.
          </span>
        </p>

        {!aiEnabled ? (
          <section className="nx-box" data-testid="coach-unavailable">
            <p className="nx-coach-boxbody">
              The coach is not available on this deployment. Your plan, your workouts
              and the rest-day and reset controls all still work.
            </p>
          </section>
        ) : null}

        {offline ? (
          <p className="nx-coach-note" data-testid="coach-offline">
            {availability === "reauth"
              ? "Sign in again to talk to the coach. Your workouts still log offline."
              : "The coach needs a connection. Your workouts still log offline."}
          </p>
        ) : null}

        {aiEnabled ? (
          <section
            className="nx-thread"
            aria-label={`Conversation with ${coachName}`}
            data-testid="coach-messages"
          >
            {conversation.isPending && threadId !== null ? (
              <p className="nx-thread-event">
                <i />
                Loading your conversation…
              </p>
            ) : null}

            {messages.length === 0 && localQuestion === null ? (
              <p className="nx-thread-event" data-testid="coach-empty">
                <i />
                Nothing asked yet. Only you can see this conversation.
              </p>
            ) : null}

            {messages.map((message) =>
              // The failure box below already reports this turn; its row
              // stays in the thread as history once the box is gone.
              message.id === reportedId ? null : (
                <Bubble key={message.id} message={message} coachName={coachName} />
              ),
            )}

            {localQuestion !== null ? (
              <Comment who="You" mine testId="coach-local-question">
                {localQuestion.text}
              </Comment>
            ) : null}

            {sending !== null || pending !== null ? (
              <div className="nx-thread-event" data-tone="now">
                <i />
                <span aria-busy="true">{coachName} is thinking…</span>
                {pending !== null ? (
                  <Button
                    size="xs"
                    onClick={() => void stop()}
                    data-testid="coach-stop"
                  >
                    Stop
                  </Button>
                ) : null}
              </div>
            ) : null}

            {/* A failed turn and a proposal arrive on the line, as the merge
                box does at the foot of a pull request's thread. */}
            {failure !== null ? (
              <div
                className="nx-box nx-coach-failure"
                data-state={failure.reason === "cancelled" ? undefined : "error"}
                role={failure.reason === "cancelled" ? "status" : "alert"}
                data-testid="coach-failure"
              >
                <div
                  className="nx-merge-status"
                  data-state={failure.reason === "cancelled" ? "blocked" : "error"}
                >
                  <span className="nx-merge-icon" aria-hidden="true">
                    <Icon name="xmark" />
                  </span>
                  <p className="nx-merge-title">{failure.message}</p>
                </div>
                {failure.retryable ? (
                  <div className="nx-coach-acts">
                    <Button
                      size="sm"
                      icon="reset"
                      disabled={busy}
                      onClick={() => void send(failure.text)}
                      data-testid="coach-retry"
                    >
                      Try again
                    </Button>
                  </div>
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
          </section>
        ) : null}

        {/*
        Announced, not focused: a reply arriving must not take the caret out of
        the box someone is typing the next question into.
      */}
        <p
          role="status"
          aria-live="polite"
          className="nx-coach-note"
          data-testid="coach-status"
        >
          {status}
        </p>

        {aiEnabled && messages.length === 0 ? (
          <div className="nx-box nx-coach-starters" data-testid="coach-starters">
            {STARTERS.map((starter) => (
              <button key={starter} type="button" onClick={() => applyStarter(starter)}>
                {starter}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="nx-coach-foot" data-testid="coach-footer">
        <form
          className="nx-coach-composer"
          onSubmit={(event) => {
            event.preventDefault();
            void send(draft);
          }}
        >
          <label className="nx-field-label" htmlFor="coach-message">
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
          <div className="nx-coach-acts">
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
                variant="ghost"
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
          <section className="nx-box" data-testid="coach-delete-confirm">
            <p className="nx-coach-boxbody">
              Delete this conversation and every message in it? Your plan, your workouts
              and any change you already approved stay exactly as they are.
            </p>
            <div className="nx-coach-acts">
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

/** One turn of the thread: a comment box, its head naming who said it. */
function Comment({
  who,
  mine = false,
  testId,
  children,
}: {
  who: string;
  /** Whether the user wrote it; the transcript scrolls to the latest of these. */
  mine?: boolean;
  testId: string;
  children: string;
}) {
  return (
    <article
      className="nx-comment"
      data-author={mine ? "you" : undefined}
      data-testid={testId}
    >
      <p className="nx-comment-head">{who}</p>
      {/* Plain text by contract: rendered as text, never as HTML or markdown. */}
      <p className="nx-comment-body">{children}</p>
    </article>
  );
}

function Bubble({ message, coachName }: { message: CoachMessage; coachName: string }) {
  const mine = message.role === "user";
  // A turn with no reply in it — pending, cancelled, timed out — is an event
  // on the thread rather than something the coach said.
  if (message.status !== "completed" && !mine)
    return (
      <p className="nx-thread-event" data-testid={`coach-message-${message.status}`}>
        <i />
        {STATUS_NOTES[message.status]}
      </p>
    );

  return (
    <Comment
      who={mine ? "You" : coachName}
      mine={mine}
      testId={mine ? "coach-question" : "coach-reply"}
    >
      {message.text}
    </Comment>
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
  // Stop exists only once the server has named the reply it would cancel.
  if (pending !== null)
    return `${coachName} is working on an answer. You can stop waiting at any time.`;
  if (sending !== null) return `${coachName} is working on an answer.`;
  return "";
}
