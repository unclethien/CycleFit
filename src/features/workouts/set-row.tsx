/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/Workout.jsx `ExerciseBlock` set rows), licensed
 * AGPL-3.0-or-later; see NOTICE.md. Adapted: the `.setrow` grammar — number
 * disc, `.stp` steppers, play disc for timed sets, `Check` — is openGym's; the
 * fields a row poses, the text drafts, the effort scale and every write through
 * the offline queue are CycleFit's own.
 */
"use client";

import type { TargetSet } from "@/domain/workouts/exercise-target-snapshot";

import { plannedSetFor } from "@/domain/workouts/planned-set-prescription";

import { useEffect, useRef, useState } from "react";

import { Icon } from "@/components/icon";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { toast } from "@/features/ui/sheet-store";
import { completeSet, editSet } from "@/features/workouts/set-operations";
import { activeAccount } from "@/lib/auth/active-account";
import { nullableNumber } from "@/lib/forms/numbers";
import { deriveSyncStatus, SYNC_STATUS_LABELS } from "@/lib/offline/sync-status";
import { accountStillCurrent } from "@/lib/query/account-fetch";
import {
  formatLoad,
  loadIncrement,
  toKilograms,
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
 *
 * Logging stays on the row, openGym's way: a stepper per measurement and one
 * check, so a set is recorded in the tap that confirms it rather than through a
 * sheet that has to be opened first. Sheets are kept for what interrupts the
 * workout — the bodyweight prompt, the work timer, a substitution, the finish.
 */

type SetLog = SnapshotActiveSessionPayload["exerciseLogs"][number]["setLogs"][number];
type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];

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
export const FIELD_LABELS: Record<
  Exclude<SetField, "effort">,
  (unit: EntryUnit) => string
> = {
  load: (unit) => `Load (${unit})`,
  addedLoad: (unit) => `Added (${unit})`,
  assistedLoad: (unit) => `Assist (${unit})`,
  reps: () => "Reps",
  duration: () => "Duration (s)",
  distance: () => "Distance (m)",
  speed: () => "Speed (km/h)",
  incline: () => "Incline (%)",
};

/** The column heading over each stepper, short enough to fit three abreast. */
export const FIELD_HEADINGS: Record<
  Exclude<SetField, "effort">,
  (unit: EntryUnit) => string
