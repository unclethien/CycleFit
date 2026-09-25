"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/controls";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { toast } from "@/features/ui/sheet-store";
import {
  activeAccount,
  assertAccountCurrent,
  type AccountSnapshot,
} from "@/lib/auth/active-account";
import { TRAINING_CYCLE_SOURCE_LABELS } from "@/lib/cycles/labels";
import {
  approvePlanChange,
  cancelPlanChange,
  PLAN_CONTROL_UNAVAILABLE,
  planControlAvailability,
  planReplacement,
  previewReset,
  recordPlanChange,
  type ReplacementDraft,
  type ResetPreview,
} from "@/lib/cycles/plan-change-client";
import { newOperationId } from "@/lib/offline/uuid";
import { isStaleAccountError } from "@/lib/query/account-fetch";
import { cycleKeys, workoutKeys } from "@/lib/query/keys";

/**
 * "Reset plan" for an active cycle nobody has trained on.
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
}: {
  cycleId: string;
  revision: number;
  aiEnabled?: boolean;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { engine, state, queueOwnerId } = useSyncEngine();
  const [preview, setPreview] = useState<ResetPreview | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [replacement, setReplacement] = useState<ReplacementDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      if (isStaleAccountError(caught)) return;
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
      setReplacement(await planReplacement(cycleId, { requestId, regenerate }));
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
    <section className="card" data-testid="reset-plan">
      {preview === null ? (
        <>
          <p className="small dim">
            Not the right plan? Reset it before your first workout and have a new one
            drafted. Your profile, equipment and history stay.
          </p>
          <Button
            variant="ghost"
            size="sm"
            icon="clipboard"
            disabled={!ready || busy}
            onClick={() => void begin()}
            data-testid="reset-plan-begin"
          >
            {busy ? "Checking…" : "Reset plan"}
          </Button>
          {availability !== "ready" ? (
            <p className="muted small" data-testid="reset-plan-gate">
              {PLAN_CONTROL_UNAVAILABLE[availability]}
            </p>
          ) : null}
        </>
      ) : replacement === null ? (
        <fieldset disabled={busy} data-testid="reset-plan-confirm">
          <legend>Reset this plan</legend>
          <p className="small">
            Your current plan ({preview.currentStartsOn} – {preview.currentEndsOn})
            stays in place until you approve a replacement. Nothing is archived yet.
          </p>
          <div className="row" style={{ gap: 8, marginTop: 10 }}>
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
        <fieldset disabled={busy} data-testid="reset-plan-approve">
          <legend>Replacement ready</legend>
          {replacement.source ? (
            <p className="small">
              <span className="tag">
                {TRAINING_CYCLE_SOURCE_LABELS[replacement.source]}
              </span>
            </p>
          ) : null}
          {replacement.summary ? (
            <p className="small" data-testid="reset-plan-summary">
              {replacement.summary}
            </p>
          ) : null}
          {replacement.warnings && replacement.warnings.length > 0 ? (
            <ul className="small dim" data-testid="reset-plan-warnings">
              {replacement.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          ) : null}
          <p className="small dim">
            Approving archives your current plan and starts the replacement. Until then
            the current plan is the one that counts.
          </p>
          <div className="row" style={{ gap: 8, marginTop: 10, flexWrap: "wrap" }}>
            <Link
              href={`/plan/${replacement.cycleId}`}
              className="btn sm"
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
      {error ? (
        <p role="alert" className="small err" data-testid="reset-plan-error">
          {error}
        </p>
      ) : null}
    </section>
  );
}
