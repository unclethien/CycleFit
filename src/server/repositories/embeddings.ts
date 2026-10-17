import "server-only";
import { sql } from "drizzle-orm";

import { db } from "@/server/db/client";
import { EMBEDDING_DIMENSIONS } from "@/server/db/schema/exercises";
import { visibleExerciseSql } from "@/server/repositories/exercises";

/**
 * Vector nearest-neighbour lookup over `exercise_embeddings`.
 *
 * Deliberately unindexed (docs/DATA_MODEL.md and the phase file): pgvector's
 * HNSW and IVFFlat both refuse above 2000 dimensions and the column is 4096,
 * so this is an exact cosine scan — measured at 12-16 ms over the real 3,240
 * rows, which is why no index was worth fighting the cap for.
 */

export type EmbeddingMatch = {
  exerciseId: string;
  /** Cosine similarity in [-1, 1]; 1 is identical. */
  score: number;
};

export class EmbeddingDimensionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmbeddingDimensionError";
  }
}

/**
 * Renders a JS vector as a pgvector literal.
 *
 * Width is checked here rather than left to Postgres: the driver-level error
 * for a mismatched vector is opaque, and a model swap is exactly the situation
 * where a clear message saves an afternoon.
 */
function toVectorLiteral(embedding: number[]): string {
  if (embedding.length !== EMBEDDING_DIMENSIONS) {
    throw new EmbeddingDimensionError(
      `Query vector has ${String(embedding.length)} dimensions but ` +
        `exercise_embeddings.embedding is vector(${String(EMBEDDING_DIMENSIONS)}).`,
    );
  }

  if (embedding.some((value) => !Number.isFinite(value))) {
    throw new EmbeddingDimensionError("Query vector contains a non-finite value.");
  }

  return `[${embedding.join(",")}]`;
}

export type SearchByEmbeddingOptions = {
  embedding: number[];
  /**
   * Which model produced the query vector. Required, never defaulted: vectors
   * from two different models occupy unrelated spaces, so comparing across
   * them returns confident nonsense rather than an error.
   */
  model: string;
  limit: number;
  /** Whose library is being searched: built-in rows and this person's own. */
  viewerId: string;
  /** Retired exercises stay out of search results unless explicitly wanted. */
  includeInactive?: boolean;
};

export async function searchByEmbedding({
  embedding,
  model,
  limit,
  viewerId,
  includeInactive = false,
}: SearchByEmbeddingOptions): Promise<EmbeddingMatch[]> {
  const vector = toVectorLiteral(embedding);

  const rows = await db.execute<{ exercise_id: string; score: number }>(sql`
    select
      e.id as exercise_id,
      1 - (ee.embedding <=> ${vector}::vector) as score
    from exercise_embeddings ee
    join exercises e on e.id = ee.exercise_id
    where ee.embedding_model = ${model}
      and ${visibleExerciseSql("e", viewerId)}
      ${includeInactive ? sql`` : sql`and e.active = true`}
    order by ee.embedding <=> ${vector}::vector
    limit ${limit}
  `);

  return rows.rows.map((row) => ({
    exerciseId: row.exercise_id,
    // node-postgres hands back `numeric`-shaped expressions as strings on some
    // driver paths; Number() is a no-op when it already parsed as a float.
    score: Number(row.score),
  }));
}
