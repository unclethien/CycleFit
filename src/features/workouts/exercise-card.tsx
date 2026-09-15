/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/Workout.jsx `ExerciseBlock`), licensed AGPL-3.0-or-later;
 * see NOTICE.md. Adapted: the block — name row, "Last time" line, `.card`
 * with `.sethead` and set rows, Remove/Add set — is openGym's; the pain flag,
 * substitution, the modality-driven columns and every queue write are
 * CycleFit's own.
 */
"use client";

import { useState } from "react";

import { Button } from "@/components/controls";
import { Icon } from "@/components/icon";
import { Media } from "@/components/media";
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
} from "@/lib/workouts/target-copy";
import { KIND_CHIP, describeTarget, renderWhy } from "@/lib/progression/why-copy";
import type { EntryUnit, UnitSystem } from "@/lib/workouts/load-units";
import { setVariantFor, sidesFor, variantHasField } from "@/lib/workouts/modality";
import { summarizeWorkingSets } from "@/lib/workouts/set-summary";
import { recordThresholdKg } from "@/lib/workouts/workout-summary";
import type { EffortScale } from "@/lib/workouts/set-entry";
import type { PendingOp } from "@/lib/offline/db";
import type {
  SnapshotActiveSessionPayload,
  SnapshotExerciseNamePayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";

/**
 * One exercise in the workout: what it is, what happened last time, its sets.
 *
 * The plan row behind a set is what carries both the targets and the previous
 * performance the snapshot embedded (§2), so it is resolved once here and
 * handed down rather than looked up per row.
 */

type ExerciseLog = SnapshotActiveSessionPayload["exerciseLogs"][number];
type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];

/**
 * The operation schema's own cap on a session's set rows per exercise.
 *
 * Counted in ROWS, not sets: a unilateral exercise spends two on every one, and
 * going over does not degrade — `add_set` fails to parse and nothing is added.
 */
const MAX_SETS_PER_EXERCISE = 40;

/** openGym's rows hold at most three measurements abreast; beyond that they wrap. */
const COMPACT_FIELD_LIMIT = 3;

/** Up reads as the accent, a deload as the caution colour, the rest as plain. */
const CHIP_TONE: Record<PrescriptionKind, string> = {
  first: "",
  up: " acc",
  hold: "",
  deload: " warn",
  off: "",
};

