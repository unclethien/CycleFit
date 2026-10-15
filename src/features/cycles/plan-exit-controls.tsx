"use client";

import { useQueryClient } from "@tanstack/react-query";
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
  deletePlan,
  endPlan,
  PLAN_CONTROL_UNAVAILABLE,
  planControlAvailability,
} from "@/lib/cycles/plan-change-client";
import { isStaleAccountError } from "@/lib/query/account-fetch";
import { cycleKeys, workoutKeys } from "@/lib/query/keys";

type Exit = "end" | "delete";

/**
 * "End plan" and "Delete plan" for a plan that is live or already ended.
 *
 * Ending archives the active plan whether or not it was trained on; deleting
 * is offered only for a plan nobody trained on, and the server re-checks that
 * because a workout may have started on another device since the page loaded.
 * Each asks once before it acts, and each waits for this device's queue to be
 * empty — a queued workout is written against the plan it would be moving out
 * from under.
 *
 * Given `exit`, it is one of the two, opened from the plan's menu: it starts on
 * that exit's question, since the menu item was the first tap, and backing out
 * calls `onClose` instead of offering both buttons again.
 */
export function PlanExitControls({
  cycleId,
  canEnd,
  canDelete,
  exit,
  onClose,
  onBusyChange,
}: {
  cycleId: string;
  canEnd: boolean;
  canDelete: boolean;
  exit?: Exit;
  onClose?: () => void;
  /** Told when a request starts and settles, so a sheet holding this can refuse to close mid-request. */
  onBusyChange?: (busy: boolean) => void;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { engine, state, queueOwnerId } = useSyncEngine();
  const [confirming, setConfirming] = useState<Exit | null>(exit ?? null);
  const [busy, setBusy] = useState(false);
  useEffect(() => onBusyChange?.(busy), [busy, onBusyChange]);
  const [error, setError] = useState<string | null>(null);
  /** Decided synchronously: two taps before the re-render would both read an enabled button. */
  const inFlight = useRef(false);

  const availability = planControlAvailability(state);
  const ready = availability === "ready" && engine !== null;

  if (!canEnd && !canDelete) return null;
  if (exit !== undefined && !(exit === "end" ? canEnd : canDelete)) return null;

  async function requireDrained(account: AccountSnapshot | null): Promise<void> {
    const fresh = await engine!.refreshState();
    // A local read: the request after it must still be for the same account.
    assertAccountCurrent(account);
    const now = planControlAvailability(fresh);
    if (now !== "ready") throw new Error(PLAN_CONTROL_UNAVAILABLE[now]);
  }

  async function confirm(exit: Exit): Promise<void> {
    if (inFlight.current) return;
    inFlight.current = true;
    const account = activeAccount();
    setBusy(true);
    setError(null);
    try {
      await requireDrained(account);
      await (exit === "end" ? endPlan(cycleId) : deletePlan(cycleId));
      assertAccountCurrent(account);
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
      if (queueOwnerId) {
        void queryClient.invalidateQueries({
          queryKey: workoutKeys.liveSnapshot(queueOwnerId),
        });
        void queryClient.invalidateQueries({
          queryKey: workoutKeys.cachedSnapshot(queueOwnerId),
        });
      }
      toast(exit === "end" ? "Plan ended" : "Plan deleted");
      router.push("/plan");
      router.refresh();
    } catch (caught) {
      // Abandoned because the account changed: whatever it would say was
      // about somebody else's plan.
      if (isStaleAccountError(caught)) return;
      setError(
        caught instanceof Error ? caught.message : "The plan could not be changed.",
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="nx-box nx-control" data-testid="plan-exit">
      <h2 className="nx-box-head">
        {(exit ?? (canEnd ? "end" : "delete")) === "end" ? "End plan" : "Delete plan"}
      </h2>
      {confirming === null ? (
        <div className="nx-control-body">
          <p className="text-nx-muted">
            {canEnd
              ? "Stop this plan now to start a different one. Workouts you logged stay in your history."
              : "Nothing was logged on this plan, so it can be removed."}
          </p>
          <div className="nx-control-acts">
            {canEnd ? (
              <Button
                variant="ghost"
                size="sm"
                icon="flag"
                disabled={!ready}
                onClick={() => setConfirming("end")}
                data-testid="plan-end-begin"
              >
                End plan
              </Button>
            ) : null}
            {canDelete ? (
              <Button
                variant="ghost"
                size="sm"
                icon="trash"
                disabled={!ready}
                onClick={() => setConfirming("delete")}
                data-testid="plan-delete-begin"
              >
                Delete plan
              </Button>
            ) : null}
          </div>
          {availability !== "ready" ? (
            <p className="text-nx-muted" data-testid="plan-exit-gate">
              {PLAN_CONTROL_UNAVAILABLE[availability]}
            </p>
          ) : null}
        </div>
      ) : (
        <fieldset
          disabled={busy}
          className="nx-control-body"
          data-testid={`plan-${confirming}-confirm`}
        >
          <legend className="nx-control-title">
            {confirming === "end" ? "End this plan?" : "Delete this plan?"}
          </legend>
          <p>
            {confirming === "end"
              ? "The plan stops today and moves to your ended plans. Workouts you logged stay in your history, but it won't get a review. You can plan a new one right away."
              : "The plan and every day on it are removed. This can't be undone."}
          </p>
          {availability !== "ready" ? (
            <p className="text-nx-muted" data-testid="plan-exit-gate">
              {PLAN_CONTROL_UNAVAILABLE[availability]}
            </p>
          ) : null}
          <FieldError message={error ?? undefined} testId="plan-exit-error" />
          <div className="nx-control-acts">
            <Button
              variant="danger"
              size="sm"
              icon={confirming === "end" ? "flag" : "trash"}
              disabled={!ready}
              onClick={() => void confirm(confirming)}
              data-testid={`plan-${confirming}-confirmed`}
            >
              {confirming === "end"
                ? busy
                  ? "Ending…"
                  : "End plan"
                : busy
                  ? "Deleting…"
                  : "Delete plan"}
            </Button>
            <Button
              size="sm"
              // Opened straight on the question from the menu, the safe answer
              // takes focus: one stray Enter must not end or delete a plan.
              data-autofocus={exit !== undefined ? true : undefined}
              onClick={() => {
                if (exit !== undefined) {
                  onClose?.();
                  return;
                }
                setConfirming(null);
                setError(null);
              }}
              data-testid="plan-exit-keep"
            >
              Keep it
            </Button>
          </div>
        </fieldset>
      )}
    </section>
  );
}
