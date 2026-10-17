"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { Button, FieldError } from "@/components/nx";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { toast } from "@/features/ui/sheet-store";
import {
  activeAccount,
  assertAccountCurrent,
  type AccountSnapshot,
} from "@/lib/auth/active-account";
import {
  DraftingProgress,
  type DraftingState,
} from "@/features/cycles/drafting-progress";
import { ResetPreviewDetails } from "@/features/cycles/plan-change-preview";
import type { PollPace } from "@/lib/cycles/await-written-cycle";
import { TRAINING_CYCLE_SOURCE_LABELS } from "@/lib/cycles/labels";
import {
  approvePlanChange,
  cancelPlanChange,
  PLAN_CONTROL_UNAVAILABLE,
  planControlAvailability,
  planReplacement,
  previewReset,
  readReplacement,
  recordPlanChange,
  type ReplacementDraft,
  type ResetPreview,
} from "@/lib/cycles/plan-change-client";
import { newOperationId } from "@/lib/offline/uuid";
import { isStaleAccountError } from "@/lib/query/account-fetch";
import { HttpError } from "@/lib/query/client";
import { cycleKeys, workoutKeys } from "@/lib/query/keys";

/**
 * "Reset plan" for an active cycle, trained on or not.
 *
 * The current plan stays live through every step here. Confirming records the
 * intent and has a replacement drafted; the user reviews that draft on its own
 * page; only "Approve reset" archives the old cycle and activates the new one,
 * and the server does both in one commit or neither. Keeping the current plan
 * discards the draft.
 */
