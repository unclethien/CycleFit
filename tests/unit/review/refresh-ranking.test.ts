import { describe, expect, it } from "vitest";

import {
  rankRefreshCandidates,
  type RefreshCatalogCandidate,
  type RefreshInspirationCandidate,
  type RefreshRankingInput,
} from "@/domain/review/refresh-ranking";
import { PLANNED_TARGET_BOUNDS } from "@/lib/cycles/plan-input";
import { MAX_REFRESH_CANDIDATES } from "@/lib/reviews/contract";

/**
 * What is offered in a stale accessory's place.
 *
 * The ranking cannot widen anything — it sorts and truncates the two lists it
 * is handed, and the catalog list has already had the user's equipment,
 * restrictions and experience applied to it. So what is checked here is the
 * part it can get wrong: offering something the user refused, something the
 * cycle already plans, something patterned for a different slot, something a
 * plan row could not even state repetitions for, or a different top candidate
 * on two runs of the same review.
 */

const CURL = "11111111-1111-4111-8111-111111111111";
const HAMMER_CURL = "22222222-2222-4222-8222-222222222222";
const CABLE_CURL = "33333333-3333-4333-8333-333333333333";
const PREACHER_CURL = "44444444-4444-4444-8444-444444444444";
const PLANK = "55555555-5555-4555-8555-555555555555";
const OVERHEAD_PRESS = "66666666-6666-4666-8666-666666666666";

function inspiration(
  overrides: Partial<RefreshInspirationCandidate> = {},
): RefreshInspirationCandidate {
  return {
    exerciseId: CABLE_CURL,
    name: "Cable Curl",
    patternSlug: "elbow-flexion",
    modality: "strength",
    interestScore: 1,
    ...overrides,
  };
}

function catalog(
  overrides: Partial<RefreshCatalogCandidate> = {},
): RefreshCatalogCandidate {
  return {
    exerciseId: HAMMER_CURL,
    name: "Hammer Curl",
    patternSlug: "elbow-flexion",
    modality: "strength",
    targetMuscleSlugs: ["biceps-brachii"],
    ...overrides,
  };
}

function ranking(overrides: Partial<RefreshRankingInput> = {}): RefreshRankingInput {
  return {
    outgoing: {
      exerciseId: CURL,
      patternSlug: "elbow-flexion",
      targetMuscleSlugs: ["biceps-brachii"],
      sets: 3,
      repMin: 8,
      repMax: 12,
    },
    inspirations: [],
    catalog: [],
    plannedExerciseIds: new Set([CURL]),
    excludedExerciseIds: new Set(),
    ...overrides,
  };
}

