"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useController, useForm } from "react-hook-form";

import { FieldError } from "@/features/forms/fields";
import { FivePointScaleField, SCALE_COPY } from "@/features/forms/five-point-scale";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { abandonWorkout, finishWorkout } from "@/features/workouts/session-operations";
import {
  finishFormSchema,
  MAX_SESSION_NOTE_LENGTH,
  toFinishPayload,
  type FinishForm,
  type FinishFormInput,
} from "@/lib/workouts/finish-form";
import type { OfflineDb } from "@/lib/offline/db";
import type { SnapshotActiveSessionPayload } from "@/lib/workouts/snapshot";

/**
 * Ending the workout (phase step 7, PRODUCT_SPEC §27 journey 13).
 *
 * Writes through the queue like every other mutation in the logger, so a workout
 * can be finished in a gym with no signal and the drain delivers it later
 * (OFFLINE_SYNC.md §4). There is deliberately no success toast tied to a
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
 * Finishing is one tap and abandoning is two. Both keep every set: the abandon
 * applier changes `status` and `completed_at` and touches no log, because an
 * abandoned workout still happened (PRODUCT_SPEC §17). What is not reversible is
 * the status — there is no un-abandon operation — so abandoning names the
 * consequence and asks again, while finishing, the expected end of a workout,
 * does not put a confirmation in front of someone who just racked their last
 * set.
 */

const INPUT_CLASS =
  "rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-3 py-2";

export function FinishWorkout({ session }: { session: SnapshotActiveSessionPayload }) {
  const router = useRouter();
  const { engine, db } = useSyncEngine();
  const [confirmingAbandon, setConfirmingAbandon] = useState(false);
  const [busy, setBusy] = useState(false);

  const form = useForm<FinishFormInput, unknown, FinishForm>({
    resolver: zodResolver(finishFormSchema),
    defaultValues: { energy: null, soreness: null, notes: "" },
  });
  const energy = useController({ control: form.control, name: "energy" });
  const soreness = useController({ control: form.control, name: "soreness" });

  /**
   * What is actually recorded, counted over the projection the screen is already
   * rendering rather than over the plan.
   *
   * Shown because finishing is the last moment the number can still be acted on,
   * and a workout where a set was tapped and silently failed to record looks
   * identical to one that was done — until history, by which time it is a
   * mystery rather than a fix.
   */
  const completedSets = session.exerciseLogs.reduce(
    (total, log) => total + log.setLogs.filter((set) => set.completed).length,
    0,
  );

  /**
   * The half both endings share: check the store, write, report, leave.
   *
   * The store is passed to the writer rather than read again inside it, so the
   * null check above is the only one and neither caller needs an assertion.
   */
  async function end(
    write: (store: OfflineDb) => Promise<void>,
    failure: string,
  ): Promise<void> {
    if (busy) return;

    if (db === null) {
      form.setError("root", { message: "This device cannot end a workout offline." });
      return;
    }

    setBusy(true);
    form.clearErrors("root");

    try {
      await write(db);
    } catch {
      form.setError("root", { message: failure });
      setBusy(false);
      return;
    }

    // The write is durable; the drain is a nudge, not something to wait on. The
    // engine's state is refreshed first so `/today` cannot paint "Saved" for a
    // workout that has not left the phone.
    await engine?.refreshState();
    void engine?.triggerDrain();

    router.push("/today");
  }

  async function finish(values: FinishForm): Promise<void> {
    await end(
      (store) =>
        finishWorkout(store, {
          sessionId: session.id,
          payload: toFinishPayload(values, new Date().toISOString()),
        }),
      "This device could not record the finish. The workout is still open.",
    );
  }

  async function abandon(): Promise<void> {
    await end(
      (store) =>
        abandonWorkout(store, {
          sessionId: session.id,
          completedAt: new Date().toISOString(),
        }),
      "This device could not record that. The workout is still open.",
    );
  }

  return (
    <section
      className="flex flex-col gap-4 rounded-xl border border-[var(--color-border-subtle)] px-4 py-5"
      data-testid="finish-workout"
    >
      <header className="flex items-baseline justify-between gap-2">
        <h2 className="text-lg font-medium">Done for today?</h2>
        <span
          className="text-sm text-[var(--color-ink-muted)]"
          data-testid="finish-set-count"
        >
          {completedSets === 1
            ? "1 set logged"
            : `${String(completedSets)} sets logged`}
        </span>
      </header>

      <form
        className="flex flex-col gap-4"
        noValidate
        data-testid="finish-form"
        onSubmit={(event) => {
          void form.handleSubmit(finish)(event);
        }}
      >
        {/*
          The same two questions the check-in asks and `start_session` already
          carried, on the same control — D6 turns all of them into button rows in
          one place. Both are optional, which is what keeps finishing to a single
          tap: an unanswered question is omitted from the payload and leaves
          whatever was recorded at the start of the workout alone.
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

        <label className="flex flex-col gap-2">
          <span className="text-sm">Notes</span>
          <input
            type="text"
            maxLength={MAX_SESSION_NOTE_LENGTH}
            data-testid="finish-notes"
            className={INPUT_CLASS}
            {...form.register("notes")}
          />
        </label>

        <FieldError
          message={form.formState.errors.notes?.message}
          testId="finish-notes-error"
        />
        <FieldError
          message={form.formState.errors.root?.message}
          testId="finish-error"
        />

        <button
          type="submit"
          disabled={busy}
          data-testid="finish-session"
          className="rounded-lg bg-[var(--color-accent)] px-4 py-3 font-medium text-[var(--color-accent-ink)] disabled:opacity-60"
        >
          {busy ? "Finishing…" : "Finish workout"}
        </button>
      </form>

      {confirmingAbandon ? (
        <div className="flex flex-col gap-2" data-testid="abandon-confirm">
          {/*
            The consequence, stated. What worries someone about abandoning is
            whether the sets they logged go with it, and they do not.
          */}
          <p className="text-sm text-[var(--color-ink-muted)]">
            Abandon this workout? Everything you logged is kept — the workout just
            closes without counting as finished.
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy}
              data-testid="abandon-session"
              className="min-h-11 flex-1 rounded-lg border border-[var(--color-danger)] px-3 text-sm text-[var(--color-danger)] disabled:opacity-60"
              onClick={() => void abandon()}
            >
              Abandon
            </button>
            <button
              type="button"
              disabled={busy}
              data-testid="abandon-cancel"
              className="min-h-11 flex-1 rounded-lg border border-[var(--color-border-subtle)] px-3 text-sm disabled:opacity-60"
              onClick={() => setConfirmingAbandon(false)}
            >
              Keep going
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          data-testid="abandon-workout"
          className="self-start text-sm text-[var(--color-ink-muted)] underline"
          onClick={() => setConfirmingAbandon(true)}
        >
          Abandon workout
        </button>
      )}
    </section>
  );
}
