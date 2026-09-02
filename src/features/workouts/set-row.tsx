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
import {
  SET_FIELDS,
  variantHasField,
  type SetField,
  type SetVariant,
} from "@/lib/workouts/modality";
import {
  emptyEntry,
  entryDiffers,
  setEntryFor,
  type EffortScale,
  type SetEntry,
} from "@/lib/workouts/set-entry";
import type { PendingOp } from "@/lib/offline/db";
import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";

/**
 * One set: whichever measurements its modality actually poses, and a tap that
 * says it was performed.
 *
 * The controls are not hardcoded. `modality.ts` decides which fields a row
 * shows and this renders that list, because PRODUCT_SPEC §9 is explicit that
 * irrelevant fields are never shown — and six near-identical row components
 * would be six places for the write path to drift apart.
 *
 * Every control writes through the queue (OFFLINE_SYNC.md §4) on the pattern
 * `checkin-form.tsx` established — await the durable write, refresh the engine's
 * view of the queue, then nudge the drain — and nothing here reports success
 * from a response. What the row claims about a set is `deriveSyncStatus` over
 * the operations that name it, which is the same function the Today badge uses
 * (§8), so the two cannot tell different stories about the same work.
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

/**
 * What each stepper is called and how far its buttons move.
 *
 * The steps are the smallest change worth a button on a phone rather than the
 * finest the column stores: five seconds on a plank, ten metres on a row, half
 * a unit on speed and incline. Every field stays directly editable, so anything
 * the buttons cannot reach is still one tap away.
 *
 * Loads carry the user's unit in the label; distance, speed and incline carry
 * the column's own, because `load-units.ts` crosses kilograms and pounds only
 * and there is no decided imperial counterpart for the rest.
 */
const FIELD_LABELS: Record<Exclude<SetField, "effort">, (unit: EntryUnit) => string> = {
  load: (unit) => `Load (${unit})`,
  addedLoad: (unit) => `Added (${unit})`,
  assistedLoad: (unit) => `Assist (${unit})`,
  reps: () => "Reps",
  duration: () => "Duration (s)",
  distance: () => "Distance (m)",
  speed: () => "Speed (km/h)",
  incline: () => "Incline (%)",
};

const FIELD_STEPS: Record<
  Exclude<SetField, "effort">,
  (increment: number) => number
> = {
  load: (increment) => increment,
  addedLoad: (increment) => increment,
  assistedLoad: (increment) => increment,
  reps: () => 1,
  duration: () => 5,
  distance: () => 10,
  speed: () => 0.5,
  incline: () => 0.5,
};

/** How a side reads on the row that records it. */
const SIDE_LABELS = { both: "", left: "L", right: "R" } as const;

/**
 * The duration a Stop produced, for the row that was being timed.
 *
 * `stoppedAtMs` is part of the identity and not decoration: the same set can be
 * timed twice — a hold restarted because the first attempt was fumbled — and
 * without the instant the second stop would look like the first and the row
 * would decline to re-seed. The same two-guard reasoning the rest override's
 * key follows.
 */
export type StoppedWork = {
  setId: string;
  stoppedAtMs: number;
  durationSeconds: number;
};

/** What is in the boxes, exactly as typed — see the note in `SetRow`. */
type SetDraft = Record<SetField, string>;

function draftFrom(entry: SetEntry): SetDraft {
  return Object.fromEntries(
    SET_FIELDS.map((field) => {
      const value = entry[field];
      return [field, value === null ? "" : formatLoad(value)];
    }),
  ) as SetDraft;
}

/**
 * The typed text as numbers, at the moment an operation is built.
 *
 * A half-typed number parses to nothing rather than to a wrong value:
 * `nullableNumber` is the same guard every other optional number in the app
 * goes through, and it answers null for both an empty box and `135.`.
 */
function entryFrom(draft: SetDraft): SetEntry {
  const entry = emptyEntry();

  for (const field of SET_FIELDS) {
    entry[field] = nullableNumber(draft[field]);
  }

  return entry;
}

