"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import {
  Button,
  Check,
  FieldError,
  SelectRow,
  type SelectOption,
} from "@/components/nx";
import { formatMoveDate } from "@/features/cycles/move-date";
import { SwapPreviewDetails } from "@/features/cycles/plan-change-preview";
import { usePlanChangeRun } from "@/features/cycles/use-plan-change-run";
import { toast } from "@/features/ui/sheet-store";
import { dayDate } from "@/lib/cycles/describe";
import {
  approvePlanChange,
  PLAN_CONTROL_UNAVAILABLE,
  previewSwapDays,
  recordPlanChange,
  type SwapPreview,
} from "@/lib/cycles/plan-change-client";
import { newOperationId } from "@/lib/offline/uuid";
import { cycleKeys } from "@/lib/query/keys";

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
  const {
    availability,
    ready,
    busy,
    error,
    setError,
    staleOfflineCopy,
    setStaleOfflineCopy,
    guarded,
    requireDrained,
    persistSnapshot,
    queryClient,
  } = usePlanChangeRun(onBusyChange);
  const [first, setFirst] = useState<string>(NONE);
  const [second, setSecond] = useState<string>(NONE);
  const [review, setReview] = useState<SwapPreview | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  // Minted once per review, so a retried approval replays rather than recording
  // a second request for the same reviewed pair.
  const [requestId, setRequestId] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const eligible = days.filter((day) => !day.trained);
  const trained = days.filter((day) => day.trained);
  const options = (exclude: string): SelectOption<string>[] => [
    { value: NONE, label: "Choose a date" },
    ...eligible
      .filter((day) => day.date !== exclude)
      .map((day) => ({
        value: day.date,
        label: optionLabel(day, startsOn),
        ...(day.inPast
          ? {
              // A workout nobody trained is still there to be moved; a past
              // rest day is just a day that went by.
              subtitle: day.isRest ? "Already passed" : "Missed · can still move",
            }
          : {}),
      })),
  ];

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

  // Confirm waits on the tick when a workout lands on a day the profile does not
  // train on; the hint beside it says so, since a dimmed button alone does not.
  const needsConsent =
    review?.requiresAvailabilityConfirmation === true && !acknowledged;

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
                disabled={needsConsent || busy}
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
            {needsConsent ? (
              <p className="text-nx-muted" data-testid="swap-days-confirm-hint">
                Tick the box above to confirm a workout on a day you do not usually
                train, then Confirm swap.
              </p>
            ) : null}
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
