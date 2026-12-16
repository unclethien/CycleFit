"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { Button, FieldError } from "@/components/nx";
import {
  DraftingProgress,
  type DraftingState,
} from "@/features/cycles/drafting-progress";
import { PlanDiffPanel } from "@/features/cycles/plan-diff-panel";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { toast } from "@/features/ui/sheet-store";
import { refreshWorkoutSnapshot } from "@/features/workouts/use-workout-snapshot";
import {
  activeAccount,
  assertAccountCurrent,
  type AccountSnapshot,
} from "@/lib/auth/active-account";
import type { PollPace } from "@/lib/cycles/await-written-cycle";
import { dayDate } from "@/lib/cycles/describe";
import {
  approvePlanChange,
  cancelPlanChange,
  PLAN_CONTROL_UNAVAILABLE,
  planControlAvailability,
  planRewrite,
  previewRewrite,
  recordPlanChange,
  type RewritePreview,
} from "@/lib/cycles/plan-change-client";
import type { RewriteDraft } from "@/lib/cycles/rewrite-proposal";
import { newOperationId } from "@/lib/offline/uuid";
import { isStaleAccountError } from "@/lib/query/account-fetch";
import { cycleKeys, workoutKeys } from "@/lib/query/keys";
import { entryUnitFor, type UnitSystem } from "@/lib/workouts/load-units";

/**
 * "Rewrite what's ahead" for an active plan: the workouts from today on are
 * planned again to fit the user's session length, by the planner when it is
 * available and by ending each one sooner when it is not.
 *
 * The live plan is not touched by any step here except the last. Preparing the
 * rewrite records the intent and has the replacement days drafted; the user
 * reads what comes out; only "Approve rewrite" writes them, and the server
 * checks again, under the plan's lock, that nothing the user reviewed has moved.
 * Days already behind today and workouts the user trained are never offered.
 *
 * Online only and only once this device's queue has drained, like every other
 * plan control, and asked again immediately before approving.
 */

/** A calendar date the way a day card writes it, or the raw date if unreadable. */
function dateLabel(date: string): string {
  return dayDate(date, 0) || date;
}

function workoutCount(count: number): string {
  return count === 1 ? "1 workout" : `${String(count)} workouts`;
}

