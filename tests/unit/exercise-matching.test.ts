import { describe, expect, it } from "vitest";

import {
  matchCandidate,
  normalizeCandidate,
  type CatalogExercise,
  type MatchingTaxonomy,
  type RawCandidate,
} from "@/domain/exercises/matching";
import { MATCH_RUNGS, matchResultsSchema } from "@/lib/inspiration/contract";

/**
 * The matching ladder over a fixture catalog.
 *
 * Two properties carry the feature and each case below is here to hold one of
 * them up. First, the ladder ranks and never resolves: every result is a score
 * plus the rung that produced it, and a decision is a separate user action.
 * Second, a rung only runs when the rungs above it were not confident — a name
 * that matched exactly must not be re-litigated by a fuzzy score, and the
 * record has to say the later rungs were skipped rather than empty.
 */

const id = {
  backSquat: "11111111-1111-4111-8111-111111111111",
  gobletSquat: "22222222-2222-4222-8222-222222222222",
  airSquat: "33333333-3333-4333-8333-333333333333",
  splitSquat: "44444444-4444-4444-8444-444444444444",
  romanianDeadlift: "55555555-5555-4555-8555-555555555555",
  benchPress: "66666666-6666-4666-8666-666666666666",
  pullUp: "77777777-7777-4777-8777-777777777777",
  kettlebellSwing: "88888888-8888-4888-8888-888888888888",
} as const;

const CATALOG: readonly CatalogExercise[] = [
  {
    id: id.backSquat,
    name: "Barbell Back Squat",
    slug: "barbell-back-squat",
    aliases: ["back-squat"],
    movementPatternSlugs: ["squat"],
    primaryMuscleSlugs: ["quadriceps", "gluteus-maximus"],
    equipmentSlugs: ["barbell"],
  },
  {
    id: id.gobletSquat,
    name: "Goblet Squat",
    slug: "goblet-squat",
    aliases: [],
    movementPatternSlugs: ["squat"],
    primaryMuscleSlugs: ["quadriceps"],
    equipmentSlugs: ["kettlebell"],
  },
  {
    id: id.airSquat,
    name: "Air Squat",
    slug: "air-squat",
    aliases: ["bodyweight-squat"],
    movementPatternSlugs: ["squat"],
    primaryMuscleSlugs: ["quadriceps"],
    equipmentSlugs: ["bodyweight"],
  },
  {
    id: id.splitSquat,
    name: "Bulgarian Split Squat",
    slug: "bulgarian-split-squat",
    aliases: ["rear-foot-elevated-split-squat"],
    movementPatternSlugs: ["lunge"],
    primaryMuscleSlugs: ["quadriceps", "gluteus-maximus"],
    equipmentSlugs: ["dumbbell"],
  },
  {
    id: id.romanianDeadlift,
    name: "Romanian Deadlift",
    slug: "romanian-deadlift",
    aliases: ["rdl"],
    movementPatternSlugs: ["hinge"],
    primaryMuscleSlugs: ["hamstrings", "gluteus-maximus"],
    equipmentSlugs: ["barbell"],
  },
  {
    id: id.benchPress,
    name: "Barbell Bench Press",
    slug: "barbell-bench-press",
    aliases: ["bench-press"],
    movementPatternSlugs: ["horizontal-push"],
    primaryMuscleSlugs: ["chest"],
    equipmentSlugs: ["barbell"],
  },
  {
    id: id.pullUp,
    name: "Pull Up",
    slug: "pull-up",
    aliases: ["pullup", "chin-up"],
    movementPatternSlugs: ["vertical-pull"],
    primaryMuscleSlugs: ["latissimus-dorsi"],
    equipmentSlugs: ["pull-up-bar"],
  },
  {
    id: id.kettlebellSwing,
    name: "Kettlebell Swing",
    slug: "kettlebell-swing",
    aliases: ["kb-swing"],
    movementPatternSlugs: ["hinge"],
    primaryMuscleSlugs: ["hamstrings", "gluteus-maximus"],
    equipmentSlugs: ["kettlebell"],
  },
];

