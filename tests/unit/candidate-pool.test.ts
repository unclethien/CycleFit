import { describe, expect, it } from "vitest";

import {
  MAX_CANDIDATES_PER_PATTERN,
  difficultyCeiling,
  groupByBucket,
  restrictedPatternSlugsOf,
  selectCandidates,
  type CandidatePoolFilters,
} from "@/domain/planning/candidate-pool";
import type { PlanCandidate, PlannerProfile } from "@/domain/planning/contract";
import {
  TEMPLATE_BUCKETS,
  TEMPLATE_PATTERN_SLUGS,
  bucketFor,
} from "@/domain/planning/pattern-slugs";

/**
 * The pool is the safety mechanism, not a convenience: an exercise that never
 * enters it cannot be planned, cannot be prompted and cannot pass the gates.
 * Each case here removes exactly one thing and checks that exactly that thing
 * is gone.
 */

function candidate(overrides: Partial<PlanCandidate> = {}): PlanCandidate {
  return {
    exerciseId: "exercise-1",
    name: "Barbell Bench Press",
    modality: "strength",
    laterality: "bilateral",
    difficulty: "beginner",
    patternSlug: "horizontal-push",
    equipmentSlug: "barbell",
    ...overrides,
  };
}

function filters(overrides: Partial<CandidatePoolFilters> = {}): CandidatePoolFilters {
  return {
    experience: "advanced",
    equipmentSlugs: new Set(["barbell", "dumbbell", "bodyweight"]),
    restrictedPatternSlugs: new Set(),
    restrictedExerciseIds: new Set(),
    ...overrides,
  };
}

const ids = (pool: PlanCandidate[]) => pool.map((entry) => entry.exerciseId);

describe("selectCandidates", () => {
  it("keeps only exercises whose primary equipment the user has", () => {
    const rows = [
      candidate({ exerciseId: "has", equipmentSlug: "dumbbell" }),
      candidate({ exerciseId: "lacks", equipmentSlug: "sled" }),
    ];

    expect(ids(selectCandidates(rows, filters()))).toEqual(["has"]);
  });

  it("drops a whole pattern when a restriction names it", () => {
    const rows = [
      candidate({ exerciseId: "overhead", patternSlug: "vertical-push" }),
      candidate({ exerciseId: "flat", patternSlug: "horizontal-push" }),
    ];

    const pool = selectCandidates(
      rows,
      filters({ restrictedPatternSlugs: new Set(["vertical-push"]) }),
    );

    expect(ids(pool)).toEqual(["flat"]);
  });

  it("drops a single exercise when a restriction names it", () => {
    const rows = [
      candidate({ exerciseId: "sore-knee" }),
      candidate({ exerciseId: "ok" }),
    ];

    const pool = selectCandidates(
      rows,
      filters({ restrictedExerciseIds: new Set(["sore-knee"]) }),
    );

    expect(ids(pool)).toEqual(["ok"]);
  });

  it("never hands a beginner anything past beginner", () => {
    const rows = [
      candidate({ exerciseId: "easy", difficulty: "beginner" }),
      candidate({ exerciseId: "mid", difficulty: "intermediate" }),
      candidate({ exerciseId: "hard", difficulty: "advanced" }),
    ];

    expect(ids(selectCandidates(rows, filters({ experience: "beginner" })))).toEqual([
      "easy",
    ]);
  });

  it("never hands anyone an expert movement for their first cycle", () => {
    const rows = [
      candidate({ exerciseId: "hard", difficulty: "advanced" }),
      candidate({ exerciseId: "expert", difficulty: "expert" }),
    ];

    for (const experience of ["beginner", "intermediate", "advanced"] as const) {
      const pool = selectCandidates(rows, filters({ experience }));
      expect(ids(pool)).not.toContain("expert");
    }
  });

  it("admits an unrated exercise at every ceiling", () => {
    // The custom-exercise form does not ask for a difficulty, so a user's own
    // movements arrive null and must still be plannable for them.
    const rows = [candidate({ exerciseId: "mine", difficulty: null })];

    expect(ids(selectCandidates(rows, filters({ experience: "beginner" })))).toEqual([
      "mine",
    ]);
  });

  it("caps each pattern and keeps the easiest of what it cut", () => {
    const rows = Array.from({ length: MAX_CANDIDATES_PER_PATTERN + 5 }, (_unused, n) =>
      candidate({
        exerciseId: `push-${String(n).padStart(2, "0")}`,
        name: `Push ${String(n).padStart(2, "0")}`,
        difficulty: n < 4 ? "advanced" : "beginner",
      }),
    );

    const pool = selectCandidates(rows, filters());

    expect(pool).toHaveLength(MAX_CANDIDATES_PER_PATTERN);
    // The four advanced rows sort last, so they are what the cap removes.
    expect(ids(pool)).not.toContain("push-00");
    expect(ids(pool)).toContain("push-04");
  });

  it("caps per pattern rather than across the pool", () => {
    const rows = [
      ...Array.from({ length: MAX_CANDIDATES_PER_PATTERN + 3 }, (_unused, n) =>
        candidate({ exerciseId: `push-${String(n)}`, name: `Push ${String(n)}` }),
      ),
      candidate({
        exerciseId: "hinge-1",
        name: "Romanian Deadlift",
        patternSlug: "hip-hinge",
      }),
    ];

    const pool = selectCandidates(rows, filters());

    expect(pool).toHaveLength(MAX_CANDIDATES_PER_PATTERN + 1);
    expect(ids(pool)).toContain("hinge-1");
  });

  it("names an exercise once even when it arrives twice", () => {
    // Two primary equipment rows for one exercise produce two joined rows;
    // the same id in two slots of a day would be a broken plan, not variety.
    const rows = [
      candidate({ exerciseId: "dup", equipmentSlug: "barbell" }),
      candidate({ exerciseId: "dup", equipmentSlug: "dumbbell" }),
    ];

    expect(ids(selectCandidates(rows, filters()))).toEqual(["dup"]);
  });

  it("orders easiest first, then by name, then by id", () => {
    const rows = [
      candidate({ exerciseId: "z", name: "Zercher", difficulty: "intermediate" }),
      candidate({ exerciseId: "b", name: "Alpha", difficulty: "intermediate" }),
      candidate({ exerciseId: "a", name: "Alpha", difficulty: "intermediate" }),
      candidate({ exerciseId: "e", name: "Zercher", difficulty: "beginner" }),
    ];

    expect(ids(selectCandidates(rows, filters()))).toEqual(["e", "a", "b", "z"]);
  });

  it("is a pure function of its input", () => {
    const rows = [candidate({ exerciseId: "a" }), candidate({ exerciseId: "b" })];
    const before = JSON.stringify(rows);

    expect(selectCandidates(rows, filters())).toEqual(
      selectCandidates(rows, filters()),
    );
    expect(JSON.stringify(rows)).toBe(before);
  });
});