export function RewriteRemainingControl({
  cycleId,
  revision,
  today,
  unitSystem = "imperial",
  pace,
  onBusyChange,
}: {
  cycleId: string;
  revision: number;
  /** The owner's local date as the server reads it; the first day a rewrite may replace. */
  today: string;
  unitSystem?: UnitSystem;
  /** How long to read for a draft after the connection gives up on planning it. */
  pace?: PollPace;
  /** Told when a request starts and settles, so a sheet holding this can refuse to close mid-request. */
  onBusyChange?: (busy: boolean) => void;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { db, engine, state, queueOwnerId } = useSyncEngine();
  const [preview, setPreview] = useState<RewritePreview | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [rewrite, setRewrite] = useState<RewriteDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [drafting, setDrafting] = useState<DraftingState>("idle");
  useEffect(() => onBusyChange?.(busy), [busy, onBusyChange]);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  /** Applied on the server, but this device's offline copy still shows the old days. */
  const [staleOfflineCopy, setStaleOfflineCopy] = useState(false);

  // Decided synchronously: two taps before the next render would otherwise both
  // see an enabled button and record two requests for one reviewed rewrite.
  const inFlight = useRef(false);
  // Ends the wait for a draft when this leaves the screen, so closing it does
  // not leave the reads running.
  const planning = useRef<AbortController | null>(null);
  useEffect(() => () => planning.current?.abort(), []);

  const availability = planControlAvailability(state);
  const ready = availability === "ready" && engine !== null;

  /** One step, for the account signed in when it was pressed. */
  async function guarded(
    action: (account: AccountSnapshot | null) => Promise<void>,
  ): Promise<void> {
    if (inFlight.current) return;
    inFlight.current = true;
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
          : "The plan could not be rewritten. Your plan is unchanged.",
      );
    } finally {
      inFlight.current = false;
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

  /**
   * Writes the rewritten plan into this device's offline copy. The plan screen
   * is not Today, so invalidating the snapshot query here reaches nothing; the
   * fenced refresh is what keeps an offline phone from opening onto the old
   * days. Not part of the approval: the rewrite is committed before this runs,
   * so a failure is a stale copy and never a failed change.
   */
  async function persistSnapshot(): Promise<void> {
    if (db === null || queueOwnerId === null) return;
    try {
      const result = await refreshWorkoutSnapshot(db, queueOwnerId);
      if (result.status === "committed") {
        queryClient.setQueryData(
          workoutKeys.liveSnapshot(queueOwnerId),
          result.snapshot,
        );
        setStaleOfflineCopy(false);
        return;
      }
      if (result.status === "superseded" && result.reason === "owner_changed") {
        setStaleOfflineCopy(false);
        return;
      }
      setStaleOfflineCopy(true);
    } catch {
      setStaleOfflineCopy(true);
    }
  }

  function reset(): void {
    setPreview(null);
    setRewrite(null);
    setRequestId(null);
  }

  const begin = () =>
    guarded(async (account) => {
      setDone(null);
      setStaleOfflineCopy(false);
      await requireDrained(account);
      setPreview(
        await previewRewrite(cycleId, {
          expectedRevision: revision,
          requestedDate: today,
        }),
      );
      setRequestId(newOperationId());
      setRewrite(null);
    });

  const prepare = () =>
    guarded(async (account) => {
      if (!preview || !requestId) return;
      await requireDrained(account);
      await recordPlanChange({
        schemaVersion: 1,
        requestId,
        cycleId,
        kind: "rewrite",
        expectedRevision: preview.expectedRevision,
        contextHash: preview.contextHash,
        requestedDate: preview.today,
      });
      setDrafting("drafting");
      planning.current = new AbortController();
      let drafted = false;
      try {
        setRewrite(
          await planRewrite(
            cycleId,
            { requestId, regenerate: false },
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
      if (!preview || !requestId || !rewrite) return;
      await requireDrained(account);
      const applied = await approvePlanChange(cycleId, {
        requestId,
        expectedRevision: preview.expectedRevision,
        contextHash: preview.contextHash,
        acknowledgeAvailabilityException: false,
      });
      if (applied.result.kind !== "rewrite")
        throw new Error("The server applied a different change.");
      const days = rewrite.dates.length;
      reset();
      setDone(
        `Rewrote ${workoutCount(days)}. Days already behind you stayed as they were.`,
      );
      toast("Plan rewritten");
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
      router.refresh();
      // Awaited inside the guard so the button stays busy until the device
      // either holds the new plan or has said it does not.
      await persistSnapshot();
    });

  const keep = () =>
    guarded(async () => {
      // Nothing is recorded until a rewrite is prepared; only then is there a
      // request to withdraw, and a failed withdrawal still keeps the plan.
      if (requestId && rewrite)
        await cancelPlanChange(cycleId, requestId).catch((caught: unknown) => {
          if (isStaleAccountError(caught)) throw caught;
        });
      reset();
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
      router.refresh();
    });

  const datesByOffset = new Map(
    (rewrite?.dates ?? []).map((date) => [date.dayOffset, date]),
  );

  return (
    <>
      <section className="nx-box nx-control" data-testid="rewrite-remaining">
        <h2 className="nx-box-head">Rewrite days ahead</h2>
        {preview === null ? (
          <div className="nx-control-body">
            <p className="text-nx-muted">
              Plan the workouts still ahead again so each one fits your session length.
              Days already behind you and workouts you have trained stay exactly as they
              are.
            </p>
            <Button
              variant="ghost"
              size="sm"
              icon="reset"
              disabled={!ready || busy}
              onClick={() => void begin()}
              data-testid="rewrite-remaining-begin"
            >
              {busy ? "Checking…" : "Rewrite days ahead"}
            </Button>
            {availability !== "ready" ? (
              <p className="text-nx-muted" data-testid="rewrite-remaining-gate">
                {PLAN_CONTROL_UNAVAILABLE[availability]}
              </p>
            ) : null}
            {done ? (
              <p
                role="status"
                className="nx-control-done"
                data-testid="rewrite-remaining-done"
              >
                {done}
              </p>
            ) : null}
            {staleOfflineCopy ? (
              <div data-testid="rewrite-remaining-offline-stale">
                <p role="status">
                  Your plan is rewritten. This device could not download the updated
                  copy, so the workout screen may still show the old days until it does.
                </p>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => void persistSnapshot()}
                  data-testid="rewrite-remaining-offline-retry"
                >
                  Download it now
                </Button>
              </div>
            ) : null}
          </div>
        ) : rewrite === null ? (
          <fieldset
            disabled={busy}
            className="nx-control-body"
            data-testid="rewrite-remaining-confirm"
          >
            <legend className="nx-control-title">
              Rewrite {workoutCount(preview.dates.length)}
            </legend>
            <p>
              {preview.budgetMinutes === null
                ? "The planner redraws each one to fit your session length."
                : `The planner redraws each one to fit your ${String(preview.budgetMinutes)} minutes.`}
              {preview.includesToday ? " That includes today's." : ""} Some exercises
              may change. If the planner is unavailable, each one is ended sooner
              instead. Nothing changes until you approve.
            </p>
            <ul className="nx-moves" data-testid="rewrite-remaining-dates">
              {preview.dates.map((date) => (
                <li key={date.dayOffset}>
                  {dateLabel(date.date)} · {date.name ?? "Workout"}
                </li>
              ))}
            </ul>
            <p className="nx-moves-note" data-testid="rewrite-remaining-warning">
              Don&apos;t use this while another device has a workout that hasn&apos;t
              synced.
            </p>
            <div className="nx-control-acts">
              <Button
                variant="primary"
                size="sm"
                onClick={() => void prepare()}
                data-testid="rewrite-remaining-prepare"
              >
                {busy ? "Preparing…" : "Prepare the rewrite"}
              </Button>
              <Button
                size="sm"
                onClick={() => void keep()}
                data-testid="rewrite-remaining-keep"
              >
                Keep the plan as it is
              </Button>
            </div>
          </fieldset>
        ) : (
          <div className="nx-control-body" data-testid="rewrite-remaining-ready">
            <h3 className="nx-control-title">Rewrite ready</h3>
            <p data-testid="rewrite-remaining-summary">{rewrite.summary}</p>
            {rewrite.changedExercises.some((change) => change.change === "added") ? (
              <p className="text-nx-muted" data-testid="rewrite-remaining-changed-note">
                A new exercise starts with no last-time numbers.
              </p>
            ) : null}
            {rewrite.changedExercises.length > 0 ? (
              <ul className="nx-moves" data-testid="rewrite-remaining-changed">
                {rewrite.changedExercises.map((change) => {
                  const date = datesByOffset.get(change.dayOffset);
                  return (
                    <li
                      key={`${change.change}-${change.dayOffset}-${change.exerciseId}`}
                    >
                      {change.change === "removed" ? "Out" : "In"}: {change.name}
                      {date ? `, ${dateLabel(date.date)}` : ""}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
        )}
        <DraftingProgress state={drafting} className="nx-drafting-boxed" />
        {rewrite === null ? (
          <FieldError message={error ?? undefined} testId="rewrite-remaining-error" />
        ) : null}
      </section>
      {rewrite === null ? null : (
        <>
          <PlanDiffPanel
            diff={rewrite.diff}
            unit={entryUnitFor(unitSystem)}
            warnings={rewrite.warnings}
            source={rewrite.source === "model" ? "ai" : "deterministic"}
            fallbackReason={rewrite.fallbackReason}
            heading="Changes to the days ahead"
            note={null}
          />
          {/* The decision comes after the comparison it is about. */}
          <section className="nx-box nx-control">
            <fieldset
              disabled={busy}
              className="nx-control-body"
              data-testid="rewrite-remaining-approve"
            >
              <legend className="nx-control-title">Approve the rewrite</legend>
              <p className="text-nx-muted">
                Approving replaces these days. Until then your current plan is the one
                that counts.
              </p>
              <div className="nx-control-acts">
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void approve()}
                  data-testid="rewrite-remaining-approve-button"
                >
                  {busy ? "Applying…" : "Approve rewrite"}
                </Button>
                <Button
                  size="sm"
                  onClick={() => void keep()}
                  data-testid="rewrite-remaining-keep"
                >
                  Keep the plan as it is
                </Button>
              </div>
            </fieldset>
            <FieldError message={error ?? undefined} testId="rewrite-remaining-error" />
          </section>
        </>
      )}
    </>
  );
}
