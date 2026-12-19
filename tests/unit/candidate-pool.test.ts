import { describe, expect, it } from "vitest";

import {
  MAX_CANDIDATES_PER_PATTERN,
  difficultyCeiling,
  equipmentRank,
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

  it("keeps every cardio exercise however many lifts share its pattern", () => {
    const lifts = Array.from({ length: MAX_CANDIDATES_PER_PATTERN + 4 }, (_, index) =>
      candidate({
        exerciseId: `sled-${String(index).padStart(2, "0")}`,
        name: `Sled Push ${String(index).padStart(2, "0")}`,
        patternSlug: "locomotion",
      }),
    );
    const cardio = candidate({
      exerciseId: "walk",
      name: "Zz Brisk Walk",
      modality: "cardio",
      patternSlug: "locomotion",
      equipmentSlug: "bodyweight",
    });

    const pool = selectCandidates([...lifts, cardio], filters());

    expect(ids(pool)).toContain("walk");
    expect(pool.filter((entry) => entry.modality === "strength")).toHaveLength(
      MAX_CANDIDATES_PER_PATTERN,
    );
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

  it("offers the plain bench press at every angle before alphabetical variations", () => {
    // The catalog's horizontal-push pattern, as a commercial gym sees it. Taken
    // alphabetically, the "Alternating …" variants alone filled all twelve
    // places and no plain press reached the planner.
    const names: [string, string][] = [
      ["Alternating Double Dumbbell Bench Press", "dumbbell"],
      ["Alternating Double Dumbbell Decline Bench Press", "dumbbell"],
      ["Alternating Double Dumbbell Floor Press", "dumbbell"],
      ["Alternating Double Dumbbell Incline Bench Press", "dumbbell"],
      ["Alternating Double Dumbbell Top Down Bench Press", "dumbbell"],
      ["Alternating Double Dumbbell Top Down Decline Bench Press", "dumbbell"],
      ["Alternating Double Dumbbell Top Down Incline Bench Press", "dumbbell"],
      ["Alternating Double Kettlebell Bottoms Up Bench Press", "kettlebell"],
      ["Alternating Double Kettlebell Bottoms Up Decline Bench Press", "kettlebell"],
      ["Alternating Double Kettlebell Bottoms Up Floor Press", "kettlebell"],
      ["Alternating Double Kettlebell Bottoms Up Incline Bench Press", "kettlebell"],
      ["Alternating Double Kettlebell Decline Bench Press", "kettlebell"],
      ["Barbell Bench Press", "barbell"],
      ["Barbell Close Grip Bench Press", "barbell"],
      ["Barbell Decline Bench Press", "barbell"],
      ["Barbell Incline Bench Press", "barbell"],
      ["Double Dumbbell Bench Press", "dumbbell"],
      ["Double Dumbbell Decline Bench Press", "dumbbell"],
      ["Double Dumbbell Incline Bench Press", "dumbbell"],
      ["Single Arm Dumbbell Incline Bench Press", "dumbbell"],
    ];
    const rows = names.map(([name, equipmentSlug]) =>
      candidate({ exerciseId: name, name, equipmentSlug }),
    );

    const pool = ids(
      selectCandidates(
        rows,
        filters({ equipmentSlugs: new Set(["barbell", "dumbbell", "kettlebell"]) }),
      ),
    );

    expect(pool).toHaveLength(MAX_CANDIDATES_PER_PATTERN);
    for (const plain of [
      "Barbell Bench Press",
      "Barbell Incline Bench Press",
      "Barbell Decline Bench Press",
      "Barbell Close Grip Bench Press",
      "Double Dumbbell Bench Press",
      "Double Dumbbell Incline Bench Press",
      "Double Dumbbell Decline Bench Press",
    ]) {
      expect(pool).toContain(plain);
    }
  });

  it("spreads its picks across equipment and angle within a tier", () => {
    const rows = [
      ...Array.from({ length: MAX_CANDIDATES_PER_PATTERN }, (_unused, n) =>
        candidate({
          exerciseId: `barbell-${String(n).padStart(2, "0")}`,
          name: `Barbell Press ${String(n).padStart(2, "0")}`,
        }),
      ),
      candidate({
        exerciseId: "cable",
        name: "Cable Press",
        equipmentSlug: "dumbbell",
      }),
      candidate({ exerciseId: "incline", name: "Barbell Incline Press" }),
    ];

    const pool = ids(selectCandidates(rows, filters()));

    expect(pool).toHaveLength(MAX_CANDIDATES_PER_PATTERN);
    expect(pool).toContain("cable");
    expect(pool).toContain("incline");
  });

  it("keeps every kind of hinge under the cap, ahead of cleans and swings", () => {
    const names = [
      "Alternating Single Arm Kettlebell Clean",
      "Alternating Single Arm Kettlebell Snatch",
      "Barbell Hang Power Clean",
      "Barbell Hang Power Snatch",
      "Barbell Power Clean",
      "Barbell Power Snatch",
      "Barbell Split Clean",
      "Double Kettlebell Clean",
      "Double Kettlebell Snatch",
      "Barbell Block Pull Deadlift",
      "Barbell Conventional Deadlift",
      "Barbell Deficit Deadlift",
      "Barbell Good Morning",
      "Barbell Rack Pull",
      "Barbell Romanian Deadlift",
      "Barbell Stiff Legged Deadlift",
      "Barbell Sumo Deadlift",
      "Double Dumbbell Romanian Deadlift",
      "Kettlebell Sumo Deadlift",
      "Trap Bar Deadlift",
    ];
    const rows = names.map((name) =>
      candidate({
        exerciseId: name,
        name,
        patternSlug: "hip-hinge",
        equipmentSlug: name.startsWith("Barbell") ? "barbell" : "dumbbell",
      }),
    );

    const pool = ids(selectCandidates(rows, filters()));

    expect(pool).toHaveLength(MAX_CANDIDATES_PER_PATTERN);
    for (const lift of [
      "Barbell Sumo Deadlift",
      "Barbell Romanian Deadlift",
      "Barbell Rack Pull",
      "Barbell Conventional Deadlift",
    ]) {
      expect(pool).toContain(lift);
    }
    // One per style and equipment before a second of any, so a second
    // equipment's pick of a style is in before a style's second barbell lift.
    expect(pool).toContain("Double Dumbbell Romanian Deadlift");
    expect(pool).toContain("Barbell Block Pull Deadlift");
    expect(pool).toContain("Trap Bar Deadlift");
  });

  it("keeps bilateral squats, split squats and lunges under the cap", () => {
    const names: [string, string][] = [
      ...Array.from({ length: 20 }, (_unused, n): [string, string] => [
        `Barbell Back Rack Cossack Squat ${String(n).padStart(2, "0")}`,
        "barbell",
      ]),
      ...Array.from({ length: 20 }, (_unused, n): [string, string] => [
        `Barbell Lunge ${String(n).padStart(2, "0")}`,
        "barbell",
      ]),
      ["Barbell Back Rack Split Squat", "barbell"],
      ["Barbell Front Rack Bulgarian Split Squat", "barbell"],
      ["Double Dumbbell Split Squat", "dumbbell"],
      ["Barbell Box Back Squat", "barbell"],
      ["Barbell High Bar Back Squat", "barbell"],
      ["Barbell Front Rack Squat", "barbell"],
      ["Dumbbell Goblet Squat", "dumbbell"],
      ["Dumbbell Step Up", "dumbbell"],
    ];
    const rows = names.map(([name, equipmentSlug]) =>
      candidate({
        exerciseId: name,
        name,
        patternSlug: "knee-dominant",
        equipmentSlug,
      }),
    );

    const pool = ids(selectCandidates(rows, filters()));

    expect(pool).toHaveLength(MAX_CANDIDATES_PER_PATTERN);
    for (const lift of [
      "Barbell Box Back Squat",
      "Barbell High Bar Back Squat",
      "Dumbbell Goblet Squat",
      "Barbell Back Rack Split Squat",
      "Double Dumbbell Split Squat",
      "Dumbbell Step Up",
    ]) {
      expect(pool).toContain(lift);
    }
    expect(pool.some((name) => name.startsWith("Barbell Lunge"))).toBe(true);
    // Cossack squats are no style the pool names, so they take only what is left.
    expect(pool.filter((name) => name.includes("Cossack"))).toEqual([]);
  });

  it("spreads across style before equipment, then offers plain lifts before variations", () => {
    const rows = [
      ...Array.from({ length: 14 }, (_unused, n) =>
        candidate({
          exerciseId: `rdl-${String(n).padStart(2, "0")}`,
          name: `Barbell Romanian Deadlift ${String(n).padStart(2, "0")}`,
          patternSlug: "hip-hinge",
        }),
      ),
      candidate({
        exerciseId: "sumo",
        name: "Kettlebell Sumo Deadlift",
        patternSlug: "hip-hinge",
        equipmentSlug: "dumbbell",
      }),
      candidate({
        exerciseId: "single-leg",
        name: "Barbell Single Leg Sumo Deadlift",
        patternSlug: "hip-hinge",
      }),
    ];

    const pool = ids(selectCandidates(rows, filters()));

    expect(pool).toContain("sumo");
    // A marked variation waits behind the plain lifts of the pool.
    expect(pool).not.toContain("single-leg");
  });

  describe("over the openGym catalog's names", () => {
    /** Horizontal pushes as a commercial gym sees them, alphabetical. */
    const NAMES: [string, string, string][] = [
      ["Assisted Chest Dip (Kneeling)", "machine", "beginner"],
      ["Band Assisted Push Up", "resistance-band", "beginner"],
      ["Band Bench Press", "resistance-band", "beginner"],
      ["Barbell Bench Press", "barbell", "intermediate"],
      ["Barbell Incline Bench Press", "barbell", "intermediate"],
      ["Bottle Weighted Lying Chest Press", "dumbbell", "beginner"],
      ["Cable Bench Press", "cable", "beginner"],
      ["Deep Push Up", "dumbbell", "beginner"],
      ["Dumbbell Bench Press", "dumbbell", "beginner"],
      ["Dumbbell Incline Bench Press", "dumbbell", "beginner"],
      ["Lever Chest Press", "machine", "beginner"],
      ["Lever Incline Chest Press", "machine", "beginner"],
      ...Array.from({ length: 12 }, (_unused, n): [string, string, string] => [
        `Archer Push Up ${String.fromCharCode(65 + n)}`,
        "bodyweight",
        "beginner",
      ]),
    ];
    const rows = NAMES.map(([name, equipmentSlug, difficulty]) =>
      candidate({ exerciseId: name, name, equipmentSlug, difficulty }),
    );
    const gym = new Set([
      "barbell",
      "dumbbell",
      "machine",
      "cable",
      "resistance-band",
      "bodyweight",
    ]);

    it("offers chest presses on the gym's kit before dips, push-ups and stand-ins", () => {
      const beginner = ids(
        selectCandidates(
          rows,
          filters({ experience: "beginner", equipmentSlugs: gym }),
        ),
      );
      for (const press of [
        "Dumbbell Bench Press",
        "Dumbbell Incline Bench Press",
        "Lever Chest Press",
        "Lever Incline Chest Press",
        "Cable Bench Press",
      ]) {
        expect(beginner).toContain(press);
      }
      expect(beginner).not.toContain("Bottle Weighted Lying Chest Press");

      const intermediate = ids(
        selectCandidates(
          rows,
          filters({ experience: "intermediate", equipmentSlugs: gym }),
        ),
      );
      expect(intermediate).toContain("Barbell Bench Press");
      expect(intermediate).toContain("Barbell Incline Bench Press");
    });

    it("gives the bar, dumbbells, a machine and a cable the seats when every kit has a press", () => {
      const kits: [string, string][] = [
        ["Band", "resistance-band"],
        ["Barbell", "barbell"],
        ["Cable", "cable"],
        ["Dumbbell", "dumbbell"],
        ["Kettlebell", "kettlebell"],
        ["Landmine", "landmine"],
        ["Lever", "machine"],
        ["Smith", "smith-machine"],
      ];
      const presses = kits.flatMap(([word, equipmentSlug]) =>
        ["Bench Press", "Incline Bench Press", "Decline Bench Press"].map((lift) =>
          candidate({
            exerciseId: `${word} ${lift}`,
            name: `${word} ${lift}`,
            equipmentSlug,
          }),
        ),
      );
      const pool = ids(
        selectCandidates(
          presses,
          filters({ equipmentSlugs: new Set(kits.map(([, slug]) => slug)) }),
        ),
      );

      expect(pool).toHaveLength(MAX_CANDIDATES_PER_PATTERN);
      for (const word of ["Barbell", "Dumbbell", "Lever", "Cable"]) {
        expect(pool).toContain(`${word} Bench Press`);
      }
      expect(pool.some((id) => id.startsWith("Band "))).toBe(false);
    });

    it("still fills a bodyweight pool with push-ups", () => {
      const pool = ids(
        selectCandidates(rows, filters({ equipmentSlugs: new Set(["bodyweight"]) })),
      );
      expect(pool).toHaveLength(MAX_CANDIDATES_PER_PATTERN);
    });

    it("chooses the same pool whatever order the rows arrive in", () => {
      const forward = selectCandidates(rows, filters({ equipmentSlugs: gym }));
      const backward = selectCandidates(
        [...rows].reverse(),
        filters({ equipmentSlugs: gym }),
      );
      expect(ids(backward)).toEqual(ids(forward));
    });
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

describe("equipmentRank", () => {
  it("puts the bar first and bands and bare bodyweight last", () => {
    const order = [
      "barbell",
      "dumbbell",
      "machine",
      "cable",
      "smith-machine",
      "kettlebell",
      "medicine-ball",
      "resistance-band",
      "bodyweight",
    ].map(equipmentRank);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(new Set(order).size).toBe(order.length);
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

  it("filters nothing in selectCandidates when only free-text notes are present", () => {
    const profile = {
      restrictions: [
        { description: "No bench press", movementPatternSlug: null },
        { description: "No overhead pressing", movementPatternSlug: null },
      ],
    } as PlannerProfile;

    const pool = selectCandidates(
      [
        candidate({
          exerciseId: "bench",
          name: "Barbell Bench Press",
          patternSlug: "horizontal-push",
        }),
        candidate({
          exerciseId: "ohp",
          name: "Barbell Overhead Press",
          patternSlug: "vertical-push",
        }),
      ],
      filters({ restrictedPatternSlugs: restrictedPatternSlugsOf(profile) }),
    );

    expect(ids(pool)).toEqual(["bench", "ohp"]);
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
