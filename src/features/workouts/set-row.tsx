"use client";

import type { Feel } from "@/domain/progression/effort";
import type { TargetSet } from "@/domain/workouts/exercise-target-snapshot";

import { useEffect, useRef, useState } from "react";

import { Icon } from "@/components/icon";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { NO_DEVICE_STORAGE_MESSAGE } from "@/features/today/use-start-today";
import { openConfirm } from "@/features/ui/confirm-sheet";
import { toast } from "@/features/ui/sheet-store";
import { FeelTaps, FeelWord } from "@/features/workouts/feel-taps";
import {
  completeSet,
  editSet,
  editSetFeel,
  uncompleteSet,
} from "@/features/workouts/set-operations";
import { activeAccount } from "@/lib/auth/active-account";
import { nullableNumber } from "@/lib/forms/numbers";
import { accountStillCurrent } from "@/lib/query/account-fetch";
import { unlockRestCue } from "@/lib/workouts/rest-cue";
import {
  formatLoad,
  loadIncrement,
  toKilograms,
  type EntryUnit,
  type UnitSystem,
} from "@/lib/workouts/load-units";
import { variantHasField, type SetVariant } from "@/lib/workouts/modality";
import { feelOfSet, lastSetLabel, lastSetText } from "@/lib/workouts/set-summary";
import {
  emptyEntry,
  entryDiffers,
  entryIsBlank,
  isMeasured,
  MEASURED_FIELDS,
  previousSetFor,
  setEntryFor,
  type MeasuredField,
  type SetEntry,
} from "@/lib/workouts/set-entry";
import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";

/**
 * One set as a line of the exercise's log: its number, a cell for every
 * measurement its modality poses, and the check that records it.
 *
 * `modality.ts` decides which cells a line has; this renders that list, so a
 * plank never shows a load and a row machine never shows reps (PRODUCT_SPEC
 * §9), and there is one write path rather than one per modality.
 *
 * Where the modality takes an effort rating, a ticked line can carry "How did
 * it feel?" under it: Hard, Right or Easy, one `edit_set` per tap. Which line
 * shows its taps is the card's call (the newest tick, or one the lifter
 * reopened); every other rated line shows just its word.
 *
 * The next set still to do is "open": outlined in the now colour, with large
 * −/+ steppers for its weight and reps side by side directly under it. Every
 * line keeps its cells as typed boxes, so any set can be corrected in place
 * with a tap, and a value the steppers cannot reach is still one tap away; the
 * keyboard opens only when a cell is tapped.
 *
 * Every write goes through the queue (OFFLINE_SYNC.md §4): await the durable
 * write, refresh the engine's view of the queue, then nudge the drain. The line
 * says nothing about sync itself: the workout header says it once for the whole
 * workout, from the same queue (§8).
 */

type SetLog = SnapshotActiveSessionPayload["exerciseLogs"][number]["setLogs"][number];
type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];

/**
 * Each cell's accessible name. Loads carry the user's unit; distance, speed
 * and incline carry the column's own, since `load-units.ts` converts kilograms
 * and pounds only.
 */
export const FIELD_LABELS: Record<MeasuredField, (unit: EntryUnit) => string> = {
  load: (unit) => `Load (${unit})`,
  addedLoad: (unit) => `Added (${unit})`,
  assistedLoad: (unit) => `Assist (${unit})`,
  reps: () => "Reps",
  duration: () => "Duration (s)",
  distance: () => "Distance (m)",
  speed: () => "Speed (km/h)",
  incline: () => "Incline (%)",
};

/** The short column heading over each cell, narrow enough for three abreast. */
export const FIELD_HEADINGS: Record<MeasuredField, (unit: EntryUnit) => string> = {
  load: (unit) => unit,
  addedLoad: (unit) => `+${unit}`,
  assistedLoad: (unit) => `−${unit}`,
  reps: () => "Reps",
  duration: () => "Sec",
  distance: () => "m",
  speed: () => "km/h",
  incline: () => "%",
};

