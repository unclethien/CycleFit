import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { pool } from "@/server/db/client";
import {
  exerciseListParamsSchema,
  type ExerciseListParams,
} from "@/lib/exercises/list-params";
import { listExercises } from "@/server/repositories/exercises";
import { listExerciseTaxonomy } from "@/server/repositories/taxonomy";
import {
  CATALOG,
  CATALOG_SIZE,
  expectedActiveCount,
  expectedCount,
  resetCatalog,
  seedCatalog,
} from "../fixtures/exercise-catalog";

/** A viewer with no private exercises: only the shared catalog is visible. */
const VIEWER = "019e0000-0000-7000-8000-00000000c0de";

/**
 * The library list query against a real Postgres.
 *
 * Everything asserted here is a property of the SQL — that LIMIT bounds the
 * page, that OFFSET moves it without repeating rows, that each filter narrows
 * the count, that the ORDER BY is stable. Mocking the database would prove
 * none of it, and this is precisely the layer where
 * docs/FRONTEND_DATA_ARCHITECTURE.md §5's rule is either kept or broken.
 *
 * Expected counts come from filtering the fixture spec in JavaScript, so each
 * case compares two independent implementations of the same predicate instead
 * of trusting a hard-coded number.
 */

beforeAll(async () => {
  await resetCatalog();
  await seedCatalog();
});

afterAll(async () => {
  await resetCatalog();
  await pool.end();
});

function params(overrides: Partial<ExerciseListParams> = {}): ExerciseListParams {
  return { ...exerciseListParamsSchema.parse({}), ...overrides };
}

describe("listExercises pagination", () => {
  it("bounds the page with a real LIMIT", async () => {
    const result = await listExercises(params({ pageSize: 10 }), VIEWER);

    expect(result.rows).toHaveLength(10);
    // The whole catalog is visible to the count but never to the page. If the
    // repository fetched everything and sliced in JS, this pair would still
    // pass — which is why the disjointness and out-of-range cases below exist.
    expect(result.totalCount).toBe(expectedActiveCount());
    expect(result.totalCount).toBeGreaterThan(10);
  });

  it("returns disjoint pages that reassemble into the whole result set", async () => {
    const pageSize = 7;
    const seen: string[] = [];
    const total = expectedActiveCount();

    for (let pageIndex = 0; pageIndex * pageSize < total; pageIndex += 1) {
      const page = await listExercises(params({ pageIndex, pageSize }), VIEWER);
      seen.push(...page.rows.map((row) => row.slug));
    }

    expect(seen).toHaveLength(total);
    // A missing ORDER BY tiebreak shows up exactly here: Postgres is free to
    // return the same row on two adjacent pages and drop another entirely.
    expect(new Set(seen).size).toBe(total);
  });

  it("reports the true total for a page past the end", async () => {
    const result = await listExercises(
      params({ pageIndex: 500, pageSize: 25 }),
      VIEWER,
    );

    expect(result.rows).toHaveLength(0);
    // `count(*) over()` would report 0 here, because a window function that
    // produces no rows produces no count either — and the table would lose its
    // pagination controls at the moment the user needs them to get back.
    expect(result.totalCount).toBe(expectedActiveCount());
  });

  it("echoes the requested page coordinates", async () => {
    const result = await listExercises(params({ pageIndex: 2, pageSize: 5 }), VIEWER);

    expect(result.pageIndex).toBe(2);
    expect(result.pageSize).toBe(5);
  });
});

describe("listExercises sorting", () => {
  it("sorts by name in both directions", async () => {
    const ascending = await listExercises(
      params({ sortKey: "name", sortDirection: "asc", pageSize: 60 }),
      VIEWER,
    );
    const descending = await listExercises(
      params({ sortKey: "name", sortDirection: "desc", pageSize: 60 }),
      VIEWER,
    );

    const names = ascending.rows.map((row) => row.name);
    expect([...names].sort()).toEqual(names);
    expect(descending.rows.map((row) => row.name)).toEqual([...names].reverse());
  });

  /**
   * `difficulty` is a Postgres enum, so ORDER BY follows the declaration order
   * (beginner → expert) rather than the alphabetical one an incidental text
   * column would give (advanced, beginner, expert, intermediate).
   */
  it("sorts difficulty by enum order, not alphabetically", async () => {
    const result = await listExercises(
      params({ sortKey: "difficulty", sortDirection: "asc", pageSize: 60 }),
      VIEWER,
    );

    const first = result.rows[0]?.difficulty;
    const last = result.rows.at(-1)?.difficulty;

    expect(first).toBe("beginner");
    expect(last).toBe("expert");
  });

  /**
   * Only four distinct difficulty values span the catalog, so paging on it
   * without the `id` tiebreak is the textbook case for rows repeating across
   * pages. This walks every page of a low-cardinality sort and insists the
   * result is still a partition.
   */
  it("keeps low-cardinality sorts stable across pages", async () => {
    const pageSize = 6;
    const total = expectedActiveCount();
    const seen: string[] = [];

    for (let pageIndex = 0; pageIndex * pageSize < total; pageIndex += 1) {
      const page = await listExercises(
        params({ sortKey: "difficulty", pageIndex, pageSize }),
        VIEWER,
      );
      seen.push(...page.rows.map((row) => row.slug));
    }

    expect(new Set(seen).size).toBe(total);
  });
});

