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
 * One set as a line of the exercise's log: its number, a cell for every
 * measurement its modality poses, and the check that records it.
 *
 * `modality.ts` decides which cells a line has; this renders that list, so a
 * plank never shows a load and a row machine never shows reps (PRODUCT_SPEC
 * §9), and there is one write path rather than one per modality.
 *
 * The set the user is on is "open": outlined in the now colour, with a large
 * −/+ stepper directly under it for whichever of its cells was last touched.
 * Every line keeps its cells as typed boxes, so any set can be corrected in
 * place and a value the stepper cannot reach is still one tap away.
 *
 * Every write goes through the queue (OFFLINE_SYNC.md §4): await the durable
 * write, refresh the engine's view of the queue, then nudge the drain. What the
 * line says about a set's sync is `deriveSyncStatus` over the operations that
 * name it — the same function the Today badge uses (§8) — so the two can never
 * disagree about the same work.
 */

type SetLog = SnapshotActiveSessionPayload["exerciseLogs"][number]["setLogs"][number];
type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];
type MeasuredField = Exclude<SetField, "effort">;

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
 * measurements, `eff` for the narrow effort cell. The card's column heading
 * uses the same classes, so the two stay aligned.
 */
export function columnFor(field: SetField): "w" | "r" | "eff" {
  if (field === "effort") return "eff";
  if (field === "load" || field === "addedLoad" || field === "assistedLoad") return "w";
  return "r";
}

/**
 * The two effort scales. RIR stops at five because nobody estimates further
 * from failure than that; RPE runs 6 to 10 by halves. Stepping an empty cell
 * lands on a typical working effort in either direction, because the scales
 * run opposite ways and "up from nothing" would otherwise mean the easiest RPE
 * or a set taken to failure.
 */
const EFFORT_SCALES: Record<
  EffortScale,
  { min: number; max: number; step: number; typical: number }
> = {
  rir: { min: 0, max: 5, step: 1, typical: 2 },
  rpe: { min: 6, max: 10, step: 0.5, typical: 8 },
};

/** An empty effort cell is no claim at all, so only a typed value can be off the scale. */
function onScale(value: number | null, scale: EffortScale): boolean {
  if (value === null) return true;
  const { min, max } = EFFORT_SCALES[scale];
  return value >= min && value <= max;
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
};

/** The cells' text exactly as typed; numbers are parsed only when a write is built. */
type Draft = Record<SetField, string>;

