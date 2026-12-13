"use client";

import { useCallback } from "react";

import { Icon } from "@/components/icon";
import { ExerciseCard } from "@/features/workouts/exercise-card";
import type { StoppedWork } from "@/features/workouts/set-row-fields";
import type { DemoVideo } from "@/lib/exercises/youtube-links";
import type { WorkoutBlock, WorkoutEntry } from "@/lib/workouts/exercise-groups";
import type { EntryUnit, UnitSystem } from "@/lib/workouts/load-units";
import type {
  SnapshotExerciseNamePayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";
import { blockSetProgress, currentEntryLogId } from "@/lib/workouts/workout-focus";

/**
 * The exercise boxes of the logger, in the plan's order, with supersets and
 * circuits wrapped as one unit.
 *
 * Every unit stays mounted; only its visibility moves. `SetRow` holds a load and
 * reps the user has typed but not yet completed in local state, and unmounting
 * a unit to hide it would discard exactly that.
 */
const NO_VIDEOS: readonly DemoVideo[] = [];

export function WorkoutExerciseList({
  blocks,
  walk,
  focused,
  focusIndex,
  onFocusUnit,
  currentLogId,
  anchorLogId,
  sessionId,
  exercisesById,
  exerciseNames,
  plan,
  unitSystem,
  unit,
  bodyweightKg,
  timingSetId,
  stoppedWork,
  onStartWork,
  onStopWork,
  onFinish,
  nameFor,
}: {
  /** The units in the plan's order. */
  blocks: readonly WorkoutBlock[];
  /** The units in the order they are walked. */
  walk: readonly WorkoutBlock[];
  /** One unit at a time, which is meaningless with a single unit. */
  focused: boolean;
  focusIndex: number;
  onFocusUnit: (index: number) => void;
  /** The exercise being worked: the only card that opens a row on its own. */
  currentLogId: string | null;
  /** The exercise the most recently completed set belongs to. */
  anchorLogId: string | null;
  sessionId: string;
  exercisesById: ReadonlyMap<string, SnapshotExerciseNamePayload>;
  exerciseNames: readonly SnapshotExerciseNamePayload[];
  plan: SnapshotTodayPlanPayload | null;
  unitSystem: UnitSystem;
  unit: EntryUnit;
  bodyweightKg: number | null;
  timingSetId: string | null;
  stoppedWork: StoppedWork | null;
  onStartWork: (setId: string) => void;
  onStopWork: (complete?: boolean) => void;
  /** Opens the finish sheet, offered where Next would be on the last unit. */
  onFinish: () => void;
  nameFor: (exerciseId: string) => string;
}) {
  /** One function for every card, so a card that is not advancing keeps its props. */
  const advanceUnit = useCallback(
    () => onFocusUnit(focusIndex + 1),
    [onFocusUnit, focusIndex],
  );

  function card(
    entry: WorkoutEntry,
    /** The partner whose turn it is and its next open set, inside a group. */
    turn: ReturnType<typeof turnIn>,
    joined: boolean,
    /** Only an ungrouped block is its own row; a group's wrapper carries these. */
    unitOptions: {
      hidden?: boolean;
      advance?: (() => void) | null;
      finish?: (() => void) | null;
      /** Where the card stands among its group's partners, top first. */
      index?: number;
    } = {},
  ) {
    /**
     * The exercise behind the log row, which carries the two columns that
     * decide what the card renders: `modality` picks the controls and
     * `laterality` decides whether a set is one row or a pair.
     *
     * An exercise the snapshot never named still gets a card. It is a workout
     * someone is part-way through, and a missing name is not a reason to hide
     * the sets they have already logged — the strength variant is the fallback
     * `setVariantFor` would reach anyway.
     */
    const exercise = exercisesById.get(entry.log.exerciseId);

    /**
     * Shown only on the card whose set was just completed, and only while the
     * round goes on in another partner: after the last partner of a round it
     * points back to the first, and once the group is done it gives way to
     * Next exercise. A cue standing permanently beside every partner would be
     * decoration; this one appears at the one moment it is an instruction.
     */
    const cue =
      turn === null ||
      entry.log.id !== anchorLogId ||
      turn.entry.log.id === entry.log.id
        ? null
        : {
            name: nameFor(turn.entry.log.exerciseId),
            setId: turn.setId,
            up: turn.index < (unitOptions.index ?? 0),
          };

    return (
      <ExerciseCard
        key={entry.log.id}
        unitHidden={unitOptions.hidden ?? false}
        current={entry.log.id === currentLogId}
        holdsNewestTick={entry.log.id === anchorLogId}
        log={entry.log}
        planned={entry.planned}
        name={exercise?.name ?? "Unnamed exercise"}
        mediaGifPath={exercise?.mediaGifPath ?? null}
        mediaImagePath={exercise?.mediaImagePath ?? null}
        demoVideos={exercise?.demoVideos ?? NO_VIDEOS}
        modality={
          exercise?.modality ?? entry.log.targetSnapshot?.modality ?? "strength"
        }
        assisted={exercise?.assisted ?? false}
        laterality={exercise?.laterality ?? null}
        partnerLabel={entry.partnerLabel}
        partnerName={entry.partnerName}
        cueName={cue?.name ?? null}
        cueSetId={cue?.setId ?? null}
        cueUp={cue?.up ?? false}
        retired={exercise?.retired ?? false}
        joinedToPrevious={joined}
        sessionId={sessionId}
        exerciseNames={exerciseNames}
        plan={plan}
        unitSystem={unitSystem}
        unit={unit}
        bodyweightKg={bodyweightKg}
        timingSetId={timingSetId}
        stoppedWork={stoppedWork}
        onStartWork={onStartWork}
        onStopWork={onStopWork}
        onNext={unitOptions.advance ?? null}
        onFinish={unitOptions.finish ?? null}
      />
    );
  }

  return (
    <ol className="nx-exlist" data-testid="workout-exercise-list">
      {blocks.map((block) => {
        const unitHidden = focused && block.key !== walk[focusIndex]?.key;
        /**
         * The way on from a finished unit: only the unit on screen has one,
         * and only while a unit follows it in the walk.
         */
        const blockProgress = blockSetProgress(block);
        const blockDone =
          !unitHidden &&
          blockProgress.total > 0 &&
          blockProgress.done === blockProgress.total;
        const lastInWalk = !focused || focusIndex === walk.length - 1;
        const advance = focused && blockDone && !lastInWalk ? advanceUnit : null;
        /** The same place on the last unit of the walk holds Finish workout. */
        const finish = blockDone && lastInWalk ? onFinish : null;

        return block.group === null ? (
          block.entries.map((entry) =>
            card(entry, null, false, { hidden: unitHidden, advance, finish }),
          )
        ) : (
          <li
            key={block.key}
            className="nx-group"
            hidden={unitHidden}
            data-testid={`group-${block.group.id}`}
          >
            {/*
              What the group IS, said once above its partners rather than
              repeated on each. A superset is one thing the user walks
              through, and its rounds belong to the whole of it.
            */}
            <div className="nx-group-head">
              <Icon name="link" />
              <p className="nx-group-what">
                <span data-testid={`group-label-${block.group.id}`}>{block.label}</span>
                {" · "}
                {block.group.kind === "circuit" ? "Circuit" : "Superset"}
                {block.group.rounds === null ? null : ` · ${block.group.rounds} rounds`}
                {" · back-to-back, rest after all"}
              </p>
            </div>

            <ol className="nx-group-list">
              {block.entries.map((entry, entryIndex) => {
                const last = entryIndex === block.entries.length - 1;
                return card(entry, turnIn(block), entryIndex > 0, {
                  // Once, on the last partner: the unit is finished together.
                  advance: last ? advance : null,
                  finish: last ? finish : null,
                  index: entryIndex,
                });
              })}
            </ol>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * Whose turn it is in a group, and the set to do: the partner holding the
 * lowest-numbered open set (`currentEntryLogId`), which after the last partner
 * of a round is the first one again. Null once the group is done.
 */
function turnIn(
  block: WorkoutBlock,
): { entry: WorkoutEntry; setId: string; index: number } | null {
  const logId = currentEntryLogId(block);
  const index = block.entries.findIndex((each) => each.log.id === logId);
  const entry = block.entries[index];
  if (entry === undefined) return null;

  const open = entry.log.setLogs
    .filter((set) => !set.completed)
    .reduce<(typeof entry.log.setLogs)[number] | null>(
      (lowest, set) =>
        lowest === null || set.setNumber < lowest.setNumber ? set : lowest,
      null,
    );
  return open === null ? null : { entry, setId: open.id, index };
}
