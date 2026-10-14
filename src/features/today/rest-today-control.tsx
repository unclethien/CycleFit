"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button, Check } from "@/components/nx";
import { SkipPreviewDetails } from "@/features/cycles/plan-change-preview";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { toast } from "@/features/ui/sheet-store";
import { activeAccount, assertAccountCurrent } from "@/lib/auth/active-account";
import {
  approvePlanChange,
  PLAN_CONTROL_UNAVAILABLE,
  planControlAvailability,
  previewRestDay,
  recordPlanChange,
  type RestDayPreview,
} from "@/lib/cycles/plan-change-client";
import { newOperationId } from "@/lib/offline/uuid";
import { isStaleAccountError } from "@/lib/query/account-fetch";
import { cycleKeys, workoutKeys } from "@/lib/query/keys";
import type { SnapshotTodayPlanPayload } from "@/lib/workouts/snapshot";

/**
 * "Take rest today": bring the nearest rest day of this plan week forward and
 * shift the workouts between here and there one day later (PRODUCT_SPEC, plan
 * controls). Online only, and only once this device's queue has drained — the
 * server applies nothing a preview did not show, and this screen shows nothing
 * the server did not compute.
 */
export function RestTodayControl({ plan }: { plan: SnapshotTodayPlanPayload }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { engine, state, queueOwnerId } = useSyncEngine();
  const [review, setReview] = useState<RestDayPreview | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  // Minted once per review so a retried approval replays rather than records twice.
  const [requestId, setRequestId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // A cached plan from before revisions were recorded cannot be previewed
  // against a revision the server can check, so it offers nothing.
  if (plan.planRevision === undefined || plan.isRest) return null;
  const revision = plan.planRevision;

  const availability = planControlAvailability(state);
  const ready = availability === "ready" && engine !== null;

  async function preview(): Promise<void> {
    setBusy(true);
    setError(null);
    setDone(null);
    setAcknowledged(false);
    try {
      setReview(
        await previewRestDay(plan.cycleId, {
          expectedRevision: revision,
          requestedDate: plan.date,
        }),
      );
      setRequestId(newOperationId());
    } catch (caught) {
      // Asked for an account that has since left; there is nothing to say here.
      if (isStaleAccountError(caught)) return;
      setReview(null);
      setError(
        caught instanceof Error ? caught.message : "Could not preview the change.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function confirm(): Promise<void> {
    if (!review || !requestId) return;
    // The change is recorded and approved for the account that reviewed it.
    const account = activeAccount();
    setBusy(true);
    setError(null);
    try {
      // Re-ask the queue right before approving: a set logged while the preview
      // was open is a reason to stop, not something to move the plan under.
      const fresh = await engine!.refreshState();
      // A local read, so nothing else notices a sign-in that landed during it.
      assertAccountCurrent(account);
      if (planControlAvailability(fresh) !== "ready")
        throw new Error(
          PLAN_CONTROL_UNAVAILABLE[
            planControlAvailability(fresh) as keyof typeof PLAN_CONTROL_UNAVAILABLE
          ],
        );
      await recordPlanChange({
        schemaVersion: 1,
        requestId,
        cycleId: review.cycleId,
        kind: "skip",
        expectedRevision: review.expectedRevision,
        contextHash: review.contextHash,
        requestedDate: review.today,
      });
      const applied = await approvePlanChange(review.cycleId, {
        requestId,
        expectedRevision: review.expectedRevision,
        contextHash: review.contextHash,
        acknowledgeAvailabilityException: acknowledged,
      });
      if (applied.result.kind !== "skip")
        throw new Error("The server applied a different change.");
      setReview(null);
      setDone("Rest day taken. Your workouts moved one day later.");
      toast("Rest day taken");
      if (queueOwnerId)
        void queryClient.invalidateQueries({
          queryKey: workoutKeys.liveSnapshot(queueOwnerId),
        });
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
      router.refresh();
    } catch (caught) {
      // Abandoned for an account that has left: none of this is theirs to see.
      if (isStaleAccountError(caught)) return;
      // Whatever refused, the reviewed plan may no longer be the live one.
      setReview(null);
      setError(
        caught instanceof Error
          ? caught.message
          : "The change could not be applied. Your plan is unchanged.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="contents" data-testid="rest-today">
      {review === null ? (
        <>
          <Button
            size="sm"
            icon="moon"
            className="w-full"
            disabled={!ready || busy}
            onClick={() => void preview()}
            data-testid="rest-today-preview"
          >
            {busy ? "Checking…" : "Take rest today"}
          </Button>
          {availability !== "ready" ? (
            <p className="nx-alt-text nx-alt-wide" data-testid="rest-today-gate">
              {PLAN_CONTROL_UNAVAILABLE[availability]}
            </p>
          ) : null}
        </>
      ) : (
        <fieldset
          disabled={busy}
          className="nx-alt-panel"
          data-testid="rest-today-review"
        >
          <legend className="nx-alt-legend">Rest today</legend>
          <SkipPreviewDetails preview={review} testId="rest-today-moves" />
          {review.requiresAvailabilityConfirmation ? (
            <label className="flex items-start gap-2">
              <Check
                checked={acknowledged}
                onChange={setAcknowledged}
                aria-label="Train on a day I usually do not"
                data-testid="rest-today-acknowledge"
              />
              <span className="pt-[11px] text-[length:var(--nx-fs-secondary)] leading-snug">
                A workout lands on {review.unavailableDates.join(", ")}, a day you
                usually do not train. Move it anyway.
              </span>
            </label>
          ) : null}
          <div className="nx-alt-acts">
            <Button
              variant="tinted"
              size="sm"
              disabled={
                busy || (review.requiresAvailabilityConfirmation && !acknowledged)
              }
              onClick={() => void confirm()}
              data-testid="rest-today-confirm"
            >
              {busy ? "Applying…" : "Confirm rest day"}
            </Button>
            <Button
              size="sm"
              onClick={() => setReview(null)}
              data-testid="rest-today-cancel"
            >
              Keep today’s workout
            </Button>
          </div>
        </fieldset>
      )}
      {done ? (
        <p
          role="status"
          className="nx-alt-text nx-alt-wide"
          data-testid="rest-today-done"
        >
          {done}
        </p>
      ) : null}
      {error ? (
        <p
          role="alert"
          className="nx-field-error nx-alt-wide"
          data-testid="rest-today-error"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}
