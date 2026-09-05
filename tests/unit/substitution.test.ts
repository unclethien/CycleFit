import { describe, expect, it } from "vitest";

import {
  revertTargetFor,
  substitutionCandidatesFor,
} from "@/lib/workouts/substitution";
import { newOperationId } from "@/lib/offline/uuid";
import type {
  SnapshotExerciseNamePayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";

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
const PLAN_ROW = newOperationId();

/** No plan, so every case below anchors on the log's own exercise. */
const NO_PLAN = null;

function log(exerciseId: string, plannedExerciseId: string | null = null) {
  return { exerciseId, plannedExerciseId };
}

function row(
  overrides: Partial<SnapshotExerciseNamePayload> & { name: string },
): SnapshotExerciseNamePayload {
  return {
    id: newOperationId(),
    modality: "strength",
    laterality: "bilateral",
    substitutionFor: [],
    mediaGifPath: null,
    mediaImagePath: null,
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
      substitutionCandidatesFor(names, log(BENCH), NO_PLAN).map((c) => c.name),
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
      substitutionCandidatesFor(names, log(BENCH), NO_PLAN).map((c) => c.name),
    ).toEqual(["Floor Press"]);
    expect(
      substitutionCandidatesFor(names, log(SQUAT), NO_PLAN).map((c) => c.name),
    ).toEqual(["Front Squat"]);
  });

  /** A row can serve two anchors, and is carried once. */
  it("offers a candidate shared by two exercises to both of them", () => {
    const names = [
      row({ name: "Bench Press", id: BENCH }),
      row({ name: "Back Squat", id: SQUAT }),
      row({ name: "Machine Something", substitutionFor: [BENCH, SQUAT] }),
    ];

    expect(substitutionCandidatesFor(names, log(BENCH), NO_PLAN)).toHaveLength(1);
    expect(substitutionCandidatesFor(names, log(SQUAT), NO_PLAN)).toHaveLength(1);
  });

  it("never offers the exercise being replaced", () => {
    const names = [
      // A server that listed an exercise as its own substitute would be wrong,
      // and the picker still must not show it.
      row({ name: "Bench Press", id: BENCH, substitutionFor: [BENCH] }),
      row({ name: "Floor Press", substitutionFor: [BENCH] }),
    ];

    expect(
      substitutionCandidatesFor(names, log(BENCH), NO_PLAN).map((c) => c.name),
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

    expect(substitutionCandidatesFor(names, log(BENCH), NO_PLAN)).toEqual([]);
  });

  /**
   * The two dead-ends that keying on the log's own exercise produced.
   *
   * The shortlist is computed per exercise the SNAPSHOT knows about, so after a
   * queued substitution `log.exerciseId` is something that is not an anchor
   * until a drain plus an online refresh. Keyed on the log, a SECOND swap found
   * an empty picker — offline, in a gym, which is the only place this feature
   * matters. Keyed on the plan slot, which the projection deliberately
   * preserves, the same shortlist stays available for as long as the slot does.
   */
  describe("after one substitution has already been queued", () => {
    const SUBBED = newOperationId();

    const plan = {
      plannedExercises: [
        {
          id: PLAN_ROW,
          exerciseId: BENCH,
        },
      ],
    } as unknown as SnapshotTodayPlanPayload;

    const names = [
      row({ name: "Bench Press", id: BENCH }),
      row({ name: "Floor Press", id: SUBBED, substitutionFor: [BENCH] }),
      row({ name: "Lat Pulldown", substitutionFor: [BENCH] }),
    ];

    it("still offers the slot's shortlist for a second swap", () => {
      const offered = substitutionCandidatesFor(names, log(SUBBED, PLAN_ROW), plan);

      // Lat Pulldown remains available; Floor Press does not, because it is
      // what is being performed.
      expect(offered.map((candidate) => candidate.name)).toEqual(["Lat Pulldown"]);
    });

    it("offers the planned exercise back once something else is in its slot", () => {
      expect(
        revertTargetFor(names, { ...log(SUBBED, PLAN_ROW), substituted: true }, plan)
          ?.name,
      ).toBe("Bench Press");
    });

    it("offers nothing back when the planned exercise is what is being done", () => {
      expect(
        revertTargetFor(names, { ...log(BENCH, PLAN_ROW), substituted: true }, plan),
      ).toBeNull();
    });

    it("offers nothing back when nothing was substituted", () => {
      expect(
        revertTargetFor(names, { ...log(SUBBED, PLAN_ROW), substituted: false }, plan),
      ).toBeNull();
    });

    /** A set added mid-workout has no plan row, so its own exercise is all there is. */
    it("falls back to the log's own exercise with no plan row", () => {
      const offered = substitutionCandidatesFor(names, log(BENCH), NO_PLAN);

      expect(offered.map((candidate) => candidate.name)).toEqual([
        "Floor Press",
        "Lat Pulldown",
      ]);
      expect(
        revertTargetFor(names, { ...log(BENCH), substituted: true }, NO_PLAN),
      ).toBeNull();
    });
  });

  it("keeps the order the snapshot gave, rather than re-sorting", () => {
    const names = [
      row({ name: "Bench Press", id: BENCH }),
      row({ name: "Alpha", substitutionFor: [BENCH] }),
      row({ name: "Zulu", substitutionFor: [BENCH] }),
      row({ name: "Mike", substitutionFor: [BENCH] }),
    ];

    expect(
      substitutionCandidatesFor(names, log(BENCH), NO_PLAN).map((c) => c.name),
    ).toEqual(["Alpha", "Zulu", "Mike"]);
  });
});
