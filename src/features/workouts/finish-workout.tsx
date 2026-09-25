/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/sheets.jsx `FinishSummary` and `ConfirmDialog`), licensed
 * AGPL-3.0-or-later; see NOTICE.md. Adapted: the summary tiles, the PR lines
 * and the confirm layout are openGym's; the questions asked, the totals and
 * the queue writes are CycleFit's own.
 */
"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useController, useForm } from "react-hook-form";

import { Button, FieldError, TextField } from "@/components/controls";
import { Icon } from "@/components/icon";
import { FivePointScaleField, SCALE_COPY } from "@/features/forms/five-point-scale";
import { abandonWorkout, finishWorkout } from "@/features/workouts/session-operations";
import {
  deferredSlotIdsOf,
  timeBudgetOf,
} from "@/domain/workouts/session-start-context";
import type { OfflineDb } from "@/lib/offline/db";
import type { SyncEngine } from "@/lib/offline/sync-engine";
import {
  finishFormSchema,
  MAX_SESSION_NOTE_LENGTH,
  toFinishPayload,
  type FinishForm,
  type FinishFormInput,
} from "@/lib/workouts/finish-form";
import { formatLoad, fromKilograms, type EntryUnit } from "@/lib/workouts/load-units";
import { formatRest } from "@/lib/workouts/rest-timer";
import type { SnapshotActiveSessionPayload } from "@/lib/workouts/snapshot";
import {
  completedSetCount,
  elapsedSeconds,
  volumeKg,
  type PersonalRecord,
} from "@/lib/workouts/workout-summary";

/**
 * Ending the workout (PRODUCT_SPEC §27 journey 13), as two centre sheets.
 *
 * Both write through the queue like every other mutation in the logger, so a
 * workout can be finished in a gym with no signal and the drain delivers it
 * later (OFFLINE_SYNC.md §4). There is deliberately no success toast tied to a
 * response — §14 forbids claiming server persistence for something that exists
 * only on this phone, and the honest report is the queue's own, which `/today`
 * carries once this navigates there.
 *
 * **Why it navigates to `/today` and not to the session that was just
 * finished.** `/history/[sessionId]` is a server render of a row the server may
 * not have heard of yet, so finishing offline would land on a 404 — the app
 * appearing to lose the workout at the exact moment it was completed. `/today`
 * is precached (PWA.md §2), renders in every network state, and its workout card
 * already handles "no session under way" by offering today's plan again.
 *
 * Finishing is the expected end of a workout, so its sheet is a summary with
 * two optional questions and one button. Abandoning is not reversible — there
 * is no un-abandon operation — so it names the consequence and asks again.
 * Both keep every set: the abandon applier changes `status` and `completed_at`
 * and touches no log, because an abandoned workout still happened (§17).
 *
 * The sheets render in the layout's sheet host, not in the screen's tree, so the
 * engine and the store arrive as props from the header that opened them.
 */

type EndProps = {
  session: SnapshotActiveSessionPayload;
  engine: SyncEngine | null;
  db: OfflineDb | null;
  close: () => void;
};

/**
 * The half both endings share: write, refresh, close, leave.
 *
 * The engine's state is refreshed before the sheet closes so `/today` cannot
 * paint "Saved" for a workout that has not left the phone. The drain is a
 * nudge, not something to wait on.
 */
