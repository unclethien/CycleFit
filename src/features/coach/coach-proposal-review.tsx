"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { Icon } from "@/components/icon";
import { Button, Check, FieldError } from "@/components/nx";
import {
  CatchUpPreviewDetails,
  EditPreviewDetails,
  EndPreviewDetails,
  ExtendPreviewDetails,
  ReschedulePreviewDetails,
  ResetPreviewDetails,
  RewritePreviewDetails,
  SkipPreviewDetails,
  StartWithUnmetNote,
  SwapPreviewDetails,
  UnchangedEditDetails,
} from "@/features/cycles/plan-change-preview";
import {
  DraftingProgress,
  type DraftingState,
} from "@/features/cycles/drafting-progress";
import { isUnchangedEdit } from "@/features/coach/unchanged-edit";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { toast } from "@/features/ui/sheet-store";
import { refreshWorkoutSnapshot } from "@/features/workouts/use-workout-snapshot";
import {
  activeAccount,
  assertAccountCurrent,
  type AccountSnapshot,
} from "@/lib/auth/active-account";
import {
  isKnownCoachProposal,
  type CoachProposal,
  type KnownCoachProposal,
} from "@/lib/coach/coach-client";
import type { PollPace } from "@/lib/cycles/await-written-cycle";
import {
  hasCoachPlanEdit,
  hasUnknownPlanEditMode,
  approvePlanChange,
  cancelPlanChange,
  planReplacement,
  planRewrite,
  PLAN_CONTROL_UNAVAILABLE,
  planControlAvailability,
  type ReplacementDraft,
} from "@/lib/cycles/plan-change-client";
import type { RewriteDraft } from "@/lib/cycles/rewrite-proposal";
import { isStaleAccountError } from "@/lib/query/account-fetch";
import { cycleKeys, workoutKeys } from "@/lib/query/keys";

/**
 * Reviewing what the coach proposed.
 *
 * The proposal is already recorded as pending intent by the turn that made it;
 * this screen is the approval the plan controls require, and it uses exactly
 * the same two calls the manual controls use — approve the recorded request, or
 * cancel it. Nothing here describes a change of its own: every number shown is
 * from the preview the server computed when it recorded the offer, and the
 * server re-derives all of it under the cycle's lock before writing.
 *
 * A reset keeps its two steps. The current plan stays live while a replacement
 * is drafted and reviewed, and only the second approval archives it. A rewrite
 * has the same two: the new days are drafted and read first, and only the
 * second approval writes them. Ending and deleting a plan are one tap each,
 * because the card is the confirmation, and each states its consequence in the
 * app's own words from the preview the server computed.
 */

const APPROVE_LABELS: Record<KnownCoachProposal["kind"], string> = {
  skip: "Take the rest day",
  reset: "Approve reset",
  edit: "Apply this change",
  swap: "Swap these two days",
  reschedule: "Approve new schedule",
  rewrite: "Approve new days",
  end: "End plan",
  extend: "Extend plan",
};

const APPLIED_TOASTS: Record<KnownCoachProposal["kind"], string> = {
  skip: "Rest day taken",
  reset: "Plan reset",
  edit: "Plan updated",
  swap: "Days swapped",
  reschedule: "Schedule updated.",
  rewrite: "Days rewritten",
  end: "Plan ended",
  extend: "Plan extended",
};

/** What the settled card says for the kinds that are not just "your plan is updated". */
const SETTLED_COPY: Partial<Record<KnownCoachProposal["kind"], string>> = {
  end: "Plan ended.",
  extend: "Plan extended.",
};

type ReviewProps = {
  coachName: string;
  /** Told what the user decided, so the conversation can stop offering it. */
  onSettled?: (decision: "approved" | "rejected") => void;
  /** How long to read for a draft after the connection gives up on planning it. */
  pace?: PollPace;
};

