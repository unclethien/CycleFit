import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { pool } from "@/server/db/client";
import {
  EmbeddingDimensionError,
  searchByEmbedding,
} from "@/server/repositories/embeddings";
import { findExercisesByIds } from "@/server/repositories/exercises";
import { semanticSearchExercises } from "@/server/services/exercise-search";
import {
  CATALOG,
  fixtureVector,
  resetCatalog,
  seedCatalog,
  seedEmbeddings,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";

/** A viewer with no private exercises: only the shared catalog is visible. */
const VIEWER = "019e0000-0000-7000-8000-00000000c0de";

/**
 * Semantic search against real pgvector.
 *
 * The query vector is a STORED fixture vector rather than one produced by
 * embedding query text, so nothing here needs the embedding endpoint to be up.
 * That matters twice over: the suite stays hermetic apart from Postgres, and
 * what is being tested is the SQL — the cosine ordering, the model filter, the
 * active scoping — not the model's opinions.
 *
 * Fixture vectors are mutually orthogonal unit vectors, so a row scores 1.0
 * against itself and 0.0 against every other. "The nearest neighbour of row N
 * is row N" is therefore an exact claim.
 */

const MODEL_A = "fixture-model-a";
const MODEL_B = "fixture-model-b";

/** Indexes 0-9 are active; 57 is one of the inactive tail rows. */
const MODEL_A_INDEXES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const MODEL_B_INDEXES = [10, 11, 12];
const INACTIVE_INDEX = 57;

let seeded: SeededCatalog;

beforeAll(async () => {
  await resetCatalog();
  seeded = await seedCatalog();
  await seedEmbeddings(seeded, MODEL_A_INDEXES, MODEL_A);
  await seedEmbeddings(seeded, MODEL_B_INDEXES, MODEL_B);
  await seedEmbeddings(seeded, [INACTIVE_INDEX], MODEL_A);
});

afterAll(async () => {
  await resetCatalog();
  await pool.end();
});

describe("searchByEmbedding", () => {
  it("ranks the exact match first with a similarity of 1", async () => {
    const matches = await searchByEmbedding({
      viewerId: VIEWER,
      embedding: fixtureVector(3),
      model: MODEL_A,
      limit: 5,
    });

    expect(matches[0]?.exerciseId).toBe(seeded.idByIndex[3]);
    expect(matches[0]?.score).toBeCloseTo(1, 5);
    // Orthogonal to everything else in the corpus.
    expect(matches.slice(1).every((match) => Math.abs(match.score) < 1e-6)).toBe(true);
  });

  it("honours the limit", async () => {
    const matches = await searchByEmbedding({
      viewerId: VIEWER,
      embedding: fixtureVector(0),
      model: MODEL_A,
      limit: 3,
    });

    expect(matches).toHaveLength(3);
  });

  /**
   * Vectors from two models occupy unrelated spaces. Comparing across them
   * returns confident nonsense rather than an error, so the filter is the only
   * thing standing between a model swap and silently wrong neighbours.
   */
  it("never returns rows embedded by a different model", async () => {
    const matches = await searchByEmbedding({
      viewerId: VIEWER,
      embedding: fixtureVector(11),
      model: MODEL_A,
      limit: 20,
    });

    const modelBIds = MODEL_B_INDEXES.map((index) => seeded.idByIndex[index]);

    expect(matches.length).toBeGreaterThan(0);
    for (const match of matches) {
      expect(modelBIds).not.toContain(match.exerciseId);
    }
    // Row 11 is its own perfect match, but only under model B.
    expect(matches.every((match) => match.score < 0.5)).toBe(true);
  });

  it("scopes to the requested model even when that means fewer rows", async () => {
    const modelB = await searchByEmbedding({
      viewerId: VIEWER,
      embedding: fixtureVector(11),
      model: MODEL_B,
      limit: 20,
    });

    expect(modelB[0]?.exerciseId).toBe(seeded.idByIndex[11]);
    expect(modelB[0]?.score).toBeCloseTo(1, 5);
    expect(modelB).toHaveLength(MODEL_B_INDEXES.length);
  });

  it("excludes inactive exercises by default", async () => {
    const matches = await searchByEmbedding({
      viewerId: VIEWER,
      embedding: fixtureVector(INACTIVE_INDEX),
      model: MODEL_A,
      limit: 20,
    });

    expect(matches.map((match) => match.exerciseId)).not.toContain(
      seeded.idByIndex[INACTIVE_INDEX],
    );
  });

  it("includes inactive exercises when explicitly asked", async () => {
    const matches = await searchByEmbedding({
      viewerId: VIEWER,
      embedding: fixtureVector(INACTIVE_INDEX),
      model: MODEL_A,
      limit: 20,
      includeInactive: true,
    });

    expect(matches[0]?.exerciseId).toBe(seeded.idByIndex[INACTIVE_INDEX]);
    expect(matches[0]?.score).toBeCloseTo(1, 5);
  });

  /**
   * The column width is fixed at 4096. A model swap that changes it should
   * fail with a sentence a reader can act on, not an opaque driver error.
   */
  it("rejects a query vector of the wrong width before reaching Postgres", async () => {
    await expect(
      searchByEmbedding({
        viewerId: VIEWER,
        embedding: [0.1, 0.2],
        model: MODEL_A,
        limit: 5,
      }),
    ).rejects.toBeInstanceOf(EmbeddingDimensionError);
  });

  it("rejects a query vector containing a non-finite value", async () => {
    const broken = fixtureVector(0);
    broken[0] = Number.NaN;

    await expect(
      searchByEmbedding({
        viewerId: VIEWER,
        embedding: broken,
        model: MODEL_A,
        limit: 5,
      }),
    ).rejects.toBeInstanceOf(EmbeddingDimensionError);
  });
});

describe("findExercisesByIds", () => {
  it("returns rows in the order the ids were given, not the database's", async () => {
    const ordered = [
      seeded.idByIndex[7] as string,
      seeded.idByIndex[1] as string,
      seeded.idByIndex[4] as string,
    ];

    const rows = await findExercisesByIds(ordered, VIEWER);

    expect(rows.map((row) => row.id)).toEqual(ordered);
    expect(rows.map((row) => row.slug)).toEqual([
      CATALOG[7]?.slug,
      CATALOG[1]?.slug,
      CATALOG[4]?.slug,
    ]);
  });

  it("carries the aggregated taxonomy names", async () => {
    const rows = await findExercisesByIds([seeded.idByIndex[0] as string], VIEWER);

    expect(rows[0]?.targetMuscles).toEqual(["Chest"]);
    expect(rows[0]?.equipment).toEqual(["Barbell"]);
  });

  it("silently drops an id that no longer exists rather than returning a hole", async () => {
    const rows = await findExercisesByIds(
      [seeded.idByIndex[2] as string, "00000000-0000-7000-8000-000000000000"],
      VIEWER,
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(seeded.idByIndex[2]);
  });

  it("returns nothing for an empty id list without querying", async () => {
    expect(await findExercisesByIds([], VIEWER)).toEqual([]);
  });
});

describe("semanticSearchExercises capability check", () => {
  /**
   * The integration environment leaves ENABLE_EMBEDDINGS unset, so it defaults
   * to false — the same configuration e2e pins and the same one a fresh
   * deployment starts from. The endpoint must report a missing capability
   * rather than throwing its way to a 500.
   */
  it("reports the capability as disabled under the default configuration", async () => {
    const result = await semanticSearchExercises({
      viewerId: VIEWER,
      query: "core exercise that needs no equipment",
      limit: 5,
    });

    expect(result).toEqual({
      ok: false,
      reason: "disabled",
      message: "Semantic search is not enabled on this deployment.",
    });
  });
});
