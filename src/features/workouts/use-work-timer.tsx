"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { openSheet, type SheetHandle } from "@/features/ui/sheet-store";
import type { StoppedWork } from "@/features/workouts/set-row-fields";
import { WorkTimerSheet, workTitle } from "@/features/workouts/work-timer";
import { plannedExerciseFor } from "@/lib/workouts/planned-exercise";
import { targetSnapshotForDisplay } from "@/lib/workouts/target-copy";
import { unlockRestCue } from "@/lib/workouts/rest-cue";
import type {
  SnapshotActiveSessionPayload,
  SnapshotExerciseNamePayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";
import { durationFrom } from "@/lib/workouts/work-timer";

type Running = { setId: string; startedAtMs: number };

/**
 * The held set's clock for the workout on screen, and the locked sheet that
 * shows it.
 *
 * The set currently being timed, and the duration the last stop produced, are
 * component state, by decision taken before this UI existed: `completedAt`
 * minus `durationSeconds` already reconstructs the start, so a persisted field
 * would say a third time what two fields on the wire already say. A discarded
 * page loses a running timer and the user types the duration into the cell that
 * is already on the row.
 *
 * One timer at a time, for the whole screen, because a person performs one set
 * at a time. Starting a second replaces the first rather than running two clocks
 * that disagree about what is happening.
 *
 * The stop is kept rather than pushed, because the row owns its own draft — a
 * cardio set records distance, speed and incline beside the duration, so the
 * sheet filling in a payload directly would either drop those or fork the write
 * path the row already owns. The row reads the stop and seeds its duration cell
 * from it.
 */
export function useWorkTimer({
  active,
  plan,
  exercisesById,
}: {
  active: SnapshotActiveSessionPayload | null;
  plan: SnapshotTodayPlanPayload | null;
  exercisesById: ReadonlyMap<string, SnapshotExerciseNamePayload>;
}): {
  stopped: StoppedWork | null;
  /** The row's Stop and the sheet's Stop agree because both read this. */
  timingSetId: string | null;
  startWork: (setId: string) => void;
  stopWork: (complete?: boolean) => void;
} {
  const [running, setRunningState] = useState<Running | null>(null);
  const [stopped, setStopped] = useState<StoppedWork | null>(null);

  /**
   * The same value as `running`, written by the handlers that change it, so Stop
   * and Cancel act on the timer that is running at the tap — never on the one an
   * earlier render drew — without being rebuilt to follow it.
   */
  const runningRef = useRef<Running | null>(null);
  const setRunning = useCallback((next: Running | null) => {
    runningRef.current = next;
    setRunningState(next);
  }, []);

  const startWork = useCallback(
    (setId: string): void => {
      setRunning({ setId, startedAtMs: Date.now() });
    },
    [setRunning],
  );

  const stopWork = useCallback(
    (complete = false): void => {
      const current = runningRef.current;
      if (current === null) return;
      // The tap that records a set is the one that lets the rest cue make sound.
      if (complete) unlockRestCue();

      const stoppedAtMs = Date.now();

      setStopped({
        setId: current.setId,
        stoppedAtMs,
        durationSeconds: durationFrom({
          startedAtMs: current.startedAtMs,
          stoppedAtMs,
        }),
        complete,
      });
      setRunning(null);
    },
    [setRunning],
  );

  /** Drops the timer and leaves the set, and its cell, exactly as they were. */
  const cancelWork = useCallback((): void => {
    setRunning(null);
  }, [setRunning]);

  /**
   * The running timer, resolved against the workout it belongs to.
   *
   * Derived during render rather than cleared in an effect, on the same
   * reasoning the rest override's key comparison follows: completing a set that
   * is being timed must not leave one frame in which the clock is still
   * counting a set that is already done. A set that has gone entirely —
   * removed, or absent from a drained projection — ends the timer for the same
   * reason.
   */
  const runningLog =
    running === null || active === null
      ? null
      : (active.exerciseLogs.find((log) =>
          log.setLogs.some((set) => set.id === running.setId),
        ) ?? null);
  const timedSet =
    running === null || runningLog === null
      ? null
      : (runningLog.setLogs.find((set) => set.id === running.setId) ?? null);
  const work =
    running === null || runningLog === null || timedSet === null || timedSet.completed
      ? null
      : {
          startedAtMs: running.startedAtMs,
          // Named so the sheet says what is being performed, not merely that
          // something is. Falls back rather than hiding the timer: a missing
          // name is not a reason to stop counting a set someone is holding.
          exerciseName: exercisesById.get(runningLog.exerciseId)?.name ?? "this set",
          // A one-sided lift is timed a side at a time; the sheet says which.
          side: timedSet.side,
          targetSeconds: runningLog.targetSnapshot
            ? (targetSnapshotForDisplay(runningLog, {
                planned: plannedExerciseFor(plan, runningLog),
              })!.sets.find(
                (set) =>
                  set.setNumber === timedSet.setNumber && set.side === timedSet.side,
              )?.values.durationSeconds ?? null)
            : (plannedExerciseFor(plan, runningLog)?.targetDurationSeconds ?? null),
        };

  /**
   * The work timer is a locked centre sheet for as long as `work` resolves.
   *
   * Opened and closed from here rather than by the row, because what ends it is
   * not only Stop or Cancel: the set being completed, removed or drained away all
   * derive `work` back to null, and the sheet has to go with it. The callbacks it
   * is given are stable and read the running timer from `runningRef`, so a sheet
   * opened one render ago cannot stop a timer that has since been replaced.
   */
  const workSheet = useRef<SheetHandle | null>(null);
  const workKey =
    work === null ? null : `${work.startedAtMs}:${work.exerciseName}:${work.side}`;

  useEffect(() => {
    if (work === null) {
      workSheet.current?.close();
      workSheet.current = null;
      return;
    }
    if (workSheet.current !== null) return;

    workSheet.current = openSheet(
      () => (
        <WorkTimerSheet
          startedAtMs={work.startedAtMs}
          exerciseName={work.exerciseName}
          side={work.side}
          targetSeconds={work.targetSeconds}
          onStop={() => stopWork()}
          onStopAndComplete={() => stopWork(true)}
          onCancel={cancelWork}
        />
      ),
      // No heading to be named after: the label it opens with names it.
      { kind: "center", locked: true, title: workTitle(work.exerciseName, work.side) },
    );
    // `workKey` is the value identity of `work`, which is rebuilt every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workKey]);

  // A sheet left open by an unmount mid-set would sit over Today.
  useEffect(() => () => workSheet.current?.close(), []);

  return {
    stopped,
    timingSetId: work === null ? null : (running?.setId ?? null),
    startWork,
    stopWork,
  };
}