export function ExerciseCard({
  log,
  planned,
  name,
  mediaGifPath,
  mediaImagePath,
  modality,
  laterality,
  partnerLabel,
  cue,
  joinedToPrevious = false,
  unitHidden = false,
  onFocusUnit = null,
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
  /** Picks which controls every set row in this card shows (`modality.ts`). */
  modality: string;
  /** Decides whether an added set is one row or a left/right pair. */
  laterality: string | null;
  /** `A1`, `A2` … when this exercise is a partner in a superset or circuit. */
  partnerLabel: string | null;
  /** The nudge to the next partner, shown only right after a set was completed. */
  cue: string | null;
  /** Inside a superset card, every partner after the first is joined by a `+`. */
  joinedToPrevious?: boolean;
  /**
   * Out of sight in focused mode, without leaving the tree.
   *
   * `hidden` rather than a conditional render: every set row owns its own
   * unfinished draft text in local state, and unmounting to hide a unit would
   * throw away a load someone typed before walking to the rack. The attribute
   * takes the subtree out of layout, out of the tab order and out of the
   * accessibility tree in one go, which a `display: none` class would not.
   */
  unitHidden?: boolean;
  /** Offered in the overview: bring this unit back into focus. */
  onFocusUnit?: (() => void) | null;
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

  const sets = [...log.setLogs].sort((a, b) => a.setNumber - b.setNumber);
  const previous = planned?.previousPerformance ?? null;

  /**
   * The engine's verdict, shown only when it has one. Switched-off progression
   * and a snapshot from before prescriptions existed both read as plain
   * logging — no chip, no why — rather than as a chip saying "off".
   */
  const prescription = planned?.prescription ?? null;
  const chip = prescription === null ? null : KIND_CHIP[prescription.kind];
  const why = prescription === null ? null : renderWhy(prescription.why);

  /**
   * Resolved once per card rather than per row: every set of one exercise poses
   * the same measurements, and deciding it in the row would let two rows of the
   * same exercise disagree about what was being recorded.
   */
  const variant = setVariantFor({
    modality,
    targetAssistedLoadKg: log.targetSnapshot
      ? log.targetSnapshot.sets.find((set) => !set.isWarmup)?.values.assistedLoadKg ==
        null
        ? null
        : String(
            log.targetSnapshot.sets.find((set) => !set.isWarmup)!.values.assistedLoadKg,
          )
      : planned?.targetAssistedLoadKg,
  });
  const sides = sidesFor(laterality);
  const compact = variant.fields.length <= COMPACT_FIELD_LIMIT;
  const eff3 = compact && variant.fields.length === 3;
  const timeable = variantHasField(variant, "duration");

  /**
   * The last set standing is not removable: an exercise with nothing to tap
   * reads as a bug rather than as a choice. A unilateral exercise counts its
   * pair as one set, so removing down to a lone left row is not offered either.
   * Removal pops the LAST set, openGym's way — the one most likely to have been
   * added by mistake.
   */
  const lastSet = sets[sets.length - 1] ?? null;
  const lastSetRowIds =
    lastSet === null
      ? []
      : sets.filter((set) => set.setNumber === lastSet.setNumber).map((set) => set.id);
  const canRemove = sets.length > sides.length && lastSetRowIds.length > 0;

  const threshold = recordThresholdKg(log, planned);

  /**
   * One write, then the same refresh-and-nudge every mutation in the logger
   * does. A failure is said out loud rather than swallowed: the tap did
   * nothing, and a button that silently fails is how a user comes to distrust
   * the whole screen.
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
          // One past the highest, so an added set follows the ones already there
          // even after an earlier one was removed.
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
   * Flags — or clears — pain on this exercise.
   *
   * Reads `log.painFlag` off the PROJECTED session rather than holding the
   * answer in component state, so the flag survives a refresh mid-workout and
   * so a tap whose durable write failed does not leave the screen claiming
   * something was recorded. PRODUCT_SPEC §17 makes this a value progression
   * reads, which is exactly the kind of thing that must not be only on screen.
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

  /**
   * The substitute picker is a sheet, so it gets the engine and the store as
   * props: the sheet renderer mounts outside this screen's provider.
   */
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

  /**
   * The why in full, with the target it argues for. A sheet rather than a
   * tooltip because this is a phone, and rather than inline because the card
   * is already the busiest thing on the screen.
   */
  function openWhy(): void {
    if (prescription === null || why === null) return;
    const target = describeTarget(prescription);
    openSheet((close) => (
      <div data-testid={`why-sheet-${log.id}`}>
        <h3>Why this target</h3>
        {target === null ? null : <p className="small dim">{target}</p>}
        <p>{why}</p>
        <div style={{ marginTop: 8 }}>
          <Button variant="ghost" className="dim" onClick={close}>
            Done
          </Button>
        </div>
      </div>
    ));
  }

  return (
    <li
      className={`exblock${joinedToPrevious ? " ss-ex" : ""}`}
      hidden={unitHidden}
      data-testid={`exercise-${log.id}`}
    >
      {joinedToPrevious ? <div className="ss-amp">+</div> : null}

      {/*
        The name carries its own testid because a candidate's label in the
        substitute sheet could otherwise satisfy an assertion on the card's
        whole text. Assert on the name, not on the card.
      */}
      <div className="exname" data-testid={`exercise-name-${log.id}`}>
        {partnerLabel === null ? null : (
          <span className="tag acc" data-testid={`partner-${log.id}`}>
            {partnerLabel}
          </span>
        )}
        {prescription === null || chip === null ? null : (
          <span
            className={`tag${CHIP_TONE[prescription.kind]}`}
            data-testid={`prescription-${log.id}`}
          >
            {chip}
          </span>
        )}
        {name}
        {onFocusUnit === null ? null : (
          <button
            type="button"
            className="iconbtn wfocus-pick"
            aria-label={`Focus ${name}`}
            onClick={onFocusUnit}
            data-testid={`focus-unit-${log.id}`}
          >
            <Icon name="chevronRight" />
          </button>
        )}
      </div>

      {/*
        Minimizable here and nowhere else: on the workout screen the animation
        competes with the set rows for the only thing that matters mid-session,
        which is the next number to type. The chosen size sticks across
        exercises and future workouts, so someone who wants it small says so
        once.

        `compact` inside a superset card, where two exercises share the screen
        and a full-height animation between them means scrolling between two
        movements meant to be performed back to back.
      */}
      <Media
        gifPath={mediaGifPath}
        imagePath={mediaImagePath}
        alt={name}
        compact={joinedToPrevious || partnerLabel !== null}
        minimizable
        testId={`exercise-media-${log.id}`}
      />

      {/*
        Tappable, so the sentence can stay short here and say the rest in the
        sheet. Under the name, where "Last time" already lives, because both are
        facts about the exercise the row targets were seeded from.
      */}
      {chip !== null && why !== null ? (
        <Button
          variant="ghost"
          size="sm"
          className="dim"
          data-testid={`why-${log.id}`}
          onClick={openWhy}
        >
          {why}
        </Button>
      ) : null}

      {previous || planned?.previousPerformanceSummary ? (
        <div className="small dim exnote" data-testid={`previous-${log.id}`}>
          Last time:{" "}
          {planned?.previousPerformanceSummary
            ? previousSummaryCopy(planned.previousPerformanceSummary, unit)
            : summarizeWorkingSets(previous!.sets, unit)}
        </div>
      ) : null}

      {/*
        Sits with the exercise's identity rather than beside its button,
        because it is a fact about the exercise and not about the control.

        PRODUCT_SPEC §17: pain blocks progression, and nothing here diagnoses
        anything or suggests working through it.

        The wording says SLOT, not exercise, once something has been
        substituted, and that is a correctness point rather than a nicety.
        Neither the projection nor the server clears `painFlag` on a
        substitution, so pain flagged doing back squats is still flagged after
        swapping to a leg press — and "this exercise will not be progressed"
        would then be a claim about an exercise nobody has performed. The flag
        is deliberately kept, because substituting is often the remedy FOR the
        pain and staying conservative in that slot is the safe reading; what
        changes is only what the card claims about it.
      */}
      {log.painFlag ? (
        <div className="small exnote warn" data-testid={`pain-flagged-${log.id}`}>
          {log.substituted
            ? "Pain flagged earlier in this slot — it will not be progressed."
            : "Pain flagged — this exercise will not be progressed."}
        </div>
      ) : null}

      {/*
        Said on the card because the name above it is now not what the plan
        asked for, and a workout that silently renamed a row would leave the
        user unable to tell a substitution from a mistake. The targets and the
        rest come from the ORIGINAL plan row either way — that is what the
        projection preserves.
      */}
      {log.substituted ? (
        <div className="small dim exnote" data-testid={`substituted-${log.id}`}>
          Substituted
          {log.substitutionReason ? ` — ${log.substitutionReason}` : null}
        </div>
      ) : null}

      {/*
        Announced, because it is an instruction arriving at a moment the user
        may not be looking at this card — they have just tapped the check and
        their eyes are as likely to be on the rest bar.
      */}
      {cue === null ? null : (
        <div
          className="small accent exnote"
          aria-live="polite"
          data-testid={`cue-${log.id}`}
        >
          {cue}
        </div>
      )}

      <div className="card excard">
        {compact ? (
          <div className={`sethead${eff3 ? " eff3" : ""}`}>
            <span className="n-sp">Set</span>
            {variant.fields.map((field) => (
              <span key={field} className={`${columnFor(field)}-sp`}>
                {field === "effort"
                  ? effortScale.toUpperCase()
                  : FIELD_HEADINGS[field](unit)}
              </span>
            ))}
            {timeable ? <span className="ck-sp" /> : null}
            <span className="ck-sp" />
          </div>
        ) : null}

        <div className="small dim exnote" data-testid={`captured-target-${log.id}`}>
          {log.targetSnapshot
            ? `${log.targetSnapshot.exerciseId === log.exerciseId ? "Captured target" : "Inherited target from original exercise"}: ${capturedTargetSummary(log.targetSnapshot, unit)}. ${log.targetSnapshot.reason ?? ""}`
            : "Original target unknown; displayed suggestions use available plan/history."}
        </div>
        <ol>
          {sets.map((set) => (
            <SetRow
              key={set.id}
              set={set}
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
              // Handed down only to the row it names, so a row cannot seed its
              // duration from a stop that timed one of its siblings.
              stoppedWork={stoppedWork?.setId === set.id ? stoppedWork : null}
              onStartWork={() => onStartWork(set.id)}
              onStopWork={onStopWork}
            />
          ))}
        </ol>

        <div className="setfoot">
          {canRemove && lastSetRowIds[0] !== undefined ? (
            <Button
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
            size="sm"
            icon="plus"
            data-testid={`add-set-${log.id}`}
            disabled={busy || sets.length + sides.length > MAX_SETS_PER_EXERCISE}
            onClick={() => void add()}
          >
            Add set
          </Button>

          <Button
            size="sm"
            variant={log.painFlag ? "danger" : "plain"}
            data-testid={`pain-${log.id}`}
            aria-pressed={log.painFlag}
            disabled={busy}
            onClick={() => void togglePain()}
          >
            {log.painFlag ? "Clear pain flag" : "Flag pain"}
          </Button>

          <Button
            size="sm"
            icon="shuffle"
            data-testid={`substitute-${log.id}`}
            aria-expanded={picker !== null}
            disabled={busy}
            onClick={openPicker}
          >
            Substitute
          </Button>
        </div>
      </div>

      {error ? (
        <p
          role="alert"
          className="small err exnote"
          data-testid={`card-error-${log.id}`}
        >
          {error}
        </p>
      ) : null}
    </li>
  );
}