describe("difficultyCeiling", () => {
  it("stops one level below expert for everyone", () => {
    expect(difficultyCeiling("beginner")).toBe("beginner");
    expect(difficultyCeiling("intermediate")).toBe("intermediate");
    expect(difficultyCeiling("advanced")).toBe("advanced");
  });
});

describe("restrictedPatternSlugsOf", () => {
  it("collects mapped patterns and ignores free text", () => {
    const profile = {
      restrictions: [
        { description: "No overhead pressing", movementPatternSlug: "vertical-push" },
        { description: "No jumping", movementPatternSlug: null },
      ],
    } as PlannerProfile;

    expect([...restrictedPatternSlugsOf(profile)]).toEqual(["vertical-push"]);
  });
});

describe("the bucket map", () => {
  it("assigns every named slug to a role the template plans", () => {
    for (const [slug, bucket] of Object.entries(TEMPLATE_PATTERN_SLUGS)) {
      expect(TEMPLATE_BUCKETS).toContain(bucket);
      expect(bucket).not.toBe("other");
      expect(bucketFor(slug)).toBe(bucket);
    }
  });

  it("covers every template role at least once", () => {
    const covered = new Set(Object.values(TEMPLATE_PATTERN_SLUGS));
    for (const bucket of TEMPLATE_BUCKETS) {
      if (bucket === "other") continue;
      expect(covered.has(bucket)).toBe(true);
    }
  });

  it("sends an unmapped pattern to the other bucket rather than dropping it", () => {
    // `wrist-flexion` is a real catalog pattern the template plans no slot for.
    expect(bucketFor("wrist-flexion")).toBe("other");
    expect(bucketFor("")).toBe("other");
  });
});

describe("groupByBucket", () => {
  it("groups the pool by the role each pattern plays", () => {
    const pool = [
      candidate({ exerciseId: "a", patternSlug: "horizontal-push" }),
      candidate({ exerciseId: "b", patternSlug: "vertical-push" }),
      candidate({ exerciseId: "c", patternSlug: "hip-hinge" }),
      candidate({ exerciseId: "d", patternSlug: "wrist-flexion" }),
    ];

    const buckets = groupByBucket(pool);

    expect(ids(buckets.get("push") ?? [])).toEqual(["a", "b"]);
    expect(ids(buckets.get("hinge") ?? [])).toEqual(["c"]);
    expect(ids(buckets.get("other") ?? [])).toEqual(["d"]);
    expect(buckets.has("carry")).toBe(false);
  });
});