export function CoachProposalReview({
  proposal,
  ...rest
}: ReviewProps & { proposal: CoachProposal }) {
  if (!isKnownCoachProposal(proposal)) {
    return (
      <section className="nx-box nx-merge" data-testid="coach-proposal-unsupported">
        <div className="nx-merge-status">
          <span className="nx-merge-icon" aria-hidden="true">
            <Icon name="sparkles" />
          </span>
          <div>
            <h3 className="nx-merge-title">{rest.coachName} suggests a change</h3>
            <p className="nx-merge-text">
              Update the app to see this suggestion. Nothing has changed in your plan.
            </p>
          </div>
        </div>
      </section>
    );
  }
  return <KnownProposalReview proposal={proposal} {...rest} />;
}

function KnownProposalReview({
  proposal,
  coachName,
  onSettled,
  pace,
}: ReviewProps & { proposal: KnownCoachProposal }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { db, engine, state, queueOwnerId } = useSyncEngine();
  const [acknowledged, setAcknowledged] = useState(false);
  const [replacement, setReplacement] = useState<ReplacementDraft | null>(null);
  const [rewrite, setRewrite] = useState<RewriteDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [drafting, setDrafting] = useState<DraftingState>("idle");
  const [error, setError] = useState<string | null>(null);
  // Ends the wait for a draft when this leaves the screen, so closing the panel
  // does not leave the reads running.
  const planning = useRef<AbortController | null>(null);
  useEffect(() => () => planning.current?.abort(), []);
  const [settled, setSettled] = useState<"approved" | "rejected" | null>(null);
  /**
   * The change is applied on the server but this device's offline copy still
   * shows the old plan. The opposite of `error`, and it must read that way.
   */
  const [staleOfflineCopy, setStaleOfflineCopy] = useState(false);

  const preview = proposal.preview;
  const availability = planControlAvailability(state);
  const ready = availability === "ready" && engine !== null;
  // A change this build cannot describe is never approved from here: the user
  // would be agreeing to something the screen cannot show.
  const unreadable = preview?.kind === "edit" && hasUnknownPlanEditMode(preview);
  const needsAcknowledgement =
    (preview?.kind === "skip" ||
      preview?.kind === "swap" ||
      preview?.kind === "reschedule") &&
    preview.requiresAvailabilityConfirmation;

  /**
   * One step, for the account signed in when it was pressed. A step abandoned
   * because that account left says nothing: whatever it would have said was
   * about somebody else's plan.
   */
  async function guarded(
    action: (account: AccountSnapshot | null) => Promise<void>,
  ): Promise<void> {
    const account = activeAccount();
    setBusy(true);
    setError(null);
    try {
      await action(account);
    } catch (caught) {
      if (isStaleAccountError(caught) || planning.current?.signal.aborted) return;
      setError(
        caught instanceof Error
          ? caught.message
          : "The change could not be applied. Your plan is unchanged.",
      );
    } finally {
      setBusy(false);
    }
  }

  /** A set logged while this was open is a reason to stop, not to move the plan. */
  async function requireDrained(account: AccountSnapshot | null): Promise<void> {
    const fresh = await engine!.refreshState();
    // A local read: the request after it must still be for the same account.
    assertAccountCurrent(account);
    const now = planControlAvailability(fresh);
    if (now !== "ready") throw new Error(PLAN_CONTROL_UNAVAILABLE[now]);
  }

  /**
   * Writes the changed plan into this device's offline copy.
   *
   * The coach panel floats over every screen, so an approval here can land on a
   * screen that has no snapshot query mounted — invalidating that query then
   * reaches nothing, fetches nothing and writes nothing, and the device keeps
   * its pre-change copy. The fenced refresh is the one mechanism that reads and
   * persists regardless of what is on screen.
   *
   * Runs after the approval has already committed, so a failure is a stale
   * cache and never a failed change: it is reported as "applied, not yet
   * downloaded", with a retry, rather than as something to approve again.
   *
   * Answers whether this device is now holding the changed plan, because the
   * caller decides whether it is safe to let this review be taken off screen.
   */
  async function persistSnapshot(): Promise<boolean> {
    // No queue on this device, so there is no offline copy to go stale.
    if (db === null || queueOwnerId === null) return true;
    try {
      const result = await refreshWorkoutSnapshot(db, queueOwnerId);
      if (result.status === "committed") {
        queryClient.setQueryData(
          workoutKeys.liveSnapshot(queueOwnerId),
          result.snapshot,
        );
        setStaleOfflineCopy(false);
        return true;
      }
      if (result.status === "superseded" && result.reason === "owner_changed") {
        // Somebody else is signed in now. Nothing was written into their
        // database, and the plan this describes is not theirs to be warned
        // about — so this is settled as far as the person on screen is
        // concerned, even though this device never downloaded it.
        setStaleOfflineCopy(false);
        return true;
      }
      // Everything else leaves the copy unconfirmed. `overtaken` only says a
      // newer request for this same account holds the turn — it may still be
      // in flight, may fail, and may have asked the server before this change
      // committed. The fence orders writes; it does not promise the winner
      // saw this one.
      setStaleOfflineCopy(true);
      return false;
    } catch {
      setStaleOfflineCopy(true);
      return false;
    }
  }

  /**
   * Retrying the download, and only the download.
   *
   * The change is already applied on the server. This asks for the plan again;
   * it never re-approves anything, which is why the settled view has no
   * approve button left to press.
   */
  const retryDownload = () =>
    guarded(async () => {
      if (await persistSnapshot()) onSettled?.("approved");
    });

  /** Runs the planner request behind a draft, with the bar shown for as long as it waits. */
  async function whileDrafting(
    plan: (signal: AbortSignal) => Promise<void>,
  ): Promise<void> {
    setDrafting("drafting");
    const controller = new AbortController();
    planning.current = controller;
    let drafted = false;
    try {
      await plan(controller.signal);
      drafted = true;
    } finally {
      setDrafting(drafted ? "drafted" : "idle");
    }
  }

  const draftReplacement = () =>
    guarded(async (account) => {
      await requireDrained(account);
      await whileDrafting(async (signal) =>
        setReplacement(
          await planReplacement(
            proposal.cycleId,
            { requestId: proposal.requestId, regenerate: false },
            signal,
            pace,
          ),
        ),
      );
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
    });

  const draftRewrite = () =>
    guarded(async (account) => {
      await requireDrained(account);
      await whileDrafting(async (signal) =>
        setRewrite(
          await planRewrite(
            proposal.cycleId,
            { requestId: proposal.requestId, regenerate: false },
            signal,
            pace,
          ),
        ),
      );
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
    });

  const approve = () =>
    guarded(async (account) => {
      await requireDrained(account);
      const applied = await approvePlanChange(proposal.cycleId, {
        requestId: proposal.requestId,
        expectedRevision: proposal.expectedRevision,
        contextHash: proposal.contextHash,
        acknowledgeAvailabilityException: acknowledged,
        // A reset approves the replacement on this card and no other.
        ...(proposal.kind === "reset" && replacement
          ? { replacementCycleId: replacement.cycleId }
          : {}),
      });
      if (applied.result.kind !== proposal.kind)
        throw new Error("The server applied a different change.");
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
      if (queueOwnerId) {
        void queryClient.invalidateQueries({
          queryKey: workoutKeys.liveSnapshot(queueOwnerId),
        });
        // An ended plan leaves nothing for the cached copy to show.
        if (applied.result.kind === "end")
          void queryClient.invalidateQueries({
            queryKey: workoutKeys.cachedSnapshot(queueOwnerId),
          });
      }
      setSettled("approved");
      toast(APPLIED_TOASTS[proposal.kind]);
      if (applied.result.kind === "reset")
        router.push(`/plan/${applied.result.replacementCycleId}`);
      router.refresh();

      /*
       * A swap or a reschedule moves whole days around the fortnight, and an
       * extension adds days the cached plan has never heard of, so the cached
       * plan is wrong on exactly the dates the user is most likely to open next.
       * The invalidation above is enough for screens that mount the snapshot
       * query; this is for the ones that do not.
       *
       * `onSettled` is what takes this card off screen — the conversation drops
       * the proposal the moment it hears — so it is held back until the device
       * actually holds the swapped plan. Telling the parent first unmounted
       * this component while the download was still running, and the warning
       * and its retry were then written into a component nobody could see.
       */
      if (
        applied.result.kind === "swap" ||
        applied.result.kind === "reschedule" ||
        applied.result.kind === "rewrite" ||
        applied.result.kind === "extend"
      ) {
        if (await persistSnapshot()) onSettled?.("approved");
        return;
      }
      onSettled?.("approved");
    });

  const reject = () =>
    guarded(async () => {
      await cancelPlanChange(proposal.cycleId, proposal.requestId);
      setSettled("rejected");
      onSettled?.("rejected");
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
      router.refresh();
    });

  if (settled !== null)
    return (
      <section className="nx-box nx-merge" data-testid="coach-proposal">
        <div className="nx-merge-status">
          <span className="nx-merge-icon" aria-hidden="true">
            <Icon name={settled === "approved" ? "check" : "xmark"} />
          </span>
          <p
            role="status"
            className="nx-merge-title"
            data-testid="coach-proposal-settled"
          >
            {settled === "approved"
              ? (SETTLED_COPY[proposal.kind] ?? "Applied. Your plan is updated.")
              : "Not applied. Your plan is unchanged."}
          </p>
        </div>
        {staleOfflineCopy ? (
          <div className="nx-merge-acts" data-testid="coach-proposal-offline-stale">
            <p role="status" className="nx-merge-text">
              This device could not download the updated copy, so the workout screen may
              still show the old days until it does.
            </p>
            <div className="nx-coach-acts">
              <Button
                size="sm"
                disabled={busy}
                onClick={() => void retryDownload()}
                data-testid="coach-proposal-offline-retry"
              >
                {busy ? "Downloading…" : "Download it now"}
              </Button>
              {/*
                A device with no signal would otherwise be stuck with this card
                for the rest of the conversation. Dismissing is the user's own
                decision and never automatic: the failure has to be read before
                it can be put away, which is the whole point of keeping the
                card mounted. The plan still refreshes on the next focus, drain
                or visit to Today.
              */}
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => onSettled?.("approved")}
                data-testid="coach-proposal-offline-dismiss"
              >
                Not now
              </Button>
            </div>
          </div>
        ) : null}
      </section>
    );

  /*
   * An option that keeps every value asks for nothing, so it is said as what
   * stays, with no approval to give. Dismissing it withdraws the recorded
   * request, the same call No thanks makes, so nothing is left pending.
   */
  if (preview?.kind === "edit" && isUnchangedEdit(preview))
    return (
      <section
        className="nx-box nx-merge"
        data-testid="coach-proposal"
        data-unchanged=""
      >
        <div className="nx-merge-status" data-state={error ? "error" : undefined}>
          <span className="nx-merge-icon" aria-hidden="true">
            <Icon name="sparkles" />
          </span>
          <div>
            <h3 className="nx-merge-title">{coachName} suggests no change</h3>
            {proposal.reason ? (
              <p className="nx-merge-text" data-testid="coach-proposal-reason">
                {proposal.reason}
              </p>
            ) : null}
          </div>
        </div>
        <div className="nx-merge-acts">
          <UnchangedEditDetails preview={preview} testId="coach-proposal-keep" />
          <p className="nx-merge-text">Nothing in your plan changes.</p>
          <div className="nx-coach-acts">
            <Button
              size="sm"
              disabled={busy}
              onClick={() => void reject()}
              data-testid="coach-proposal-dismiss"
            >
              Dismiss
            </Button>
          </div>
        </div>
        <FieldError message={error ?? undefined} testId="coach-proposal-error" />
      </section>
    );

  return (
    <section className="nx-box nx-merge" data-testid="coach-proposal">
      <div className="nx-merge-status" data-state={error ? "error" : undefined}>
        <span className="nx-merge-icon" aria-hidden="true">
          <Icon name="sparkles" />
        </span>
        <div>
          <h3 className="nx-merge-title">{coachName} suggests a change</h3>
          {proposal.reason ? (
            <p className="nx-merge-text" data-testid="coach-proposal-reason">
              {proposal.reason}
            </p>
          ) : null}
        </div>
      </div>

      {preview === null ? (
        // A replayed turn carries no preview, and an approval without a
        // before/after is exactly what this screen exists to prevent.
        <div className="nx-merge-acts">
          <p className="nx-merge-text" data-testid="coach-proposal-no-preview">
            This suggestion was already made earlier in this conversation, so there is
            nothing new to show. Open your plan to see where it stands.
          </p>
          {proposal.kind === "rewrite" && proposal.startWith ? (
            <p className="nx-merge-text" data-testid="rewrite-starts-with">
              Asked to start with {proposal.startWith}
            </p>
          ) : null}
          <Link
            href={`/plan/${proposal.cycleId}`}
            className="nx-btn"
            data-variant="plain"
            data-size="sm"
          >
            Open the plan
          </Link>
        </div>
      ) : (
        <fieldset
          disabled={busy}
          className="nx-coach-proposal"
          data-testid="coach-proposal-review"
        >
          <legend className="nx-sheet-head">Before you approve</legend>
          {preview.kind === "skip" ? (
            <SkipPreviewDetails preview={preview} testId="coach-proposal-moves" />
          ) : null}
          {preview.kind === "swap" ? (
            <SwapPreviewDetails preview={preview} testId="coach-proposal-swap" />
          ) : null}
          {preview.kind === "reschedule" && preview.catchUp !== undefined ? (
            <CatchUpPreviewDetails
              preview={{ ...preview, catchUp: preview.catchUp }}
              testId="coach-proposal-reschedule"
            />
          ) : preview.kind === "reschedule" ? (
            <ReschedulePreviewDetails
              preview={preview}
              testId="coach-proposal-reschedule"
            />
          ) : null}
          {preview.kind === "reset" ? (
            <ResetPreviewDetails preview={preview} wish={proposal.wish} />
          ) : null}
          {preview.kind === "edit" ? (
            <EditPreviewDetails preview={preview} testId="coach-proposal-diff" />
          ) : null}
          {preview.kind === "rewrite" ? (
            <RewritePreviewDetails
              preview={preview}
              wish={proposal.wish}
              // Once the new days are drafted, a miss is told by the draft.
              startWith={rewrite?.startWithUnmet ? undefined : proposal.startWith}
              testId="coach-proposal-rewrite-days"
            />
          ) : null}
          {preview.kind === "end" ? <EndPreviewDetails preview={preview} /> : null}
          {preview.kind === "extend" ? (
            <ExtendPreviewDetails
              preview={preview}
              testId="coach-proposal-extend-days"
            />
          ) : null}

          {preview.kind === "edit" && hasCoachPlanEdit(preview) ? (
            <p className="nx-merge-text" data-testid="coach-proposal-edit-note">
              {coachName} wrote these changes. The app checked each one against its
              limits and your logged weights, and nothing changes until you apply them.
            </p>
          ) : preview.kind === "edit" ? (
            <p className="nx-merge-text">
              Every value here was computed by the app from your own logged sets or
              typed by you. {coachName} could only pick from what the app offered.
            </p>
          ) : null}

          {needsAcknowledgement &&
          (preview.kind === "skip" ||
            preview.kind === "swap" ||
            preview.kind === "reschedule") ? (
            <label className="nx-control-ack">
              <Check
                checked={acknowledged}
                onChange={setAcknowledged}
                aria-label="Train on a day I usually do not"
                data-testid="coach-proposal-acknowledge"
              />
              <span>
                A workout lands on {preview.unavailableDates.join(", ")}, a day you
                usually do not train. Move it anyway.
              </span>
            </label>
          ) : null}

          {proposal.kind === "reset" && replacement !== null ? (
            <div
              className="nx-coach-replacement"
              data-testid="coach-proposal-replacement"
            >
              {replacement.summary ? <p>{replacement.summary}</p> : null}
              {replacement.startWithUnmet ? (
                <StartWithUnmetNote unmet={replacement.startWithUnmet} />
              ) : null}
              {replacement.warnings && replacement.warnings.length > 0 ? (
                <ul className="nx-draft-warnings">
                  {replacement.warnings.map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              ) : null}
              <p className="nx-merge-text">
                Approving archives your current plan and starts the replacement. Until
                then the current plan is the one that counts.
              </p>
              <Link
                href={`/plan/${replacement.cycleId}`}
                className="nx-btn"
                data-variant="plain"
                data-size="sm"
                data-testid="coach-proposal-review-replacement"
              >
                Review replacement
              </Link>
            </div>
          ) : null}

          {proposal.kind === "rewrite" && rewrite !== null ? (
            <div className="nx-coach-replacement" data-testid="coach-proposal-rewrite">
              <p data-testid="coach-proposal-rewrite-summary">{rewrite.summary}</p>
              {rewrite.startWithUnmet ? (
                <StartWithUnmetNote
                  unmet={rewrite.startWithUnmet}
                  subject="the new days start"
                />
              ) : null}
              {rewrite.warnings.length > 0 ? (
                <ul className="nx-draft-warnings">
                  {rewrite.warnings.map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              ) : null}
              {rewrite.changedExercises.length > 0 ? (
                <ul className="nx-moves" data-testid="coach-proposal-rewrite-changed">
                  {rewrite.changedExercises.map((change) => (
                    <li
                      key={`${change.change}-${String(change.dayOffset)}-${change.exerciseId}`}
                    >
                      {change.change === "removed" ? "Out" : "In"}: {change.name}
                    </li>
                  ))}
                </ul>
              ) : null}
              <p className="nx-merge-text">
                Approving replaces these days. Until then your current plan is the one
                that counts.
              </p>
            </div>
          ) : null}

          <DraftingProgress state={drafting} />

          <div className="nx-coach-acts">
            {proposal.kind === "rewrite" && rewrite === null ? (
              <Button
                variant="primary"
                size="sm"
                disabled={!ready || busy}
                onClick={() => void draftRewrite()}
                data-testid="coach-proposal-draft"
              >
                {busy ? "Planning…" : "Draft new days"}
              </Button>
            ) : proposal.kind === "reset" && replacement === null ? (
              <Button
                variant="primary"
                size="sm"
                disabled={!ready || busy}
                onClick={() => void draftReplacement()}
                data-testid="coach-proposal-draft"
              >
                {busy ? "Planning…" : "Draft a replacement"}
              </Button>
            ) : unreadable ? (
              <p className="nx-merge-text" data-testid="coach-proposal-unreadable">
                Update the app to see this suggestion. Nothing has changed in your plan.
              </p>
            ) : (
              <Button
                // Ending wears the Plan page's destructive style.
                variant={proposal.kind === "end" ? "danger" : "primary"}
                size="sm"
                {...(proposal.kind === "end" ? { icon: "flag" as const } : {})}
                disabled={!ready || busy || (needsAcknowledgement && !acknowledged)}
                onClick={() => void approve()}
                data-testid="coach-proposal-approve"
              >
                {busy
                  ? "Applying…"
                  : preview.kind === "edit" && hasCoachPlanEdit(preview)
                    ? "Apply changes"
                    : APPROVE_LABELS[proposal.kind]}
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => void reject()}
              data-testid="coach-proposal-reject"
            >
              No thanks
            </Button>
          </div>

          {availability !== "ready" ? (
            <p className="nx-merge-text" data-testid="coach-proposal-gate">
              {PLAN_CONTROL_UNAVAILABLE[availability]}
            </p>
          ) : null}
        </fieldset>
      )}

      <FieldError message={error ?? undefined} testId="coach-proposal-error" />
    </section>
  );
}