const TAXONOMY: MatchingTaxonomy = {
  muscles: [
    { slug: "quadriceps", name: "Quadriceps" },
    { slug: "gluteus-maximus", name: "Gluteus Maximus" },
    { slug: "hamstrings", name: "Hamstrings" },
    { slug: "chest", name: "Chest" },
    { slug: "latissimus-dorsi", name: "Latissimus Dorsi" },
    { slug: "abdominals", name: "Abdominals" },
  ],
  equipment: [
    { slug: "barbell", name: "Barbell" },
    { slug: "dumbbell", name: "Dumbbell" },
    { slug: "kettlebell", name: "Kettlebell" },
    { slug: "bodyweight", name: "Bodyweight" },
    { slug: "pull-up-bar", name: "Pull Up Bar" },
  ],
  movementPatterns: [
    { slug: "squat", name: "Squat" },
    { slug: "hinge", name: "Hinge" },
    { slug: "lunge", name: "Lunge" },
    { slug: "horizontal-push", name: "Horizontal Push" },
    { slug: "vertical-pull", name: "Vertical Pull" },
  ],
};

const raw = (over: Partial<RawCandidate> = {}): RawCandidate => ({
  proposedName: "Air Squat",
  movementPatternRaw: null,
  primaryMusclesRaw: [],
  secondaryMusclesRaw: [],
  equipmentRaw: [],
  ...over,
});

const normalized = (over: Partial<RawCandidate> = {}) =>
  normalizeCandidate(raw(over), TAXONOMY);

const rungOf = (results: ReturnType<typeof matchCandidate>, name: string) => {
  const rung = results.rungs.find((entry) => entry.rung === name);
  if (rung === undefined) throw new Error(`rung ${name} missing from the record`);
  return rung;
};

describe("normalizeCandidate", () => {
  it("maps canonical names and slugs straight onto taxonomy slugs", () => {
    const result = normalizeCandidate(
      raw({
        proposedName: "Goblet Squat",
        movementPatternRaw: "Squat",
        primaryMusclesRaw: ["Quadriceps"],
        equipmentRaw: ["kettlebell"],
      }),
      TAXONOMY,
    );

    expect(result).toMatchObject({
      name: "goblet squat",
      slug: "goblet-squat",
      movementPatternSlug: "squat",
      primaryMuscleSlugs: ["quadriceps"],
      equipmentSlugs: ["kettlebell"],
      unresolved: [],
    });
  });

  it("resolves the shorthand a model and a lifter both write", () => {
    const result = normalizeCandidate(
      raw({
        proposedName: "Kettlebell Swing!",
        movementPatternRaw: "hinge",
        primaryMusclesRaw: ["Hams", "glutes"],
        secondaryMusclesRaw: ["core"],
        equipmentRaw: ["Kettlebells"],
      }),
      TAXONOMY,
    );

    expect(result.primaryMuscleSlugs).toEqual(["hamstrings", "gluteus-maximus"]);
    expect(result.secondaryMuscleSlugs).toEqual(["abdominals"]);
    expect(result.equipmentSlugs).toEqual(["kettlebell"]);
    expect(result.slug).toBe("kettlebell-swing");
    expect(result.unresolved).toEqual([]);
  });

  it("reads 'body weight' and 'none' as the bodyweight row rather than nothing", () => {
    expect(normalized({ equipmentRaw: ["Body weight"] }).equipmentSlugs).toEqual([
      "bodyweight",
    ]);
    expect(normalized({ equipmentRaw: ["None"] }).equipmentSlugs).toEqual([
      "bodyweight",
    ]);
  });

  it("keeps one slug when two raw strings mean the same row", () => {
    expect(
      normalized({ primaryMusclesRaw: ["Quads", "quadriceps"] }).primaryMuscleSlugs,
    ).toEqual(["quadriceps"]);
  });

  it("lists what it cannot place instead of inventing a taxonomy row", () => {
    const result = normalizeCandidate(
      raw({
        movementPatternRaw: "Anti-rotation",
        primaryMusclesRaw: ["Serratus posterior"],
        equipmentRaw: ["Bosu ball"],
      }),
      TAXONOMY,
    );

    expect(result.movementPatternSlug).toBeNull();
    expect(result.primaryMuscleSlugs).toEqual([]);
    expect(result.equipmentSlugs).toEqual([]);
    expect(result.unresolved).toEqual([
      { field: "primaryMuscle", value: "Serratus posterior" },
      { field: "equipment", value: "Bosu ball" },
      { field: "movementPattern", value: "Anti-rotation" },
    ]);
  });
});