describe("listExercises filtering", () => {
  it("defaults to active exercises only", async () => {
    const result = await listExercises(params(), VIEWER);

    expect(result.totalCount).toBe(expectedActiveCount());
    expect(result.totalCount).toBeLessThan(CATALOG_SIZE);
  });

  it("includes inactive rows when asked for all", async () => {
    const result = await listExercises(
      params({ active: "all", pageSize: 100 }),
      VIEWER,
    );

    expect(result.totalCount).toBe(CATALOG_SIZE);
    expect(result.rows.some((row) => !row.active)).toBe(true);
  });

  it("returns only inactive rows when asked for them", async () => {
    const result = await listExercises(
      params({ active: false, pageSize: 100 }),
      VIEWER,
    );

    expect(result.totalCount).toBe(expectedCount((spec) => !spec.active));
    expect(result.rows.every((row) => !row.active)).toBe(true);
  });

  it("filters by modality", async () => {
    const result = await listExercises(params({ modality: ["isometric"] }), VIEWER);

    expect(result.totalCount).toBe(
      expectedActiveCount((spec) => spec.modality === "isometric"),
    );
    expect(result.rows.every((row) => row.modality === "isometric")).toBe(true);
  });

  it("treats several values within one facet as OR", async () => {
    const result = await listExercises(
      params({ modality: ["isometric", "bodyweight"] }),
      VIEWER,
    );

    expect(result.totalCount).toBe(
      expectedActiveCount(
        (spec) => spec.modality === "isometric" || spec.modality === "bodyweight",
      ),
    );
  });

  it("treats separate facets as AND", async () => {
    const result = await listExercises(
      params({ modality: ["strength"], difficulty: ["expert"] }),
      VIEWER,
    );

    const expected = expectedActiveCount(
      (spec) => spec.modality === "strength" && spec.difficulty === "expert",
    );

    expect(result.totalCount).toBe(expected);
    // A meaningful AND: strictly narrower than either side alone.
    expect(expected).toBeGreaterThan(0);
    expect(expected).toBeLessThan(
      expectedActiveCount((spec) => spec.modality === "strength"),
    );
  });

  it("filters by mechanics, laterality, category and body region", async () => {
    const cases = [
      {
        params: params({ mechanics: ["isolation"] }),
        expected: expectedActiveCount((spec) => spec.mechanics === "isolation"),
      },
      {
        params: params({ laterality: ["unilateral"] }),
        expected: expectedActiveCount((spec) => spec.laterality === "unilateral"),
      },
      {
        params: params({ category: ["Calisthenics"] }),
        expected: expectedActiveCount((spec) => spec.category === "Calisthenics"),
      },
      {
        params: params({ bodyRegion: ["Core"] }),
        expected: expectedActiveCount((spec) => spec.bodyRegion === "Core"),
      },
    ];

    for (const testCase of cases) {
      const result = await listExercises(testCase.params, VIEWER);
      expect(testCase.expected).toBeGreaterThan(0);
      expect(result.totalCount).toBe(testCase.expected);
    }
  });

  /**
   * The importer links every exercise to both its broad group and a specific
   * muscle, which is why a plain slug match covers either granularity with no
   * parent expansion in the query. Both halves are asserted so a change to
   * that assumption fails here rather than silently halving the results.
   */
  it("filters by muscle slug at either taxonomy level", async () => {
    const byGroup = await listExercises(params({ muscle: ["quadriceps"] }), VIEWER);
    const bySpecific = await listExercises(
      params({ muscle: ["quadriceps-femoris"] }),
      VIEWER,
    );

    const expected = expectedActiveCount((spec) => spec.groupSlug === "quadriceps");

    expect(expected).toBeGreaterThan(0);
    expect(byGroup.totalCount).toBe(expected);
    expect(bySpecific.totalCount).toBe(expected);
  });

  it("filters by equipment slug", async () => {
    const result = await listExercises(params({ equipment: ["barbell"] }), VIEWER);

    expect(result.totalCount).toBe(
      expectedActiveCount((spec) => spec.equipmentSlug === "barbell"),
    );
  });

  it("filters by movement pattern slug", async () => {
    const result = await listExercises(params({ movementPattern: ["squat"] }), VIEWER);

    expect(result.totalCount).toBe(
      expectedActiveCount((spec) => spec.patternSlug === "squat"),
    );
  });

  it("returns an empty page rather than everything for an unmatched filter", async () => {
    const result = await listExercises(
      params({ muscle: ["chest"], movementPattern: ["squat"], category: ["Balance"] }),
      VIEWER,
    );

    // Whatever the intersection is, the count must equal the JS answer — the
    // failure this guards against is a dropped clause returning the full set.
    expect(result.totalCount).toBe(
      expectedActiveCount(
        (spec) =>
          spec.groupSlug === "chest" &&
          spec.patternSlug === "squat" &&
          spec.category === "Balance",
      ),
    );
    expect(result.totalCount).toBeLessThan(expectedActiveCount());
  });
});

