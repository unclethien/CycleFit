"use client";

import { useState } from "react";

import { Icon } from "@/components/icon";
import { Button, Media } from "@/components/nx";
import { YoutubeLinks } from "@/features/exercises/youtube-links";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { openSheet, type SheetHandle } from "@/features/ui/sheet-store";
import { flagPain } from "@/features/workouts/exercise-operations";
import {
  columnFor,
  FIELD_HEADINGS,
  SetRow,
  type StoppedWork,
} from "@/features/workouts/set-row";
import { addSet, removeSet } from "@/features/workouts/set-operations";
import { SubstitutePicker } from "@/features/workouts/substitute-picker";
import type { PrescriptionKind } from "@/domain/progression/next-prescription";
import {
  capturedTargetFor,
  capturedTargetSummary,
  previousSummaryCopy,
  targetLine,
} from "@/lib/workouts/target-copy";
import { KIND_CHIP, describeTarget, renderWhy } from "@/lib/progression/why-copy";
import type { EntryUnit, UnitSystem } from "@/lib/workouts/load-units";
import { setVariantFor, sidesFor, variantHasField } from "@/lib/workouts/modality";
import { summarizeWorkingSets } from "@/lib/workouts/set-summary";
import { recordThresholdKg } from "@/lib/workouts/workout-summary";
import type { EffortScale } from "@/lib/workouts/set-entry";
import type { DemoVideo } from "@/lib/exercises/youtube-links";
import type { PendingOp } from "@/lib/offline/db";
import type {
  SnapshotActiveSessionPayload,
  SnapshotExerciseNamePayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";

/**
 * One exercise of the workout as a box of the log: its name, target and
 * progress in the grey header, what changed since last time as a two-line diff
 * with its reason, then a line per set.
 *
 * The plan row behind the exercise carries both the targets and the previous
 * performance the snapshot embedded (§2), so it is resolved once here and
 * handed down rather than looked up per set.
 */

type ExerciseLog = SnapshotActiveSessionPayload["exerciseLogs"][number];
type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];

/**
 * The operation schema's cap on set rows per exercise. Counted in rows: a
 * unilateral set spends two, and going over does not degrade — `add_set` fails
 * to parse and nothing is added.
 */
const MAX_SETS_PER_EXERCISE = 40;

/** Up to three measurements share one line under a column heading; more wrap. */
const COMPACT_FIELD_LIMIT = 3;

/**
 * The engine's verdict as a pill. Up takes the ramp, because it is more work;
 * a deload is set apart without a hue of its own, since red is reserved for
 * the diff's old value.
 */
export const CHIP_CLASS: Record<PrescriptionKind, string> = {
  first: "nx-chip",
  up: "nx-chip nx-chip-up",
  hold: "nx-chip",
  deload: "nx-chip nx-chip-warn",
  off: "nx-chip",
};

