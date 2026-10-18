"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import {
  Button,
  Check,
  FieldError,
  SelectRow,
  type SelectOption,
} from "@/components/nx";
import { CatchUpPreviewDetails } from "@/features/cycles/plan-change-preview";
import { usePlanChangeRun } from "@/features/cycles/use-plan-change-run";
import { toast } from "@/features/ui/sheet-store";
import { dayDate } from "@/lib/cycles/describe";
import {
  approvePlanChange,
  PLAN_CONTROL_UNAVAILABLE,
  previewCatchUp,
  recordPlanChange,
  type CatchUpPreview,
} from "@/lib/cycles/plan-change-client";
import { newOperationId } from "@/lib/offline/uuid";
import { cycleKeys } from "@/lib/query/keys";

/**
 * "Catch up a missed day": bring a workout that was skipped to today, with the
 * days after it sliding one day later (PRODUCT_SPEC, plan controls).
 *
 * One flow for every way in — the Today card and the Plan menu both open this —
 * so the preview, the consent and the approval read the same wherever they are
 * reached. The server works the arrangement out; this asks for a preview of one
 * skipped date, shows every day that would move, and records exactly what came
 * back. Online only and only once this device's queue has drained, like every
 * other plan control, and asked again immediately before approving.
 */

export type MissedChoice = { date: string; name: string | null };

const label = (choice: MissedChoice) =>
  `${dayDate(choice.date, 0) || choice.date} · ${choice.name ?? "Workout"}`;