/**
 * How long after a set is ticked a second tap on it is ignored. A thumb on a
 * phone lands twice well inside this; a lifter changing their mind does not.
 */
export const DOUBLE_TAP_GUARD_MS = 1000;

/**
 * The measurements that get big −/+ buttons: a set's first two (its weight and
 * reps, or whatever stands in for them). Speed and incline are typed.
 */
function steppedFields(variant: SetVariant): MeasuredField[] {
  return variant.fields
    .filter(
      (field): field is MeasuredField =>
        isMeasured(field) && field !== "speed" && field !== "incline",
    )
    .slice(0, 2);
}

/**
 * How far one press of the stepper moves each measurement: the smallest change
 * worth a press on a phone, not the finest the column stores.
 */
const STEP_SIZES: Record<MeasuredField, (loadStep: number) => number> = {
  load: (loadStep) => loadStep,
  addedLoad: (loadStep) => loadStep,
  assistedLoad: (loadStep) => loadStep,
  reps: () => 1,
  duration: () => 5,
  distance: () => 10,
  speed: () => 0.5,
  incline: () => 0.5,
};

/**
 * The width class a field's cell takes: `w` for the loads, `r` for the other
 * measurements. The card's column heading uses the same classes, so the two
 * stay aligned.
 */
export function columnFor(field: MeasuredField): "w" | "r" {
  if (field === "load" || field === "addedLoad" || field === "assistedLoad") return "w";
  return "r";
}

const SIDE_MARKS = { both: "", left: "L", right: "R" } as const;
const SIDE_WORDS = { both: "", left: " left", right: " right" } as const;

/**
 * The duration a Stop on the work timer produced, for the set it was timing.
 *
 * `stoppedAtMs` belongs to the identity: a hold restarted after a fumbled first
 * attempt is timed twice, and without the instant the second stop would look
 * like the first and the duration cell would not update.
 */
export type StoppedWork = {
  setId: string;
  stoppedAtMs: number;
  durationSeconds: number;
  /** "Stop and complete set": the row records the set with this duration too. */
  complete: boolean;
};

/** The cells' text exactly as typed; numbers are parsed only when a write is built. */
type Draft = Record<MeasuredField, string>;

function toDraft(entry: SetEntry): Draft {
  const draft = {} as Draft;
  for (const field of MEASURED_FIELDS) {
    const value = entry[field];
    draft[field] = value === null ? "" : formatLoad(value);
  }
  return draft;
}

/**
 * The typed text as an entry. `nullableNumber` answers null for an empty cell
 * and for a half-typed number such as `135.`, so neither can be recorded as a
 * value the user did not mean.
 */
function toEntry(draft: Draft): SetEntry {
  const entry = emptyEntry();
  for (const field of MEASURED_FIELDS) {
    entry[field] = nullableNumber(draft[field]);
  }
  return entry;
}

/** A measurement one step up or down, never below zero. Only offered once the cell has a value. */
function stepped(text: string, size: number, direction: 1 | -1): string {
  const from = nullableNumber(text) ?? 0;
  return formatLoad(Math.max(0, Math.round((from + direction * size) * 100) / 100));
}

