import type { WorkoutBlock } from "./exercise-groups";
import { setTally } from "./workout-summary";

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

/**
 * Sets counted over a whole unit, so a superset reports the group's total.
 * Counted by `setTally`'s rule: a one-sided set is one set, done when both
 * sides are.
 */
export function blockSetProgress(block: WorkoutBlock): {
  done: number;
  total: number;
} {
  return setTally(block.entries.map((entry) => entry.log));
}

/**
 * The exercise of a unit being worked: the one that owns the unchecked set with
 * the lowest set number, ties to the order of the entries.
 *
 * A superset alternates, so its partners take turns: A1 set 1, A2 set 1, A1
 * set 2. Taking "the first exercise with a set left" would hold the user on A1
 * until it was finished and leave A2's set without its steppers. A unit of one
 * exercise is that exercise until its last set is in. Null once the unit has
 * nothing left.
 */
export function currentEntryLogId(block: WorkoutBlock): string | null {
  let current: { id: string; setNumber: number } | null = null;

  for (const entry of block.entries) {
    const open = entry.log.setLogs.filter((set) => !set.completed);
    if (open.length === 0) continue;

    const setNumber = Math.min(...open.map((set) => set.setNumber));
    if (current === null || setNumber < current.setNumber) {
      current = { id: entry.log.id, setNumber };
    }
  }

  return current?.id ?? null;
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

/**
 * The order the day is walked in: the saved order, then any unit it never
 * saw, with the skipped ones last.
 *
 * A unit is a block's key. The saved order may name units that have since gone
 * and miss ones that arrived, so it is reconciled against what is there rather
 * than trusted. A skipped unit keeps its place in the saved order, so
 * un-skipping puts it back where the user left it.
 */
export function applyWalkOrder(
  ids: readonly string[],
  order: readonly string[],
  skipped: readonly string[],
): string[] {
  const present = new Set(ids);
  const walk: string[] = [];
  const placed = new Set<string>();

  for (const id of [...order, ...ids]) {
    if (!present.has(id) || placed.has(id)) continue;
    placed.add(id);
    walk.push(id);
  }

  const skippedIds = new Set(skipped);

  return [
    ...walk.filter((id) => !skippedIds.has(id)),
    ...walk.filter((id) => skippedIds.has(id)),
  ];
}

/**
 * The order with one unit swapped with the nearest unit past it that is not
 * skipped, so the move is always one the list shows; unchanged at an end.
 * Skipped units between them keep their places.
 */
export function moveInWalk(
  order: readonly string[],
  id: string,
  by: -1 | 1,
  skipped: readonly string[] = [],
): string[] {
  const skippedIds = new Set(skipped);
  const next = [...order];
  const from = order.indexOf(id);
  if (from === -1) return next;

  let to = from + by;
  while (to >= 0 && to < order.length && skippedIds.has(order[to]!)) to += by;
  if (to < 0 || to >= order.length) return next;

  next[from] = order[to]!;
  next[to] = id;
  return next;
}

/**
 * Where the unit stands in the walk, and what it is when that needs saying.
 *
 * The position counts walk units, which is not the exercise count every other
 * screen gives: a superset of two exercises is one unit. So the position never
 * calls itself "Exercise 3 of 7" beside a briefing that said six exercises; it
 * is "3 of 7", and a group names itself after it.
 */
export function focusPosition(
  block: WorkoutBlock,
  index: number,
  count: number,
): { position: string; unit: string | null } {
  const position = `${String(index + 1)} of ${String(count)}`;
  if (block.group === null) return { position, unit: null };

  const kind = block.group.kind === "circuit" ? "Circuit" : "Superset";
  return { position, unit: block.label ? `${kind} ${block.label}` : kind };
}