export function CatchUpControl({
  cycleId,
  revision,
  missed,
  todayIsRest,
  onBusyChange,
  onDone,
}: {
  cycleId: string;
  revision: number;
  /** The skipped workouts the server offered, most recent first; the first is chosen. */
  missed: MissedChoice[];
  /**
   * Whether today is a rest day, when the caller knows: the rest day and the
   * skipped workout trade places then, where otherwise the days between slide.
   */
  todayIsRest?: boolean;
  /** Told when a request starts and settles, so a sheet holding this can refuse to close mid-request. */
  onBusyChange?: (busy: boolean) => void;
  /** Called once the change is applied, for a caller that wants to close its sheet. */
  onDone?: () => void;
}) {
  const router = useRouter();
  const {
    availability,
    ready,
    busy,
    error,
    staleOfflineCopy,
    setStaleOfflineCopy,
    guarded,
    requireDrained,
    persistSnapshot,
    queryClient,
  } = usePlanChangeRun(onBusyChange);
  const [chosen, setChosen] = useState<string>(missed[0]?.date ?? "");
  const [review, setReview] = useState<CatchUpPreview | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  // Minted once per review, so a retried approval replays rather than recording
  // a second request for the same reviewed catch-up.
  const [requestId, setRequestId] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const options: SelectOption<string>[] = missed.map((choice) => ({
    value: choice.date,
    label: label(choice),
  }));
  const missedChoice = missed.find((choice) => choice.date === chosen);

  const preview = () =>
    guarded(async (account) => {
      setDone(null);
      setAcknowledged(false);
      await requireDrained(account);
      const previewed = await previewCatchUp(cycleId, {
        expectedRevision: revision,
        catchUpFrom: chosen,
      });
      setReview(previewed);
      setRequestId(newOperationId());
    });

  // Opened from a card that already said what it would do, the preview is the
  // next thing wanted, so it is asked for once as soon as the device may ask.
  const autoPreviewed = useRef(false);
  useEffect(() => {
    if (!ready || autoPreviewed.current || chosen === "") return;
    autoPreviewed.current = true;
    void preview();
    // `preview` is rebuilt every render; the guard ref is what makes this once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  const confirm = () =>
    guarded(async (account) => {
      if (!review || !requestId) return;
      await requireDrained(account);
      await recordPlanChange({
        schemaVersion: 1,
        requestId,
        cycleId: review.cycleId,
        kind: "reschedule",
        expectedRevision: review.expectedRevision,
        contextHash: review.contextHash,
        assignments: review.catchUp.assignments,
        catchUpFrom: review.catchUp.missedDate,
      });
      const applied = await approvePlanChange(review.cycleId, {
        requestId,
        expectedRevision: review.expectedRevision,
        contextHash: review.contextHash,
        acknowledgeAvailabilityException: acknowledged,
      });
      if (applied.result.kind !== "reschedule")
        throw new Error("The server applied a different change.");
      const { dropped } = review.catchUp;
      setDone(
        `${missedChoice?.name ?? "The workout"} is on today. The days after it moved one day later.${
          dropped === null
            ? ""
            : ` ${dropped.name ?? "The last workout"} will not happen this cycle.`
        }`,
      );
      setReview(null);
      setRequestId(null);
      toast("Missed day caught up");
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
      router.refresh();
      // Awaited inside the guard so the button stays busy until the device
      // either holds the new plan or has said it does not. Only a device that
      // holds it lets the caller close: otherwise the notice below, which says
      // the old days may still show, would be closed before it was read.
      if (await persistSnapshot()) onDone?.();
    }).catch(() => undefined);

  function choose(date: string): void {
    // A different day is a different change: the old preview and its consent go.
    setReview(null);
    setRequestId(null);
    setAcknowledged(false);
    setDone(null);
    setStaleOfflineCopy(false);
    setChosen(date);
  }

  function cancel(): void {
    // Nothing was recorded until Confirm, so there is nothing to withdraw.
    setReview(null);
    setRequestId(null);
    setAcknowledged(false);
  }

  const needsConsent =
    review?.requiresAvailabilityConfirmation === true && !acknowledged;

  return (
    <section className="nx-box nx-control" data-testid="catch-up">
      {/* Once applied, the date and revision this was opened with are spent. */}
      {done !== null ? null : (
        <fieldset
          disabled={busy}
          className="nx-control-body"
          data-testid="catch-up-picker"
        >
          <legend className="nx-box-head nx-control-legend">
            Catch up a missed day
          </legend>
          <p className="text-nx-muted" data-testid="catch-up-explainer">
            {todayIsRest === true
              ? "Do a workout you skipped today. Today’s rest day takes the skipped day’s place."
              : todayIsRest === false
                ? "Do a workout you skipped today. The days from today on each move one day later, up to your next rest day, which takes the skipped day’s place."
                : "Do a workout you skipped today. The preview shows every day that moves."}
          </p>
          {missed.length > 1 ? (
            <div className="nx-box nx-control-rows">
              <SelectRow
                icon="calendar"
                title="Missed day"
                value={chosen}
                options={options}
                onChange={choose}
                sheetTitle="Which missed day?"
                testId="catch-up-day"
              />
            </div>
          ) : (
            <p data-testid="catch-up-day-single">
              {missedChoice ? label(missedChoice) : "No missed day to catch up."}
            </p>
          )}
          {review === null ? (
            <>
              <div className="nx-control-acts">
                <Button
                  variant="primary"
                  size="sm"
                  icon="calendar"
                  disabled={!ready || busy || chosen === ""}
                  onClick={() => void preview()}
                  data-testid="catch-up-preview"
                >
                  {busy ? "Checking…" : "Show what moves"}
                </Button>
              </div>
              {availability !== "ready" ? (
                <p className="text-nx-muted" data-testid="catch-up-gate">
                  {PLAN_CONTROL_UNAVAILABLE[availability]}
                </p>
              ) : null}
            </>
          ) : (
            <div className="nx-control-review" data-testid="catch-up-review">
              <h4 className="nx-sheet-head">Before you confirm</h4>
              <CatchUpPreviewDetails preview={review} testId="catch-up-moves" />
              {review.requiresAvailabilityConfirmation ? (
                <label className="nx-control-ack">
                  <Check
                    checked={acknowledged}
                    onChange={setAcknowledged}
                    aria-label="Train on a day I usually do not"
                    data-testid="catch-up-acknowledge"
                  />
                  <span>
                    A workout lands on {review.unavailableDates.join(", ")}, a day you
                    usually do not train. Move it anyway.
                  </span>
                </label>
              ) : null}
              <div className="nx-control-acts">
                <Button
                  variant="primary"
                  size="sm"
                  disabled={needsConsent || busy}
                  onClick={() => void confirm()}
                  data-testid="catch-up-confirm"
                >
                  {busy ? "Applying…" : "Do it today"}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={cancel}
                  data-testid="catch-up-cancel"
                >
                  Keep the plan as it is
                </Button>
              </div>
              {needsConsent ? (
                <p className="text-nx-muted" data-testid="catch-up-confirm-hint">
                  Tick the box above to confirm a workout on a day you do not usually
                  train, then Do it today.
                </p>
              ) : null}
            </div>
          )}
        </fieldset>
      )}
      {done ? (
        <p role="status" className="nx-control-done" data-testid="catch-up-done">
          {done}
        </p>
      ) : null}
      {staleOfflineCopy ? (
        <div className="nx-control-body" data-testid="catch-up-offline-stale">
          <p role="status">
            Your plan is updated. This device could not download the new copy, so the
            workout screen may still show the old days until it does.
          </p>
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void persistSnapshot()}
            data-testid="catch-up-offline-retry"
          >
            Download it now
          </Button>
        </div>
      ) : null}
      <FieldError message={error ?? undefined} testId="catch-up-error" />
    </section>
  );
}