describe("listExercises free-text query", () => {
  it("matches on the exercise name", async () => {
    const result = await listExercises(params({ q: "Barbell", pageSize: 100 }), VIEWER);

    expect(result.totalCount).toBe(
      expectedActiveCount((spec) => spec.name.includes("Barbell")),
    );
    expect(result.totalCount).toBeGreaterThan(0);
  });

  it("is case-insensitive on the name", async () => {
    const lower = await listExercises(params({ q: "barbell" }), VIEWER);
    const upper = await listExercises(params({ q: "BARBELL" }), VIEWER);

    expect(lower.totalCount).toBe(upper.totalCount);
    expect(lower.totalCount).toBeGreaterThan(0);
  });

  /**
   * The alias text shares no substring with the name, so a hit here can only
   * have come through the `exercise_aliases` join.
   */
  it("matches on an alias the name does not contain", async () => {
    const target = CATALOG[3] as (typeof CATALOG)[number];

    const result = await listExercises(params({ q: target.alias }), VIEWER);

    expect(result.totalCount).toBe(1);
    expect(result.rows[0]?.slug).toBe(target.slug);
    expect(target.name).not.toContain("Zenith");
  });

  /**
   * Unescaped, `%` in a LIKE pattern matches everything — an endpoint whose
   * entire job is bounded pagination would hand back the whole catalog to
   * anyone who typed one character.
   */
  it("treats LIKE wildcards as literal characters", async () => {
    const percent = await listExercises(params({ q: "%" }), VIEWER);
    const underscore = await listExercises(params({ q: "Barbell_Squat" }), VIEWER);

    expect(percent.totalCount).toBe(0);
    expect(underscore.totalCount).toBe(0);
  });

  it("combines free text with a structural filter", async () => {
    const result = await listExercises(
      params({ q: "Barbell", modality: ["strength"] }),
      VIEWER,
    );

    expect(result.totalCount).toBe(
      expectedActiveCount(
        (spec) => spec.name.includes("Barbell") && spec.modality === "strength",
      ),
    );
  });
});

describe("listExercises row shape", () => {
  it("carries the aggregated taxonomy names for each row", async () => {
    const target = CATALOG[0] as (typeof CATALOG)[number];
    const result = await listExercises(params({ q: target.alias }), VIEWER);
    const row = result.rows[0];

    expect(row?.targetMuscles).toEqual(["Chest"]);
    expect(row?.primaryMuscles).toEqual(["Pectoralis Major"]);
    expect(row?.equipment).toEqual(["Barbell"]);
    expect(row?.movementPatterns).toEqual(["Horizontal Push"]);
  });

  it("marks imported rows as not custom", async () => {
    const result = await listExercises(params({ pageSize: 5 }), VIEWER);

    expect(result.rows.every((row) => row.custom === false)).toBe(true);
  });
});

describe("listExerciseTaxonomy", () => {
  it("returns the filter-bar options", async () => {
    const taxonomy = await listExerciseTaxonomy(VIEWER);

    expect(taxonomy.muscles).toHaveLength(6);
    expect(taxonomy.equipment.map((item) => item.slug)).toEqual([
      "barbell",
      "bodyweight",
      "dumbbell",
    ]);
    expect(taxonomy.movementPatterns).toHaveLength(3);
    expect(taxonomy.categories).toEqual(["Balance", "Bodybuilding", "Calisthenics"]);
    expect(taxonomy.bodyRegions).toEqual([
      "Core",
      "Full Body",
      "Lower Body",
      "Upper Body",
    ]);
  });

  it("exposes both taxonomy levels with their parent links", async () => {
    const taxonomy = await listExerciseTaxonomy(VIEWER);

    const group = taxonomy.muscles.find((muscle) => muscle.slug === "quadriceps");
    const specific = taxonomy.muscles.find(
      (muscle) => muscle.slug === "quadriceps-femoris",
    );

    expect(group?.parentId).toBeNull();
    expect(specific?.parentId).toBe(group?.id);
  });
});
