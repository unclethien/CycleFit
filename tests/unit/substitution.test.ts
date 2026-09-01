import { describe, expect, it } from "vitest";

import { substitutionCandidatesFor } from "@/lib/workouts/substitution";
import { newOperationId } from "@/lib/offline/uuid";
import type { SnapshotExerciseNamePayload } from "@/lib/workouts/snapshot";

/**
 * Reading the substitution shortlist the snapshot carries.
 *
 * The rule under test is the one that made the field worth adding: candidacy is
 * the SERVER's answer, per anchor. Re-deriving it on the device from modality
 * and laterality reads as simpler and merges every anchor's shortlist into one,
 * which is how a bench press comes to offer squat variations.
 */

const BENCH = newOperationId();
const SQUAT = newOperationId();

function row(
  overrides: Partial<SnapshotExerciseNamePayload> & { name: string },
): SnapshotExerciseNamePayload {
  return {
    id: newOperationId(),
    modality: "strength",
    laterality: "bilateral",
    substitutionFor: [],
    ...overrides,
  };
}

describe("substitutionCandidatesFor", () => {
  it("offers the exercises the server listed for this one", () => {
    const names = [
      row({ name: "Bench Press", id: BENCH }),
      row({ name: "Dumbbell Bench Press", substitutionFor: [BENCH] }),
      row({ name: "Floor Press", substitutionFor: [BENCH] }),
    ];

    expect(
      substitutionCandidatesFor(names, { exerciseId: BENCH }).map((c) => c.name),
    ).toEqual(["Dumbbell Bench Press", "Floor Press"]);
  });

  /**
   * The whole reason `substitutionFor` exists.
   *
   * Both candidates below share the bench's modality and laterality, so a filter
   * written on those two columns would offer the squat variation as a substitute
   * for a bench press. Only the anchor list keeps them apart.
   */
  it("does not offer another exercise's candidates", () => {
    const names = [
      row({ name: "Bench Press", id: BENCH }),
      row({ name: "Back Squat", id: SQUAT }),
      row({ name: "Floor Press", substitutionFor: [BENCH] }),
      row({ name: "Front Squat", substitutionFor: [SQUAT] }),
    ];

    expect(
      substitutionCandidatesFor(names, { exerciseId: BENCH }).map((c) => c.name),
    ).toEqual(["Floor Press"]);
    expect(
      substitutionCandidatesFor(names, { exerciseId: SQUAT }).map((c) => c.name),
    ).toEqual(["Front Squat"]);
  });

  /** A row can serve two anchors, and is carried once. */
  it("offers a candidate shared by two exercises to both of them", () => {
    const names = [
      row({ name: "Bench Press", id: BENCH }),
      row({ name: "Back Squat", id: SQUAT }),
      row({ name: "Machine Something", substitutionFor: [BENCH, SQUAT] }),
    ];

    expect(substitutionCandidatesFor(names, { exerciseId: BENCH })).toHaveLength(1);
    expect(substitutionCandidatesFor(names, { exerciseId: SQUAT })).toHaveLength(1);
  });

  it("never offers the exercise being replaced", () => {
    const names = [
      // A server that listed an exercise as its own substitute would be wrong,
      // and the picker still must not show it.
      row({ name: "Bench Press", id: BENCH, substitutionFor: [BENCH] }),
      row({ name: "Floor Press", substitutionFor: [BENCH] }),
    ];

    expect(
      substitutionCandidatesFor(names, { exerciseId: BENCH }).map((c) => c.name),
    ).toEqual(["Floor Press"]);
  });

  /**
   * A snapshot cached by a build from before the field existed.
   *
   * `substitutionFor` is defaulted, so such a snapshot parses and reads back `[]`
   * on every row rather than failing and taking the whole cached workout with it
   * (OFFLINE_SYNC.md §2). The picker is empty until one online refresh.
   */
  it("offers nothing when the snapshot predates the shortlist", () => {
    const names = [
      row({ name: "Bench Press", id: BENCH }),
      row({ name: "Floor Press" }),
    ];

    expect(substitutionCandidatesFor(names, { exerciseId: BENCH })).toEqual([]);
  });

  it("keeps the order the snapshot gave, rather than re-sorting", () => {
    const names = [
      row({ name: "Bench Press", id: BENCH }),
      row({ name: "Alpha", substitutionFor: [BENCH] }),
      row({ name: "Zulu", substitutionFor: [BENCH] }),
      row({ name: "Mike", substitutionFor: [BENCH] }),
    ];

    expect(
      substitutionCandidatesFor(names, { exerciseId: BENCH }).map((c) => c.name),
    ).toEqual(["Alpha", "Zulu", "Mike"]);
  });
});
