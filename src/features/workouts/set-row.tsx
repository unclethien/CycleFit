"use client";

import { useEffect, useRef, useState } from "react";

import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { completeSet, editSet, removeSet } from "@/features/workouts/set-operations";
import { nullableNumber } from "@/lib/forms/numbers";
import { deriveSyncStatus, SYNC_STATUS_LABELS } from "@/lib/offline/sync-status";
import {
  formatLoad,
  loadIncrement,
  type EntryUnit,
  type UnitSystem,
} from "@/lib/workouts/load-units";
import { setEntryFor, type EffortScale, type SetEntry } from "@/lib/workouts/set-entry";
import type { PendingOp } from "@/lib/offline/db";
import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";

/**
 * One strength set: load, reps, effort, and a tap that says it was performed.
 *
 * Every control writes through the queue (OFFLINE_SYNC.md §4) on the pattern
 * `checkin-form.tsx` established — await the durable write, refresh the engine's
 * view of the queue, then nudge the drain — and nothing here reports success
 * from a response. What the row claims about a set is `deriveSyncStatus` over
 * the operations that name it, which is the same function the Today badge uses
 * (§8), so the two cannot tell different stories about the same work.
 *
 * D2 is the strength flow; the remaining modality variants are D4.
 */

type SetLog = SnapshotActiveSessionPayload["exerciseLogs"][number]["setLogs"][number];
type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];

const CONTROL_CLASS =
  "rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-2 py-2 text-center";

const STEPPER_CLASS =
  "min-h-11 min-w-11 rounded-lg border border-[var(--color-border-subtle)] text-lg leading-none";

/** RIR beyond five is not a number anyone estimates; RPE runs 6 to 10 by halves. */
const RIR_OPTIONS = [0, 1, 2, 3, 4, 5];
const RPE_OPTIONS = [6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10];

/** What is in the boxes, exactly as typed — see the note in `SetRow`. */
type SetDraft = { load: string; reps: string; effort: string };

function draftFrom(entry: SetEntry): SetDraft {
  return {
    load: entry.load === null ? "" : formatLoad(entry.load),
    reps: entry.reps === null ? "" : String(entry.reps),
    effort: entry.effort === null ? "" : String(entry.effort),
  };
}

/**
 * The typed text as numbers, at the moment an operation is built.
 *
 * A half-typed number parses to nothing rather than to a wrong value:
 * `nullableNumber` is the same guard every other optional number in the app
 * goes through, and it answers null for both an empty box and `135.`.
 */
function entryFrom(draft: SetDraft): SetEntry {
  return {
    load: nullableNumber(draft.load),
    reps: nullableNumber(draft.reps),
    effort: nullableNumber(draft.effort),
  };
}