/** `addedLoad` reads as `added-load` in a test id, as it does across the app. */
function fieldTestId(field: MeasuredField): string {
  return field.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

export function SetRow({
  set,
  siblings,
  target,
  planned,
  variant,
  compact,
  sessionId,
  exerciseName,
  unitSystem,
  unit,
  bodyweightKg,
  recordThresholdKg,
  timing,
  stoppedWork,
  onStartWork,
  onStopWork,
  open = false,
  feelOpen = false,
  feelFocus = false,
  onFeelOpen,
}: {
  set: SetLog;
  /** Every set of this exercise, so an empty set can carry the weight of the one before it. */
  siblings: readonly SetLog[];
  target?: TargetSet | null | undefined;
  planned: PlannedExercise | null;
  /** Which cells this modality poses — see `modality.ts`. */
  variant: SetVariant;
  /**
   * Whether the cells sit on one line under the card's shared heading (up to
   * three measurements) or wrap, each with its own label.
   */
  compact: boolean;
  sessionId: string;
  /** Named in the PR toast. */
  exerciseName: string;
  unitSystem: UnitSystem;
  unit: EntryUnit;
  bodyweightKg: number | null;
  /** The load to beat for a PR, in kilograms; null when there is no record to break. */
  recordThresholdKg: number | null;
  /** Whether the work timer is running for THIS set. */
  timing: boolean;
  /** The last Stop, when it timed this set. Null otherwise. */
  stoppedWork: StoppedWork | null;
  onStartWork: () => void;
  onStopWork: () => void;
  /** Whether this is the next set to do, which shows the steppers under it. */
  open?: boolean;
  /** Whether this ticked line shows its "How did it feel?" taps, not just its word. */
  feelOpen?: boolean;
  /**
   * Whether the taps opened because the lifter pressed this row's word, which
   * unmounted the word and its focus with it. A line a tick opened never takes
   * the focus.
   */
  feelFocus?: boolean;
  /** Asks the card to show this line's taps again. */
  onFeelOpen?: () => void;
}) {
  const { engine, db } = useSyncEngine();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const prefilled = setEntryFor({ set, siblings, planned, unit, target });
  /*
   * Last time's matching set, from the complete history only: an aggregated
   * one holds representatives, which the card says in words instead of a
   * column that would pass them off as this set's own.
   */
  const lastTime = lastSetText(
    previousSetFor(
      planned?.previousPerformance ?? null,
      set.setNumber,
      set.side,
      set.isWarmup,
    ),
    variant,
    unit,
  );

  /*
   * Text, not numbers: a number input reports nothing for `135.` while it
   * still shows `135.`, so a numeric state could record a set with no load
   * under a screen that shows one. It also keeps a re-render from rewriting
   * `135.10` to `135.1` under the cursor.
   */
  const [draft, setDraft] = useState<Draft>(() => toDraft(prefilled));
  const entry = toEntry(draft);

  /*
   * Re-seed the cells when what the set holds, or what it is seeded from,
   * changes underneath: a drain replacing the projection with server truth, a
   * completion landing, a refreshed prescription, the weight carried from a set
   * just checked above, a substitution that changed the modality. Keyed on the
   * values, so an unrelated re-render never throws away a number half-typed.
   *
   * The two keys are not equal in authority. What the set HOLDS changing is
   * server truth and replaces every cell. What it is seeded from changing is
   * only a better guess, and a cell the user has typed in or stepped is theirs:
   * checking the set above must not wipe the weight already entered here.
   */
  const storedKey = [
    set.loadKg,
    set.addedLoadKg,
    set.assistedLoadKg,
    set.reps,
    set.durationSeconds,
    set.distanceM,
    set.speedKmh,
    set.inclinePct,
    set.completed,
    unit,
    variant.kind,
  ].join("|");
  const prefilledKey = MEASURED_FIELDS.map((field) => prefilled[field]).join("|");
  const seeded = useRef({ storedKey, prefilledKey });
  const touched = useRef(new Set<MeasuredField>());

  useEffect(() => {
    const last = seeded.current;
    if (last.storedKey === storedKey && last.prefilledKey === prefilledKey) return;
    seeded.current = { storedKey, prefilledKey };

    if (last.storedKey !== storedKey) {
      touched.current.clear();
      setDraft(toDraft(prefilled));
      return;
    }

    const fresh = toDraft(prefilled);
    setDraft((current) => {
      const next = { ...fresh };
      for (const field of touched.current) next[field] = current[field];
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storedKey, prefilledKey]);

  /*
   * A Stop on the work timer fills this set's duration. Adjusted during render,
   * as React prescribes for state that follows a prop, so the cell changes once
   * rather than showing the old value for a frame. Only the duration moves: a
   * cardio set's distance and speed are the user's own entries.
   */
  const stopKey = stoppedWork === null ? "" : String(stoppedWork.stoppedAtMs);
  const [appliedStopKey, setAppliedStopKey] = useState(stopKey);

  if (stopKey !== appliedStopKey) {
    setAppliedStopKey(stopKey);
    if (stoppedWork !== null) {
      const seconds = formatLoad(stoppedWork.durationSeconds);
      setDraft((current) => ({ ...current, duration: seconds }));
    }
  }

  /**
   * One durable write. The `busy` check is a re-entry guard as well as the
   * disabled state: two taps in one tick both read the old `busy`, and each
   * would file its own operation with its own id (§11).
   */
  async function write(
    action: (database: NonNullable<typeof db>) => Promise<unknown>,
    onStored?: () => void,
  ): Promise<void> {
    if (busy) return;

    // From the tap itself, before any await: the browser lets a page make
    // sound later only if the page made some noise of its own on a tap.
    unlockRestCue();

    if (db === null) {
      setError(NO_DEVICE_STORAGE_MESSAGE);
      return;
    }

    const account = activeAccount();
    setBusy(true);
    setError(null);

    try {
      // `editSet` answers false for an edit naming no field, which the schema
      // would reject. Said out loud: the tap was deliberate.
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

    // Re-read the queue before releasing the check, so the status shown next
    // comes from what the engine actually holds. Released whatever the read
    // does: the change is already on disk, and a read that throws must not
    // leave this row's check disabled.
    try {
      await engine?.refreshState();
    } catch {
      // The next queue read shows the change.
    } finally {
      setBusy(false);
    }
    if (!accountStillCurrent(account)) return;
    onStored?.();

    void engine?.triggerDrain();
  }

  /*
   * A completed set with cells that differ from what it holds is a correction
   * waiting for its tap. Nothing is filed per keystroke: history is never
   * silently modified, so an edit is a deliberate, ledgered act. Compared over
   * this modality's own fields only.
   */
  const dirty = set.completed && entryDiffers(entry, prefilled, variant);
  const loadStep = loadIncrement({ unitSystem });
  const timeable = variantHasField(variant, "duration");
  const checkState = set.completed ? (dirty ? "edit" : "done") : "todo";

  /** A PR is said once, from the entry just stored rather than the stale projection. */
  function announceRecord(recorded: SetEntry): void {
    if (recordThresholdKg === null || recorded.load === null) return;
    if (toKilograms(recorded.load, unit) <= recordThresholdKg) return;
    toast(`New PR: ${exerciseName} · ${formatLoad(recorded.load)} ${unit}`);
  }

  function store(recorded: SetEntry): void {
    const payload = {
      sessionId,
      setLogId: set.id,
      entry: recorded,
      unit,
      variant,
      bodyweightKg,
    };
    void write(
      (database) =>
        set.completed ? editSet(database, payload) : completeSet(database, payload),
      () => {
        if (!set.completed) announceRecord(recorded);
      },
    );
  }

  /**
   * Puts a tick back that was just taken back, with what the line held when it
   * was unticked (an untick keeps the measurements).
   */
  function tickAgain(recorded: SetEntry): void {
    void write((database) =>
      completeSet(database, {
        sessionId,
        setLogId: set.id,
        entry: recorded,
        unit,
        variant,
        bodyweightKg,
      }),
    );
  }

  /**
   * One tap, three meanings. On a line with nothing typed into it the tick asks
   * first, since a set recorded with nothing measured is rarely what the tap was
   * for; on a recorded line it takes the tick back.
   *
   * A tap on a line within a second of its tick is the first tap bouncing, not a
   * change of mind: the check stays enabled once the set is recorded, so a
   * double tap would otherwise file the tick and then its untick, and an unticked
   * set counts as a miss when the next weights are set. A real untick says so,
   * and offers the tick back.
   */
  function record(): void {
    if (checkState === "done") {
      if (set.completedAt !== null) {
        const age = Date.now() - Date.parse(set.completedAt);
        if (age >= 0 && age < DOUBLE_TAP_GUARD_MS) return;
      }

      const recorded = entry;
      void write(
        (database) => uncompleteSet(database, { sessionId, setLogId: set.id }),
        () =>
          toast("Set unticked", {
            label: "Tick again",
            run: () => tickAgain(recorded),
          }),
      );
      return;
    }

    if (!set.completed && entryIsBlank(entry, variant)) {
      openConfirm({
        title: "Complete with nothing logged?",
        body: "No numbers are filled in for this set. It will count as done with nothing recorded.",
        confirmLabel: "Complete anyway",
        cancelLabel: "Go back",
        testId: `empty-set-${set.id}`,
        onConfirm: () => store(entry),
      });
      return;
    }

    store(entry);
  }

  /*
   * "Stop and complete set" on the work timer: the duration is already in the
   * cell by the adjustment above, so the same render that carries it records
   * the set. Once per stop, whatever re-renders follow.
   */
  const completedStop = useRef("");
  useEffect(() => {
    if (stoppedWork === null || !stoppedWork.complete || set.completed) return;
    if (completedStop.current === stopKey) return;
    completedStop.current = stopKey;
    store(entry);
    // `store` and `entry` are of the render that carried the stop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stopKey]);

  // Always read the current draft: a load and reps are entered in succession,
  // and a captured draft would let the second entry revert the first.
  const update = (field: MeasuredField, value: string): void => {
    touched.current.add(field);
    setDraft((current) => ({ ...current, [field]: value }));
  };

  const labelFor = (field: MeasuredField): string => FIELD_LABELS[field](unit);
  const testIdFor = (field: MeasuredField): string =>
    `set-${fieldTestId(field)}-${set.id}`;
  const move = (field: MeasuredField, direction: 1 | -1): void =>
    update(field, stepped(draft[field], STEP_SIZES[field](loadStep), direction));

  const steppers = steppedFields(variant);
  const fields = variant.fields.filter(isMeasured);
  /*
   * How the set felt is asked only where the modality records an effort, and
   * only once a working set is ticked: the engine ignores warm-ups, so they
   * ask nothing. The taps are the one place a rating is filed:
   * the cells above never carry one, so ticking a set rates nothing.
   */
  const asksFeel = variantHasField(variant, "effort") && set.completed && !set.isWarmup;
  const feel = feelOfSet(set);
  function pickFeel(next: Feel): void {
    // An edit that changes nothing is not filed, and a tap never clears.
    if (next === feel) return;
    void write((database) =>
      editSetFeel(database, { sessionId, setLogId: set.id, feel: next }),
    );
  }
  const side = SIDE_MARKS[set.side];
  // Every control on the line reads as "Reps", "Complete", "Load up"; the
  // description says which exercise and which set, so a screen reader moving
  // through a page of identical lines knows where it is.
  const aboutId = `set-about-${set.id}`;

  return (
    <li
      className="nx-set"
      data-open={open ? "true" : "false"}
      data-testid={`set-row-${set.id}`}
      data-completed={set.completed ? "true" : "false"}
      data-variant={variant.kind}
      data-side={set.side}
    >
      <span id={aboutId} hidden>
        {exerciseName}, set {set.setNumber}
        {SIDE_WORDS[set.side]}
      </span>
      <div className="nx-set-line" data-wrap={compact ? undefined : "true"}>
        <span className="nx-set-n">
          {set.setNumber}
          {side ? (
            <span className="nx-set-side" data-testid={`set-side-${set.id}`}>
              {side}
            </span>
          ) : null}
        </span>

        {/* Said on the line's own columns while they share the heading above. */}
        {compact ? (
          <span
            className="nx-set-last tabular-nums"
            role="img"
            aria-label={lastSetLabel(lastTime, unit)}
            data-testid={`set-last-${set.id}`}
          >
            {lastTime ?? "—"}
          </span>
        ) : null}

        <span className="nx-set-cells">
          {fields.map((field) => (
            <span key={field} className="nx-set-cell" data-col={columnFor(field)}>
              {compact ? null : (
                <span className="nx-set-cell-label" aria-hidden="true">
                  {labelFor(field)}
                </span>
              )}
              <input
                className="nx-set-input tabular-nums"
                type="text"
                inputMode="decimal"
                aria-label={labelFor(field)}
                aria-describedby={aboutId}
                placeholder="—"
                data-testid={testIdFor(field)}
                disabled={busy}
                value={draft[field]}
                onChange={(event) => update(field, event.target.value)}
              />
            </span>
          ))}
        </span>

        {/*
          Only where the modality measures time, and only while the set is still
          ahead: on a recorded set a started timer would be derived straight
          back to nothing. A spacer keeps a done line's check in its column.
        */}
        {timeable && !set.completed ? (
          <button
            type="button"
            className="nx-set-go"
            data-timing={timing ? "true" : "false"}
            data-testid={`work-toggle-${set.id}`}
            aria-describedby={aboutId}
            onClick={() => (timing ? onStopWork() : onStartWork())}
          >
            <Icon name={timing ? "pause" : "play"} />
            <span className="sr-only">{timing ? "Stop" : "Start"}</span>
          </button>
        ) : timeable ? (
          <span className="nx-set-go" aria-hidden="true" />
        ) : null}

        {/* One check, three states: record the set, save a correction, or done (a tap undoes it). */}
        <button
          type="button"
          className="nx-check nx-set-check"
          data-state={checkState}
          data-testid={`complete-set-${set.id}`}
          aria-describedby={aboutId}
          // The visible word stays "Done"; a screen reader is also told a tap undoes it.
          aria-label={checkState === "done" ? "Done, tap to undo" : undefined}
          disabled={busy}
          onClick={record}
        >
          <span className="nx-check-box" aria-hidden="true">
            <Icon name={dirty ? "pencil" : "check"} />
          </span>
          <span className="sr-only">
            {checkState === "todo"
              ? "Complete"
              : checkState === "edit"
                ? "Update"
                : "Done"}
          </span>
        </button>
      </div>

      {/*
        Weight and reps side by side, under the open line only, so choosing a
        field never needs a focused input. Every set's buttons stay mounted so a
        closed line keeps its controls in the tree; `hidden` takes the others out
        of sight and out of the tab order. A measured cell with nothing in it has
        nothing to step from, so its stepper waits for a value instead of
        inventing one from zero.
      */}
      <div className="nx-set-drawer" hidden={!open}>
        {steppers.map((field) => (
          <div key={field} className="nx-stepper" hidden={draft[field] === ""}>
            <button
              type="button"
              aria-label={`${labelFor(field)} down`}
              data-testid={`${testIdFor(field)}-down`}
              aria-describedby={aboutId}
              disabled={busy}
              onClick={() => move(field, -1)}
            >
              <Icon name="minus" />
            </button>
            <span className="nx-set-what" aria-hidden="true">
              {FIELD_HEADINGS[field](unit)}
            </span>
            <button
              type="button"
              aria-label={`${labelFor(field)} up`}
              data-testid={`${testIdFor(field)}-up`}
              aria-describedby={aboutId}
              disabled={busy}
              onClick={() => move(field, 1)}
            >
              <Icon name="plus" />
            </button>
          </div>
        ))}
      </div>

      {asksFeel && feelOpen ? (
        <FeelTaps
          setId={set.id}
          aboutId={aboutId}
          value={feel}
          disabled={busy}
          focusOnOpen={feelFocus}
          onPick={pickFeel}
        />
      ) : asksFeel && feel !== null ? (
        <FeelWord
          setId={set.id}
          aboutId={aboutId}
          feel={feel}
          onOpen={() => onFeelOpen?.()}
        />
      ) : null}

      {error ? (
        <p
          role="alert"
          className="nx-set-note nx-set-error"
          data-testid={`set-error-${set.id}`}
        >
          {error}
        </p>
      ) : null}
    </li>
  );
}