describe("matchCandidate", () => {
  it("records every rung in ladder order and stores as a valid envelope", () => {
    const results = matchCandidate(normalized(), CATALOG, { vector: null });

    expect(results.rungs.map((rung) => rung.rung)).toEqual([...MATCH_RUNGS]);
    expect(() => matchResultsSchema.parse(results)).not.toThrow();
  });

  it("stops at the exact rung and marks the rest skipped", () => {
    const results = matchCandidate(normalized({ proposedName: "air squat" }), CATALOG, {
      vector: [{ exerciseId: id.pullUp, score: 0.99 }],
    });

    expect(rungOf(results, "exact")).toEqual({
      rung: "exact",
      outcome: "hit",
      matches: [{ exerciseId: id.airSquat, score: 1 }],
    });

    for (const later of ["alias", "fuzzy", "structured", "vector"]) {
      expect(rungOf(results, later)).toEqual({
        rung: later,
        outcome: "skipped",
        matches: [],
      });
    }

    expect(results.confident).toBe(true);
    expect(results.ranked).toEqual([
      { exerciseId: id.airSquat, score: 1, rung: "exact", confident: true },
    ]);
  });

  it("hits the alias rung for a name the catalog only answers to as an alias", () => {
    const results = matchCandidate(
      normalized({ proposedName: "Bodyweight Squat" }),
      CATALOG,
      { vector: null },
    );

    expect(rungOf(results, "exact").outcome).toBe("miss");
    expect(rungOf(results, "exact").matches).toEqual([]);
    expect(rungOf(results, "alias")).toEqual({
      rung: "alias",
      outcome: "hit",
      matches: [{ exerciseId: id.airSquat, score: 1 }],
    });
    expect(rungOf(results, "fuzzy").outcome).toBe("skipped");
  });

  it("hits the fuzzy rung for a near-duplicate name", () => {
    const results = matchCandidate(
      normalized({ proposedName: "Barbell Back Squats" }),
      CATALOG,
      { vector: null },
    );

    expect(rungOf(results, "exact").outcome).toBe("miss");
    expect(rungOf(results, "alias").outcome).toBe("miss");

    const fuzzy = rungOf(results, "fuzzy");
    expect(fuzzy.outcome).toBe("hit");
    expect(fuzzy.matches[0]?.exerciseId).toBe(id.backSquat);
    expect(fuzzy.matches[0]?.score).toBeGreaterThanOrEqual(0.85);
    expect(rungOf(results, "structured").outcome).toBe("skipped");
    expect(rungOf(results, "vector").outcome).toBe("skipped");
  });

  it("hits the structured rung when the shape matches but no name does", () => {
    const results = matchCandidate(
      normalized({
        proposedName: "Russian Hip Snap",
        movementPatternRaw: "Hinge",
        primaryMusclesRaw: ["Hamstrings", "Glutes"],
        equipmentRaw: ["Kettlebell"],
      }),
      CATALOG,
      { vector: null },
    );

    expect(rungOf(results, "fuzzy").outcome).toBe("miss");

    const structured = rungOf(results, "structured");
    expect(structured.outcome).toBe("hit");
    expect(structured.matches[0]).toEqual({ exerciseId: id.kettlebellSwing, score: 1 });
    expect(rungOf(results, "vector").outcome).toBe("skipped");
  });

  it("hits the vector rung last, on the injected scores only", () => {
    const results = matchCandidate(
      normalized({ proposedName: "Ring Muscle Transition" }),
      CATALOG,
      { vector: [{ exerciseId: id.pullUp, score: 0.93 }] },
    );

    expect(rungOf(results, "structured").outcome).toBe("miss");
    expect(rungOf(results, "vector")).toEqual({
      rung: "vector",
      outcome: "hit",
      matches: [{ exerciseId: id.pullUp, score: 0.93 }],
    });
    expect(results.ranked[0]).toEqual({
      exerciseId: id.pullUp,
      score: 0.93,
      rung: "vector",
      confident: true,
    });
  });

  it("drops a vector score for an exercise outside the catalog snapshot", () => {
    const results = matchCandidate(
      normalized({ proposedName: "Ring Muscle Transition" }),
      CATALOG,
      { vector: [{ exerciseId: "99999999-9999-4999-8999-999999999999", score: 0.97 }] },
    );

    expect(rungOf(results, "vector")).toEqual({
      rung: "vector",
      outcome: "miss",
      matches: [],
    });
    expect(results.confident).toBe(false);
  });

  it("records the vector rung as skipped when no scores were supplied", () => {
    const results = matchCandidate(
      normalized({ proposedName: "Ring Muscle Transition" }),
      CATALOG,
      { vector: null },
    );

    expect(rungOf(results, "vector")).toEqual({
      rung: "vector",
      outcome: "skipped",
      matches: [],
    });
    expect(results.confident).toBe(false);
  });

  it("lists low-confidence structured results rather than claiming a match", () => {
    const results = matchCandidate(
      normalized({
        proposedName: "Sled Push Sprint",
        movementPatternRaw: "Hinge",
        primaryMusclesRaw: ["Hamstrings"],
        equipmentRaw: ["Bodyweight"],
      }),
      CATALOG,
      { vector: null },
    );

    expect(results.confident).toBe(false);
    expect(results.rungs.every((rung) => rung.outcome !== "hit")).toBe(true);

    const structured = rungOf(results, "structured");
    expect(structured.outcome).toBe("miss");
    expect(structured.matches.length).toBeGreaterThan(0);
    expect(structured.matches.every((match) => match.score < 0.75)).toBe(true);

    // Every listed exercise appears once, best score first, so the review
    // screen renders one ordered list.
    const ids = results.ranked.map((entry) => entry.exerciseId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(results.ranked.map((entry) => entry.score)).toEqual(
      [...results.ranked.map((entry) => entry.score)].sort((a, b) => b - a),
    );
    expect(results.ranked.every((entry) => !entry.confident)).toBe(true);
  });

  it("keeps the best score per exercise when two rungs both list it", () => {
    const results = matchCandidate(
      normalized({
        proposedName: "Back Squat Tempo",
        movementPatternRaw: "Squat",
        primaryMusclesRaw: ["Quads"],
        equipmentRaw: ["Barbell"],
      }),
      CATALOG,
      { vector: null },
    );

    const fuzzyScore = rungOf(results, "fuzzy").matches.find(
      (match) => match.exerciseId === id.backSquat,
    )?.score;
    const structuredScore = rungOf(results, "structured").matches.find(
      (match) => match.exerciseId === id.backSquat,
    )?.score;

    expect(fuzzyScore).toBeDefined();
    expect(structuredScore).toBeDefined();

    const ranked = results.ranked.filter((entry) => entry.exerciseId === id.backSquat);
    expect(ranked).toHaveLength(1);
    expect(ranked[0]?.score).toBe(Math.max(fuzzyScore ?? 0, structuredScore ?? 0));
    expect(ranked[0]?.rung).toBe("structured");
  });

  it("reads the catalog without touching it", () => {
    const snapshot = structuredClone(CATALOG);

    matchCandidate(normalized({ proposedName: "Air Squat" }), CATALOG, {
      vector: [{ exerciseId: id.pullUp, score: 0.5 }],
    });

    expect(CATALOG).toEqual(snapshot);
  });
});
