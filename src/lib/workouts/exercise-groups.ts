import { plannedExerciseFor, sessionPlanFor } from "./planned-exercise";
import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "./snapshot";

/**
 * A superset is one thing the user walks through, not two exercises that happen
 * to be adjacent.
 *
 * The rest between partners was already right — `rest-timer.ts` returns zero
 * until the last exercise of a group and the group's own rest after it — but
 * the logger drew a flat list, so the workout that said "A1, then A2, three
 * rounds" arrived as two unrelated cards. This module is the missing half: what
 * belongs with what, and what each partner is called.
 *
 * Pure, and separate from the screen, because the segmentation rule is the part
 * that is easy to get quietly wrong and it is cheaper to test as data than as a
 * rendered tree.
 *
 * The order comes from the SESSION, not the plan. Logs are already sorted by
 * the position they are being performed in, and consecutive runs sharing a
 * group become a block — rather than re-deriving an order from the plan and
 * risking a picture that disagrees with the sets underneath it. A group whose
 * members are not consecutive therefore renders as more than one block, which
 * is an honest account of what the user is actually doing.
 */

type ExerciseLog = SnapshotActiveSessionPayload["exerciseLogs"][number];
type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];
type ExerciseGroup = SnapshotTodayPlanPayload["groups"][number];

export type WorkoutEntry = {
  log: ExerciseLog;
  planned: PlannedExercise | null;
  /**
   * The chip: `A1`, `A2` for a group lettered `A`, and `A`, `B` by position
   * for a group named with a word. Null for anything not in a superset or
   * circuit.
   */
  partnerLabel: string | null;
  /** What the chip means, in full: `Superset Triceps, exercise 1 of 2`. */
  partnerName: string | null;
};

export type WorkoutBlock = {
  /** Stable across renders: the group's id, or the first log's. */
  key: string;
  /** Null for a run of exercises that are not grouped. */
  group: ExerciseGroup | null;
  /** The group's own label, or a letter from its position. */
  label: string | null;
  entries: WorkoutEntry[];
};

/**
 * `A`, `B`, `C` … for a group that did not name itself.
 *
 * Beyond twenty-six it repeats rather than producing `[`, which is the sort of
 * output nobody planning a workout would recognise. A cycle with that many
 * groups on one day is not a thing this has to be clever about.
 */
function letterFor(position: number): string {
  return String.fromCharCode(65 + (((position % 26) + 26) % 26));
}

/**
 * `||` and not `??`, because the absent label has two spellings.
 *
 * `plan-input.ts` validates the label as `z.string().trim().max(8).nullable()`
 * with no minimum and no empty-to-null transform, and the builder's input does
 * not normalise on submit — so a label the user typed and then CLEARED reaches
 * this as `""` rather than null, round-tripped through the database and the
 * snapshot intact. Falling back only on null left every partner of such a group
 * reading a bare "1" and "2" with no letter in front of it.
 *
 * Fixed here rather than by tightening the schema: the column already holds
 * empty strings on any cycle built before this, so the reader has to cope with
 * them whatever the writer does next.
 */
export function groupLabelFor(group: ExerciseGroup): string {
  return group.label || letterFor(group.position);
}

/**
 * A partner's chip. A group whose label is one letter is written the usual
 * way, `A1`, `A2`. Any other label is a word, and a number glued to it reads
 * as one ("Triceps1"), so its partners are lettered by position instead: `A`,
 * `B`, `C`, with the word in the group's header and in the full name.
 */
function partnerChip(label: string, groupPosition: number): string {
  return /^\p{L}$/u.test(label)
    ? `${label}${String(groupPosition + 1)}`
    : letterFor(groupPosition);
}

/**
 * The workout as blocks, in the order it is being performed.
 *
 * A `normal` group is not a block. It exists in the schema as the absence of
 * grouping, and drawing a header round a single exercise because the planner
 * gave it a row of its own would be adding furniture with no meaning behind it
 * — the rest timer already treats `normal` as ungrouped for the same reason.
 */
export function blocksFor(input: {
  session: SnapshotActiveSessionPayload;
  plan: SnapshotTodayPlanPayload | null;
}): WorkoutBlock[] {
  const { session } = input;
  const plan = sessionPlanFor(session, input.plan);

  const logs = [...session.exerciseLogs].sort((a, b) => a.position - b.position);
  const blocks: WorkoutBlock[] = [];

  for (const log of logs) {
    const planned = plannedExerciseFor(plan, log);

    const group =
      planned === null || planned.groupId === null
        ? null
        : (plan?.groups.find((candidate) => candidate.id === planned.groupId) ?? null);

    const grouped = group !== null && group.kind !== "normal" ? group : null;

    const label = grouped === null ? null : groupLabelFor(grouped);
    const groupPosition = planned?.groupPosition ?? 0;
    const groupSize =
      grouped === null
        ? 0
        : (plan?.plannedExercises.filter((row) => row.groupId === grouped.id).length ??
          0);

    const entry: WorkoutEntry = {
      log,
      planned,
      partnerLabel:
        grouped === null || label === null ? null : partnerChip(label, groupPosition),
      partnerName:
        grouped === null || label === null
          ? null
          : `${grouped.kind === "circuit" ? "Circuit" : "Superset"} ${label}, exercise ${String(
              groupPosition + 1,
            )} of ${String(Math.max(groupSize, groupPosition + 1))}`,
    };

    /**
     * Extend the block being built only while it is the SAME group.
     *
     * Ungrouped exercises never merge with each other: each is its own block, so
     * that the screen can render them exactly as it did before there were any
     * groups at all.
     */
    const open = blocks.at(-1);

    if (grouped !== null && open?.group?.id === grouped.id) {
      open.entries.push(entry);
      continue;
    }

    blocks.push({
      key: grouped === null ? log.id : `${grouped.id}:${log.id}`,
      group: grouped,
      label,
      entries: [entry],
    });
  }

  return blocks;
}
