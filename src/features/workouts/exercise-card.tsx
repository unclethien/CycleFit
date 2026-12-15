"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { ItemMenuAction } from "@/components/ui/item-menu";
import { slotHistoryKg } from "@/domain/workouts/load-plausibility";
import { useSyncHandles } from "@/features/offline/sync-engine-provider";
import type {
  ExerciseLog,
  PlannedExercise,
} from "@/features/workouts/exercise-card-types";
import {
  ExerciseDiff,
  ExerciseFoot,
  ExerciseHead,
  ExerciseMedia,
  ExerciseCue,
  ExerciseNotes,
  ExerciseOnward,
  SetColumnHeadings,
} from "@/features/workouts/exercise-card-parts";
import {
  openSubstitutePicker,
  hasExerciseDetails,
  openExerciseDetails,
  openVideosSheet,
  openWhySheet,
} from "@/features/workouts/exercise-card-sheets";
import { revealOnward } from "@/features/workouts/reveal-unit";
import { SetRow } from "@/features/workouts/set-row";
import type { StoppedWork } from "@/features/workouts/set-row-fields";
import { useExerciseCardWrites } from "@/features/workouts/use-exercise-card-writes";
import {
  capturedTargetFor,
  previousSummaryCopy,
  planRepRange,
  targetLine,
  targetSnapshotForDisplay,
} from "@/lib/workouts/target-copy";
import {
  chipOf,
  currentReason,
  isCapturedReason,
  renderWhy,
} from "@/lib/progression/why-copy";
import type { EntryUnit, UnitSystem } from "@/lib/workouts/load-units";
import { setVariantFor, sidesFor, variantHasField } from "@/lib/workouts/modality";
import { plannedForDisplay } from "@/lib/workouts/planned-exercise";
import { carryAfterFor, isMeasured } from "@/lib/workouts/set-entry";
import { feelOfSet, summarizeWorkingSets } from "@/lib/workouts/set-summary";
import { recordThresholdKg } from "@/lib/workouts/workout-summary";
import type { DemoVideo } from "@/lib/exercises/youtube-links";
import type {
  SnapshotExerciseNamePayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";

/**
 * One exercise of the workout as a box of the log: its name and target in the
 * grey header with its one menu, what changed since last time as a diff with
 * its reason behind a tap, then a line per set.
 *
 * The plan row behind the exercise carries both the targets and the previous
 * performance the snapshot embedded (§2), so it is resolved once here and
 * handed down rather than looked up per set.
 *
 * What the box draws is in `exercise-card-parts.tsx`, its writes in
 * `use-exercise-card-writes.ts` and the sheets it opens in
 * `exercise-card-sheets.tsx`; this file works out what they all show.
 */

/**
 * The operation schema's cap on set rows per exercise. Counted in rows: a
 * unilateral set spends two, and going over does not degrade — `add_set` fails
 * to parse and nothing is added.
 */
const MAX_SETS_PER_EXERCISE = 40;

/** Up to three measurements share one line under a column heading; more wrap. */
const COMPACT_FIELD_LIMIT = 3;

/**
 * The one tempo the planned working sets agree on, or null when they differ or
 * there is none: shown once on the exercise rather than under every set. A
 * warm-up without a tempo does not hide it, as on Plan; with no working sets,
 * the warm-ups' tempo is the exercise's.
 */
function sharedTempo(planned: PlannedExercise | null): string | null {
  const items = planned?.plannedSets?.items ?? [];
  const working = items.filter((item) => item.role !== "warmup");
  const tempos = new Set(
    (working.length > 0 ? working : items).map((item) => item.tempo),
  );
  const [only] = tempos;
  return tempos.size === 1 && only ? only : null;
}

/**
 * Memoized: a tap on one set re-renders the card that holds it and no other.
 * The props are all identity-stable between renders (the session projection is
 * structurally shared, and the callbacks the screen hands down are stable), so a
 * card whose own log did not change is skipped.
 */
export const ExerciseCard = memo(function ExerciseCard({
  log,
  planned: slotPlanned,
  name,
  mediaGifPath,
  mediaImagePath,
  demoVideos,
  modality,
  assisted = false,
  laterality,
  partnerLabel,
  partnerName = null,
  cueName = null,
  cueSetId = null,
  cueUp = false,
  retired = false,
  joinedToPrevious = false,
  unitHidden = false,
  current = false,
  holdsNewestTick = false,
  sessionId,
  exerciseNames,
  plan,
  unitSystem,
  unit,
  bodyweightKg,
  timingSetId,
  stoppedWork,
  onStartWork,
  onStopWork,
  onNext = null,
  onFinish = null,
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
  /** The exercise's own flag: its sets record assistance, never a load. */
  assisted?: boolean;
  /** Decides whether an added set is one line or a left/right pair. */
  laterality: string | null;
  /** `A1`, `A2` … when this exercise is a partner in a superset or circuit. */
  partnerLabel: string | null;
  /** The chip in full: `Superset Triceps, exercise 1 of 2`. */
  partnerName?: string | null;
  /**
   * The partner whose turn it is, by name, and the set its row is for: the
   * cue to go there, shown only right after a set in this card was completed.
   * Two plain values rather than one object, so the memoised card is not
   * redrawn for a cue that did not change.
   */
  cueName?: string | null;
  cueSetId?: string | null;
  /** Whether the partner the cue goes to lies above this card. */
  cueUp?: boolean;
  /** The library has retired this exercise; the plan still carries it. */
  retired?: boolean;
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
  /** The exercise the user is on: its next set opens with the steppers under it. */
  current?: boolean;
  /**
   * Whether the newest tick of the whole workout is in this card. Only that
   * card shows its "How did it feel?" line on its own, and keeps it in view
   * when the tick finished the exercise.
   */
  holdsNewestTick?: boolean;
  sessionId: string;
  /** The snapshot's name list, which also carries this exercise's substitutes. */
  exerciseNames: readonly SnapshotExerciseNamePayload[];
  /** Today's plan, read for the slot a substituted log still belongs to. */
  plan: SnapshotTodayPlanPayload | null;
  unitSystem: UnitSystem;
  unit: EntryUnit;
  bodyweightKg: number | null;
  /** The set the work timer is running for, anywhere in the workout. */
  timingSetId: string | null;
  /** The duration the last Stop produced, for whichever set it was timing. */
  stoppedWork: StoppedWork | null;
  onStartWork: (setId: string) => void;
  onStopWork: () => void;
  /**
   * Moves on to the next exercise, offered at the foot of a finished card that
   * has one. Null when there is nothing to move to, or when the screen shows
   * every exercise at once and there is no "next" to be taken to.
   */
  onNext?: (() => void) | null;
  /**
   * Opens the finish sheet, offered in Next's place on the last exercise of
   * the walk once it is done. Null everywhere else.
   */
  onFinish?: (() => void) | null;
}) {
  const { engine, db } = useSyncHandles();
  /*
   * After a substitution the slot's plan row and captured target still hold
   * the replaced exercise's weights, last performance and verdict. Everything
   * below reads them through these two, which keep the slot's sets, reps and
   * rest and drop what belongs to the other lift; both keep their identity
   * between renders, so the rows below stay memoised.
   */
  const exerciseId = log.exerciseId;
  const planned = useMemo(
    () => plannedForDisplay(slotPlanned, { exerciseId }),
    [slotPlanned, exerciseId],
  );
  // Reps a swapped-out exercise earned give way to the slot's plan.
  const snapshot = targetSnapshotForDisplay(log, { planned: slotPlanned });
  // A weight ticked on the exercise swapped out never carries onto this one.
  const carryAfterMs = carryAfterFor(log);
  /**
   * What the lifter chose for a finished exercise with the fold button: true to
   * hide its sets, false to show them, null to let the card decide.
   */
  const [foldChoice, setFoldChoice] = useState<boolean | null>(null);
  /**
   * A ticked row whose "How did it feel?" taps the lifter opened again, and the
   * newest tick it was opened over: a later tick moves the taps on, so it
   * replaces this without anything resetting it.
   */
  const [feelReopened, setFeelReopened] = useState<{
    setId: string;
    over: string | null;
  } | null>(null);

  // Keeps its identity until the log's own sets change, because every row below
  // takes it as a prop.
  const sets = useMemo(
    () => [...log.setLogs].sort((a, b) => a.setNumber - b.setNumber),
    [log.setLogs],
  );
  const doneSets = sets.filter((set) => set.completed).length;
  const finished = sets.length > 0 && doneSets === sets.length;
  const nextSet = sets.find((set) => !set.completed) ?? null;
  const openSetId = current ? (nextSet?.id ?? null) : null;
  /*
   * Resolved once per exercise, not per set: every set of one exercise poses
   * the same measurements, and two lines disagreeing about what is being
   * recorded would be a fault. Read off the slot as stored, not as displayed:
   * whether the slot records assistance is its shape, which a substitution
   * keeps so a set in progress does not change under the lifter. The replaced
   * exercise's assist weight itself is not shown; the rows read the display
   * target, which has none.
   */
  const workingTarget = log.targetSnapshot?.sets.find((set) => !set.isWarmup) ?? null;
  const targetAssistedLoadKg = log.targetSnapshot
    ? workingTarget?.values.assistedLoadKg == null
      ? null
      : String(workingTarget.values.assistedLoadKg)
    : slotPlanned?.targetAssistedLoadKg;
  const variant = useMemo(
    () => setVariantFor({ modality, assisted, targetAssistedLoadKg }),
    [modality, assisted, targetAssistedLoadKg],
  );
  /*
   * Warm-ups are skipped: the engine ignores them, so they ask nothing and a
   * warm-up tick must not take the line from the working set above it.
   */
  const newestTick = sets
    .filter((set) => set.completed && !set.isWarmup)
    .reduce<{ set: ExerciseLog["setLogs"][number]; at: number } | null>(
      (newest, set) => {
        const at = set.completedAt === null ? 0 : Date.parse(set.completedAt) || 0;
        return newest === null || at >= newest.at ? { set, at } : newest;
      },
      null,
    )?.set;
  const newestTickId = newestTick?.id ?? null;
  const openFeel = useCallback(
    (setId: string) => setFeelReopened({ setId, over: newestTickId }),
    [newestTickId],
  );
  const asksFeel = variantHasField(variant, "effort");
  /*
   * A row has its taps open when it is the newest tick of the workout, or the
   * one the lifter reopened by its word; the two sit side by side so reopening
   * an earlier row never strands an unrated newest one. A later tick in this
   * card replaces the reopened row.
   */
  const autoFeelId = holdsNewestTick ? newestTickId : null;
  const reopenedFeelId =
    feelReopened !== null && feelReopened.over === newestTickId
      ? feelReopened.setId
      : null;
  /*
   * A finished exercise folds, except while its last tick is the workout's
   * newest and still unrated: folding then would hide the very line just asked.
   */
  const holdsFeelLine =
    asksFeel &&
    holdsNewestTick &&
    newestTick !== undefined &&
    feelOfSet(newestTick) === null;
  const folded = finished && (foldChoice ?? !holdsFeelLine);

  /*
   * When the card folds by itself (its last tick rated, or a tick that asks no
   * rating), focus would be left in the hidden body and the way on could be
   * below the screen. It is handed to Next, or Finish on the last exercise, or
   * else to the cue to the partner whose turn it is. A superset finished on an
   * earlier partner, after the last one had already folded, keeps its way on
   * in that last card: focus goes there. Only focus left in this card moves: a
   * partner that folds because another partner's tick ended the group leaves
   * focus on that tick. Not on mount, and not when the lifter folded the card
   * with its button.
   */
  const card = useRef<HTMLLIElement>(null);
  const onward = useRef<HTMLButtonElement>(null);
  const cueButton = useRef<HTMLButtonElement>(null);
  const wasFolded = useRef(folded);
  useEffect(() => {
    const foldedNow = folded && !wasFolded.current && foldChoice === null;
    wasFolded.current = folded;
    if (!foldedNow || card.current === null) return;
    const group = card.current.closest<HTMLElement>(".nx-group");
    const control =
      onward.current ??
      cueButton.current ??
      group?.querySelector<HTMLElement>(".nx-ex-onward button") ??
      null;
    if (control === null) return;
    revealOnward(card.current, control);
  }, [folded, foldChoice]);

  const previous = planned?.previousPerformance ?? null;

  /*
   * The engine's verdict, shown only when there is one. Progression switched
   * off and a snapshot from before prescriptions both read as plain logging:
   * no pill, no reason.
   */
  const prescription = planned?.prescription ?? null;
  const chip = prescription === null ? null : chipOf(prescription);
  const why = prescription === null ? null : renderWhy(prescription.why);

  /*
   * The cells the row types into. A rating is no cell: where the variant takes
   * one (strength, bodyweight and assisted lifts, whatever the plan targets),
   * each ticked row gets its taps from `SetRow`.
   */
  const measured = variant.fields.filter(isMeasured);
  const sides = sidesFor(laterality);
  const compact = measured.length <= COMPACT_FIELD_LIMIT;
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

  const tempo = variantHasField(variant, "reps") ? sharedTempo(planned) : null;
  const headTarget =
    targetLine(snapshot, unit, planRepRange(slotPlanned), "compact", tempo) ?? "";
  const headTargetSpoken =
    targetLine(snapshot, unit, planRepRange(slotPlanned), "spoken", tempo) ?? "";

  /*
   * The start froze the engine's reason into the target, so it is usually the
   * why line's own words. A reason of its own (a manual target, say) is read
   * in the same sheet, after the engine's.
   */
  const capturedReason = currentReason(snapshot?.reason);
  const targetReason =
    capturedReason === null || isCapturedReason(capturedReason, prescription?.why)
      ? null
      : capturedReason;

  const whyLine = why ?? targetReason;

  const threshold = recordThresholdKg(log, planned);
  const loadHistoryKg = slotHistoryKg({ planned, exerciseId, variant });
  const writes = useExerciseCardWrites({ sessionId, log, sets, sides, lastSetRowIds });
  const { busy } = writes;

  /*
   * Everything beyond logging sets sits behind the one menu. Built each render
   * but read only when it opens, so the pain label and the busy state are the
   * ones of that moment.
   */
  // The words the saved copy carries about the exercise now in the slot.
  const details = exerciseNames.find((entry) => entry.id === log.exerciseId)?.details;
  const menuActions: ItemMenuAction[] = [
    {
      key: "substitute",
      label: "Substitute",
      icon: "shuffle",
      disabled: busy,
      onSelect: () =>
        openSubstitutePicker({ log, name, sessionId, exerciseNames, plan, engine, db }),
      testId: `substitute-${log.id}`,
    },
    {
      key: "pain",
      label: log.painFlag ? "Clear pain flag" : "Flag pain",
      icon: "flag",
      disabled: busy,
      onSelect: () => void writes.togglePain(),
      testId: `pain-${log.id}`,
    },
    {
      key: "videos",
      label: "Demo videos",
      icon: "play",
      onSelect: () => openVideosSheet({ logId: log.id, name, demoVideos }),
      testId: `videos-${log.id}`,
    },
    ...(hasExerciseDetails(details)
      ? [
          {
            key: "details",
            label: "Exercise details",
            icon: "info" as const,
            onSelect: () => openExerciseDetails({ name, details }),
            testId: `details-${log.id}`,
          },
        ]
      : []),
    ...(canRemove && lastSetRowIds[0] !== undefined
      ? [
          {
            key: "remove-set",
            label: lastSetRowIds.length === 2 ? "Remove both sides" : "Remove set",
            icon: "minus" as const,
            danger: true,
            disabled: busy,
            onSelect: writes.requestRemove,
            testId: `remove-set-${lastSetRowIds[0]}`,
          },
        ]
      : []),
  ];

  /*
   * Last time is each set's own Last column wherever the sets share one
   * heading. A line says it only where a column cannot: wrapped lines with
   * their own labels, and a history too long to compare set by set.
   */
  const previousCopy = planned?.previousPerformanceSummary
    ? previousSummaryCopy(planned.previousPerformanceSummary, unit)
    : previous && !compact
      ? summarizeWorkingSets(previous.sets, unit)
      : null;

  return (
    <li
      ref={card}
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
        <ExerciseHead
          logId={log.id}
          name={name}
          partnerLabel={partnerLabel}
          partnerName={partnerName}
          verdict={
            prescription === null || chip === null
              ? null
              : { kind: prescription.kind, label: chip }
          }
          headTarget={headTarget}
          headTargetSpoken={headTargetSpoken}
          finished={finished}
          folded={folded}
          onToggleFold={() => {
            setFoldChoice(!folded);
          }}
          menuActions={menuActions}
        />

        <ExerciseCue
          logId={log.id}
          name={cueName}
          setId={cueSetId}
          upward={cueUp}
          buttonRef={cueButton}
        />

        <div className="nx-ex-body" hidden={folded}>
          {/*
            Minimizable here only: mid-session the animation competes with the
            next number to type. Half size inside a superset, where two
            movements share the screen.
          */}
          <ExerciseMedia
            logId={log.id}
            name={name}
            gifPath={mediaGifPath}
            imagePath={mediaImagePath}
            compact={joinedToPrevious || partnerLabel !== null}
          />

          <ExerciseDiff
            logId={log.id}
            previousCopy={previousCopy}
            whyLine={whyLine}
            hasVerdict={chip !== null}
            onOpenWhy={() => {
              if (whyLine === null) return;
              openWhySheet({ logId: log.id, prescription, why, targetReason });
            }}
          />

          <ExerciseNotes log={log} retired={retired} />

          {compact ? (
            <SetColumnHeadings
              logId={log.id}
              measured={measured}
              unit={unit}
              timeable={timeable}
            />
          ) : null}

          <ol className="nx-set-list">
            {sets.map((set) => (
              <SetRow
                key={set.id}
                set={set}
                siblings={sets}
                target={capturedTargetFor(snapshot, set)}
                siblingTargets={snapshot?.sets}
                carryAfterMs={carryAfterMs}
                exerciseId={exerciseId}
                planned={planned}
                variant={variant}
                compact={compact}
                sessionId={sessionId}
                exerciseName={name}
                unitSystem={unitSystem}
                unit={unit}
                bodyweightKg={bodyweightKg}
                takesLoad={
                  exerciseNames.find((entry) => entry.id === log.exerciseId)
                    ?.takesLoad === true
                }
                recordThresholdKg={threshold}
                loadHistoryKg={loadHistoryKg}
                timing={timingSetId === set.id}
                // Only to the set it names, so a line cannot take a sibling's duration.
                stoppedWork={stoppedWork?.setId === set.id ? stoppedWork : null}
                onStartWork={onStartWork}
                onStopWork={onStopWork}
                open={openSetId === set.id}
                feelOpen={autoFeelId === set.id || reopenedFeelId === set.id}
                feelFocus={reopenedFeelId === set.id && autoFeelId !== set.id}
                onFeelOpen={openFeel}
              />
            ))}
          </ol>

          <ExerciseFoot
            logId={log.id}
            addDisabled={busy || sets.length + sides.length > MAX_SETS_PER_EXERCISE}
            onAdd={() => void writes.add()}
          />
        </div>

        {finished ? (
          <ExerciseOnward
            logId={log.id}
            onNext={onNext}
            onFinish={onFinish}
            buttonRef={onward}
          />
        ) : null}
      </section>

      {writes.error ? (
        <p role="alert" className="nx-ex-error" data-testid={`card-error-${log.id}`}>
          {writes.error}
        </p>
      ) : null}
    </li>
  );
});
