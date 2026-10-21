"use client";

import { useState } from "react";

import { useSyncHandles } from "@/features/offline/sync-engine-provider";
import { openConfirm } from "@/features/ui/confirm-sheet";
import {
  dismissToastKey,
  dismissToastKeyPrefix,
  toast,
} from "@/features/ui/sheet-store";
import type { ExerciseLog } from "@/features/workouts/exercise-card-types";
import { flagPain } from "@/features/workouts/exercise-operations";
import { addSet, removeSet, restoreSets } from "@/features/workouts/set-operations";
import { setUntickToastKey } from "@/features/workouts/set-row";
import type { sidesFor } from "@/lib/workouts/modality";

/** Every "Set removed" Undo of one exercise box starts with this. */
const removeToastPrefix = (logId: string): string => `set-remove:${logId}:`;

/**
 * The writes one exercise box makes: add a set, take the last one off (with an
 * undo), and flag or clear pain.
 *
 * One write, then the refresh-and-nudge every mutation in the logger does. A
 * failure is said, not swallowed: a button that silently does nothing is how a
 * user comes to distrust the whole screen. `busy` disables every control of the
 * box while a write is in flight, and `error` is the sentence for the last
 * failure.
 */
export function useExerciseCardWrites({
  sessionId,
  log,
  sets,
  sides,
  lastSetRowIds,
}: {
  sessionId: string;
  log: ExerciseLog;
  /** The log's set rows in set order. */
  sets: readonly ExerciseLog["setLogs"][number][];
  /** One entry for a bilateral set, two for a left/right pair. */
  sides: ReturnType<typeof sidesFor>;
  /** The rows that make up the last set: one, or both sides of a pair. */
  lastSetRowIds: readonly string[];
}): {
  busy: boolean;
  error: string | null;
  add: () => Promise<void>;
  requestRemove: () => void;
  togglePain: () => Promise<void>;
} {
  const { engine, db } = useSyncHandles();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * Resolves to whether the write was stored, for the caller that offers an
   * undo.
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
    const added = await run(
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
    // The new set may take the number a removed one would be put back under, so
    // those Undos would collide with it.
    if (added) dismissToastKeyPrefix(removeToastPrefix(log.id));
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

    // A "Tick again" for a row that is gone would file a tick the server
    // answers with not-found.
    for (const row of rows) dismissToastKey(setUntickToastKey(row.id));

    toast(rows.length === 2 ? "Both sides removed." : "Set removed.", {
      label: "Undo",
      key: `${removeToastPrefix(log.id)}${rows
        .map((row) => row.id)
        .sort()
        .join(",")}`,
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

  return { busy, error, add, requestRemove, togglePain };
}
