import { describe, expect, it } from "vitest";

import { blocksFor, groupLabelFor } from "@/lib/workouts/exercise-groups";
import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";

/**
 * Which exercises belong together, and what each partner is called.
 *
 * The segmentation rule is the part that is easy to get quietly wrong — a
 * superset drawn as two unrelated cards is not an error anything reports, it is
 * just a workout that reads wrong — so it is tested as data here rather than
 * only through a rendered tree.
 */

const GROUP_A = "01936b3c-0000-7000-8000-00000000a001";
const GROUP_B = "01936b3c-0000-7000-8000-00000000a002";

let counter = 0;
const id = (): string =>
  `01936b3c-0000-7000-8000-${String(++counter).padStart(12, "0")}`;

type ExerciseGroup = SnapshotTodayPlanPayload["groups"][number];
type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];

function group(overrides: Partial<ExerciseGroup> & { id: string }): ExerciseGroup {
  return {
    kind: "superset",
    label: null,
    rounds: null,
    restSecondsAfter: null,
    position: 0,
    ...overrides,
  };
}

function planned(
  overrides: Partial<PlannedExercise> & { id: string },
): PlannedExercise {
  return {
    exerciseId: id(),
    position: 0,
    groupId: null,
    groupPosition: null,
    sets: 3,
    repMin: null,
    repMax: null,
    targetLoadKg: null,
    targetRir: null,
    targetRpe: null,
    targetDurationSeconds: null,
    targetDistanceM: null,
    targetAssistedLoadKg: null,
    restSeconds: 120,
    progressionStrategy: "manual",
    note: null,
    previousPerformance: null,
    prescription: null,
    ...overrides,
  };
}

/** A session whose logs point at the given plan rows, in the order listed. */
function sessionFor(rows: PlannedExercise[]): SnapshotActiveSessionPayload {
  return {
    id: id(),
    cycleId: null,
    workoutDayId: null,
    startedAt: "2026-08-29T15:00:00.000Z",
    timezone: "America/Chicago",
    energy: null,
    soreness: null,
    notes: null,
    exerciseLogs: rows.map((row, index) => ({
      id: id(),
      plannedExerciseId: row.id,
      exerciseId: row.exerciseId,
      position: index,
      substituted: false,
      substitutionReason: null,
      painFlag: false,
      notes: null,
      setLogs: [],
    })),
  };
}

function planFor(
  rows: PlannedExercise[],
  groups: ExerciseGroup[],
): SnapshotTodayPlanPayload {
  return {
    cycleId: id(),
    cycleStartsOn: "2026-08-24",
    progress: { sessionsDone: 0, streakWeeks: 0 },
    date: "2026-08-29",
    dayOffset: 5,
    workoutDayId: id(),
    name: "Upper",
    isRest: false,
    estimatedMinutes: 45,
    notes: null,
    groups,
    plannedExercises: rows,
  };
}

describe("groupLabelFor", () => {
  it("uses the group's own label when the planner gave it one", () => {
    expect(groupLabelFor(group({ id: GROUP_A, label: "Finisher", position: 2 }))).toBe(
      "Finisher",
    );
  });

  /**
   * A label the user typed and then CLEARED is an empty string, not null.
   *
   * `plan-input.ts` validates the label as `z.string().trim().max(8).nullable()`
   * with no minimum and no empty-to-null transform, and the builder's input does
   * not normalise on submit — so `""` round-trips through the database and the
   * snapshot intact. Falling back only on null left every partner in such a
   * group reading a bare "1" and "2" with no letter in front of it.
   */
  it("falls back to a letter for a label that was cleared to empty", () => {
    expect(groupLabelFor(group({ id: GROUP_A, label: "", position: 0 }))).toBe("A");
  });

  it("falls back to a letter from the group's position", () => {
    expect(groupLabelFor(group({ id: GROUP_A, position: 0 }))).toBe("A");
    expect(groupLabelFor(group({ id: GROUP_B, position: 1 }))).toBe("B");
  });
});