> = {
  load: (unit) => unit,
  addedLoad: (unit) => `+${unit}`,
  assistedLoad: (unit) => `−${unit}`,
  reps: () => "Reps",
  duration: () => "Sec",
  distance: () => "m",
  speed: () => "km/h",
  incline: () => "%",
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

/**
 * Which openGym column a field takes: loads are the wide `w` column, everything
 * else the `r` column, effort its own narrow `eff`.
 */
export function columnFor(field: SetField): "w" | "r" | "eff" {
  if (field === "effort") return "eff";
  if (field === "load" || field === "addedLoad" || field === "assistedLoad") return "w";
  return "r";
}

/**
 * RIR beyond five is not a number anyone estimates; RPE runs 6 to 10 by
 * halves. From an empty box the first press, either way, lands on a typical
 * working effort rather than on an end of the scale: the two scales run in
 * opposite directions, so "up from nothing" would be the easiest RPE and the
 * hardest RIR — and RIR 0 says the set went to failure.
 */
const EFFORT_RANGES: Record<
  EffortScale,
  { min: number; max: number; step: number; typical: number }
> = {
  rir: { min: 0, max: 5, step: 1, typical: 2 },
  rpe: { min: 6, max: 10, step: 0.5, typical: 8 },
};

/** Whether a typed effort is on its scale; a blank box is not an effort at all. */
function effortInRange(value: number | null, scale: EffortScale): boolean {
  if (value === null) return true;
  const range = EFFORT_RANGES[scale];
  return value >= range.min && value <= range.max;
}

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
  target,
  planned,
  variant,
  compact,
  sessionId,
  exerciseName,
  ops,
  unitSystem,
  unit,
  effortScale,
  bodyweightKg,
  recordThresholdKg,
  timing,
  stoppedWork,
  onStartWork,
  onStopWork,
}: {
  set: SetLog;
  target?: TargetSet | null | undefined;
  planned: PlannedExercise | null;
  /** Which controls this modality poses — see `modality.ts`. */
  variant: SetVariant;
  /**
   * Whether the steppers sit on one line under a shared heading (openGym's
   * rows, up to three measurements) or wrap with a label over each.
   */
  compact: boolean;
  sessionId: string;
  /** Named in the PR toast, which fires while the user is looking at the bar. */
  exerciseName: string;
  /** Every queued operation; the row picks out the ones naming this set. */
  ops: PendingOp[];
  unitSystem: UnitSystem;
  unit: EntryUnit;
  effortScale: EffortScale;
  bodyweightKg: number | null;
  /** The load to beat for a PR, in kilograms; null when there is no record to break. */
  recordThresholdKg: number | null;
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

  const prefilled = setEntryFor({ set, planned, unit, effortScale, target });
  const individual = plannedSetFor(planned?.plannedSets, set.setNumber);

  /**
   * The row holds what is TYPED, as text, not as a number.
   *
   * `input[type="number"]` reports an empty value for anything that is not yet
   * a valid float — `135.` is empty until the digit after the point arrives —
   * so a numeric state driven from it goes null while the box still visibly
   * reads `135.`, and React, seeing the DOM already agree, leaves the text
   * alone. Tapping the check there records a set with NO LOAD while the screen
   * shows one. Text state and a parse at the point of enqueue is what makes
   * that unrepresentable; it also stops a re-render rewriting `135.10` to
   * `135.1` under the cursor mid-keystroke.
   */
  const [draft, setDraft] = useState<SetDraft>(() => draftFrom(prefilled));
  const entry = entryFrom(draft);

  /**
   * Re-seed when the stored set, or what it seeds from, changes underneath the row.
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
  /*
   * The prefill is part of the key too. The prescription rides in the snapshot,
   * and a refresh after mount — the queue draining, say — replaces it under rows
   * already on screen; keyed on the stored set alone the row would keep showing
   * last time with the engine's answer sitting unread. `prefilled` is rebuilt
   * every render; `prefillKey` is its value identity.
   */
  const prefillKey = SET_FIELDS.map((field) => prefilled[field]).join("|");
  const seedKey = `${stored}||${prefillKey}`;
  const seen = useRef(seedKey);

  useEffect(() => {
    if (seen.current === seedKey) return;
    seen.current = seedKey;
    setDraft(draftFrom(prefilled));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seedKey]);

  /**
   * Seed the duration box from a Stop that timed this row.
   *
   * The timer sheet carries a Stop of its own — a minute-long hold is long
   * enough to scroll, and a timer whose only stop is on a row that has gone off
   * screen is one the user has to go looking for while performing — so the stop
   * arrives as a value rather than as a call into this row's state.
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
    onDurable?: () => void,
  ): Promise<void> {
    // Re-entry guard, not just a disabled attribute: two taps landing in one
    // tick both read the pre-render `busy`, and each would file its own
    // operation with its own id — work the ledger cannot recognise as one act.
    if (busy) return;

    if (db === null) {
      setError("This device cannot store a set offline.");
      return;
    }

    /*
     * Typed, not stepped, so the stepper's clamp never saw it. The operation
     * schema is looser than either scale (it admits any RPE up to 10 and RIR up
     * to 30), so this is where "there is no RPE 12" is said.
     */
    if (!effortInRange(entry.effort, effortScale)) {
      const range = EFFORT_RANGES[effortScale];
      setError(
        `${effortScale.toUpperCase()} runs ${formatLoad(range.min)} to ${formatLoad(range.max)}.`,
      );
      return;
    }

    // The set lands in its owner's queue regardless; the announcement after it
    // is for that account only.
    const account = activeAccount();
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
      setError("This device could not store that set. Nothing was recorded.");
      setBusy(false);
      return;
    }

    // Refresh before releasing the control, so the status the row shows next is
    // derived from a queue the engine has actually re-read.
    await engine?.refreshState();
    setBusy(false);
    if (!accountStillCurrent(account)) return;
    onDurable?.();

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
  const timeable = variantHasField(variant, "duration");
  const eff3 = compact && variant.fields.length === 3;

  /**
   * Said once, when a set is recorded: the load beat every earlier set of this
   * exercise, last session's included. Read off the entry that was just
   * enqueued rather than off the projection, which has not re-read yet.
   */
  function announceRecord(): void {
    if (recordThresholdKg === null || entry.load === null) return;
    if (toKilograms(entry.load, unit) <= recordThresholdKg) return;

    toast(`New PR: ${exerciseName} · ${formatLoad(entry.load)} ${unit}`);
  }

  const setPayload = {
    sessionId,
    setLogId: set.id,
    entry,
    unit,
    effortScale,
    variant,
    bodyweightKg,
  };

  return (
    <li
      className={`setrow${set.completed ? " done" : ""}${eff3 ? " eff3" : ""}${
        compact ? "" : " wrap"
      }`}
      data-testid={`set-row-${set.id}`}
      data-completed={set.completed ? "true" : "false"}
      data-variant={variant.kind}
      data-side={set.side}
    >
      <span className="n">
        {set.setNumber}
        {side ? (
          <span className="side" data-testid={`set-side-${set.id}`}>
            {side}
          </span>
        ) : null}
      </span>

      {individual &&
      variantHasField(variant, individual.reps === null ? "duration" : "reps") ? (
        <p className="rowline small dim" data-testid={`planned-set-${set.id}`}>
          Planned {individual.role === "warmup" ? "warm-up" : "working set"}:{" "}
          {individual.reps === null
            ? `${individual.durationSeconds} seconds`
            : `${individual.reps} reps`}
          {individual.tempo
            ? ` · Tempo ${individual.tempo} (lower / pause / lift / pause)`
            : ""}
        </p>
      ) : null}
      <div className="cells">
        {variant.fields.map((field) => {
          const cell =
            field === "effort" ? (
              <EffortCell
                key={field}
                setId={set.id}
                scale={effortScale}
                value={draft.effort}
                disabled={busy}
                onChange={(value) =>
                  setDraft((current) => ({ ...current, effort: value }))
                }
              />
            ) : (
              <NumberCell
                key={field}
                column={field === "reps" ? "r" : "w"}
                label={FIELD_LABELS[field](unit)}
                testId={`set-${fieldTestId(field)}-${set.id}`}
                value={draft[field]}
                step={FIELD_STEPS[field](increment)}
                /*
                 * Updated from the CURRENT draft, never from the one this render
                 * closed over. A strength set records a load AND reps (§13), so
                 * two boxes are always filled in succession, and reading a
                 * captured snapshot means the second entry can revert the first.
                 */
                onChange={(value) =>
                  setDraft((current) => ({ ...current, [field]: value }))
                }
                disabled={busy}
              />
            );

          return compact ? (
            cell
          ) : (
            <div key={field} className="stp-w">
              <span className="stp-l">
                {field === "effort"
                  ? effortScale.toUpperCase()
                  : FIELD_LABELS[field](unit)}
              </span>
              {cell}
            </div>
          );
        })}
      </div>

      {/*
        Offered only where the modality actually measures duration — a plank,
        a hold, an interval, a machine row. PRODUCT_SPEC §9 asks that a row
        never pose a question its exercise does not, and a Start button on a
        set of squats is exactly that.

        And only while the set is still ahead of the user: on a recorded set the
        tap would set a timer the screen derives straight back to null. A spacer
        keeps the steppers of a done row lined up under the heading.
      */}
      {timeable && !set.completed ? (
        <button
          type="button"
          className="setgo"
          data-testid={`work-toggle-${set.id}`}
          onClick={() => (timing ? onStopWork() : onStartWork())}
        >
          <Icon name={timing ? "pause" : "play"} />
          <span className="sr-only">{timing ? "Stop" : "Start"}</span>
        </button>
      ) : timeable ? (
        <span className="setgo-sp" aria-hidden="true" />
      ) : null}

      {/*
        One check in three states: complete a set that has not been done, save a
        correction to one that has (the pencil), and otherwise say it is done and
        stay out of the way.
      */}
      <button
        type="button"
        className={`chk${set.completed && !dirty ? " on" : dirty ? " edit" : ""}`}
        data-testid={`complete-set-${set.id}`}
        disabled={busy || (set.completed && !dirty)}
        onClick={() =>
          void write(
            (database) =>
              set.completed
                ? editSet(database, setPayload)
                : completeSet(database, setPayload),
            set.completed ? undefined : announceRecord,
          )
        }
      >
        <Icon name={dirty ? "pencil" : "check"} />
        <span className="sr-only">
          {set.completed ? (dirty ? "Update" : "Done") : "Complete"}
        </span>
      </button>

      {setOps.length > 0 ? (
        <span className="rowline" data-testid={`set-sync-${set.id}`}>
          {SYNC_STATUS_LABELS[status]}
        </span>
      ) : null}

      {error ? (
        <p role="alert" className="rowline err" data-testid={`set-error-${set.id}`}>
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
 * A number between two buttons, in openGym's `.stp` box.
 *
 * A load's value is always in the unit the user sees, never the kilograms the
 * column stores — `load-units.ts` explains why that direction matters. The field
 * stays directly editable so a value the steppers cannot reach is still one tap
 * away.
 *
 * `type="text"` with a decimal keypad rather than `type="number"`: a number
 * input reports an empty value for anything half-typed, which is how a set can
 * end up recorded with no load while the box still shows one. The keyboard is
 * the same on a phone; only the value semantics differ. That is also why this
 * is not the shared `Stepper` control, whose value is a number.
 */
function NumberCell({
  column,
  label,
  testId,
  value,
  step,
  onChange,
  disabled,
}: {
  column: "w" | "r";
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
    <div className={`stp ${column}`}>
      <button
        type="button"
        aria-label={`${label} down`}
        data-testid={`${testId}-down`}
        disabled={disabled}
        onClick={() => move(-1)}
      >
        <Icon name="minus" />
      </button>
      <span className="val">
        <input
          className="num"
          type="text"
          inputMode="decimal"
          aria-label={label}
          data-testid={testId}
          disabled={disabled}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      </span>
      <button
        type="button"
        aria-label={`${label} up`}
        data-testid={`${testId}-up`}
        disabled={disabled}
        onClick={() => move(1)}
      >
        <Icon name="plus" />
      </button>
    </div>
  );
}

/**
 * The effort stepper: RIR by ones or RPE by halves, clamped to its scale, so
 * the profile's own scale is the only one a row can record on.
 */
function EffortCell({
  setId,
  scale,
  value,
  onChange,
  disabled,
}: {
  setId: string;
  scale: EffortScale;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  const range = EFFORT_RANGES[scale];
  const label = scale.toUpperCase();

  const move = (direction: 1 | -1): void => {
    const from = nullableNumber(value);
    const next =
      from === null
        ? range.typical
        : Math.min(range.max, Math.max(range.min, from + direction * range.step));
    onChange(formatLoad(next));
  };

  return (
    <div className="stp eff">
      <button
        type="button"
        aria-label={`${label} down`}
        data-testid={`set-effort-${setId}-down`}
        disabled={disabled}
        onClick={() => move(-1)}
      >
        <Icon name="minus" />
      </button>
      <span className="val">
        <input
          className="num"
          type="text"
          inputMode="decimal"
          aria-label={label}
          placeholder="—"
          data-testid={`set-effort-${setId}`}
          disabled={disabled}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      </span>
      <button
        type="button"
        aria-label={`${label} up`}
        data-testid={`set-effort-${setId}-up`}
        disabled={disabled}
        onClick={() => move(1)}
      >
        <Icon name="plus" />
      </button>
    </div>
  );
}
