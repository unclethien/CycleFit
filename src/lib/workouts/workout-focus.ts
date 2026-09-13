import type { WorkoutBlock } from "./exercise-groups";

/**
 * Which unit of the workout is on screen, in focused mode.
 *
 * Pure and separate from the logger for the same reason `exercise-groups.ts`
 * is: what counts as "the unit after this one" once the queue has redrawn the
 * session underneath is a rule worth testing as data, not as a rendered tree.
 * The unit is the BLOCK — a superset is one thing the user walks through, and
 * splitting it in half to page between its partners would undo the grouping the
 * rest timer already depends on.
 */

/** Sets counted over a whole unit, so a superset reports the group's total. */
export function blockSetProgress(block: WorkoutBlock): {
  done: number;
  total: number;
} {
  let done = 0;
  let total = 0;

  for (const entry of block.entries) {
    for (const set of entry.log.setLogs) {
      total += 1;
      if (set.completed) done += 1;
    }
  }

  return { done, total };
}

/**
 * Where a fresh mount starts: the first unit with a set still to do.
 *
 * The last unit when there is none, because a workout with everything logged is
 * one the user is about to finish, and dropping them at the top of it would
 * make them page through work they have already done to reach the button.
 */
export function initialFocusIndex(blocks: WorkoutBlock[]): number {
  if (blocks.length === 0) return -1;

  const unfinished = blocks.findIndex((block) => {
    const { done, total } = blockSetProgress(block);
    return done < total;
  });

  return unfinished === -1 ? blocks.length - 1 : unfinished;
}

/** A unit the user chose, remembered by key and by where it stood. */
export type FocusChoice = { key: string; index: number };

/**
 * The unit to show, after the blocks may have moved under the choice.
 *
 * The key is the real answer; the index is only the fallback for a unit that is
 * no longer there at all — a removed exercise, or a projection that dropped it.
 * Whatever now stands at that position is the unit that FOLLOWED the one that
 * went, which is the direction the workout was already going.
 */
export function resolveFocusIndex(
  blocks: WorkoutBlock[],
  chosen: FocusChoice | null,
): number {
  if (blocks.length === 0) return -1;
  if (chosen === null) return initialFocusIndex(blocks);

  const at = blocks.findIndex((block) => block.key === chosen.key);
  if (at !== -1) return at;

  return Math.min(Math.max(chosen.index, 0), blocks.length - 1);
}

/** What the bar calls the unit: one exercise of n, or the group it belongs to. */
export function focusPositionLabel(
  block: WorkoutBlock,
  index: number,
  count: number,
): string {
  if (block.group === null) return `Exercise ${index + 1} of ${count}`;

  const kind = block.group.kind === "circuit" ? "Circuit" : "Superset";
  const named = block.label ? `${kind} ${block.label}` : kind;
  const size = block.entries.length;

  return `${named} · ${size} ${size === 1 ? "exercise" : "exercises"}`;
}
