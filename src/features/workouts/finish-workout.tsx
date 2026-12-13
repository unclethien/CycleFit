"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { useController, useForm } from "react-hook-form";

import { Icon } from "@/components/icon";
import { Button, FieldError, TextField } from "@/components/nx";
import { FivePointScaleField, SCALE_COPY } from "@/features/forms/five-point-scale";
import { dismissActionToast, openSheet, toast } from "@/features/ui/sheet-store";
import { abandonWorkout, finishWorkout } from "@/features/workouts/session-operations";
import {
  deferredSlotIdsOf,
  timeBudgetOf,
} from "@/domain/workouts/session-start-context";
import type { MissEffect } from "@/domain/progression/finish-misses";
import type { OfflineDb } from "@/lib/offline/db";
import type { SyncEngine, SyncEngineState } from "@/lib/offline/sync-engine";
import {
  finishFormSchema,
  MAX_SESSION_NOTE_LENGTH,
  toFinishPayload,
  type FinishForm,
  type FinishFormInput,
} from "@/lib/workouts/finish-form";
import { formatLoad, fromKilograms, type EntryUnit } from "@/lib/workouts/load-units";
import { finishedMessage } from "@/lib/workouts/sync-message";
import { clearWalkChoice } from "@/lib/workouts/walk-order-storage";
import { clearRepsOnly } from "@/features/workouts/set-row-fields";
import type { SnapshotActiveSessionPayload } from "@/lib/workouts/snapshot";
import {
  clockLabel,
  elapsedSeconds,
  endAtLastSetOffer,
  formatElapsed,
  setTally,
  volumeKg,
  type PersonalRecord,
} from "@/lib/workouts/workout-summary";

/**
 * Ending the workout (PRODUCT_SPEC §27 journey 13): finishing, as a summary
 * with two optional questions and one button, and abandoning, which names its
 * consequence and asks again because there is no un-abandon.
 *
 * The finish sheet is the one way to end a workout: Finish is its main action,
 * and leaving without finishing (Discard with nothing logged, Abandon with
 * something) is its secondary one, so the workout header carries a single
 * labelled Finish and no second way out beside Home.
 *
 * Both write through the queue like every mutation in the logger, so a
 * workout can end in a gym with no signal (OFFLINE_SYNC.md §4). Neither claims
 * the server has it — §14 forbids that for work still only on this phone —
 * and both then go to `/today`, which is precached and carries the queue's own
 * report. Not to `/history/[sessionId]`: that is a server render of a row the
 * server may not have yet, and finishing offline would land on a 404.
 *
 * Abandoning keeps every set; only the session's status and end time change,
 * because an abandoned workout still happened (§17).
 *
 * The sheets render in the layout's sheet host, outside the screen's tree, so
 * the engine and the store arrive as props.
 */

/** An exercise that finishing now would grade as a miss, named for the lifter. */
export type FinishMissRow = {
  exerciseId: string;
  name: string;
  effect: MissEffect;
};

/** More than this and the sheet pushes the Finish button off a small phone. */
const MAX_LISTED_MISSES = 3;

/** What one miss does to the next target, in the words of the Vocabulary table. */
const MISS_COPY: Record<MissEffect, string> = {
  "weight-holds": "counts as a miss, so the weight does not go up next time",
  "weight-down": "counts as a miss, so the weight comes down next time",
  "target-holds": "counts as a miss, so the target does not go up next time",
  "time-holds": "counts as a miss, so the hold time does not go up next time",
  "repeat-week": "counts as a miss, so you repeat this week next time",
};

/** What follows the first few listed, in the same plain words as the rows. */
const moreMissesCopy = (count: number): string =>
  `${String(count)} more ${count === 1 ? "exercise" : "exercises"}`;

type EndProps = {
  session: SnapshotActiveSessionPayload;
  engine: SyncEngine | null;
  db: OfflineDb | null;
  close: () => void;
};

/**
 * What both endings share: write, refresh, close, leave. The engine re-reads
 * the queue before the sheet closes so `/today` cannot paint "Saved" for a
 * workout that has not left the phone; the drain is only nudged. A finish also
 * says so on the way out, because landing on Today with no word is
 * indistinguishable from the tap not having registered.
 */