async function endWorkout(input: {
  db: OfflineDb | null;
  engine: SyncEngine | null;
  write: (store: OfflineDb) => Promise<void>;
  onError: (message: string) => void;
  failure: string;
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

  await input.engine?.refreshState();
  void input.engine?.triggerDrain();

  input.close();
  input.push("/today");
}

export function FinishSheet({
  session,
  records,
  unit,
  engine,
  db,
  close,
}: EndProps & {
  /** Every exercise whose best load beat the previous session, for the tiles. */
  records: readonly PersonalRecord[];
  unit: EntryUnit;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  // The clock stops when the sheet opens: what is summarised is the workout,
  // not the time spent reading its summary.
  const [openedAtMs] = useState(() => Date.now());

  const form = useForm<FinishFormInput, unknown, FinishForm>({
    resolver: zodResolver(finishFormSchema),
    defaultValues: { energy: null, soreness: null, notes: "" },
  });
  const energy = useController({ control: form.control, name: "energy" });
  const soreness = useController({ control: form.control, name: "soreness" });

  /**
   * Counted over the projection the screen is already rendering rather than
   * over the plan. Finishing is the last moment the number can still be acted
   * on, and a workout where a set was tapped and silently failed to record looks
   * identical to one that was done — until history, by which time it is a
   * mystery rather than a fix.
   */
  const completedSets = completedSetCount(session);
  const volume = fromKilograms(volumeKg(session), unit);
  const elapsed = elapsedSeconds(session.startedAt, openedAtMs);
  const deferred = deferredWork(session);

  async function finish(values: FinishForm): Promise<void> {
    if (busy) return;
    setBusy(true);
    form.clearErrors("root");

    await endWorkout({
      db,
      engine,
      write: (store) =>
        finishWorkout(store, {
          sessionId: session.id,
          payload: toFinishPayload(values, new Date().toISOString()),
        }),
      onError: (message) => {
        form.setError("root", { message });
        setBusy(false);
      },
      failure: "This device could not record the finish. The workout is still open.",
      close,
      push: (href) => router.push(href),
    });
  }

  return (
    <form
      noValidate
      data-testid="finish-form"
      onSubmit={(event) => {
        void form.handleSubmit(finish)(event);
      }}
    >
      <div style={{ textAlign: "center" }}>
        <div
          style={{
            fontSize: 44,
            display: "flex",
            justifyContent: "center",
            color: "var(--acc)",
          }}
        >
          <Icon name={records.length > 0 ? "trophy" : "checkCircle"} />
        </div>
        <h3 style={{ margin: "8px 0" }}>Done for today?</h3>
        <div className="muted small" style={{ marginBottom: 16 }}>
          <span data-testid="finish-set-count">
            {completedSets === 1
              ? "1 set logged"
              : `${String(completedSets)} sets logged`}
          </span>
          {/*
            The work this workout deliberately set aside, named at the moment
            the user decides they are done: the set count above is of the
            ACCEPTED plan, and a summary that reported only that would let a
            shorter session read as a full one.
          */}
          {deferred === null ? null : (
            <span style={{ display: "block" }} data-testid="finish-deferred">
              {`${String(deferred.sets)} of ${String(deferred.plannedSets)} planned sets deferred: ${deferred.names.join(", ")}`}
            </span>
          )}
        </div>
      </div>

      <div className="tiles">
        <div className="tile">
          <div className="l">Duration</div>
          <div
            className="v"
            style={{ fontSize: "1.1rem" }}
            data-testid="finish-duration"
          >
            {formatRest(elapsed)}
          </div>
        </div>
        <div className="tile">
          <div className="l">Volume</div>
          <div className="v" style={{ fontSize: "1.1rem" }} data-testid="finish-volume">
            {volume === 0 ? "—" : `${formatLoad(volume)} ${unit}`}
          </div>
        </div>
        <div className="tile">
          <div className="l">Sets</div>
          <div className="v" style={{ fontSize: "1.1rem" }}>
            {completedSets}
          </div>
        </div>
        <div className="tile">
          <div className="l">PRs</div>
          <div
            className="v"
            style={{ fontSize: "1.1rem" }}
            data-testid="finish-pr-count"
          >
            {records.length === 0 ? "—" : records.length}
          </div>
        </div>
      </div>

      {records.length > 0 ? (
        <div style={{ marginBottom: 12 }}>
          {records.map((record) => (
            <div
              key={record.exerciseLogId}
              className="small accent row"
              style={{ gap: 5 }}
              data-testid={`finish-pr-${record.exerciseLogId}`}
            >
              <Icon name="trophy" style={{ fontSize: 13 }} />
              New PR: {record.exerciseName} ·{" "}
              {formatLoad(fromKilograms(record.loadKg, unit))} {unit}
            </div>
          ))}
        </div>
      ) : null}

      {/*
        The same two questions the check-in asks and `start_session` already
        carried, on the same control. Both are optional, which is what keeps
        finishing to a single tap: an unanswered question is omitted from the
        payload and leaves whatever was recorded at the start of the workout
        alone.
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

      <label className="q" style={{ display: "block" }}>
        <span className="lbl">Notes</span>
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

      <div className="actions">
        <Button
          type="submit"
          variant="primary"
          icon="flag"
          disabled={busy}
          data-testid="finish-session"
        >
          {busy ? "Finishing…" : "Finish workout"}
        </Button>
        <div style={{ height: 8 }} />
        <Button
          variant="ghost"
          className="dim"
          onClick={close}
          data-testid="finish-cancel"
        >
          Keep going
        </Button>
      </div>
    </form>
  );
}

export function AbandonConfirm({ session, engine, db, close }: EndProps) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function abandon(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);

    await endWorkout({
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
      close,
      push: (href) => router.push(href),
    });
  }

  return (
    <div
      style={{ textAlign: "center", padding: "4px 0" }}
      data-testid="abandon-confirm"
    >
      <h3 style={{ marginBottom: 8 }}>Abandon this workout?</h3>
      {/*
        The consequence, stated. What worries someone about abandoning is
        whether the sets they logged go with it, and they do not.
      */}
      <div className="muted" style={{ marginBottom: 18, lineHeight: 1.5 }}>
        Everything you logged is kept — the workout just closes without counting as
        finished.
      </div>
      {error ? (
        <p className="small err" data-testid="abandon-error">
          {error}
        </p>
      ) : null}
      <Button
        variant="danger"
        disabled={busy}
        data-testid="abandon-session"
        onClick={() => void abandon()}
      >
        Abandon
      </Button>
      <div style={{ height: 8 }} />
      <Button
        variant="ghost"
        className="dim"
        disabled={busy}
        data-autofocus
        data-testid="abandon-cancel"
        onClick={close}
      >
        Keep going
      </Button>
    </div>
  );
}

/**
 * The sets this session set aside on purpose, or null when it set aside none.
 *
 * Counted over the frozen base slots rather than over the logs, because the
 * deferred work has no logs by design — nothing was performed, so nothing was
 * materialized, and looking for a row that was deliberately never made is how a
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