export function ResetPlanControl({
  cycleId,
  revision,
  aiEnabled = false,
  pace,
  onBusyChange,
}: {
  cycleId: string;
  revision: number;
  aiEnabled?: boolean;
  /** How long to read for a draft after the connection gives up on planning it. */
  pace?: PollPace;
  /** Told when a request starts and settles, so a sheet holding this can refuse to close mid-request. */
  onBusyChange?: (busy: boolean) => void;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { engine, state, queueOwnerId } = useSyncEngine();
  const [preview, setPreview] = useState<ResetPreview | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [replacement, setReplacement] = useState<ReplacementDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [drafting, setDrafting] = useState<DraftingState>("idle");
  useEffect(() => onBusyChange?.(busy), [busy, onBusyChange]);
  const [error, setError] = useState<string | null>(null);
  // Ends the wait for a draft when this leaves the screen, so closing it does
  // not leave the reads running.
  const planning = useRef<AbortController | null>(null);
  useEffect(() => () => planning.current?.abort(), []);

  const availability = planControlAvailability(state);
  const ready = availability === "ready" && engine !== null;

  /**
   * One step of the reset, for the account signed in when it was pressed. A
   * step abandoned because that account left says nothing: whatever it would
   * have said was about somebody else's plan.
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
        caught instanceof Error ? caught.message : "The plan could not be changed.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function requireDrained(account: AccountSnapshot | null): Promise<void> {
    const fresh = await engine!.refreshState();
    // A local read: the request after it must still be for the same account.
    assertAccountCurrent(account);
    const now = planControlAvailability(fresh);
    if (now !== "ready") throw new Error(PLAN_CONTROL_UNAVAILABLE[now]);
  }

  const begin = () =>
    guarded(async () => {
      setPreview(await previewReset(cycleId, { expectedRevision: revision }));
      setRequestId(newOperationId());
      setReplacement(null);
    });

  const draft = (regenerate: boolean) =>
    guarded(async (account) => {
      if (!preview || !requestId) return;
      await requireDrained(account);
      await recordPlanChange({
        schemaVersion: 1,
        requestId,
        cycleId,
        kind: "reset",
        expectedRevision: preview.expectedRevision,
        contextHash: preview.contextHash,
      });
      // Planning again replaces the draft on screen. It goes now, Approve with
      // it: a request the connection cuts still finishes on the server and binds
      // a different draft, and the old summary must not be left to approve.
      const replacing = regenerate ? replacement?.cycleId : undefined;
      if (regenerate) setReplacement(null);
      setDrafting("drafting");
      planning.current = new AbortController();
      let drafted = false;
      try {
        setReplacement(
          await planReplacement(
            cycleId,
            { requestId, regenerate, ...(replacing ? { replacing } : {}) },
            planning.current.signal,
            pace,
          ),
        );
        drafted = true;
      } finally {
        setDrafting(drafted ? "drafted" : "idle");
      }
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
    });

  const approve = () =>
    guarded(async (account) => {
      if (!preview || !requestId || !replacement) return;
      await requireDrained(account);
      const applied = await approvePlanChange(cycleId, {
        requestId,
        expectedRevision: preview.expectedRevision,
        contextHash: preview.contextHash,
        acknowledgeAvailabilityException: false,
        // The server refuses if a different replacement is bound by now.
        replacementCycleId: replacement.cycleId,
      }).catch(async (caught: unknown) => {
        // A refusal may mean the server holds another replacement than the one
        // shown. Show that one, so the next tap approves what is on screen.
        if (caught instanceof HttpError && caught.status === 409) {
          const bound = await readReplacement(cycleId, requestId).catch(() => null);
          if (bound && bound.cycleId !== replacement.cycleId) setReplacement(bound);
        }
        throw caught;
      });
      if (applied.result.kind !== "reset")
        throw new Error("The server applied a different change.");
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
      if (queueOwnerId)
        void queryClient.invalidateQueries({
          queryKey: workoutKeys.liveSnapshot(queueOwnerId),
        });
      toast("Plan reset");
      router.push(`/plan/${applied.result.replacementCycleId}`);
      router.refresh();
    });

  const keep = () =>
    guarded(async () => {
      if (requestId && (replacement || preview))
        await cancelPlanChange(cycleId, requestId).catch((caught: unknown) => {
          // A failed cancel still keeps the plan; an abandoned one says nothing.
          if (isStaleAccountError(caught)) throw caught;
        });
      setPreview(null);
      setReplacement(null);
      setRequestId(null);
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
      router.refresh();
    });

  return (
    <section className="nx-box nx-control" data-testid="reset-plan">
      <h2 className="nx-box-head">Reset plan</h2>
      {preview === null ? (
        <div className="nx-control-body">
          <p className="text-nx-muted">
            Not the right plan? Reset it and have a new one drafted that starts today.
            Your profile, equipment and history stay.
          </p>
          <Button
            variant="ghost"
            size="sm"
            icon="reset"
            disabled={!ready || busy}
            onClick={() => void begin()}
            data-testid="reset-plan-begin"
          >
            {busy ? "Checking…" : "Reset plan"}
          </Button>
          {availability !== "ready" ? (
            <p className="text-nx-muted" data-testid="reset-plan-gate">
              {PLAN_CONTROL_UNAVAILABLE[availability]}
            </p>
          ) : null}
        </div>
      ) : replacement === null ? (
        <fieldset
          disabled={busy}
          className="nx-control-body"
          data-testid="reset-plan-confirm"
        >
          <legend className="nx-control-title">Reset this plan</legend>
          <ResetPreviewDetails preview={preview} />
          <div className="nx-control-acts">
            <Button
              variant="primary"
              size="sm"
              onClick={() => void draft(false)}
              data-testid="reset-plan-draft"
            >
              {busy ? "Planning…" : "Draft a replacement"}
            </Button>
            <Button size="sm" onClick={() => void keep()} data-testid="reset-plan-keep">
              Keep current plan
            </Button>
          </div>
        </fieldset>
      ) : (
        <fieldset
          disabled={busy}
          className="nx-control-body"
          data-testid="reset-plan-approve"
        >
          <legend className="nx-control-title">Replacement ready</legend>
          {replacement.source ? (
            <p>
              <span className="nx-label">
                {TRAINING_CYCLE_SOURCE_LABELS[replacement.source]}
              </span>
            </p>
          ) : null}
          {replacement.summary ? (
            <p data-testid="reset-plan-summary">{replacement.summary}</p>
          ) : null}
          {replacement.warnings && replacement.warnings.length > 0 ? (
            <ul
              className="nx-draft-warnings text-nx-muted"
              data-testid="reset-plan-warnings"
            >
              {replacement.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          ) : null}
          <p className="text-nx-muted">
            Approving archives your current plan and starts the replacement. Until then
            the current plan is the one that counts.
          </p>
          <div className="nx-control-acts">
            <Link
              href={`/plan/${replacement.cycleId}`}
              className="nx-btn"
              data-variant="plain"
              data-size="sm"
              data-testid="reset-plan-review"
            >
              Review replacement
            </Link>
            <Button
              variant="primary"
              size="sm"
              onClick={() => void approve()}
              data-testid="reset-plan-approve-button"
            >
              {busy ? "Applying…" : "Approve reset"}
            </Button>
            {aiEnabled ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void draft(true)}
                data-testid="reset-plan-redraft"
              >
                Plan again
              </Button>
            ) : null}
            <Button size="sm" onClick={() => void keep()} data-testid="reset-plan-keep">
              Keep current plan
            </Button>
          </div>
        </fieldset>
      )}
      <DraftingProgress state={drafting} className="nx-drafting-boxed" />
      <FieldError message={error ?? undefined} testId="reset-plan-error" />
    </section>
  );
}