export function SetRow({
  set,
  planned,
  variant,
  sessionId,
  ops,
  unitSystem,
  unit,
  effortScale,
  bodyweightKg,
  logicalSetLogIds,
  canRemove,
  timing,
  stoppedWork,
  onStartWork,
  onStopWork,
}: {
  set: SetLog;
  planned: PlannedExercise | null;
  /** Which controls this modality poses — see `modality.ts`. */
  variant: SetVariant;
  sessionId: string;
  /** Every queued operation; the row picks out the ones naming this set. */
  ops: PendingOp[];
  unitSystem: UnitSystem;
  unit: EntryUnit;
  effortScale: EffortScale;
  bodyweightKg: number | null;
  logicalSetLogIds: readonly string[];
  canRemove: boolean;
  /** Whether the work timer is running for THIS set. */
  timing: boolean;
  /** The last Stop, when it timed this set. Null otherwise. */
  stoppedWork: StoppedWork | null;
  onStartWork: () => void;
  onStopWork: () => void;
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
   *
   * The variant is part of the key: a substitution can change an exercise's
   * modality mid-session, and the boxes then in front of the user are different
   * boxes.
   */
  const stored = [
    set.loadKg,
    set.addedLoadKg,
    set.assistedLoadKg,
    set.reps,
    set.durationSeconds,
    set.distanceM,
    set.speedKmh,
    set.inclinePct,
    set.rir,
    set.rpe,
    set.completed,
    unit,
    effortScale,
    variant.kind,
  ].join("|");
  const seen = useRef(stored);
  const prefillKey = SET_FIELDS.map((field) => prefilled[field]).join("|");

  useEffect(() => {
    if (seen.current === stored) return;
    seen.current = stored;
    setDraft(draftFrom(prefilled));
    // `prefilled` is rebuilt every render; `prefillKey` is its value identity,
    // which is what this actually depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stored, prefillKey]);

  /**
   * Seed the duration box from a Stop that timed this row.
   *
   * The bar carries a Stop of its own — a minute-long hold is long enough to
   * scroll, and a timer whose only stop is on a row that has gone off screen is
   * one the user has to go looking for while performing — so the stop arrives
   * as a value rather than as a call into this row's state.
   *
   * Adjusted DURING RENDER rather than in an effect, which is React's own
   * prescription for state that has to follow a prop: an effect would commit a
   * render showing the old duration and then immediately replace it, so the
   * user would see the box change twice for one tap. It is also the pattern the
   * rest timer's override comparison already follows in this codebase.
   *
   * Only the duration is touched. A cardio set records distance, speed and
   * incline beside it, and a stop that cleared what the user had already
   * entered for those would be taking work away in the act of recording some.
   *
   * Keyed on the instant so a set timed twice re-seeds on the second stop.
   */
  const stopKey = stoppedWork === null ? "" : String(stoppedWork.stoppedAtMs);
  const [seenStopKey, setSeenStopKey] = useState(stopKey);

  if (stopKey !== seenStopKey) {
    setSeenStopKey(stopKey);

    if (stoppedWork !== null) {
      const seconds = formatLoad(stoppedWork.durationSeconds);
      setDraft((current) => ({ ...current, duration: seconds }));
    }
  }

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
    failureMessage = "This device could not store that set. Nothing was recorded.",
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
      setError(failureMessage);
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
   * Compared over the variant's own fields only, so a value left behind in a
   * field this modality does not show cannot make a row look dirty forever.
   *
   * Adjusting a completed set does NOT enqueue on every keystroke or press.
   * Partly because typing `135` would file three operations, but mainly because
   * the server applier is explicit that history is never silently modified — an
   * edit is a deliberate, ledgered act, so it takes a deliberate tap.
   */
  const dirty = set.completed && entryDiffers(entry, prefilled, variant);

  const increment = loadIncrement({ unitSystem });
  const side = SIDE_LABELS[set.side];

  return (
    <li
      className="flex flex-col gap-2 rounded-lg border border-[var(--color-border-subtle)] px-3 py-2"
      data-testid={`set-row-${set.id}`}
      data-completed={set.completed ? "true" : "false"}
      data-variant={variant.kind}
      data-side={set.side}
    >
      <div className="flex items-center gap-2">
        <span className="w-6 shrink-0 text-sm text-[var(--color-ink-muted)]">
          {set.setNumber}
          {side ? (
            <span
              className="block text-xs font-medium"
              data-testid={`set-side-${set.id}`}
            >
              {side}
            </span>
          ) : null}
        </span>

        {variant.fields.map((field) =>
          field === "effort" ? (
            <label key={field} className="flex flex-col gap-1">
              <span className="text-xs text-[var(--color-ink-muted)]">
                {effortScale.toUpperCase()}
              </span>
              <select
                className={`${CONTROL_CLASS} w-16`}
                data-testid={`set-effort-${set.id}`}
                disabled={busy}
                value={draft.effort}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, effort: event.target.value }))
                }
              >
                <option value="">—</option>
                {(effortScale === "rpe" ? RPE_OPTIONS : RIR_OPTIONS).map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <Stepper
              key={field}
              label={FIELD_LABELS[field](unit)}
              testId={`set-${fieldTestId(field)}-${set.id}`}
              value={draft[field]}
              step={FIELD_STEPS[field](increment)}
              /*
               * Updated from the CURRENT draft, never from the one this render
               * closed over. A strength set records a load AND reps (§13), so
               * two boxes are always filled in succession, and reading a
               * captured snapshot means the second entry can revert the first.
               *
               * Defence in depth rather than the cure: the data loss actually
               * observed here — a load typed, then reverted, then enqueued as
               * null — was caused by the whole row unmounting mid-entry, and is
               * fixed in `useActiveSession`. This form is what the work timer's
               * own seed already uses, and it removes the second way the same
               * value could be lost. jsdom cannot exercise either: RTL wraps
               * events in `act`, committing a render between the two changes.
               */
              onChange={(value) =>
                setDraft((current) => ({ ...current, [field]: value }))
              }
              disabled={busy}
            />
          ),
        )}
      </div>

      <div className="flex items-center justify-between gap-2">
        {/*
          Offered only where the modality actually measures duration — a plank,
          a hold, an interval, a machine row. PRODUCT_SPEC §9 asks that a row
          never pose a question its exercise does not, and a Start button on a
          set of squats is exactly that.

          And only while the set is still ahead of the user. Offering it on a
          recorded set was worse than useless: the screen ends a timer whose set
          is complete, so the tap set a timer that was derived straight back to
          null — the label stayed "Start" and no bar appeared. A control that
          silently does nothing is how a user comes to distrust the screen.
        */}
        {variantHasField(variant, "duration") && !set.completed ? (
          <button
            type="button"
            data-testid={`work-toggle-${set.id}`}
            className="min-h-11 rounded-lg border border-[var(--color-border-subtle)] px-3 text-sm"
            onClick={() => (timing ? onStopWork() : onStartWork())}
          >
            {timing ? "Stop" : "Start"}
          </button>
        ) : null}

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
                    variant,
                    bodyweightKg,
                  })
                : completeSet(database, {
                    sessionId,
                    setLogId: set.id,
                    entry,
                    unit,
                    effortScale,
                    variant,
                    bodyweightKg,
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
              void write(
                (database) =>
                  removeSet(database, {
                    sessionId,
                    setLogIds: logicalSetLogIds,
                  }),
                "This device could not store that removal. The set is unchanged.",
              )
            }
          >
            {logicalSetLogIds.length === 2 ? "Remove both sides" : "Remove set"}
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
          role="alert"
          className="text-sm text-[var(--color-danger)]"
          data-testid={`set-error-${set.id}`}
        >
          {error}
        </p>
      ) : null}
    </li>
  );
}

/** `addedLoad` reads as `added-load` in a test id, matching the rest of the app. */
function fieldTestId(field: SetField): string {
  return field.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

/**
 * A number with a pair of large buttons either side of it.
 *
 * A load's value is always in the unit the user sees, never the kilograms the
 * column stores — `load-units.ts` explains why that direction matters. The field
 * stays directly editable so a value the steppers cannot reach is still one tap
 * away.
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