export function SetRow({
  set,
  planned,
  sessionId,
  ops,
  unitSystem,
  unit,
  effortScale,
  canRemove,
}: {
  set: SetLog;
  planned: PlannedExercise | null;
  sessionId: string;
  /** Every queued operation; the row picks out the ones naming this set. */
  ops: PendingOp[];
  unitSystem: UnitSystem;
  unit: EntryUnit;
  effortScale: EffortScale;
  canRemove: boolean;
}) {
  const { engine, db, state } = useSyncEngine();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const prefilled = setEntryFor({ set, planned, unit, effortScale });

  /**
   * The row holds what is TYPED, as text, not as a number.
   *
   * `input[type="number"]` reports an empty value for anything that is not yet
   * a valid float — `135.` is empty until the digit after the point arrives —
   * so a numeric state driven from it goes null while the box still visibly
   * reads `135.`, and React, seeing the DOM already agree, leaves the text
   * alone. Tapping Complete there records a set with NO LOAD while the screen
   * shows one. Text state and a parse at the point of enqueue is what makes
   * that unrepresentable; it also stops a re-render rewriting `135.10` to
   * `135.1` under the cursor mid-keystroke.
   */
  const [draft, setDraft] = useState<SetDraft>(() => draftFrom(prefilled));
  const entry = entryFrom(draft);

  /**
   * Re-seed when the stored set changes underneath the row.
   *
   * The row owns what the user is typing, but not what the set actually holds:
   * a drain replacing the projection with server truth, or a completion landing
   * through the queue, both change the answer. Keyed on the stored values so
   * that an ordinary re-render — a sibling row's operation bumping the pending
   * count — does not throw away a number half-entered.
   */
  const stored = [
    set.loadKg,
    set.reps,
    set.rir,
    set.rpe,
    set.completed,
    unit,
    effortScale,
  ].join("|");
  const seen = useRef(stored);

  useEffect(() => {
    if (seen.current === stored) return;
    seen.current = stored;
    setDraft(
      draftFrom({
        load: prefilled.load,
        reps: prefilled.reps,
        effort: prefilled.effort,
      }),
    );
  }, [stored, prefilled.load, prefilled.reps, prefilled.effort]);

  const setOps = ops.filter((op) => op.entityId === set.id);
  const status = deriveSyncStatus({ ops: setOps, reachable: state.reachable });

  /**
   * One write, guarded against a second tap while the first is still landing.
   *
   * The disable window is a Dexie write long, but §11 asks for exactly this:
   * two taps producing two operations with different ids is work the ledger
   * cannot recognise as one act.
   */
  async function write(
    action: (database: NonNullable<typeof db>) => Promise<unknown>,
  ): Promise<void> {
    // Re-entry guard, not just a disabled attribute: two taps landing in one
    // tick both read the pre-render `busy`, and each would file its own
    // operation with its own id — work the ledger cannot recognise as one act.
    if (busy) return;

    if (db === null) {
      setError("This device cannot store a set offline.");
      return;
    }

    setBusy(true);
    setError(null);

    try {
      /**
       * `editSet` answers false when the row holds nothing to say, which the
       * operation schema would otherwise reject: an edit naming no field is not
       * a statement. Reported rather than swallowed, because the tap that got
       * here was deliberate and a button that does nothing reads as a fault.
       */
      if ((await action(db)) === false) {
        setError("A set can be corrected, but not cleared.");
        setBusy(false);
        return;
      }
    } catch {
      setError("This device could not store that. Nothing was recorded.");
      setBusy(false);
      return;
    }

    // Refresh before releasing the control, so the status the row shows next is
    // derived from a queue the engine has actually re-read.
    await engine?.refreshState();
    setBusy(false);

    void engine?.triggerDrain();
  }

  /**
   * Whether the row holds a correction that has not been made yet.
   *
   * Adjusting a completed set does NOT enqueue on every keystroke or press.
   * Partly because typing `135` would file three operations, but mainly because
   * the server applier is explicit that history is never silently modified — an
   * edit is a deliberate, ledgered act, so it takes a deliberate tap.
   */
  const dirty =
    set.completed &&
    (entry.load !== prefilled.load ||
      entry.reps !== prefilled.reps ||
      entry.effort !== prefilled.effort);

  const increment = loadIncrement({ unitSystem });

  return (
    <li
      className="flex flex-col gap-2 rounded-lg border border-[var(--color-border-subtle)] px-3 py-2"
      data-testid={`set-row-${set.id}`}
      data-completed={set.completed ? "true" : "false"}
    >
      <div className="flex items-center gap-2">
        <span className="w-6 text-sm text-[var(--color-ink-muted)]">
          {set.setNumber}
        </span>

        <Stepper
          label={`Load (${unit})`}
          testId={`set-load-${set.id}`}
          value={draft.load}
          step={increment}
          onChange={(load) => setDraft({ ...draft, load })}
          disabled={busy}
        />

        <Stepper
          label="Reps"
          testId={`set-reps-${set.id}`}
          value={draft.reps}
          step={1}
          onChange={(reps) => setDraft({ ...draft, reps })}
          disabled={busy}
        />

        <label className="flex flex-col gap-1">
          <span className="text-xs text-[var(--color-ink-muted)]">
            {effortScale.toUpperCase()}
          </span>
          <select
            className={`${CONTROL_CLASS} w-16`}
            data-testid={`set-effort-${set.id}`}
            disabled={busy}
            value={draft.effort}
            onChange={(event) => setDraft({ ...draft, effort: event.target.value })}
          >
            <option value="">—</option>
            {(effortScale === "rpe" ? RPE_OPTIONS : RIR_OPTIONS).map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="flex items-center justify-between gap-2">
        {/*
          One button in three states: complete a set that has not been done,
          save a correction to one that has, and otherwise say it is done and
          stay out of the way.
        */}
        <button
          type="button"
          data-testid={`complete-set-${set.id}`}
          disabled={busy || (set.completed && !dirty)}
          className="min-h-11 flex-1 rounded-lg bg-[var(--color-accent)] px-4 font-medium text-[var(--color-accent-ink)] disabled:opacity-60"
          onClick={() =>
            void write((database) =>
              set.completed
                ? editSet(database, {
                    sessionId,
                    setLogId: set.id,
                    entry,
                    unit,
                    effortScale,
                  })
                : completeSet(database, {
                    sessionId,
                    setLogId: set.id,
                    entry,
                    unit,
                    effortScale,
                  }),
            )
          }
        >
          {set.completed ? (dirty ? "Update" : "Done") : "Complete"}
        </button>

        {canRemove ? (
          <button
            type="button"
            data-testid={`remove-set-${set.id}`}
            disabled={busy}
            className="min-h-11 rounded-lg border border-[var(--color-border-subtle)] px-3 text-sm"
            onClick={() =>
              void write((database) =>
                removeSet(database, { sessionId, setLogId: set.id }),
              )
            }
          >
            Remove
          </button>
        ) : null}

        {setOps.length > 0 ? (
          <span
            className="text-xs text-[var(--color-ink-muted)]"
            data-testid={`set-sync-${set.id}`}
          >
            {SYNC_STATUS_LABELS[status]}
          </span>
        ) : null}
      </div>

      {error ? (
        <p
          className="text-sm text-[var(--color-danger)]"
          data-testid={`set-error-${set.id}`}
        >
          {error}
        </p>
      ) : null}
    </li>
  );
}

/**
 * A number with a pair of large buttons either side of it.
 *
 * The value is always in the unit the user sees, never the kilograms the column
 * stores — `load-units.ts` explains why that direction matters. The field stays
 * directly editable so a load the steppers cannot reach is still one tap away.
 *
 * `type="text"` with a decimal keypad rather than `type="number"`: a number
 * input reports an empty value for anything half-typed, which is how a set can
 * end up recorded with no load while the box still shows one. The keyboard is
 * the same on a phone; only the value semantics differ.
 */
function Stepper({
  label,
  testId,
  value,
  step,
  onChange,
  disabled,
}: {
  label: string;
  testId: string;
  value: string;
  step: number;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  // A blank or half-typed field steps from zero rather than refusing to move.
  const move = (direction: 1 | -1): void => {
    const from = nullableNumber(value) ?? 0;
    onChange(
      formatLoad(Math.max(0, Math.round((from + direction * step) * 100) / 100)),
    );
  };

  return (
    <div className="flex flex-1 flex-col gap-1">
      <span className="text-xs text-[var(--color-ink-muted)]">{label}</span>
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-label={`${label} down`}
          data-testid={`${testId}-down`}
          className={STEPPER_CLASS}
          disabled={disabled}
          onClick={() => move(-1)}
        >
          −
        </button>
        <input
          type="text"
          inputMode="decimal"
          aria-label={label}
          data-testid={testId}
          className={`${CONTROL_CLASS} w-full`}
          disabled={disabled}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        <button
          type="button"
          aria-label={`${label} up`}
          data-testid={`${testId}-up`}
          className={STEPPER_CLASS}
          disabled={disabled}
          onClick={() => move(1)}
        >
          +
        </button>
      </div>
    </div>
  );
}