async function endWorkout(input: {
  sessionId: string;
  db: OfflineDb | null;
  engine: SyncEngine | null;
  write: (store: OfflineDb) => Promise<void>;
  onError: (message: string) => void;
  failure: string;
  /** Said once the end is safely written, from the queue's state at that moment. */
  confirmation?: (state: SyncEngineState | undefined) => string;
  close: () => void;
  push: (href: string) => void;
}): Promise<void> {
  if (input.db === null) {
    input.onError("This device cannot end a workout offline.");
    return;
  }

  try {
    await input.write(input.db);
  } catch {
    input.onError(input.failure);
    return;
  }

  // The order chosen for this workout goes with it, and so does "Log reps only".
  clearWalkChoice(input.sessionId);
  clearRepsOnly(input.sessionId);

  // An Undo or a Tick again still on screen would queue a set behind the end of
  // its workout, which the server refuses once the session is closed.
  dismissActionToast();

  const state = await input.engine?.refreshState();
  void input.engine?.triggerDrain();

  input.close();
  if (input.confirmation) toast(input.confirmation(state));
  input.push("/today");
}

export function FinishSheet({
  session,
  records,
  unit,
  zone = null,
  misses = [],
  offerLeave = false,
  engine,
  db,
  close,
}: EndProps & {
  /**
   * Whether the sheet carries the way out without finishing. The logger's
   * does, being its only one; Today's forgotten-workout card has its own
   * Abandon button beside End workout and leaves this off.
   */
  offerLeave?: boolean;
  /** Every exercise whose best load beat the previous session. */
  records: readonly PersonalRecord[];
  /**
   * The exercises with sets not ticked that grading will count as a miss, from
   * `missesIfFinished`. Absent where the caller has no plan to name them from,
   * which leaves the sheet as it was.
   */
  misses?: readonly FinishMissRow[];
  unit: EntryUnit;
  /** The profile's zone, in which every other time on Today and the logger is read. */
  zone?: string | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const missesIntroId = useId();
  // The clock stops when the sheet opens: the summary is of the workout, not
  // of the time spent reading it.
  const [openedAtMs] = useState(() => Date.now());

  const form = useForm<FinishFormInput, unknown, FinishForm>({
    resolver: zodResolver(finishFormSchema),
    defaultValues: { energy: null, soreness: null, notes: "" },
  });
  const energy = useController({ control: form.control, name: "energy" });
  const soreness = useController({ control: form.control, name: "soreness" });

  /*
   * Counted over the projection on screen, not the plan: this is the last
   * moment a set that was tapped and failed to record can still be noticed.
   * One statement of it, done against planned, so finishing early says what
   * is being left.
   */
  const { done: completedSets, total: plannedSets } = setTally(session.exerciseLogs);
  const discard = completedSets === 0;
  const volume = fromKilograms(volumeKg(session), unit);
  const deferred = deferredWork(session);

  /*
   * A workout left open for hours would record that whole gap as training time.
   * When the last set is long past, ending there is offered beside ending now;
   * "now" stays the default because it is what every ordinary finish means.
   */
  const lastSet = endAtLastSetOffer(session, openedAtMs);
  const [endAt, setEndAt] = useState<"now" | "last-set">("now");
  const endedAtLastSet = lastSet !== null && endAt === "last-set";
  const elapsed = elapsedSeconds(
    session.startedAt,
    endedAtLastSet ? Date.parse(lastSet.at) : openedAtMs,
  );

  async function finish(values: FinishForm): Promise<void> {
    if (busy) return;
    setBusy(true);
    form.clearErrors("root");

    await endWorkout({
      sessionId: session.id,
      db,
      engine,
      write: (store) =>
        finishWorkout(store, {
          sessionId: session.id,
          payload: toFinishPayload(
            values,
            endedAtLastSet ? lastSet.at : new Date().toISOString(),
          ),
        }),
      onError: (message) => {
        form.setError("root", { message });
        setBusy(false);
      },
      failure: "This device could not record the finish. The workout is still open.",
      confirmation: finishedMessage,
      close,
      push: (href) => router.push(href),
    });
  }

  return (
    <form
      noValidate
      className="grid gap-4"
      data-testid="finish-form"
      onSubmit={(event) => {
        void form.handleSubmit(finish)(event);
      }}
    >
      <div>
        <h3>Done for today?</h3>
        <p className="text-[length:var(--nx-fs-secondary)] leading-snug text-nx-muted">
          <span data-testid="finish-set-count">
            {setCountCopy(completedSets, plannedSets)}
          </span>
          {/*
            The work this session set aside on purpose, named as the user
            decides they are done: the count above is of the ACCEPTED plan, and
            on its own a shortened session would read as a full one.
          */}
          {deferred === null ? null : (
            <span className="mt-1 block" data-testid="finish-deferred">
              {`${String(deferred.sets)} of ${String(deferred.plannedSets)} planned sets deferred: ${deferred.names.join(", ")}`}
            </span>
          )}
        </p>
      </div>

      {lastSet === null ? null : (
        <fieldset className="grid gap-1" data-testid="finish-end-choice">
          <legend className="nx-stepper-label">
            This workout has been open a long time
          </legend>
          <label className="nx-row">
            <input
              type="radio"
              name="finish-end-at"
              checked={endAt === "now"}
              onChange={() => setEndAt("now")}
              data-testid="finish-end-now"
            />
            <span>End now</span>
          </label>
          <label className="nx-row">
            <input
              type="radio"
              name="finish-end-at"
              checked={endAt === "last-set"}
              onChange={() => setEndAt("last-set")}
              data-testid="finish-end-last-set"
            />
            <span>End at last set ({clockLabel(lastSet.at, zone)})</span>
          </label>
        </fieldset>
      )}

      <dl className="nx-box nx-tally">
        <div>
          <dt>Duration</dt>
          <dd data-testid="finish-duration">{formatElapsed(elapsed)}</dd>
        </div>
        <div>
          <dt>Volume</dt>
          <dd data-testid="finish-volume">
            {volume === 0 ? "—" : `${formatLoad(volume)} ${unit}`}
          </dd>
        </div>
        <div>
          <dt>PRs</dt>
          <dd data-testid="finish-pr-count">
            {records.length === 0 ? "—" : records.length}
          </dd>
        </div>
      </dl>

      {records.length > 0 ? (
        <ul className="nx-box">
          {records.map((record) => (
            <li
              key={record.exerciseLogId}
              className="nx-row nx-finish-pr"
              data-testid={`finish-pr-${record.exerciseLogId}`}
            >
              <Icon name="trophy" />
              <span className="min-w-0 flex-1">
                New PR: {record.exerciseName} ·{" "}
                <b>
                  {formatLoad(fromKilograms(record.loadKg, unit))} {unit}
                </b>
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {misses.length === 0 ? null : (
        <div className="grid gap-1" data-testid="finish-misses">
          <p
            id={missesIntroId}
            className="text-[length:var(--nx-fs-secondary)] leading-snug text-nx-muted"
          >
            Some exercises have sets you did not tick.
          </p>
          <ul className="nx-box" aria-labelledby={missesIntroId}>
            {misses.slice(0, MAX_LISTED_MISSES).map((miss) => (
              <li
                key={miss.exerciseId}
                className="nx-row"
                data-testid={`finish-miss-${miss.exerciseId}`}
              >
                <span className="min-w-0 flex-1 text-[length:var(--nx-fs-secondary)]">
                  <b>{miss.name}</b>: {MISS_COPY[miss.effect]}.
                </span>
              </li>
            ))}
            {misses.length > MAX_LISTED_MISSES ? (
              <li
                className="nx-row text-[length:var(--nx-fs-secondary)] text-nx-muted"
                data-testid="finish-misses-more"
              >
                {moreMissesCopy(misses.length - MAX_LISTED_MISSES)}
              </li>
            ) : null}
          </ul>
        </div>
      )}

      {/*
        The two questions the check-in asks, on the same control. Both
        optional, which keeps finishing to one tap: an unanswered question is
        left out of the payload and leaves the start-of-workout answer alone.
      */}
      <FivePointScaleField
        label={`${SCALE_COPY.energy.label} now`}
        testId="finish-energy"
        value={energy.field.value ?? null}
        onChange={energy.field.onChange}
        lowLabel={SCALE_COPY.energy.lowLabel}
        highLabel={SCALE_COPY.energy.highLabel}
        polarity={SCALE_COPY.energy.polarity}
      />
      <FivePointScaleField
        label={`${SCALE_COPY.soreness.label} now`}
        testId="finish-soreness"
        value={soreness.field.value ?? null}
        onChange={soreness.field.onChange}
        lowLabel={SCALE_COPY.soreness.lowLabel}
        highLabel={SCALE_COPY.soreness.highLabel}
        polarity={SCALE_COPY.soreness.polarity}
      />

      <label className="block">
        <span className="nx-stepper-label">Notes</span>
        <TextField
          type="text"
          maxLength={MAX_SESSION_NOTE_LENGTH}
          placeholder="Anything worth remembering"
          data-testid="finish-notes"
          {...form.register("notes")}
        />
      </label>
      <FieldError
        message={form.formState.errors.notes?.message}
        testId="finish-notes-error"
      />

      <FieldError message={form.formState.errors.root?.message} testId="finish-error" />

      {/*
        Held at the foot of the sheet while the questions above scroll, so
        neither answer is ever cut off by a short screen.
      */}
      <div className="nx-finish-actions grid gap-2">
        <Button
          type="submit"
          variant="primary"
          icon="flag"
          className="w-full"
          disabled={busy}
          data-testid="finish-session"
        >
          {busy ? "Finishing…" : "Finish workout"}
        </Button>
        <Button
          variant="ghost"
          className="w-full"
          onClick={close}
          data-testid="finish-cancel"
        >
          Keep going
        </Button>
      </div>

      {/*
        The way out without finishing, last and apart, under its own name and
        behind its own confirmation. Not a header icon beside Home any more,
        where a sweaty thumb aiming for one found the other.
      */}
      {offerLeave ? (
        <Button
          variant="danger"
          size="sm"
          className="nx-finish-leave"
          disabled={busy}
          data-testid="abandon-workout"
          onClick={() => {
            openSheet(
              (closeConfirm) => (
                <AbandonConfirm
                  session={session}
                  engine={engine}
                  db={db}
                  close={closeConfirm}
                  onEnded={close}
                  discard={discard}
                />
              ),
              { kind: "center" },
            );
          }}
        >
          {discard ? "Discard workout" : "Abandon workout"}
        </Button>
      ) : null}
    </form>
  );
}

/** "4 sets logged" once everything is in; "4 of 6 sets logged" before. */
function setCountCopy(done: number, planned: number): string {
  const sets = (count: number) => (count === 1 ? "set" : "sets");
  return done >= planned
    ? `${String(done)} ${sets(done)} logged`
    : `${String(done)} of ${String(planned)} ${sets(planned)} logged`;
}

/**
 * `discard` is a workout with nothing logged: the same `abandon_session`
 * operation, worded for what it is. The day stays open, so the copy says that
 * rather than the reassurance about logged sets, which has nothing to refer to.
 */
export function AbandonConfirm({
  session,
  engine,
  db,
  close,
  onEnded,
  discard,
}: EndProps & {
  discard: boolean;
  /** Closes what this confirmation was opened over, once the workout has ended. */
  onEnded?: () => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function abandon(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);

    await endWorkout({
      sessionId: session.id,
      db,
      engine,
      write: (store) =>
        abandonWorkout(store, {
          sessionId: session.id,
          completedAt: new Date().toISOString(),
        }),
      onError: (message) => {
        setError(message);
        setBusy(false);
      },
      failure: "This device could not record that. The workout is still open.",
      close: () => {
        close();
        onEnded?.();
      },
      push: (href) => router.push(href),
    });
  }

  return (
    <div className="grid gap-4" data-testid="abandon-confirm">
      <div>
        <h3>{discard ? "Discard this workout?" : "Abandon this workout?"}</h3>
        {/*
          The consequence, stated: what worries someone about abandoning is
          whether the sets they logged go with it, and they do not. Discarding
          has no sets to keep; what matters there is that the day is not spent.
        */}
        <p className="text-[length:var(--nx-fs-secondary)] leading-normal text-nx-muted">
          {discard
            ? "Nothing was logged. This day stays open to swap or train."
            : "Everything you logged is kept. The workout just closes without counting as finished."}
        </p>
      </div>
      {error ? (
        <p className="nx-field-error" data-testid="abandon-error">
          {error}
        </p>
      ) : null}
      <div className="grid gap-2">
        <Button
          variant="danger"
          className="w-full"
          disabled={busy}
          data-testid="abandon-session"
          onClick={() => void abandon()}
        >
          {discard ? "Discard" : "Abandon"}
        </Button>
        <Button
          variant="ghost"
          className="w-full"
          disabled={busy}
          data-autofocus
          data-testid="abandon-cancel"
          onClick={close}
        >
          Keep going
        </Button>
      </div>
    </div>
  );
}

/**
 * The sets this session set aside on purpose, or null when it set none aside.
 *
 * Counted over the frozen base slots, not the logs: deferred work has no logs
 * by design, and looking for a row that was deliberately never made is how a
 * deferral turns into a phantom failure.
 */
function deferredWork(session: SnapshotActiveSessionPayload): {
  sets: number;
  plannedSets: number;
  names: string[];
} | null {
  const context = session.startContext ?? null;
  if (timeBudgetOf(context) === null || !context) return null;

  const deferredIds = new Set(deferredSlotIdsOf(context));
  const deferredSlots = context.baseSlots.filter((slot) => deferredIds.has(slot.id));
  if (deferredSlots.length === 0) return null;

  const setsOf = (slots: readonly { workingSets: readonly unknown[] }[]): number =>
    slots.reduce((total, slot) => total + slot.workingSets.length, 0);

  return {
    sets: setsOf(deferredSlots),
    plannedSets: setsOf(context.baseSlots),
    names: deferredSlots.map((slot) => slot.name),
  };
}
