"use client";

import type { Feel } from "@/domain/progression/effort";
import {
  durationToConfirm,
  NO_TARGET_CEILING_SECONDS,
  type DurationQuestion,
} from "@/domain/workouts/duration-plausibility";
import type { TargetSet } from "@/domain/workouts/exercise-target-snapshot";
import {
  loadToConfirm,
  NO_HISTORY_CEILING_KG,
  todayBestKg,
  type LoadQuestion,
} from "@/domain/workouts/load-plausibility";

import { memo, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { Icon } from "@/components/icon";
import { Button } from "@/components/nx";
import { useSyncHandles } from "@/features/offline/sync-engine-provider";
import { NO_DEVICE_STORAGE_MESSAGE } from "@/features/today/use-start-today";
import { openConfirm } from "@/features/ui/confirm-sheet";
import { dismissToastKey, openSheet, toast } from "@/features/ui/sheet-store";
import { FeelTaps, FeelWord } from "@/features/workouts/feel-taps";
import {
  clearPendingSetEdit,
  OnSheetClosed,
  pendingEditLabel,
  setPendingSetEdit,
} from "@/features/workouts/pending-set-edits";
import {
  completeSet,
  editSet,
  editSetFeel,
  uncompleteSet,
} from "@/features/workouts/set-operations";
import { SetStepperDrawer } from "@/features/workouts/set-row-drawer";
import {
  blankCells,
  choseRepsOnly,
  columnFor,
  FIELD_LABELS,
  fieldTestId,
  rememberRepsOnly,
  SIDE_MARKS,
  SIDE_WORDS,
  stepped,
  STEP_SIZES,
  steppedFields,
  toDraft,
  toEntry,
  cellProblems,
  type Draft,
  type StoppedWork,
} from "@/features/workouts/set-row-fields";
import { activeAccount } from "@/lib/auth/active-account";
import { accountStillCurrent } from "@/lib/query/account-fetch";
import { unlockRestCue } from "@/lib/workouts/rest-cue";
import {
  formatLoad,
  fromKilograms,
  loadIncrement,
  toKilograms,
  type EntryUnit,
  type UnitSystem,
} from "@/lib/workouts/load-units";
import { variantHasField, type SetVariant } from "@/lib/workouts/modality";
import { feelOfSet, lastSetLabel, lastSetText } from "@/lib/workouts/set-summary";
import { formatElapsed } from "@/lib/workouts/workout-summary";
import {
  entryDiffers,
  entryIsBlank,
  isMeasured,
  MEASURED_FIELDS,
  previousSetFor,
  displayedTargetValues,
  setEntryFor,
  tickedSinceSwap,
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
 * How long after a set is ticked a second tap on it is ignored. A thumb on a
 * phone lands twice well inside this; a lifter changing their mind does not.
 */
export const DOUBLE_TAP_GUARD_MS = 1000;

/** Names the "Tick again" offer for one set, so it can be found and withdrawn. */
export function setUntickToastKey(setId: string): string {
  return `set-untick:${setId}`;
}

/**
 * The question a load that looks like a slipped digit asks, in the unit it was
 * typed in, naming what it was compared with in that unit too.
 */
function loadQuestionCopy(
  question: LoadQuestion,
  unit: EntryUnit,
): { title: string; body: string; confirmLabel: string } {
  const inUnit = (kg: number) => `${formatLoad(fromKilograms(kg, unit))} ${unit}`;
  const amount = `${formatLoad(question.value)} ${unit}${
    question.field === "addedLoad" ? " added" : ""
  }`;
  const compared =
    question.comparison.kind === "history"
      ? `That is more than twice ${inUnit(question.comparison.referenceKg)}, the heaviest you logged for this exercise last time or today.`
      : `That is over ${inUnit(NO_HISTORY_CEILING_KG)}, and this device has no earlier workout of this exercise to compare it with.`;

  return {
    title: `Is ${amount} right?`,
    body: `${compared} Check for a slipped digit before saving.`,
    confirmLabel: `Save ${amount}`,
  };
}

/**
 * The question a time far past the set's target asks: most often a work timer
 * left running after the hold was done.
 */
function durationQuestionCopy(question: DurationQuestion): {
  title: string;
  body: string;
} {
  const compared =
    question.comparison.kind === "target"
      ? `That is more than twice this set's ${formatElapsed(question.comparison.targetSeconds)} target.`
      : `That is over ${formatElapsed(NO_TARGET_CEILING_SECONDS)}, and this set has no target time to compare it with.`;

  return {
    title: `That's ${formatElapsed(question.seconds)}. Keep it?`,
    body: `${compared} Check the timer was not left running before saving.`,
  };
}

export const SetRow = memo(function SetRow({
  set,
  siblings,
  target,
  siblingTargets,
  carryAfterMs = null,
  exerciseId,
  planned,
  variant,
  compact,
  sessionId,
  exerciseName,
  unitSystem,
  unit,
  bodyweightKg,
  takesLoad = false,
  recordThresholdKg,
  loadHistoryKg,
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
  /** The targets captured for every set of this exercise, for the carry rule. */
  siblingTargets?: readonly TargetSet[] | undefined;
  /** Only a set checked after this moment carries its weight; see `carryAfterFor`. */
  carryAfterMs?: number | null;
  /**
   * The exercise now performed in this slot, so a swap clears a number typed or
   * stepped on a set not yet ticked (it was meant for the other exercise) and
   * asks the weightless-set question again.
   */
  exerciseId: string;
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
  /**
   * The exercise is moved against an external load (the snapshot's
   * `takesLoad`), so a set of it with reps and no weight asks first and an
   * empty weight cell says what it is waiting for. False when the snapshot
   * cannot say, which asks nothing.
   */
  takesLoad?: boolean;
  /** The load to beat for a PR, in kilograms; null when there is no record to break. */
  recordThresholdKg: number | null;
  /**
   * Last session's best load in this slot, in kilograms, when it was this
   * exercise (`slotHistoryKg`); null when the device holds none, which holds a
   * load to the fixed ceiling instead.
   */
  loadHistoryKg: number | null;
  /** Whether the work timer is running for THIS set. */
  timing: boolean;
  /** The last Stop, when it timed this set. Null otherwise. */
  stoppedWork: StoppedWork | null;
  /** Takes the set's id so one function serves every row of the card. */
  onStartWork: (setId: string) => void;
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
  onFeelOpen?: (setId: string) => void;
}) {
  const { engine, db } = useSyncHandles();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /*
   * A save refused because a cell cannot be stored: what the refusal said,
   * for screen readers to hear once, or null once a cell has changed since.
   * The marks and the visible message follow the cells themselves while a
   * refusal stands (`shownProblems`), so they stay until the cells are valid.
   */
  const [refusal, setRefusal] = useState<{ said: string | null; count: number } | null>(
    null,
  );

  const prefilled = setEntryFor({
    set,
    siblings,
    siblingTargets,
    carryAfterMs,
    planned,
    unit,
    target,
  });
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
   * A swap is the exception: a number typed for the old exercise is not the
   * new one's, so the exercise is part of what an unticked set holds. A ticked
   * set keeps a correction in progress, which is still about its own numbers.
   */
  const storedKey = [
    set.completed ? "" : exerciseId,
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
  /** A time the lifter kept at the long-time question, which is not asked again. */
  const keptDuration = useRef<number | null>(null);
  /** The weight cell, which "Add weight" opens with the number pad. */
  const loadInput = useRef<HTMLInputElement>(null);
  const touched = useRef(new Set<MeasuredField>());
  /*
   * The cells as a save of them last wrote them to the queue, until the
   * stored set reads back. Till then the row still looks edited, and a
   * correction it has written is not offered to an exit again, or a later
   * Apply would queue it twice. Only a save that carries the cells sets it: a
   * feel tap or an untick writes none of them, and a correction typed before
   * it is still the lifter's to apply. Forgotten once the stored set changes,
   * so cells typed again after that are offered again.
   */
  const written = useRef<string | null>(null);

  useEffect(() => {
    const last = seeded.current;
    if (last.storedKey === storedKey && last.prefilledKey === prefilledKey) return;
    seeded.current = { storedKey, prefilledKey };

    if (last.storedKey !== storedKey) {
      written.current = null;
      // A stored time is settled by the set itself; a swap's time is new.
      keptDuration.current = null;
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
    /** The cells this write stores, for a write that carries them (`written`). */
    cells?: string,
  ): Promise<boolean> {
    if (busy) return false;

    // From the tap itself, before any await: the browser lets a page make
    // sound later only if the page made some noise of its own on a tap.
    unlockRestCue();

    if (db === null) {
      setError(NO_DEVICE_STORAGE_MESSAGE);
      return false;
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
        return false;
      }
    } catch {
      setError("This device could not store that set. Nothing was recorded.");
      setBusy(false);
      return false;
    }
    if (cells !== undefined) written.current = cells;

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
    if (!accountStillCurrent(account)) return true;
    onStored?.();

    void engine?.triggerDrain();
    return true;
  }

  /*
   * A completed set with cells that differ from what it holds is a correction
   * waiting for its tap. Nothing is filed per keystroke: history is never
   * silently modified, so an edit is a deliberate, ledgered act. Compared over
   * this modality's own fields only.
   *
   * A cell holding text that is not a number counts too, even where the set
   * holds nothing for it: read as no value it would match, and a tap would
   * take the tick back and an exit leave without a word, dropping what was
   * typed. As a correction it reaches the refusal that says what to fix.
   */
  const fields = variant.fields.filter(isMeasured);
  const problems = cellProblems(draft, fields, unit);
  // Gone once every cell can be stored, however that came about: typed right,
  // put back to the stored values, or reset by a stored set that changed.
  if (refusal !== null && problems.length === 0) setRefusal(null);
  const shownProblems = refusal === null ? [] : problems;
  const problemIdFor = (field: MeasuredField): string => `set-error-${set.id}-${field}`;
  const draftKey = MEASURED_FIELDS.map((field) => draft[field]).join("|");
  const dirty =
    set.completed && (entryDiffers(entry, prefilled, variant) || problems.length > 0);
  const loadStep = loadIncrement({ unitSystem });
  const timeable = variantHasField(variant, "duration");
  const checkState = set.completed ? (dirty ? "edit" : "done") : "todo";

  const untickToastKey = setUntickToastKey(set.id);

  /** A PR is said once, from the entry just stored rather than the stale projection. */
  function announceRecord(recorded: SetEntry): void {
    if (recordThresholdKg === null || recorded.load === null) return;
    if (toKilograms(recorded.load, unit) <= recordThresholdKg) return;
    toast(`New PR: ${exerciseName} · ${formatLoad(recorded.load)} ${unit}`);
  }

  function store(recorded: SetEntry): Promise<boolean> {
    // A tick by hand leaves nothing for an earlier "Tick again" to put back,
    // and it could be waiting its turn behind other toasts.
    if (!set.completed) dismissToastKey(untickToastKey);
    const payload = {
      sessionId,
      setLogId: set.id,
      entry: recorded,
      stored: set,
      // Only a cell left blank clears what the set holds.
      blank: blankCells(draft, variant.fields.filter(isMeasured)),
      unit,
      variant,
      bodyweightKg,
    };
    return write(
      (database) =>
        set.completed ? editSet(database, payload) : completeSet(database, payload),
      () => {
        if (!set.completed) announceRecord(recorded);
      },
      draftKey,
    );
  }

  /**
   * Refuses a save while a cell holds what a set cannot: text that is not a
   * number ("60..5", "60 kg"), or a number outside the cell's limits (a
   * negative weight, half a rep). Stored as nothing the text would erase the
   * value the set holds, and a number out of range would fail in the queue as
   * if the device were at fault; said on the line, it is the lifter's to fix.
   * True when it refused.
   */
  function refusedProblem(): boolean {
    if (problems.length === 0) return false;
    setError(null);
    setRefusal((last) => ({
      said: problems.map((cell) => cell.problem).join(" "),
      count: (last?.count ?? 0) + 1,
    }));
    return true;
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
        stored: set,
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
   * A load that looks like a slipped digit asks first too, on a first tick and
   * on a correction alike (`load-plausibility.ts`). Confirming saves it as
   * typed; changing it leaves the line as it was, with nothing saved. Nothing is
   * remembered, so the same load typed again asks again.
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
            key: untickToastKey,
            run: () => tickAgain(recorded),
          }),
      );
      return;
    }

    if (refusedProblem()) return;

    if (!set.completed && entryIsBlank(entry, variant)) {
      openConfirm({
        title: "Complete with nothing logged?",
        body: "No numbers are filled in for this set. It will count as done with nothing recorded.",
        confirmLabel: "Complete anyway",
        cancelLabel: "Go back",
        testId: `empty-set-${set.id}`,
        onConfirm: () => void store(entry),
      });
      return;
    }

    if (!set.completed && missingWeight(entry)) {
      askForWeight(entry);
      return;
    }

    void checkThenStore(entry);
  }

  /**
   * A loaded lift with reps (or a time) and no weight: worth a question before
   * it is saved, because the progression engine builds the next targets from
   * it. Never for an assisted or bodyweight row, which has no weight cell, and
   * not again for an exercise whose lifter already chose to log reps only.
   */
  function missingWeight(recorded: SetEntry): boolean {
    return (
      takesLoad &&
      variant.kind !== "assisted" &&
      variantHasField(variant, "load") &&
      recorded.load === null &&
      (recorded.reps !== null || recorded.duration !== null) &&
      !choseRepsOnly(sessionId, set.exerciseLogId, exerciseId)
    );
  }

  /**
   * "Log this set with no weight?" Adding the weight is the filled, focused
   * answer and opens the weight cell with the number pad; nothing is guessed
   * for it. Logging reps only saves the set as typed and is remembered for
   * this exercise for the rest of the workout.
   */
  function askForWeight(recorded: SetEntry): void {
    openSheet(
      (close) => (
        <div className="grid gap-4" data-testid={`no-weight-${set.id}`}>
          <div>
            <h3>Log this set with no weight?</h3>
            <p className="text-[length:var(--nx-fs-secondary)] leading-normal text-nx-muted">
              {exerciseName} is done with a weight. Without one, this set gives your
              next targets nothing to build on.
            </p>
          </div>
          <div className="grid gap-2">
            <Button
              variant="primary"
              className="w-full"
              data-autofocus
              data-testid={`no-weight-${set.id}-add`}
              onClick={() => {
                // Closed first and at once, so the sheet's own focus return
                // lands before the weight cell takes the focus: called inside
                // the tap, the phone opens its number pad for it.
                flushSync(close);
                loadInput.current?.focus();
              }}
            >
              Add weight
            </Button>
            <Button
              variant="ghost"
              className="w-full"
              data-testid={`no-weight-${set.id}-reps-only`}
              onClick={() => {
                close();
                rememberRepsOnly(sessionId, set.exerciseLogId, exerciseId);
                void store(recorded);
              }}
            >
              Log reps only
            </Button>
          </div>
        </div>
      ),
      { kind: "center" },
    );
  }

  /**
   * A yes/no question whose answer a save waits on. Resolves true only when it
   * is confirmed: "Change it" and closing the sheet any other way both answer
   * false, and leave the cells as they are with nothing saved.
   */
  function ask(question: {
    title: string;
    body: string;
    confirmLabel: string;
    testId: string;
  }): Promise<boolean> {
    return new Promise((resolve) => {
      let confirmed = false;
      openConfirm({
        ...question,
        body: (
          <>
            {question.body}
            <OnSheetClosed
              onClosed={() => {
                if (!confirmed) resolve(false);
              }}
            />
          </>
        ),
        cancelLabel: "Change it",
        primary: "cancel",
        onConfirm: () => {
          confirmed = true;
          resolve(true);
        },
      });
    });
  }

  /**
   * Saves the line, asking first when the time looks like a timer left running
   * (`duration-plausibility.ts`) and when the load looks like a slipped digit
   * (`load-plausibility.ts`), in that order. Every question has to be
   * confirmed before the one save; "Change it" on any of them saves nothing.
   * A tap and the work timer's "Stop and complete set" both come through here.
   *
   * A time once kept is not asked about again on this set, so answering "Change
   * it" to the weight that follows asks only about the weight next time. A load
   * is asked about every time, as before.
   *
   * Resolves whether it was stored: false when a question was answered "Change
   * it" or closed, which is what a caller waiting on it needs to know.
   */
  function checkThenStore(recorded: SetEntry): Promise<boolean> {
    if (refusedProblem()) return Promise.resolve(false);
    const duration = durationToConfirm({
      entry: recorded,
      variant,
      targetSeconds: displayedTargetValues(set, planned, target).durationSeconds,
      settledSeconds: [
        keptDuration.current,
        set.completed ? set.durationSeconds : null,
      ],
    });
    if (duration === null) return checkLoadThenStore(recorded);

    return ask({
      ...durationQuestionCopy(duration),
      confirmLabel: "Keep it",
      testId: `duration-check-${set.id}`,
    }).then((kept) => {
      if (!kept) return false;
      keptDuration.current = duration.seconds;
      return checkLoadThenStore(recorded);
    });
  }

  /** The load half of `checkThenStore`, and the save itself. */
  function checkLoadThenStore(recorded: SetEntry): Promise<boolean> {
    const question = loadToConfirm({
      entry: recorded,
      variant,
      unit,
      historyKg: loadHistoryKg,
      // Only what was ticked on this exercise: a set ticked before a swap
      // was another lift's weight, and would raise the bar this one is held to.
      todayBestKg: todayBestKg(
        siblings.filter((other) => tickedSinceSwap(other, carryAfterMs)),
        set.id,
        variant,
      ),
    });
    if (question === null) return store(recorded);

    return ask({
      ...loadQuestionCopy(question, unit),
      testId: `load-check-${set.id}`,
    }).then((confirmed) => (confirmed ? store(recorded) : false));
  }

  /*
   * A correction typed into a done set and not yet applied, offered to the
   * exits that would otherwise drop it (`pending-set-edits.ts`). Kept up to
   * date every render while it is pending, so applying it later uses the
   * cells as they are then; a clean line only makes sure it is not listed.
   * No state, so registering never re-renders the card.
   */
  useEffect(() => {
    if (!dirty || written.current === draftKey) {
      clearPendingSetEdit(set.id);
      return;
    }
    setPendingSetEdit(set.id, {
      label: pendingEditLabel({
        exerciseName,
        setNumber: set.setNumber,
        side: set.side,
      }),
      // Off the list as soon as it is settled, not once the row re-renders
      // with the stored values: a queue re-read that fails leaves the row
      // looking edited, and the exit must not ask about it again.
      apply: () =>
        checkThenStore(entry).then((stored) => {
          if (stored) clearPendingSetEdit(set.id);
          return stored;
        }),
      discard: () => {
        clearPendingSetEdit(set.id);
        touched.current.clear();
        setError(null);
        setRefusal(null);
        setDraft(toDraft(prefilled));
      },
    });
  });
  useEffect(() => () => clearPendingSetEdit(set.id), [set.id]);

  /*
   * "Stop and complete set" on the work timer: the duration is already in the
   * cell by the adjustment above, so the same render that carries it records
   * the set. Once per stop, whatever re-renders follow.
   *
   * It saves the way a tap saves, through `checkThenStore`: a cell it cannot
   * store is refused, a time far past the target and a hold's implausible added
   * weight are asked about, and only then is the set stored. While a question
   * is open, or after "Change it", the stopped time stays in its cell and
   * nothing is saved; with none due, the set completes at once. It never asks
   * "Complete with nothing logged?" or the weightless-set question: the stop
   * has just filled a time, and a variant with a duration has no load cell.
   * Plain "Stop" only fills the cell and never comes here.
   */
  const completedStop = useRef("");
  useEffect(() => {
    if (stoppedWork === null || !stoppedWork.complete || set.completed) return;
    if (completedStop.current === stopKey) return;
    completedStop.current = stopKey;
    void checkThenStore(entry);
    // `checkThenStore` and `entry` are of the render that carried the stop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stopKey]);

  // Always read the current draft: a load and reps are entered in succession,
  // and a captured draft would let the second entry revert the first.
  const update = (field: MeasuredField, value: string): void => {
    // Typing into an unticked set is working on it by hand: "Tick again" would
    // file what the line held when it was unticked over what is typed now.
    if (!set.completed) dismissToastKey(untickToastKey);
    // A failed write was about the cells as they were; a change answers it.
    // A refusal stays while a cell is still wrong, but is said only once.
    if (error !== null) setError(null);
    if (refusal?.said) setRefusal({ ...refusal, said: null });
    touched.current.add(field);
    setDraft((current) => ({ ...current, [field]: value }));
  };

  const labelFor = (field: MeasuredField): string => FIELD_LABELS[field](unit);
  const testIdFor = (field: MeasuredField): string =>
    `set-${fieldTestId(field)}-${set.id}`;
  const move = (field: MeasuredField, direction: 1 | -1): void =>
    update(field, stepped(draft[field], STEP_SIZES[field](loadStep), direction));

  const steppers = steppedFields(variant);
  /*
   * What an empty weight cell of a loaded lift says instead of a dash: what it
   * is waiting for while the set is ahead, and plainly that none was logged
   * once it is done. Not a warning either way; the tick asks if it matters.
   * Both are as short as the unit allows, so they fit a 320px phone at the
   * largest text size.
   */
  const emptyHint = (field: MeasuredField): string | null =>
    field === "load" && takesLoad && variant.kind !== "assisted"
      ? set.completed
        ? `No ${unit}`
        : `Add ${unit}`
      : null;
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
                ref={field === "load" ? loadInput : undefined}
                className="nx-set-input tabular-nums"
                type="text"
                inputMode="decimal"
                aria-label={labelFor(field)}
                aria-describedby={
                  shownProblems.some((cell) => cell.field === field)
                    ? `${aboutId} ${problemIdFor(field)}`
                    : aboutId
                }
                placeholder={emptyHint(field) ?? "—"}
                data-hint={emptyHint(field) === null ? undefined : "true"}
                data-testid={testIdFor(field)}
                aria-invalid={
                  shownProblems.some((cell) => cell.field === field) ? true : undefined
                }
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
            onClick={() => (timing ? onStopWork() : onStartWork(set.id))}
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
      <SetStepperDrawer
        open={open}
        steppers={steppers}
        draft={draft}
        unit={unit}
        aboutId={aboutId}
        busy={busy}
        labelFor={labelFor}
        testIdFor={testIdFor}
        onMove={move}
        addLabelFor={(field) => (field === "load" ? emptyHint(field) : null)}
        onAdd={() => loadInput.current?.focus()}
      />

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
          onOpen={() => onFeelOpen?.(set.id)}
        />
      ) : null}

      {shownProblems.length > 0 ? (
        /*
         * Not a live region: it follows the cells as they are typed, and a
         * screen reader would read it out on every keystroke. Each cell names
         * its own line as its description instead, and the refusal is
         * announced once, below.
         */
        <p className="nx-set-note nx-set-error" data-testid={`set-error-${set.id}`}>
          {shownProblems.map((cell, index) => (
            <span key={cell.field} id={problemIdFor(cell.field)}>
              {index > 0 ? " " : ""}
              {cell.problem}
            </span>
          ))}
        </p>
      ) : error ? (
        <p
          role="alert"
          className="nx-set-note nx-set-error"
          data-testid={`set-error-${set.id}`}
        >
          {error}
        </p>
      ) : null}
      {/* Keyed by the refusal, so a second refused tap is announced again. */}
      {refusal?.said ? (
        <span
          key={refusal.count}
          role="alert"
          className="sr-only"
          data-testid={`set-refusal-${set.id}`}
        >
          {refusal.said}
        </span>
      ) : null}
    </li>
  );
});
