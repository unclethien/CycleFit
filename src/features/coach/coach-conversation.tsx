"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { Button, TextArea } from "@/components/nx";
import { Icon } from "@/components/icon";
import { ItemMenu } from "@/components/ui/item-menu";
import { CoachHeaderSlot } from "@/features/coach/coach-dock";
import { setCoachProposalPending } from "@/features/coach/coach-panel-store";
import { CoachProposalReview } from "@/features/coach/coach-proposal-review";
import { isUnchangedEdit } from "@/features/coach/unchanged-edit";
import { visibleCoachMessages } from "@/features/coach/visible-messages";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { openConfirm } from "@/features/ui/confirm-sheet";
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
/**
 * Waits between looks for the row a stopped request may have left on the
 * server: the request was already on its way, so the turn can be claimed a
 * moment after the person gave up on it.
 */
const CLAIM_POLL_MS = [0, 250, 500, 1000, 2000] as const;

const STARTERS = [
  "What should I focus on in today’s workout?",
  "I’m short on time today. What should I cut?",
  "My shoulder feels off. What can I train instead?",
  "Am I ready to go heavier on my main lift?",
] as const;

/** How a stored assistant row reads when it holds no reply. */
const STATUS_NOTES: Record<Exclude<CoachMessage["status"], "completed">, string> = {
  pending: "Still thinking…",
  failed: "No reply. This turn failed.",
  cancelled: "You stopped this reply.",
  timeout: "No reply. This one took too long.",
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
  // How the last turn ended, for the live status line to say once.
  const [answered, setAnswered] = useState<"reply" | "proposal" | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const menuSlot = useContext(CoachHeaderSlot);
  // Aborts the request in flight, so Stop works before the server has named a row.
  const sendAbort = useRef<AbortController | null>(null);
  const [stopping, setStopping] = useState(false);
  /**
   * A stopped request's turn is still being cancelled in the background. The
   * server holds one turn per conversation, so a message sent now would be
   * refused as a conflict; the person can keep editing, but nothing is sent.
   */
  const [cancelling, setCancelling] = useState(false);
  // Set when Stop ended a send, so focus goes to the composer once it is
  // enabled again instead of falling to the page with the button that had it.
  const refocusComposer = useRef(false);
  // Set when a deleted conversation takes its header menu with it, so focus
  // lands in the box to start the next one instead of falling to the page.
  const focusAfterRemove = useRef<string | null>(null);

  const threads = useQuery({
    queryKey: coachKeys.lists(userId),
    queryFn: listCoachThreads,
    enabled: aiEnabled,
    retry: false,
  });
  const threadId = selected ?? threads.data?.[0]?.id ?? null;
  // With no thread list there is no way to know whether a conversation exists,
  // and a send would start a second one beside it. So a send waits for the list,
  // and a failed list is shown with its own Retry rather than skipped.
  const listPending = aiEnabled && selected === null && threads.isPending;
  // A list that is only waiting for a connection is not loading: offline it
  // would read "Loading…" for as long as the phone stays offline, under a status
  // line that already says why. The send stays held either way.
  const listLoading = listPending && threads.fetchStatus !== "paused";
  // A background refresh that fails keeps the list already on screen, which is
  // still the truth about what exists.
  const listFailed =
    aiEnabled && selected === null && threads.isError && threads.data === undefined;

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
  const reviewing = proposal !== null && awaitsDecision(proposal);
  useEffect(() => {
    setCoachProposalPending(reviewing);
  }, [reviewing]);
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

  useEffect(() => {
    const removed = focusAfterRemove.current;
    if (removed === null || threadId === removed) return;
    focusAfterRemove.current = null;
    if (composer.current !== null && !composer.current.disabled)
      composer.current.focus({ preventScroll: true });
  }, [threadId]);

  useEffect(() => {
    if (sending !== null || !refocusComposer.current) return;
    refocusComposer.current = false;
    if (document.activeElement === document.body || document.activeElement === null)
      composer.current?.focus();
  }, [sending]);

  const availability = planControlAvailability(state);
  const offline = availability === "offline" || availability === "reauth";
  const busy = sending !== null;
  const canSend =
    aiEnabled &&
    !offline &&
    !busy &&
    !cancelling &&
    !listPending &&
    !listFailed &&
    draft.trim().length > 0;

  async function send(text: string): Promise<void> {
    const trimmed = text.trim();
    if (trimmed.length === 0 || busy || cancelling || listPending || listFailed) return;
    setFailure(null);
    setProposal(null);
    setAnswered(null);
    follow.current = true;
    const requestId = newOperationId();
    const controller = new AbortController();
    sendAbort.current = controller;
    setSending({ requestId, text: trimmed });
    let id = threadId;
    let posted = false;
    try {
      if (id === null) {
        const thread = await createCoachThread(cycleId ?? undefined);
        id = thread.id;
        setSelected(thread.id);
        void queryClient.invalidateQueries({ queryKey: coachKeys.lists(userId) });
      }
      // Stopped while the thread was being made: the thread stays, nothing is asked.
      controller.signal.throwIfAborted();
      posted = true;
      const reply = sendCoachMessage(
        id,
        { requestId, text: trimmed },
        controller.signal,
      );
      // The turn is claimed in the database before the model is called, so a
      // read now shows the question and names the row Stop would cancel.
      void queryClient.invalidateQueries({ queryKey: coachKeys.thread(userId, id) });
      const outcome = await reply;
      setProposal(outcome.proposal);
      setAnswered(
        outcome.proposal !== null && awaitsDecision(outcome.proposal)
          ? "proposal"
          : "reply",
      );
      setDraft("");
      await queryClient.invalidateQueries({
        queryKey: coachKeys.thread(userId, id),
      });
    } catch (caught) {
      if (controller.signal.aborted) {
        // The person gave up before a reply: say so, keep what they typed, and
        // cancel whatever turn the server went on to claim.
        setFailure({
          message: "You stopped this reply. Your message is still here.",
          reason: "cancelled",
          messageId: null,
          retryable: false,
          text: trimmed,
        });
        // Not awaited: looking for the row can take seconds, so the composer
        // stays editable meanwhile, but nothing can be sent until the row is
        // settled (`cancelling`). The thread is read again once it has been.
        if (id !== null) {
          const thread = id;
          const refresh = () =>
            void queryClient.invalidateQueries({
              queryKey: coachKeys.thread(userId, thread),
            });
          refresh();
          if (posted) {
            setCancelling(true);
            void cancelClaimedTurn(thread, requestId)
              .then(refresh)
              .finally(() => setCancelling(false));
          }
        }
        refocusComposer.current = true;
        return;
      }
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
      if (sendAbort.current === controller) sendAbort.current = null;
      setStopping(false);
      setSending(null);
    }
  }

  /**
   * Cancels the reply row a stopped request left behind, once it exists. A row
   * that never appears means the request never reached the server, and one that
   * already settled has nothing left to cancel.
   */
  async function cancelClaimedTurn(thread: string, requestId: string): Promise<void> {
    for (const wait of CLAIM_POLL_MS) {
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      try {
        const read = await readCoachThread(thread);
        const row = read.messages.find(
          (m) => m.role === "assistant" && m.requestId === requestId,
        );
        if (row === undefined) continue;
        if (row.status === "pending") await cancelCoachReply(thread, row.id);
        return;
      } catch {
        // The thread read says what happened; nothing here is worth a second error.
        return;
      }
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
    if (pending === null || threadId === null) {
      // No row to cancel yet: give up on the request itself.
      if (sendAbort.current !== null) {
        setStopping(true);
        sendAbort.current.abort();
      }
      return;
    }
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
    focusAfterRemove.current = threadId;
    queryClient.removeQueries({ queryKey: coachKeys.thread(userId, threadId) });
    setSelected(null);
    setProposal(null);
    setFailure(null);
    setAnswered(null);
    await queryClient.invalidateQueries({ queryKey: coachKeys.lists(userId) });
  }

  function confirmRemove(): void {
    openConfirm({
      title: "Delete this conversation?",
      body: "Every message in it goes. Your plan, your workouts and any change you already approved stay exactly as they are.",
      confirmLabel: "Delete",
      cancelLabel: "Keep it",
      testId: "coach-delete-confirm",
      danger: true,
      onConfirm: () => void remove(),
    });
  }

  /**
   * The jump to a waiting decision: the proposal's first action, scrolled to
   * and focused, so Approve is one press away however the transcript lies.
   * When Approve waits on a box to tick first, the box is the first action.
   */
  function reviewProposal(): void {
    const card = transcript.current?.querySelector<HTMLElement>(
      '[data-testid="coach-proposal"]',
    );
    if (!card) return;
    const action =
      card.querySelector<HTMLElement>(
        '[data-testid="coach-proposal-acknowledge"][aria-checked="false"]',
      ) ??
      card.querySelector<HTMLElement>(
        ".nx-coach-acts button:not(:disabled), .nx-coach-acts a[href]",
      ) ??
      card;
    follow.current = false;
    action.scrollIntoView?.({ block: "center" });
    if (action === card) card.tabIndex = -1;
    action.focus({ preventScroll: true });
  }

  function applyStarter(text: string): void {
    setDraft(text);
    composer.current?.focus();
  }

  const status = statusLine({
    coachName,
    sending,
    pending,
    offline,
    aiEnabled,
    stopping: stopping || cancelling,
    failure: failure?.message ?? null,
    answered,
  });
  const readFailed =
    aiEnabled &&
    threadId !== null &&
    conversation.isError &&
    conversation.data === undefined;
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
    const card = scroller.querySelector('[data-testid="coach-proposal"]');
    // A proposal reads from its start: when the question at the top would
    // leave the card's head below the fold, the card's head goes to the top
    // instead, and the decision follows the comparison down from there.
    const cardTop =
      card === null
        ? null
        : card.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top +
          scroller.scrollTop -
          QUESTION_MARGIN;
    const wanted =
      cardTop !== null && cardTop > top + scroller.clientHeight - FOLLOW_DISTANCE
        ? cardTop
        : top;
    const next = Math.min(scroller.scrollHeight - scroller.clientHeight, wanted);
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
            what this app has recorded, it can be wrong, and it cannot change your plan.
            Anything it suggests comes to you to approve.
          </span>
        </p>

        {!aiEnabled ? (
          <section className="nx-box" data-testid="coach-unavailable">
            <p className="nx-coach-boxbody">
              {coachName} is switched off on this server. Your plan, your workouts and
              the rest-day and reset controls all still work.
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
            {(conversation.isPending &&
              conversation.fetchStatus !== "paused" &&
              threadId !== null) ||
            listLoading ? (
              <p className="nx-thread-event">
                <i />
                Loading your conversation…
              </p>
            ) : null}

            {listFailed || readFailed ? (
              <div
                className="nx-box nx-coach-failure"
                data-state="error"
                role="alert"
                data-testid="coach-load-failure"
              >
                <div className="nx-merge-status" data-state="error">
                  <span className="nx-merge-icon" aria-hidden="true">
                    <Icon name="xmark" />
                  </span>
                  <p className="nx-merge-title">
                    {listFailed
                      ? "Your conversation could not be loaded."
                      : "This conversation could not be read."}
                  </p>
                </div>
                <div className="nx-coach-acts">
                  <Button
                    size="sm"
                    icon="reset"
                    onClick={() =>
                      void (listFailed ? threads.refetch() : conversation.refetch())
                    }
                    data-testid="coach-load-retry"
                  >
                    Retry
                  </Button>
                </div>
              </div>
            ) : null}

            {messages.length === 0 &&
            localQuestion === null &&
            !listPending &&
            !listFailed &&
            !readFailed &&
            // Offline with this conversation never read: its messages are not
            // missing, they have only not been fetched, and the offline note
            // above already says why.
            !(conversation.isPending && conversation.fetchStatus === "paused") ? (
              <p className="nx-thread-event" data-testid="coach-empty">
                <i />
                Nothing asked yet. This conversation is private to your account on this
                server; your messages and training context are processed by this
                server&rsquo;s AI provider.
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
                <Button
                  size="xs"
                  disabled={stopping}
                  onClick={() => void stop()}
                  data-testid="coach-stop"
                >
                  Stop
                </Button>
              </div>
            ) : null}

            {/* A failed turn and a proposal arrive on the line, as the merge
                box does at the foot of a pull request's thread. */}
            {/* Announced by the status line below, so it is said once. */}
            {failure !== null ? (
              <div
                className="nx-box nx-coach-failure"
                data-state={failure.reason === "cancelled" ? undefined : "error"}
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
                      disabled={busy || cancelling}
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
        the box someone is typing the next question into. It says when a turn
        starts and, once, how it ended.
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

      {menuSlot !== null && aiEnabled && threadId !== null
        ? createPortal(
            <ItemMenu
              item="This conversation"
              label="Conversation actions"
              disabled={busy}
              testId="coach-menu"
              actions={[
                {
                  key: "delete",
                  label: "Delete conversation",
                  icon: "trash",
                  danger: true,
                  onSelect: confirmRemove,
                  testId: "coach-delete",
                },
              ]}
            />,
            menuSlot,
          )
        : null}

      <div
        className="nx-coach-foot"
        data-reviewing={reviewing || undefined}
        data-testid="coach-footer"
      >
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
            rows={reviewing ? 1 : 3}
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
            {reviewing ? (
              <Button
                size="sm"
                icon="arrowDown"
                onClick={reviewProposal}
                data-testid="coach-review-jump"
              >
                Review change
              </Button>
            ) : null}
          </div>
        </form>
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

/**
 * Whether a proposal leaves a decision with the person. An unknown kind has
 * nothing to approve, a replayed turn has no before and after to approve
 * from, and an option that keeps every value asks for nothing — each of those
 * is an answer, not a change waiting.
 */
function awaitsDecision(proposal: CoachProposal): boolean {
  return (
    isKnownCoachProposal(proposal) &&
    proposal.preview !== null &&
    !(proposal.preview.kind === "edit" && isUnchangedEdit(proposal.preview))
  );
}

function statusLine({
  coachName,
  sending,
  pending,
  offline,
  aiEnabled,
  stopping,
  failure,
  answered,
}: {
  coachName: string;
  stopping: boolean;
  sending: { text: string } | null;
  pending: CoachMessage | null;
  offline: boolean;
  aiEnabled: boolean;
  /** The failure box's own words, when the last turn failed. */
  failure: string | null;
  answered: "reply" | "proposal" | null;
}): string {
  if (!aiEnabled) return `Questions are closed while ${coachName} is off.`;
  if (offline) return "Offline. The coach cannot be reached.";
  if (stopping) return `Stopping ${coachName}’s reply…`;
  if (pending !== null || sending !== null)
    return `${coachName} is working on an answer. You can stop waiting at any time.`;
  if (failure !== null) return failure;
  if (answered === "proposal") return `${coachName} proposed a change.`;
  if (answered === "reply") return `${coachName} answered.`;
  return "";
}
