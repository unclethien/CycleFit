"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button, Check } from "@/components/controls";
import {
  EditPreviewDetails,
  ResetPreviewDetails,
  SkipPreviewDetails,
} from "@/features/cycles/plan-change-preview";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { toast } from "@/features/ui/sheet-store";
import type { CoachProposal } from "@/lib/coach/coach-client";
import {
  approvePlanChange,
  cancelPlanChange,
  planReplacement,
  PLAN_CONTROL_UNAVAILABLE,
  planControlAvailability,
  type ReplacementDraft,
} from "@/lib/cycles/plan-change-client";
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
 * is drafted and reviewed, and only the second approval archives it.
 */

const APPROVE_LABELS: Record<CoachProposal["kind"], string> = {
  skip: "Take the rest day",
  reset: "Approve reset",
  edit: "Apply this change",
};

const APPLIED_TOASTS: Record<CoachProposal["kind"], string> = {
  skip: "Rest day taken",
  reset: "Plan reset",
  edit: "Plan updated",
};

export function CoachProposalReview({
  proposal,
  coachName,
  onSettled,
}: {
  proposal: CoachProposal;
  coachName: string;
  /** Told what the user decided, so the conversation can stop offering it. */
  onSettled?: (decision: "approved" | "rejected") => void;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { engine, state, queueOwnerId } = useSyncEngine();
  const [acknowledged, setAcknowledged] = useState(false);
  const [replacement, setReplacement] = useState<ReplacementDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settled, setSettled] = useState<"approved" | "rejected" | null>(null);

  const preview = proposal.preview;
  const availability = planControlAvailability(state);
  const ready = availability === "ready" && engine !== null;
  const needsAcknowledgement =
    preview?.kind === "skip" && preview.requiresAvailabilityConfirmation;

  async function guarded(action: () => Promise<void>): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (caught) {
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
  async function requireDrained(): Promise<void> {
    const fresh = await engine!.refreshState();
    const now = planControlAvailability(fresh);
    if (now !== "ready") throw new Error(PLAN_CONTROL_UNAVAILABLE[now]);
  }

  const draftReplacement = () =>
    guarded(async () => {
      await requireDrained();
      setReplacement(
        await planReplacement(proposal.cycleId, {
          requestId: proposal.requestId,
          regenerate: false,
        }),
      );
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
    });

  const approve = () =>
    guarded(async () => {
      await requireDrained();
      const applied = await approvePlanChange(proposal.cycleId, {
        requestId: proposal.requestId,
        expectedRevision: proposal.expectedRevision,
        contextHash: proposal.contextHash,
        acknowledgeAvailabilityException: acknowledged,
      });
      if (applied.result.kind !== proposal.kind)
        throw new Error("The server applied a different change.");
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
      if (queueOwnerId)
        void queryClient.invalidateQueries({
          queryKey: workoutKeys.liveSnapshot(queueOwnerId),
        });
      setSettled("approved");
      onSettled?.("approved");
      toast(APPLIED_TOASTS[proposal.kind]);
      if (applied.result.kind === "reset")
        router.push(`/plan/${applied.result.replacementCycleId}`);
      router.refresh();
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
      <section className="card coach-proposal" data-testid="coach-proposal">
        <p role="status" className="small" data-testid="coach-proposal-settled">
          {settled === "approved"
            ? "Applied. Your plan is updated."
            : "Not applied. Your plan is unchanged."}
        </p>
      </section>
    );

  return (
    <section className="card coach-proposal" data-testid="coach-proposal">
      <h3 className="tt">{coachName} suggests a change</h3>
      {proposal.reason ? (
        <p className="small" data-testid="coach-proposal-reason">
          {proposal.reason}
        </p>
      ) : null}

      {preview === null ? (
        // A replayed turn carries no preview, and an approval without a
        // before/after is exactly what this screen exists to prevent.
        <>
          <p className="small dim" data-testid="coach-proposal-no-preview">
            This suggestion was already made earlier in this conversation, so there is
            nothing new to show. Open your plan to see where it stands.
          </p>
          <Link href={`/plan/${proposal.cycleId}`} className="btn sm">
            Open the plan
          </Link>
        </>
      ) : (
        <fieldset disabled={busy} data-testid="coach-proposal-review">
          <legend>Before you approve</legend>
          {preview.kind === "skip" ? (
            <SkipPreviewDetails preview={preview} testId="coach-proposal-moves" />
          ) : null}
          {preview.kind === "reset" ? <ResetPreviewDetails preview={preview} /> : null}
          {preview.kind === "edit" ? (
            <EditPreviewDetails preview={preview} testId="coach-proposal-diff" />
          ) : null}

          {preview.kind === "edit" ? (
            <p className="muted small">
              Every value here was computed by the app from your own logged sets or
              typed by you. {coachName} could only pick from what the app offered.
            </p>
          ) : null}

          {needsAcknowledgement && preview.kind === "skip" ? (
            <label className="row" style={{ gap: 8, marginTop: 8 }}>
              <Check
                checked={acknowledged}
                onChange={setAcknowledged}
                aria-label="Train on a day I usually do not"
                data-testid="coach-proposal-acknowledge"
              />
              <span className="small">
                A workout lands on {preview.unavailableDates.join(", ")}, a day you
                usually do not train. Move it anyway.
              </span>
            </label>
          ) : null}

          {proposal.kind === "reset" && replacement !== null ? (
            <div data-testid="coach-proposal-replacement">
              {replacement.summary ? (
                <p className="small">{replacement.summary}</p>
              ) : null}
              {replacement.warnings && replacement.warnings.length > 0 ? (
                <ul className="small dim">
                  {replacement.warnings.map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              ) : null}
              <p className="small dim">
                Approving archives your current plan and starts the replacement. Until
                then the current plan is the one that counts.
              </p>
              <Link
                href={`/plan/${replacement.cycleId}`}
                className="btn sm"
                data-testid="coach-proposal-review-replacement"
              >
                Review replacement
              </Link>
            </div>
          ) : null}

          <div className="row" style={{ gap: 8, marginTop: 10, flexWrap: "wrap" }}>
            {proposal.kind === "reset" && replacement === null ? (
              <Button
                variant="primary"
                size="sm"
                disabled={!ready || busy}
                onClick={() => void draftReplacement()}
                data-testid="coach-proposal-draft"
              >
                {busy ? "Planning…" : "Draft a replacement"}
              </Button>
            ) : (
              <Button
                variant="primary"
                size="sm"
                disabled={!ready || busy || (needsAcknowledgement && !acknowledged)}
                onClick={() => void approve()}
                data-testid="coach-proposal-approve"
              >
                {busy ? "Applying…" : APPROVE_LABELS[proposal.kind]}
              </Button>
            )}
            <Button
              size="sm"
              disabled={busy}
              onClick={() => void reject()}
              data-testid="coach-proposal-reject"
            >
              No thanks
            </Button>
          </div>

          {availability !== "ready" ? (
            <p className="muted small" data-testid="coach-proposal-gate">
              {PLAN_CONTROL_UNAVAILABLE[availability]}
            </p>
          ) : null}
        </fieldset>
      )}

      {error ? (
        <p role="alert" className="small err" data-testid="coach-proposal-error">
          {error}
        </p>
      ) : null}
    </section>
  );
}
