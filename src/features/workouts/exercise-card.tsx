"use client";

import { useState } from "react";

import { Icon } from "@/components/icon";
import { Button, Media } from "@/components/nx";
import { ItemMenu, type ItemMenuAction } from "@/components/ui/item-menu";
import { YoutubeLinks } from "@/features/exercises/youtube-links";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { openConfirm } from "@/features/ui/confirm-sheet";
import { openSheet, toast } from "@/features/ui/sheet-store";
import { flagPain } from "@/features/workouts/exercise-operations";
import {
  columnFor,
  FIELD_HEADINGS,
  SetRow,
  type StoppedWork,
} from "@/features/workouts/set-row";
import { addSet, removeSet, restoreSets } from "@/features/workouts/set-operations";
import { SubstitutePicker } from "@/features/workouts/substitute-picker";
import type { PrescriptionKind } from "@/domain/progression/next-prescription";
import {
  capturedTargetFor,
  previousSummaryCopy,
  targetLine,
} from "@/lib/workouts/target-copy";
import { chipOf, describeTarget, renderWhy } from "@/lib/progression/why-copy";
import type { EntryUnit, UnitSystem } from "@/lib/workouts/load-units";
import { setVariantFor, sidesFor, variantHasField } from "@/lib/workouts/modality";
import { isMeasured } from "@/lib/workouts/set-entry";
import { feelOfSet, summarizeWorkingSets } from "@/lib/workouts/set-summary";
import { recordThresholdKg } from "@/lib/workouts/workout-summary";
import type { DemoVideo } from "@/lib/exercises/youtube-links";
import type {
  SnapshotActiveSessionPayload,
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

/**
 * The one tempo the planned sets agree on, or null when they differ or there
 * is none: shown once on the exercise rather than under every set.
 */
function sharedTempo(planned: PlannedExercise | null): string | null {
  const tempos = new Set(planned?.plannedSets?.items.map((item) => item.tempo));
  const [only] = tempos;
  return tempos.size === 1 && only ? only : null;
}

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
}) {
  const { engine, db } = useSyncEngine();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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

  const sets = [...log.setLogs].sort((a, b) => a.setNumber - b.setNumber);
  const doneSets = sets.filter((set) => set.completed).length;
  const finished = sets.length > 0 && doneSets === sets.length;
  const nextSet = sets.find((set) => !set.completed) ?? null;
  const openSetId = current ? (nextSet?.id ?? null) : null;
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
  const headTarget = [
    targetLine(log.targetSnapshot, unit),
    tempo && `Tempo ${tempo}`,
    sides.length === 2 && "each side",
  ]
    .filter(Boolean)
    .join(" · ");

  /*
   * The start froze the engine's reason into the target, so it is usually the
   * why line's own words. A reason of its own (a manual target, say) is read
   * in the same sheet, after the engine's.
   */
  const capturedReason = log.targetSnapshot?.reason ?? null;
  const targetReason =
    capturedReason === null || (chip !== null && capturedReason === why)
      ? null
      : capturedReason;

  const whyLine = why ?? targetReason;

  const threshold = recordThresholdKg(log, planned);

  /**
   * One write, then the refresh-and-nudge every mutation in the logger does. A
   * failure is said, not swallowed: a button that silently does nothing is how
   * a user comes to distrust the whole screen. Resolves to whether the write
   * was stored, for the caller that offers an undo.
   *
   * The busy flag is released whatever happens after the write: a queue read
   * that throws must not leave every control of the card disabled.
   */
  async function run(
    action: (database: NonNullable<typeof db>) => Promise<unknown>,
    failure: string,
  ): Promise<boolean> {
    if (db === null || busy) return false;

    setBusy(true);
    setError(null);

    try {
      try {
        await action(db);
      } catch {
        setError(failure);
        return false;
      }

      try {
        await engine?.refreshState();
      } catch {
        // The change is on disk; the next queue read shows it.
      }
    } finally {
      setBusy(false);
    }

    void engine?.triggerDrain();
    return true;
  }

  async function add(): Promise<void> {
    await run(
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

  /**
   * Takes the last set off. A set that was marked done asks first, since what it
   * holds is a performance; either way the removal can be taken back for a few
   * seconds, which puts the same rows back with what they held.
   */
  function requestRemove(): void {
    const rows = sets.filter((set) => lastSetRowIds.includes(set.id));
    if (rows.length === 0) return;

    if (rows.some((set) => set.completed)) {
      openConfirm({
        title: rows.length === 2 ? "Remove both sides?" : "Remove this set?",
        body: "It is marked done. Removing it takes its numbers out of this workout.",
        confirmLabel: "Remove",
        cancelLabel: "Keep it",
        danger: true,
        testId: `remove-confirm-${log.id}`,
        onConfirm: () => void remove(rows),
      });
      return;
    }

    void remove(rows);
  }

  async function remove(
    rows: readonly ExerciseLog["setLogs"][number][],
  ): Promise<void> {
    const removed = await run(
      (database) =>
        removeSet(database, { sessionId, setLogIds: rows.map((set) => set.id) }),
      "This device could not store that removal. The set is unchanged.",
    );
    if (!removed) return;

    toast(rows.length === 2 ? "Both sides removed." : "Set removed.", {
      label: "Undo",
      run: () =>
        void run(
          (database) =>
            restoreSets(database, { sessionId, exerciseLogId: log.id, sets: rows }),
          "This device could not bring the set back. It stays removed.",
        ),
    });
  }

  /**
   * Flags or clears pain. Read off the projected session, not local state, so
   * the flag survives a reload and a failed write never leaves the screen
   * claiming it was recorded (PRODUCT_SPEC §17: progression reads it).
   */
  async function togglePain(): Promise<void> {
    await run(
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
    openSheet((close) => (
      <SubstitutePicker
        log={log}
        name={name}
        sessionId={sessionId}
        exerciseNames={exerciseNames}
        plan={plan}
        engine={engine}
        db={db}
        onDone={close}
      />
    ));
  }

  /** The reason in full, with the target it argues for. */
  function openWhy(): void {
    if (whyLine === null) return;
    const target = prescription === null ? null : describeTarget(prescription);
    openSheet((close) => (
      <div data-testid={`why-sheet-${log.id}`} className="grid gap-3">
        <h3>Why this target</h3>
        {target === null ? null : (
          <p className="text-[15px] font-semibold tabular-nums">{target}</p>
        )}
        {[why, targetReason].map((reason) =>
          reason === null ? null : (
            <p key={reason} className="text-[15px] leading-normal text-nx-muted">
              {reason}
            </p>
          ),
        )}
        <Button className="w-full" onClick={close}>
          Done
        </Button>
      </div>
    ));
  }

  /** The exercise now in the slot, so a substitute offers its own videos. */
  function openVideos(): void {
    openSheet((close) => (
      <div data-testid={`videos-sheet-${log.id}`} className="grid gap-3">
        <h3>Demo videos</h3>
        <div className="nx-yt-row">
          <YoutubeLinks
            exerciseName={name}
            videos={demoVideos}
            testIdPrefix={`youtube-${log.id}`}
          />
        </div>
        <Button className="w-full" onClick={close}>
          Done
        </Button>
      </div>
    ));
  }

  /*
   * Everything beyond logging sets sits behind the one menu. Built each render
   * but read only when it opens, so the pain label and the busy state are the
   * ones of that moment.
   */
  const menuActions: ItemMenuAction[] = [
    {
      key: "substitute",
      label: "Substitute",
      icon: "shuffle",
      disabled: busy,
      onSelect: openPicker,
      testId: `substitute-${log.id}`,
    },
    {
      key: "pain",
      label: log.painFlag ? "Clear pain flag" : "Flag pain",
      icon: "flag",
      disabled: busy,
      onSelect: () => void togglePain(),
      testId: `pain-${log.id}`,
    },
    {
      key: "videos",
      label: "Demo videos",
      icon: "play",
      onSelect: openVideos,
      testId: `videos-${log.id}`,
    },
    ...(canRemove && lastSetRowIds[0] !== undefined
      ? [
          {
            key: "remove-set",
            label: lastSetRowIds.length === 2 ? "Remove both sides" : "Remove set",
            icon: "minus" as const,
            danger: true,
            disabled: busy,
            onSelect: requestRemove,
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
            {headTarget === "" ? null : (
              <p
                className="nx-ex-sub tabular-nums"
                data-testid={`exercise-target-${log.id}`}
              >
                {headTarget}
              </p>
            )}
          </div>
          {finished ? (
            <button
              type="button"
              className="nx-ex-fold"
              aria-expanded={!folded}
              onClick={() => {
                setFoldChoice(!folded);
              }}
            >
              <Icon name={folded ? "chevronDown" : "chevronUp"} />
              <span className="sr-only">{folded ? "Show sets" : "Hide sets"}</span>
            </button>
          ) : null}
          <ItemMenu item={name} actions={menuActions} testId={`menu-${log.id}`} />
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
            What changed, drawn as a diff: last time as the old line, then the
            reason for today's target, which opens in full on a tap.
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
            {whyLine === null ? null : (
              <button
                type="button"
                className="nx-diff-why"
                data-testid={`why-${log.id}`}
                onClick={openWhy}
              >
                {/* Beside a verdict chip the sentence explains it; with none it is a wall of text, so the sheet holds it. */}
                <span>{chip === null ? "Why this target" : whyLine}</span>
                <Icon name="chevronRight" />
              </button>
            )}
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

          {retired ? (
            <p className="nx-ex-note" data-testid={`retired-${log.id}`}>
              This exercise has been retired from the library. You can still log it, or
              substitute it from the menu.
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
            <div
              className="nx-set-cols"
              aria-hidden="true"
              data-testid={`set-cols-${log.id}`}
            >
              <span className="nx-set-n">Set</span>
              <span className="nx-set-last">Last</span>
              <span className="nx-set-cells">
                {measured.map((field) => (
                  <span key={field} className="nx-set-cell" data-col={columnFor(field)}>
                    {FIELD_HEADINGS[field](unit)}
                  </span>
                ))}
              </span>
              {timeable ? <span className="nx-set-go" /> : null}
              <span className="nx-set-check">
                <Icon name="check" />
              </span>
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
                unitSystem={unitSystem}
                unit={unit}
                bodyweightKg={bodyweightKg}
                recordThresholdKg={threshold}
                timing={timingSetId === set.id}
                // Only to the set it names, so a line cannot take a sibling's duration.
                stoppedWork={stoppedWork?.setId === set.id ? stoppedWork : null}
                onStartWork={() => onStartWork(set.id)}
                onStopWork={onStopWork}
                open={openSetId === set.id}
                feelOpen={autoFeelId === set.id || reopenedFeelId === set.id}
                feelFocus={reopenedFeelId === set.id && autoFeelId !== set.id}
                onFeelOpen={() =>
                  setFeelReopened({ setId: set.id, over: newestTickId })
                }
              />
            ))}
          </ol>

          <div className="nx-ex-foot">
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
            {/*
              At the foot of the finished exercise, where the last tick leaves
              the thumb: the focus bar above stays where it is, and this saves
              the trip back up to it.
            */}
            {finished && onNext !== null ? (
              <Button
                variant="primary"
                size="sm"
                icon="chevronRight"
                data-testid={`next-exercise-${log.id}`}
                onClick={onNext}
              >
                Next exercise
              </Button>
            ) : null}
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