export function ExerciseCard({
  log,
  planned,
  name,
  mediaGifPath,
  mediaImagePath,
  demoVideos,
  modality,
  laterality,
  partnerLabel,
  cue,
  joinedToPrevious = false,
  unitHidden = false,
  onFocusUnit = null,
  current = false,
  sessionId,
  exerciseNames,
  plan,
  ops,
  unitSystem,
  unit,
  effortScale,
  bodyweightKg,
  timingSetId,
  stoppedWork,
  onStartWork,
  onStopWork,
}: {
  log: ExerciseLog;
  planned: PlannedExercise | null;
  name: string;
  /** The exercise animation, from the snapshot. Null for most exercises. */
  mediaGifPath: string | null;
  /** Its still frame, shown when the animation is paused. */
  mediaImagePath: string | null;
  /** The catalog's YouTube demonstrations, from the snapshot; often none. */
  demoVideos: readonly DemoVideo[];
  /** Picks which cells every set line in this box shows (`modality.ts`). */
  modality: string;
  /** Decides whether an added set is one line or a left/right pair. */
  laterality: string | null;
  /** `A1`, `A2` … when this exercise is a partner in a superset or circuit. */
  partnerLabel: string | null;
  /** The nudge to the next partner, shown only right after a set was completed. */
  cue: string | null;
  /** Inside a superset, every partner after the first is joined by a `+`. */
  joinedToPrevious?: boolean;
  /**
   * Out of sight in focused mode, without leaving the tree. `hidden` rather
   * than unmounting: each set line owns its unfinished typed text, and
   * unmounting to hide a unit would throw away a load typed before walking to
   * the rack. The attribute also takes the subtree out of the tab order and
   * the accessibility tree.
   */
  unitHidden?: boolean;
  /** Offered in the overview: bring this unit back into focus. */
  onFocusUnit?: (() => void) | null;
  /** The exercise the user is on: its next set opens with the stepper under it. */
  current?: boolean;
  sessionId: string;
  /** The snapshot's name list, which also carries this exercise's substitutes. */
  exerciseNames: readonly SnapshotExerciseNamePayload[];
  /** Today's plan, read for the slot a substituted log still belongs to. */
  plan: SnapshotTodayPlanPayload | null;
  ops: PendingOp[];
  unitSystem: UnitSystem;
  unit: EntryUnit;
  effortScale: EffortScale;
  bodyweightKg: number | null;
  /** The set the work timer is running for, anywhere in the workout. */
  timingSetId: string | null;
  /** The duration the last Stop produced, for whichever set it was timing. */
  stoppedWork: StoppedWork | null;
  onStartWork: (setId: string) => void;
  onStopWork: () => void;
}) {
  const { engine, db } = useSyncEngine();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picker, setPicker] = useState<SheetHandle | null>(null);
  /** The set line the user moved into; null follows the next set still to do. */
  const [chosenSetId, setChosenSetId] = useState<string | null>(null);
  /** Whether a finished exercise has been opened back up to show its sets. */
  const [reopened, setReopened] = useState(false);

  const sets = [...log.setLogs].sort((a, b) => a.setNumber - b.setNumber);
  const doneSets = sets.filter((set) => set.completed).length;
  const finished = sets.length > 0 && doneSets === sets.length;
  const nextSet = sets.find((set) => !set.completed) ?? null;
  const chosen = sets.some((set) => set.id === chosenSetId) ? chosenSetId : null;
  const openSetId = chosen ?? (current ? (nextSet?.id ?? null) : null);
  const folded = finished && !reopened && chosen === null;

  const previous = planned?.previousPerformance ?? null;

  /*
   * The engine's verdict, shown only when there is one. Progression switched
   * off and a snapshot from before prescriptions both read as plain logging:
   * no pill, no reason.
   */
  const prescription = planned?.prescription ?? null;
  const chip = prescription === null ? null : KIND_CHIP[prescription.kind];
  const why = prescription === null ? null : renderWhy(prescription.why);

  /*
   * Resolved once per exercise, not per set: every set of one exercise poses
   * the same measurements, and two lines disagreeing about what is being
   * recorded would be a fault.
   */
  const workingTarget = log.targetSnapshot?.sets.find((set) => !set.isWarmup) ?? null;
  const variant = setVariantFor({
    modality,
    targetAssistedLoadKg: log.targetSnapshot
      ? workingTarget?.values.assistedLoadKg == null
        ? null
        : String(workingTarget.values.assistedLoadKg)
      : planned?.targetAssistedLoadKg,
  });
  const sides = sidesFor(laterality);
  const compact = variant.fields.length <= COMPACT_FIELD_LIMIT;
  const timeable = variantHasField(variant, "duration");

  /*
   * The last set standing is not removable, and a unilateral pair counts as
   * one set. Removal takes the LAST set, the one most likely added by mistake.
   */
  const lastSet = sets[sets.length - 1] ?? null;
  const lastSetRowIds =
    lastSet === null
      ? []
      : sets.filter((set) => set.setNumber === lastSet.setNumber).map((set) => set.id);
  const canRemove = sets.length > sides.length && lastSetRowIds.length > 0;

  const headTarget = targetLine(log.targetSnapshot, unit);

  /*
   * The start froze the engine's reason into the target, so it is usually the
   * why line's own words; said once, on the line that opens it in full. A
   * reason of its own (a manual target, say) still follows the numbers.
   */
  const capturedReason = log.targetSnapshot?.reason ?? null;
  const targetReason =
    capturedReason === null || (chip !== null && capturedReason === why)
      ? null
      : capturedReason;

  const threshold = recordThresholdKg(log, planned);
  const setCount = sets.filter((set) => set.side !== "right").length;
  const setsDone = sets.filter((set) => set.side !== "right" && set.completed).length;

  /**
   * One write, then the refresh-and-nudge every mutation in the logger does. A
   * failure is said, not swallowed: a button that silently does nothing is how
   * a user comes to distrust the whole screen.
   */
  async function run(
    action: (database: NonNullable<typeof db>) => Promise<unknown>,
    failure: string,
  ): Promise<void> {
    if (db === null || busy) return;

    setBusy(true);
    setError(null);

    try {
      await action(db);
    } catch {
      setError(failure);
      setBusy(false);
      return;
    }

    await engine?.refreshState();
    setBusy(false);

    void engine?.triggerDrain();
  }

  function add(): Promise<void> {
    return run(
      (database) =>
        addSet(database, {
          sessionId,
          exerciseLogId: log.id,
          // One past the highest, so an added set follows the others even after
          // an earlier one was removed.
          setNumber: Math.max(0, ...sets.map((set) => set.setNumber)) + 1,
          sides,
        }),
      "This device could not store that set. Nothing was added.",
    );
  }

  function remove(): Promise<void> {
    return run(
      (database) => removeSet(database, { sessionId, setLogIds: lastSetRowIds }),
      "This device could not store that removal. The set is unchanged.",
    );
  }

  /**
   * Flags or clears pain. Read off the projected session, not local state, so
   * the flag survives a reload and a failed write never leaves the screen
   * claiming it was recorded (PRODUCT_SPEC §17: progression reads it).
   */
  function togglePain(): Promise<void> {
    return run(
      (database) =>
        flagPain(database, {
          sessionId,
          exerciseLogId: log.id,
          painFlag: !log.painFlag,
        }),
      "This device could not store that. The flag is unchanged.",
    );
  }

  /** A sheet mounts outside this screen's provider, so it is handed the engine and store. */
  function openPicker(): void {
    if (picker !== null) {
      picker.close();
      setPicker(null);
      return;
    }

    const handle = openSheet((close) => (
      <SubstitutePicker
        log={log}
        name={name}
        sessionId={sessionId}
        exerciseNames={exerciseNames}
        plan={plan}
        engine={engine}
        db={db}
        onDone={() => {
          close();
          setPicker(null);
        }}
      />
    ));
    setPicker(handle);
  }

  /** The reason in full, with the target it argues for. */
  function openWhy(): void {
    if (prescription === null || why === null) return;
    const target = describeTarget(prescription);
    openSheet((close) => (
      <div data-testid={`why-sheet-${log.id}`} className="grid gap-3">
        <h3>Why this target</h3>
        {target === null ? null : (
          <p className="text-[15px] font-semibold tabular-nums">{target}</p>
        )}
        <p className="text-[15px] leading-normal text-nx-muted">{why}</p>
        <Button className="w-full" onClick={close}>
          Done
        </Button>
      </div>
    ));
  }

  const previousCopy = planned?.previousPerformanceSummary
    ? previousSummaryCopy(planned.previousPerformanceSummary, unit)
    : previous
      ? summarizeWorkingSets(previous.sets, unit)
      : null;

  return (
    <li
      className="nx-ex"
      hidden={unitHidden}
      data-testid={`exercise-${log.id}`}
      data-current={current ? "true" : "false"}
      data-folded={folded ? "true" : "false"}
    >
      {joinedToPrevious ? (
        <div className="nx-ex-join" aria-hidden="true">
          +
        </div>
      ) : null}

      <section className="nx-box">
        <div className="nx-box-head nx-ex-head">
          {folded ? (
            <span className="nx-ex-mark" aria-hidden="true">
              <Icon name="check" />
            </span>
          ) : null}
          <div className="nx-ex-headmain">
            {/*
              Its own test id because a candidate's label in the substitute
              sheet could otherwise satisfy an assertion on the whole box.
            */}
            <h2 className="nx-ex-name" data-testid={`exercise-name-${log.id}`}>
              {partnerLabel === null ? null : (
                <span
                  className="nx-chip nx-chip-partner"
                  data-testid={`partner-${log.id}`}
                >
                  {partnerLabel}
                </span>
              )}
              {prescription === null || chip === null ? null : (
                <span
                  className={CHIP_CLASS[prescription.kind]}
                  data-testid={`prescription-${log.id}`}
                >
                  {chip}
                </span>
              )}
              {name}
            </h2>
            <p
              className="nx-ex-sub tabular-nums"
              data-testid={`exercise-target-${log.id}`}
            >
              {headTarget === null ? null : `${headTarget} · `}
              {setsDone} of {setCount} {setCount === 1 ? "set" : "sets"}
              {sides.length === 2 ? " · each side" : ""}
            </p>
          </div>
          {finished ? (
            <button
              type="button"
              className="nx-ex-fold"
              aria-expanded={!folded}
              onClick={() => {
                setChosenSetId(null);
                setReopened(folded);
              }}
            >
              <span className="tabular-nums">
                {doneSets} / {sets.length}
              </span>
              <Icon name={folded ? "chevronDown" : "chevronUp"} />
              <span className="sr-only">{folded ? "Show sets" : "Hide sets"}</span>
            </button>
          ) : null}
          {onFocusUnit === null ? null : (
            <button
              type="button"
              className="nx-ex-pick"
              aria-label={`Focus ${name}`}
              onClick={onFocusUnit}
              data-testid={`focus-unit-${log.id}`}
            >
              <Icon name="chevronRight" />
            </button>
          )}
        </div>

        <div className="nx-ex-body" hidden={folded}>
          {/*
            Minimizable here only: mid-session the animation competes with the
            next number to type. Half size inside a superset, where two
            movements share the screen.
          */}
          <div className="nx-ex-media">
            <Media
              gifPath={mediaGifPath}
              imagePath={mediaImagePath}
              alt={name}
              compact={joinedToPrevious || partnerLabel !== null}
              minimizable
              testId={`exercise-media-${log.id}`}
            />
          </div>

          {/*
            What changed, drawn as a diff: last time as the old line, the target
            captured for today as the new one, then the engine's reason, which
            opens in full on a tap.
          */}
          <div className="nx-diff tabular-nums">
            {previousCopy === null ? null : (
              <div
                className="nx-diff-line"
                data-kind="del"
                data-testid={`previous-${log.id}`}
              >
                <i aria-hidden="true">−</i>
                <span>Last time: {previousCopy}</span>
              </div>
            )}
            <div
              className="nx-diff-line"
              data-kind={log.targetSnapshot ? "add" : "note"}
              data-testid={`captured-target-${log.id}`}
            >
              <i aria-hidden="true">{log.targetSnapshot ? "+" : ""}</i>
              <span>
                {log.targetSnapshot
                  ? `${log.targetSnapshot.exerciseId === log.exerciseId ? "Captured target" : "Inherited target from original exercise"}: ${capturedTargetSummary(log.targetSnapshot, unit)}.${targetReason === null ? "" : ` ${targetReason}`}`
                  : "Original target unknown; displayed suggestions use available plan/history."}
              </span>
            </div>
            {chip !== null && why !== null ? (
              <button
                type="button"
                className="nx-diff-why"
                data-testid={`why-${log.id}`}
                onClick={openWhy}
              >
                <span>{why}</span>
                <Icon name="chevronRight" />
              </button>
            ) : null}
          </div>

          {/*
            Facts about the exercise, not about a control. Pain blocks
            progression (§17) and nothing here diagnoses it. Once substituted
            the wording says SLOT: the flag stays on the slot through a swap,
            and "this exercise" would then name one nobody performed.
          */}
          {log.painFlag ? (
            <p
              className="nx-ex-note"
              data-tone="flag"
              data-testid={`pain-flagged-${log.id}`}
            >
              <Icon name="flag" />
              {log.substituted
                ? "Pain flagged earlier in this slot — it will not be progressed."
                : "Pain flagged — this exercise will not be progressed."}
            </p>
          ) : null}

          {/* A renamed box would leave a substitution looking like a mistake. */}
          {log.substituted ? (
            <p className="nx-ex-note" data-testid={`substituted-${log.id}`}>
              Substituted
              {log.substitutionReason ? ` — ${log.substitutionReason}` : null}
            </p>
          ) : null}

          {/* Announced: the user has just tapped a check and may be watching the rest bar. */}
          {cue === null ? null : (
            <p
              className="nx-ex-note"
              data-tone="now"
              aria-live="polite"
              data-testid={`cue-${log.id}`}
            >
              {cue}
            </p>
          )}

          {compact ? (
            <div className="nx-set-cols" aria-hidden="true">
              <span className="nx-set-n">Set</span>
              <span className="nx-set-cells">
                {variant.fields.map((field) => (
                  <span key={field} className="nx-set-cell" data-col={columnFor(field)}>
                    {field === "effort"
                      ? effortScale.toUpperCase()
                      : FIELD_HEADINGS[field](unit)}
                  </span>
                ))}
              </span>
              {timeable ? <span className="nx-set-go" /> : null}
              <span className="nx-set-check" />
            </div>
          ) : null}

          <ol className="nx-set-list">
            {sets.map((set) => (
              <SetRow
                key={set.id}
                set={set}
                siblings={sets}
                target={capturedTargetFor(log.targetSnapshot, set)}
                planned={planned}
                variant={variant}
                compact={compact}
                sessionId={sessionId}
                exerciseName={name}
                ops={ops}
                unitSystem={unitSystem}
                unit={unit}
                effortScale={effortScale}
                bodyweightKg={bodyweightKg}
                recordThresholdKg={threshold}
                timing={timingSetId === set.id}
                // Only to the set it names, so a line cannot take a sibling's duration.
                stoppedWork={stoppedWork?.setId === set.id ? stoppedWork : null}
                onStartWork={() => onStartWork(set.id)}
                onStopWork={onStopWork}
                open={openSetId === set.id}
                onOpen={() => setChosenSetId(set.id)}
                onRecorded={() => setChosenSetId(null)}
              />
            ))}
          </ol>

          <div className="nx-ex-foot">
            {canRemove && lastSetRowIds[0] !== undefined ? (
              <Button
                variant="ghost"
                size="sm"
                icon="minus"
                data-testid={`remove-set-${lastSetRowIds[0]}`}
                disabled={busy}
                onClick={() => void remove()}
              >
                {lastSetRowIds.length === 2 ? "Remove both sides" : "Remove set"}
              </Button>
            ) : null}

            <Button
              variant="ghost"
              size="sm"
              icon="plus"
              data-testid={`add-set-${log.id}`}
              disabled={busy || sets.length + sides.length > MAX_SETS_PER_EXERCISE}
              onClick={() => void add()}
            >
              Add set
            </Button>

            <Button
              variant={log.painFlag ? "danger" : "ghost"}
              size="sm"
              icon="flag"
              data-testid={`pain-${log.id}`}
              aria-pressed={log.painFlag}
              disabled={busy}
              onClick={() => void togglePain()}
            >
              {log.painFlag ? "Clear pain flag" : "Flag pain"}
            </Button>

            <Button
              variant="ghost"
              size="sm"
              icon="shuffle"
              data-testid={`substitute-${log.id}`}
              aria-expanded={picker !== null}
              disabled={busy}
              onClick={openPicker}
            >
              Substitute
            </Button>

            {/* The exercise now in the slot, so a substitute offers its own videos. */}
            <YoutubeLinks
              exerciseName={name}
              videos={demoVideos}
              variant="ghost"
              testIdPrefix={`youtube-${log.id}`}
            />
          </div>
        </div>
      </section>

      {error ? (
        <p role="alert" className="nx-ex-error" data-testid={`card-error-${log.id}`}>
          {error}
        </p>
      ) : null}
    </li>
  );
}
