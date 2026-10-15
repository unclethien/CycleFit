"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import {
  Button,
  Check,
  FieldError,
  SelectRow,
  type SelectOption,
} from "@/components/nx";
import { formatMoveDate } from "@/features/cycles/move-date";
import { SwapPreviewDetails } from "@/features/cycles/plan-change-preview";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { toast } from "@/features/ui/sheet-store";
import { refreshWorkoutSnapshot } from "@/features/workouts/use-workout-snapshot";
import {
  activeAccount,
  assertAccountCurrent,
  type AccountSnapshot,
} from "@/lib/auth/active-account";
import { dayDate } from "@/lib/cycles/describe";
import {
  approvePlanChange,
  PLAN_CONTROL_UNAVAILABLE,
  planControlAvailability,
  previewSwapDays,
  recordPlanChange,
  type SwapPreview,
} from "@/lib/cycles/plan-change-client";
import { newOperationId } from "@/lib/offline/uuid";
import { isStaleAccountError } from "@/lib/query/account-fetch";
import { cycleKeys, workoutKeys } from "@/lib/query/keys";

/**
 * "Swap two days": exchange the whole contents of two exact dates in the active
 * plan (PRODUCT_SPEC, plan controls).
 *
 * The editor above stays locked — this is not an edit. The two named dates trade
 * places and every other date keeps the day it had, which is why the preview
 * lists both directions rather than the one the user was thinking of.
 *
 * Online only and only once this device's queue has drained, like every other
 * plan control, and asked again immediately before approving: a set logged while
 * the preview was open was written against the plan this would move.
 */

export type SwapDayChoice = {
  date: string;
  dayOffset: number;
  name: string | null;
  isRest: boolean;
  trained: boolean;
  inPast: boolean;
};

/**
 * The weekday and date, formatted here rather than on the server.
 *
 * `Intl` reads the locale of whoever runs it, and a label built on the server
 * would be the deployment's locale rendered into a page the device then
 * hydrates. The date itself crosses the boundary; how it reads is the device's
 * business, which is the same division the day cards already use.
 */
function optionLabel(choice: SwapDayChoice, startsOn: string): string {
  const date = dayDate(startsOn, choice.dayOffset) || choice.date;
  return `${date} · ${choice.isRest ? "Rest day" : (choice.name ?? "Workout")}`;
}

const NONE = "";

