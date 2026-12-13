/**
 * Corrections typed into a done set and not yet applied, for the exits that
 * would otherwise drop them without a word.
 *
 * A done set's draft lives in its row's own state (`SetRow`), and the Finish
 * sheet reads only the stored workout, so the sheet cannot see a correction the
 * lifter typed but did not tap to apply. Each row that holds one registers it
 * here with the two things the question can do about it: apply it through the
 * row's own path (the slipped-digit check included), or put the stored values
 * back.
 *
 * A plain module-level map rather than React state on purpose: registering
 * must not re-render the exercise cards (the tick path's components), and only
 * an exit reads it, once, at the moment it is tapped. Nothing subscribes.
 *
 * Nothing here is saved anywhere. A reload discards an unapplied draft, as it
 * always has.
 */

import { useEffect, useRef } from "react";

export type PendingSetEdit = {
  /** The set the correction is for, which names it in a list. */
  setId: string;
  /** Names the set in a question: "set 2 of Bench Press". */
  label: string;
  /**
   * Applies the correction as the row's own update would, asking whatever
   * that asks first. Resolves true once it is stored on this device, false
   * when it was not (a question answered "Change it", or a failed write).
   */
  apply: () => Promise<boolean>;
  /** Puts the cells back to what the set holds. */
  discard: () => void;
};

const edits = new Map<string, PendingSetEdit>();

/**
 * Registers or refreshes a row's pending correction under its set id. A
 * refresh keeps the row's place in the list, which is the order the lifter
 * started correcting in.
 */
export function setPendingSetEdit(
  setId: string,
  edit: Omit<PendingSetEdit, "setId">,
): void {
  edits.set(setId, { setId, ...edit });
}

/** The row has nothing pending any more, or has gone. */
export function clearPendingSetEdit(setId: string): void {
  edits.delete(setId);
}

/** Every correction waiting for its tap, in the order it was started. */
export function pendingSetEdits(): PendingSetEdit[] {
  return [...edits.values()];
}

/** The words for a set in a question, as the row describes itself. */
export function pendingEditLabel(input: {
  exerciseName: string;
  setNumber: number;
  side: "both" | "left" | "right";
}): string {
  const side = input.side === "both" ? "" : ` ${input.side}`;
  return `set ${String(input.setNumber)}${side} of ${input.exerciseName}`;
}

/**
 * Runs `onClosed` once the sheet it sits in has gone, however it went: its own
 * button, the backdrop or Escape. Renders nothing. A question that something
 * else waits on (Finish waiting on a correction) needs to hear "not saved" too.
 *
 * The check is deferred a microtask so a development double mount, which
 * unmounts and mounts again in one go, does not read as a close.
 */
export function OnSheetClosed({ onClosed }: { onClosed: () => void }): null {
  const mounted = useRef(0);
  useEffect(() => {
    mounted.current += 1;
    return () => {
      mounted.current -= 1;
      queueMicrotask(() => {
        if (mounted.current === 0) onClosed();
      });
    };
  }, [onClosed]);
  return null;
}