function toDraft(entry: SetEntry): Draft {
  const draft = {} as Draft;
  for (const field of SET_FIELDS) {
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
  for (const field of SET_FIELDS) {
    entry[field] = nullableNumber(draft[field]);
  }
  return entry;
}

/** A measurement one step up or down, never below zero. Only offered once the cell has a value. */
function stepped(text: string, size: number, direction: 1 | -1): string {
  const from = nullableNumber(text) ?? 0;
  return formatLoad(Math.max(0, Math.round((from + direction * size) * 100) / 100));
}

/** An effort one step along its scale, clamped to it; an empty cell starts at the typical effort. */
function steppedEffort(text: string, scale: EffortScale, direction: 1 | -1): string {
  const { min, max, step, typical } = EFFORT_SCALES[scale];
  const from = nullableNumber(text);
  const next =
    from === null ? typical : Math.min(max, Math.max(min, from + direction * step));
  return formatLoad(next);
}

/** `addedLoad` reads as `added-load` in a test id, as it does across the app. */
function fieldTestId(field: SetField): string {
  return field.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

/** The stepper starts on reps when the set has them: the load usually arrives prescribed. */
function initialField(variant: SetVariant): SetField {
  return variantHasField(variant, "reps") ? "reps" : (variant.fields[0] ?? "reps");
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
  open = false,
  onOpen,
  onRecorded,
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
  /** Every queued operation; the line picks out the ones naming this set. */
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
  /** Whether this is the set the user is on, which shows the stepper under it. */
  open?: boolean;
  /** Called when the user moves into this line, to make it the open one. */
  onOpen?: () => void;
  /** Called once a completion or a correction of this set is stored. */
  onRecorded?: () => void;
}) {
  const { engine, db, state } = useSyncEngine();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stepping, setStepping] = useState<SetField>(() => initialField(variant));

  const prefilled = setEntryFor({ set, siblings, planned, unit, effortScale, target });
  const plannedSet = plannedSetFor(planned?.plannedSets, set.setNumber);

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
    set.rir,
    set.rpe,
    set.completed,
    unit,
    effortScale,
    variant.kind,
  ].join("|");
  const prefilledKey = SET_FIELDS.map((field) => prefilled[field]).join("|");
  const seeded = useRef({ storedKey, prefilledKey });
  const touched = useRef(new Set<SetField>());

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

  const setOps = ops.filter((op) => op.entityId === set.id);
  const status = deriveSyncStatus({ ops: setOps, reachable: state.reachable });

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

    if (db === null) {
      setError("This device cannot store a set offline.");
      return;
    }

    // A typed effort never went through the stepper's clamp, and the operation
    // schema is looser than either scale.
    if (!onScale(entry.effort, effortScale)) {
      const { min, max } = EFFORT_SCALES[effortScale];
      setError(
        `${effortScale.toUpperCase()} runs ${formatLoad(min)} to ${formatLoad(max)}.`,
      );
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
    // comes from what the engine actually holds.
    await engine?.refreshState();
    setBusy(false);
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
  function announceRecord(): void {
    if (recordThresholdKg === null || entry.load === null) return;
    if (toKilograms(entry.load, unit) <= recordThresholdKg) return;
    toast(`New PR: ${exerciseName} · ${formatLoad(entry.load)} ${unit}`);
  }

  function record(): void {
    const payload = {
      sessionId,
      setLogId: set.id,
      entry,
      unit,
      effortScale,
      variant,
      bodyweightKg,
    };
    void write(
      (database) =>
        set.completed ? editSet(database, payload) : completeSet(database, payload),
      () => {
        if (!set.completed) announceRecord();
        onRecorded?.();
      },
    );
  }

  // Always read the current draft: a load and reps are entered in succession,
  // and a captured draft would let the second entry revert the first.
  const update = (field: SetField, value: string): void => {
    touched.current.add(field);
    setDraft((current) => ({ ...current, [field]: value }));
  };

  const labelFor = (field: SetField): string =>
    field === "effort" ? effortScale.toUpperCase() : FIELD_LABELS[field](unit);
  const testIdFor = (field: SetField): string =>
    field === "effort" ? `set-effort-${set.id}` : `set-${fieldTestId(field)}-${set.id}`;
  const move = (field: SetField, direction: 1 | -1): void =>
    update(
      field,
      field === "effort"
        ? steppedEffort(draft.effort, effortScale, direction)
        : stepped(draft[field], STEP_SIZES[field](loadStep), direction),
    );

  const shownField = variantHasField(variant, stepping)
    ? stepping
    : initialField(variant);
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
      onFocus={onOpen}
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

        <span className="nx-set-cells">
          {variant.fields.map((field) => (
            <span
              key={field}
              className="nx-set-cell"
              data-col={columnFor(field)}
              data-stepping={open && field === shownField ? "true" : undefined}
            >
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
                onFocus={() => setStepping(field)}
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

        {/* One check, three states: record the set, save a correction, or done. */}
        <button
          type="button"
          className="nx-check nx-set-check"
          data-state={checkState}
          data-testid={`complete-set-${set.id}`}
          aria-describedby={aboutId}
          disabled={busy || checkState === "done"}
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

      {plannedSet &&
      variantHasField(variant, plannedSet.reps === null ? "duration" : "reps") ? (
        <p className="nx-set-note" data-testid={`planned-set-${set.id}`}>
          Planned {plannedSet.role === "warmup" ? "warm-up" : "working set"}:{" "}
          {plannedSet.reps === null
            ? `${plannedSet.durationSeconds} seconds`
            : `${plannedSet.reps} reps`}
          {plannedSet.tempo
            ? ` · Tempo ${plannedSet.tempo} (lower / pause / lift / pause)`
            : ""}
        </p>
      ) : null}

      {/*
        The stepper for the cell last touched, under the open line only. Every
        cell's buttons stay mounted so a closed line keeps its controls in the
        tree; `hidden` takes the others out of sight and out of the tab order.
        A measured cell with nothing in it has nothing to step from, so its
        stepper waits for a value instead of inventing one from zero.
      */}
      <div className="nx-set-drawer" hidden={!open}>
        {variant.fields.map((field) => (
          <div
            key={field}
            className="nx-stepper"
            hidden={field !== shownField || (field !== "effort" && draft[field] === "")}
          >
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
              {labelFor(field)} · set {set.setNumber}
              {SIDE_WORDS[set.side]}
              <b className="tabular-nums">{draft[field] || "—"}</b>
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

      {setOps.length > 0 ? (
        <span className="nx-set-note" data-testid={`set-sync-${set.id}`}>
          {SYNC_STATUS_LABELS[status]}
        </span>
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