export function SwapDaysControl({
  cycleId,
  revision,
  startsOn,
  days,
  onBusyChange,
}: {
  cycleId: string;
  revision: number;
  startsOn: string;
  /** Every date of the cycle, trained ones included so they can be explained. */
  days: SwapDayChoice[];
  /** Told when a request starts and settles, so a sheet holding this can refuse to close mid-request. */
  onBusyChange?: (busy: boolean) => void;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { db, engine, state, queueOwnerId } = useSyncEngine();
  const [first, setFirst] = useState<string>(NONE);
  const [second, setSecond] = useState<string>(NONE);
  const [review, setReview] = useState<SwapPreview | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  // Minted once per review, so a retried approval replays rather than recording
  // a second request for the same reviewed pair.
  const [requestId, setRequestId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => onBusyChange?.(busy), [busy, onBusyChange]);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  /**
   * The swap is applied on the server but this device's offline copy still
   * shows the old plan. Kept apart from `error`, which means the opposite.
   */
  const [staleOfflineCopy, setStaleOfflineCopy] = useState(false);

  /**
   * One operation at a time, decided synchronously.
   *
   * `busy` dims the buttons, but only from the render after the first tap. Two
   * taps dispatched before React re-renders both read an enabled button, and on
   * this screen that is two recorded requests for one reviewed swap.
   */
  const inFlight = useRef(false);

  const availability = planControlAvailability(state);
  const ready = availability === "ready" && engine !== null;

  const eligible = days.filter((day) => !day.trained);
  const trained = days.filter((day) => day.trained);
  const options = (exclude: string): SelectOption<string>[] => [
    { value: NONE, label: "Choose a date" },
    ...eligible
      .filter((day) => day.date !== exclude)
      .map((day) => ({
        value: day.date,
        label: optionLabel(day, startsOn),
        ...(day.inPast ? { subtitle: "Already passed" } : {}),
      })),
  ];

  /**
   * One step, for the account signed in when it was pressed. A step abandoned
   * because that account left says nothing: whatever it would have said was
   * about somebody else's plan.
   */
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
      if (isStaleAccountError(caught)) return;
      setError(
        caught instanceof Error
          ? caught.message
          : "The change could not be applied. Your plan is unchanged.",
      );
    } finally {
      inFlight.current = false;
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
   * Writes the swapped plan into this device's offline copy.
   *
   * This screen is not Today, and the snapshot query lives on Today — so
   * invalidating it here reaches an unmounted query and nothing is fetched or
   * written. Without this, a plan visited directly could swap two days, go
   * offline, and open Today onto the plan as it was before the swap.
   *
   * The same fenced refresh every other origin uses, so a drain running
   * alongside it cannot be overwritten by this one or the other way round, and
   * a commit is announced to the other tabs that hold the same database.
   *
   * Deliberately NOT part of the approval: the swap is committed on the server
   * before this runs, so a failure here is a stale cache and not a failed
   * change. Reporting it as a failure is what would make someone swap the same
   * two days a second time.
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
        // Somebody else is signed in now. The rows this would have written
        // describe an account that has left, and the account here has no plan
        // on this screen to be stale about. Warning them would be about
        // somebody else's data — and the next account's database is untouched
        // either way, which is the point of the fence.
        setStaleOfflineCopy(false);
        return;
      }
      // Everything else leaves this device unconfirmed. `overtaken` is the
      // subtle one: a newer request for this same account holds the turn, but
      // it may still be in flight, may fail, and may have asked the server
      // BEFORE this swap committed — the fence orders writes, it does not
      // promise the winner saw the swap. Treating that as "downloaded" is how
      // a phone goes offline showing the days it had before.
      setStaleOfflineCopy(true);
    } catch {
      // The network, or storage refusing the write. The plan is changed; this
      // device just has not caught up.
      setStaleOfflineCopy(true);
    }
  }

  /** A new pair is a new decision: the old preview and its consent go. */
  function choose(which: "first" | "second", date: string): void {
    setReview(null);
    setRequestId(null);
    setAcknowledged(false);
    setError(null);
    setDone(null);
    setStaleOfflineCopy(false);
    if (which === "first") setFirst(date);
    else setSecond(date);
  }

  const preview = () =>
    guarded(async (account) => {
      setDone(null);
      setAcknowledged(false);
      await requireDrained(account);
      const previewed = await previewSwapDays(cycleId, {
        expectedRevision: revision,
        requestedDates: [first, second],
      });
      setReview(previewed);
      setRequestId(newOperationId());
    });

  const confirm = () =>
    guarded(async (account) => {
      if (!review || !requestId) return;
      await requireDrained(account);
      await recordPlanChange({
        schemaVersion: 1,
        requestId,
        cycleId: review.cycleId,
        kind: "swap",
        expectedRevision: review.expectedRevision,
        contextHash: review.contextHash,
        requestedDates: review.dates,
      });
      const applied = await approvePlanChange(review.cycleId, {
        requestId,
        expectedRevision: review.expectedRevision,
        contextHash: review.contextHash,
        acknowledgeAvailabilityException: acknowledged,
      });
      if (applied.result.kind !== "swap")
        throw new Error("The server applied a different change.");
      setReview(null);
      setRequestId(null);
      setFirst(NONE);
      setSecond(NONE);
      setDone(
        `Swapped ${formatMoveDate(applied.result.dates[0], applied.result.today)} and ${formatMoveDate(applied.result.dates[1], applied.result.today)}. Nothing else moved.`,
      );
      toast("Days swapped");
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
      router.refresh();
      // Awaited inside the guard so the button stays busy until the device
      // either holds the new plan or has said it does not.
      await persistSnapshot();
    }).catch(() => undefined);

  function cancel(): void {
    // Nothing was recorded until Confirm, so there is nothing to withdraw.
    setReview(null);
    setRequestId(null);
    setAcknowledged(false);
  }

  /*
   * The two pickers stay on screen through the review.
   *
   * A preview describes one pair, so changing either date makes it a preview of
   * something the user is no longer asking for. Keeping the rows up is what lets
   * `choose` retract it — hide them behind the review and the only way to change
   * a date is to cancel first, which leaves nothing to retract and makes the
   * retraction dead code. They also keep the chosen pair legible while the
   * consequences of exchanging it are being read.
   */
  return (
    <section className="nx-box nx-control" data-testid="swap-days">
      <fieldset
        disabled={busy}
        className="nx-control-body"
        data-testid="swap-days-picker"
      >
        <legend className="nx-box-head nx-control-legend">Swap two days</legend>
        <p className="text-nx-muted">
          Exchange everything on two dates in this plan — one time, on those dates only.
          Every other day stays where it is.
        </p>
        <div className="nx-box nx-control-rows">
          <SelectRow
            icon="calendar"
            title="First day"
            value={first}
            options={options(second)}
            onChange={(date) => choose("first", date)}
            sheetTitle="Swap which day?"
            testId="swap-first"
          />
          <SelectRow
            icon="calendar"
            title="Second day"
            value={second}
            options={options(first)}
            onChange={(date) => choose("second", date)}
            sheetTitle="Swap it with?"
            testId="swap-second"
          />
        </div>
        {trained.length > 0 ? (
          <p className="text-nx-muted" data-testid="swap-days-started">
            {trained.map((day) => optionLabel(day, startsOn)).join(", ")}{" "}
            {trained.length === 1 ? "is not listed" : "are not listed"} because{" "}
            {trained.length === 1 ? "that workout has" : "those workouts have"} already
            been started. What you trained stays on the day you trained it.
          </p>
        ) : null}
        {review === null ? (
          <>
            <div className="nx-control-acts">
              <Button
                variant="primary"
                size="sm"
                icon="calendar"
                disabled={!ready || busy || first === NONE || second === NONE}
                onClick={() => void preview()}
                data-testid="swap-days-preview"
              >
                {busy ? "Checking…" : "Preview this swap"}
              </Button>
            </div>
            {availability !== "ready" ? (
              <p className="text-nx-muted" data-testid="swap-days-gate">
                {PLAN_CONTROL_UNAVAILABLE[availability]}
              </p>
            ) : null}
          </>
        ) : (
          <div className="nx-control-review" data-testid="swap-days-review">
            <h4 className="nx-sheet-head">Before you confirm</h4>
            <SwapPreviewDetails preview={review} testId="swap-days-moves" />
            {review.requiresAvailabilityConfirmation ? (
              <label className="nx-control-ack">
                <Check
                  checked={acknowledged}
                  onChange={setAcknowledged}
                  aria-label="Train on a day I usually do not"
                  data-testid="swap-days-acknowledge"
                />
                <span>
                  A workout lands on {review.unavailableDates.join(", ")}, a day you
                  usually do not train. Swap them anyway.
                </span>
              </label>
            ) : null}
            <div className="nx-control-acts">
              <Button
                variant="primary"
                size="sm"
                disabled={
                  busy || (review.requiresAvailabilityConfirmation && !acknowledged)
                }
                onClick={() => void confirm()}
                data-testid="swap-days-confirm"
              >
                {busy ? "Applying…" : "Confirm swap"}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={cancel}
                data-testid="swap-days-cancel"
              >
                Keep the plan as it is
              </Button>
            </div>
          </div>
        )}
      </fieldset>
      {done ? (
        <p role="status" className="nx-control-done" data-testid="swap-days-done">
          {done}
        </p>
      ) : null}
      {staleOfflineCopy ? (
        <div className="nx-control-body" data-testid="swap-days-offline-stale">
          <p role="status">
            Your plan is swapped. This device could not download the updated copy, so
            the workout screen may still show the old days until it does.
          </p>
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void persistSnapshot()}
            data-testid="swap-days-offline-retry"
          >
            Download it now
          </Button>
        </div>
      ) : null}
      <FieldError message={error ?? undefined} testId="swap-days-error" />
    </section>
  );
}