describe("the refresh ranking", () => {
  it("puts what the user went looking for ahead of what the app found", () => {
    const ranked = rankRefreshCandidates(
      ranking({ inspirations: [inspiration()], catalog: [catalog()] }),
    );

    expect(ranked.map((candidate) => [candidate.exerciseId, candidate.source])).toEqual(
      [
        [CABLE_CURL, "inspiration"],
        [HAMMER_CURL, "catalog"],
      ],
    );
  });

  it("orders approved exercises by how interesting the inbox found them", () => {
    const ranked = rankRefreshCandidates(
      ranking({
        inspirations: [
          inspiration({
            exerciseId: PREACHER_CURL,
            name: "Preacher Curl",
            interestScore: 0.75,
          }),
          inspiration({ exerciseId: CABLE_CURL, name: "Cable Curl", interestScore: 1 }),
        ],
      }),
    );

    expect(ranked.map((candidate) => candidate.exerciseId)).toEqual([
      CABLE_CURL,
      PREACHER_CURL,
    ]);
  });

  it("gives the replacement the outgoing row's own targets", () => {
    const [candidate] = rankRefreshCandidates(ranking({ catalog: [catalog()] }));

    expect(candidate).toMatchObject({ sets: 3, repMin: 8, repMax: 12 });
  });

  it("falls back to a new exercise's range when the row states none", () => {
    const [candidate] = rankRefreshCandidates(
      ranking({
        outgoing: {
          exerciseId: PLANK,
          patternSlug: "elbow-flexion",
          targetMuscleSlugs: ["biceps-brachii"],
          sets: null,
          repMin: null,
          repMax: null,
        },
        catalog: [catalog()],
      }),
    );

    expect(candidate).toMatchObject({ sets: 2, repMin: 8, repMax: 12 });
  });

  it("clamps an inherited target that the plan itself would refuse", () => {
    const [candidate] = rankRefreshCandidates(
      ranking({
        outgoing: {
          exerciseId: CURL,
          patternSlug: "elbow-flexion",
          targetMuscleSlugs: ["biceps-brachii"],
          sets: PLANNED_TARGET_BOUNDS.sets.max + 5,
          repMin: 0,
          repMax: PLANNED_TARGET_BOUNDS.reps.max + 50,
        },
        catalog: [catalog()],
      }),
    );

    expect(candidate?.sets).toBe(PLANNED_TARGET_BOUNDS.sets.max);
    expect(candidate?.repMin).toBe(1);
    expect(candidate?.repMax).toBe(PLANNED_TARGET_BOUNDS.reps.max);
  });

  it("never offers something the user refused, or the cycle already plans", () => {
    const ranked = rankRefreshCandidates(
      ranking({
        catalog: [
          catalog(),
          catalog({ exerciseId: CABLE_CURL, name: "Cable Curl" }),
          catalog({ exerciseId: PREACHER_CURL, name: "Preacher Curl" }),
        ],
        plannedExerciseIds: new Set([CURL, CABLE_CURL]),
        excludedExerciseIds: new Set([PREACHER_CURL]),
      }),
    );

    expect(ranked.map((candidate) => candidate.exerciseId)).toEqual([HAMMER_CURL]);
  });

  it("never offers the exercise it is replacing", () => {
    const ranked = rankRefreshCandidates(
      ranking({
        inspirations: [inspiration({ exerciseId: CURL, name: "Barbell Curl" })],
        plannedExerciseIds: new Set(),
      }),
    );

    expect(ranked).toEqual([]);
  });

  it("keeps the slot the day was built around", () => {
    const ranked = rankRefreshCandidates(
      ranking({
        inspirations: [
          inspiration({
            exerciseId: OVERHEAD_PRESS,
            name: "Overhead Press",
            patternSlug: "vertical-push",
          }),
        ],
        catalog: [
          catalog({
            exerciseId: PREACHER_CURL,
            name: "Preacher Curl",
            patternSlug: "elbow-extension",
          }),
        ],
      }),
    );

    expect(ranked).toEqual([]);
  });

  it("offers nothing for a row whose pattern is not on file", () => {
    const ranked = rankRefreshCandidates(
      ranking({
        outgoing: {
          exerciseId: CURL,
          patternSlug: null,
          targetMuscleSlugs: ["biceps-brachii"],
          sets: 3,
          repMin: 8,
          repMax: 12,
        },
        inspirations: [inspiration({ patternSlug: null })],
        catalog: [catalog()],
      }),
    );

    expect(ranked).toEqual([]);
  });

  it("puts a catalog candidate that shares a target muscle group first", () => {
    // "Cable Curl" sorts before "Hammer Curl", so the order here can only come
    // from the tier and not from the alphabetical tiebreaker inside one.
    const ranked = rankRefreshCandidates(
      ranking({
        catalog: [
          catalog({
            exerciseId: CABLE_CURL,
            name: "Cable Curl",
            targetMuscleSlugs: ["latissimus-dorsi"],
          }),
          catalog(),
        ],
      }),
    );

    expect(ranked.map((candidate) => candidate.name)).toEqual([
      "Hammer Curl",
      "Cable Curl",
    ]);
  });

  it("offers the same pattern rather than nothing when no group matches", () => {
    // The catalog may not state a group at all, and one pattern spans more
    // than one of them. Either way the slot still has an answer.
    const ranked = rankRefreshCandidates(
      ranking({
        catalog: [
          catalog({ targetMuscleSlugs: ["latissimus-dorsi"] }),
          catalog({
            exerciseId: PREACHER_CURL,
            name: "Preacher Curl",
            targetMuscleSlugs: [],
          }),
        ],
      }),
    );

    expect(ranked.map((candidate) => [candidate.name, candidate.source])).toEqual([
      ["Hammer Curl", "catalog"],
      ["Preacher Curl", "catalog"],
    ]);
  });

  it("keeps an approved exercise ahead of a same-pattern catalog fallback", () => {
    const ranked = rankRefreshCandidates(
      ranking({
        inspirations: [inspiration({ exerciseId: CABLE_CURL, name: "Cable Curl" })],
        catalog: [catalog({ targetMuscleSlugs: [] })],
      }),
    );

    expect(ranked.map((candidate) => [candidate.name, candidate.source])).toEqual([
      ["Cable Curl", "inspiration"],
      ["Hammer Curl", "catalog"],
    ]);
  });

  it("still refuses a same-group exercise patterned for another slot", () => {
    // The third tier widens the group, never the pattern: a lat pulldown is
    // not a curl however many muscles the two share.
    const ranked = rankRefreshCandidates(
      ranking({
        catalog: [catalog({ patternSlug: "vertical-pull", targetMuscleSlugs: [] })],
      }),
    );

    expect(ranked).toEqual([]);
  });

  it("never offers a movement a plan row could not state reps for", () => {
    // A proposal is sets and repetitions, and a timed or cardio row carries
    // neither — an offer like that is one the plan gates would refuse.
    const ranked = rankRefreshCandidates(
      ranking({
        inspirations: [inspiration({ modality: "isometric" })],
        catalog: [
          catalog({ modality: "timed" }),
          catalog({
            exerciseId: PREACHER_CURL,
            name: "Preacher Curl",
            modality: "cardio",
          }),
        ],
      }),
    );

    expect(ranked).toEqual([]);
  });

  it("lists a bodyweight replacement, which needs no weight to be planned", () => {
    const ranked = rankRefreshCandidates(
      ranking({ catalog: [catalog({ modality: "bodyweight" })] }),
    );

    expect(ranked.map((candidate) => candidate.exerciseId)).toEqual([HAMMER_CURL]);
  });

  it("stops at the number of candidates a person will read", () => {
    const many = Array.from({ length: MAX_REFRESH_CANDIDATES + 3 }, (_unused, index) =>
      catalog({
        exerciseId: `9999999${String(index)}-9999-4999-8999-999999999999`,
        name: `Curl variation ${String(index)}`,
      }),
    );

    expect(rankRefreshCandidates(ranking({ catalog: many }))).toHaveLength(
      MAX_REFRESH_CANDIDATES,
    );
  });

  it("ranks the same review the same way twice", () => {
    // Postgres may return rows in any order, so the tiebreakers decide which
    // candidate the deterministic plan applies rather than the query plan.
    const candidates = [
      catalog({ exerciseId: PREACHER_CURL, name: "Preacher Curl" }),
      catalog({ exerciseId: CABLE_CURL, name: "Cable Curl" }),
      catalog(),
    ];

    const forwards = rankRefreshCandidates(ranking({ catalog: candidates }));
    const backwards = rankRefreshCandidates(
      ranking({ catalog: [...candidates].reverse() }),
    );

    expect(forwards).toEqual(backwards);
    expect(forwards.map((candidate) => candidate.name)).toEqual([
      "Cable Curl",
      "Hammer Curl",
      "Preacher Curl",
    ]);
  });
});