describe("blocksFor", () => {
  it("puts the partners of a superset in one block", () => {
    const rows = [
      planned({ id: id(), position: 0, groupId: GROUP_A, groupPosition: 0 }),
      planned({ id: id(), position: 1, groupId: GROUP_A, groupPosition: 1 }),
    ];
    const plan = planFor(rows, [group({ id: GROUP_A, position: 0 })]);

    const blocks = blocksFor({ session: sessionFor(rows), plan });

    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.entries).toHaveLength(2);
    expect(blocks[0]!.entries.map((entry) => entry.partnerLabel)).toEqual(["A1", "A2"]);
  });

  it("letters the partners of a group named with a word, never gluing a number to the name", () => {
    const rows = [
      planned({ id: id(), position: 0, groupId: GROUP_A, groupPosition: 0 }),
      planned({ id: id(), position: 1, groupId: GROUP_A, groupPosition: 1 }),
    ];
    const plan = planFor(rows, [group({ id: GROUP_A, position: 0, label: "Triceps" })]);

    const [block] = blocksFor({ session: sessionFor(rows), plan });

    expect(block!.label).toBe("Triceps");
    expect(block!.entries.map((entry) => entry.partnerLabel)).toEqual(["A", "B"]);
    expect(block!.entries.map((entry) => entry.partnerName)).toEqual([
      "Superset Triceps, exercise 1 of 2",
      "Superset Triceps, exercise 2 of 2",
    ]);
  });

  it("keeps the usual A1, A2 for a group whose label is a single letter, and names it in full", () => {
    const rows = [
      planned({ id: id(), position: 0, groupId: GROUP_A, groupPosition: 0 }),
      planned({ id: id(), position: 1, groupId: GROUP_A, groupPosition: 1 }),
      planned({ id: id(), position: 2, groupId: GROUP_A, groupPosition: 2 }),
    ];
    const plan = planFor(rows, [
      group({ id: GROUP_A, position: 0, kind: "circuit", label: "C" }),
    ]);

    const [block] = blocksFor({ session: sessionFor(rows), plan });

    expect(block!.entries.map((entry) => entry.partnerLabel)).toEqual([
      "C1",
      "C2",
      "C3",
    ]);
    expect(block!.entries[2]!.partnerName).toBe("Circuit C, exercise 3 of 3");
  });

  it("gives each ungrouped exercise a block of its own", () => {
    const rows = [
      planned({ id: id(), position: 0 }),
      planned({ id: id(), position: 1 }),
    ];
    const plan = planFor(rows, []);

    const blocks = blocksFor({ session: sessionFor(rows), plan });

    expect(blocks).toHaveLength(2);
    expect(blocks.every((block) => block.group === null)).toBe(true);
    expect(blocks.flatMap((block) => block.entries.map((e) => e.partnerLabel))).toEqual(
      [null, null],
    );
  });

  /**
   * `normal` is the schema's way of saying "not grouped".
   *
   * Drawing a superset header round a single exercise because the planner gave
   * it a group row would be furniture with no meaning behind it — and the rest
   * timer already treats `normal` as ungrouped, so grouping it here would have
   * the layout and the rest disagreeing about the same plan.
   */
  it("does not treat a normal group as a block", () => {
    const rows = [
      planned({ id: id(), position: 0, groupId: GROUP_A, groupPosition: 0 }),
    ];
    const plan = planFor(rows, [group({ id: GROUP_A, kind: "normal", position: 0 })]);

    const blocks = blocksFor({ session: sessionFor(rows), plan });

    expect(blocks[0]!.group).toBeNull();
    expect(blocks[0]!.entries[0]!.partnerLabel).toBeNull();
  });

  it("keeps two different groups apart", () => {
    const rows = [
      planned({ id: id(), position: 0, groupId: GROUP_A, groupPosition: 0 }),
      planned({ id: id(), position: 1, groupId: GROUP_A, groupPosition: 1 }),
      planned({ id: id(), position: 2, groupId: GROUP_B, groupPosition: 0 }),
      planned({ id: id(), position: 3, groupId: GROUP_B, groupPosition: 1 }),
    ];
    const plan = planFor(rows, [
      group({ id: GROUP_A, position: 0 }),
      group({ id: GROUP_B, position: 1 }),
    ]);

    const blocks = blocksFor({ session: sessionFor(rows), plan });

    expect(blocks).toHaveLength(2);
    expect(blocks.map((block) => block.label)).toEqual(["A", "B"]);
    expect(blocks[1]!.entries.map((entry) => entry.partnerLabel)).toEqual(["B1", "B2"]);
  });

  /**
   * The session decides the order, so a group split across the workout renders
   * split.
   *
   * The alternative — re-collecting the members into one block wherever they
   * are — would draw a picture that disagrees with the sets underneath it, and
   * the sets are what the user is actually working through.
   */
  it("splits a group whose members are not consecutive in the session", () => {
    const rows = [
      planned({ id: id(), position: 0, groupId: GROUP_A, groupPosition: 0 }),
      planned({ id: id(), position: 1 }),
      planned({ id: id(), position: 2, groupId: GROUP_A, groupPosition: 1 }),
    ];
    const plan = planFor(rows, [group({ id: GROUP_A, position: 0 })]);

    const blocks = blocksFor({ session: sessionFor(rows), plan });

    expect(blocks).toHaveLength(3);
    expect(blocks[0]!.group?.id).toBe(GROUP_A);
    expect(blocks[1]!.group).toBeNull();
    expect(blocks[2]!.group?.id).toBe(GROUP_A);
    // Still named by its position in the group, not by where the block fell.
    expect(blocks[2]!.entries[0]!.partnerLabel).toBe("A2");
  });

  it("orders blocks by the position the session is performing them in", () => {
    const rows = [
      planned({ id: id(), position: 0 }),
      planned({ id: id(), position: 1 }),
    ];
    const plan = planFor(rows, []);
    const session = sessionFor(rows);

    // Handed to the grouper out of order, as an unsorted projection would.
    session.exerciseLogs.reverse();

    const blocks = blocksFor({ session, plan });

    expect(blocks.map((block) => block.entries[0]!.log.position)).toEqual([0, 1]);
  });

  /**
   * A log with no plan row still gets a card.
   *
   * It is a workout someone is part-way through — a substitution, or a session
   * begun against a plan that has since changed — and having it vanish from the
   * screen would hide sets that have already been logged.
   */
  it("renders a log whose plan row is missing, ungrouped", () => {
    const rows = [
      planned({ id: id(), position: 0, groupId: GROUP_A, groupPosition: 0 }),
    ];
    const session = sessionFor(rows);

    const blocks = blocksFor({ session, plan: null });

    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.group).toBeNull();
    expect(blocks[0]!.entries[0]!.log.id).toBe(session.exerciseLogs[0]!.id);
  });
});
