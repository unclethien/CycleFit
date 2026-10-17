import "server-only";

import {
  createEmbeddings,
  EmbeddingConfigError,
  resolveEmbeddingConfig,
  type EmbeddingConfig,
} from "@/server/ai/embeddings";
import { env } from "@/server/env";
import { searchByEmbedding } from "@/server/repositories/embeddings";
import {
  findExercisesByIds,
  listExercises,
  type ExerciseListResult,
  type ExerciseListRow,
} from "@/server/repositories/exercises";
import { countKnownSlugs } from "@/server/repositories/taxonomy";
import type { ExerciseListParams } from "@/lib/exercises/list-params";

/**
 * Exercise search — the structured path and the semantic one.
 *
 * Both live here so the Route Handlers stay thin (ARCHITECTURE.md: "route
 * handlers stay thin (parse → authz → service → response)"). Failures are
 * returned as values rather than thrown: the caller has to turn "this
 * deployment has embeddings switched off" into a 503 that the client treats as
 * a missing capability, and an exception would arrive at the same handler as a
 * genuine 500.
 */

export type StructuredSearchResult =
  | { ok: true; result: ExerciseListResult }
  | { ok: false; reason: "unknown_filter"; message: string };

/**
 * Structured library listing.
 *
 * The slug pre-check exists because an unrecognised slug and a slug that
 * simply matches nothing produce the same empty page, and the two mean very
 * different things — a typo in a shared library URL would otherwise look like
 * an empty catalog rather than a bad link.
 */
export async function searchExercises(
  params: ExerciseListParams,
  viewerId: string,
): Promise<StructuredSearchResult> {
  const checks = [
    { table: "muscles", label: "muscle", slugs: params.muscle },
    { table: "equipment", label: "equipment", slugs: params.equipment },
    {
      table: "movementPatterns",
      label: "movementPattern",
      slugs: params.movementPattern,
    },
  ] as const;

  const pending = checks.filter((check) => check.slugs.length > 0);

  const counts = await Promise.all(
    pending.map((check) => countKnownSlugs(check.table, [...check.slugs])),
  );

  for (const [index, check] of pending.entries()) {
    if ((counts[index] ?? 0) !== check.slugs.length) {
      return {
        ok: false,
        reason: "unknown_filter",
        message: `Unknown ${check.label} filter value.`,
      };
    }
  }

  return { ok: true, result: await listExercises(params, viewerId) };
}

export type SemanticMatch = ExerciseListRow & { score: number };

export type SemanticSearchResult =
  | { ok: true; rows: SemanticMatch[]; model: string }
  | {
      ok: false;
      /**
       * `disabled` — the deployment switched the capability off.
       * `misconfigured` — it is on but the four env variables do not validate.
       * `upstream` — the embedding endpoint (and its fallback) failed.
       */
      reason: "disabled" | "misconfigured" | "upstream";
      /**
       * Safe to send to the client. Deliberately says nothing about which host
       * failed or how: `createEmbeddings` names every base URL it tried in its
       * error, and one of those is a LAN address. Passing that through would
       * repeat the defect this repo already fixed once, where a raw driver
       * message reached the client through `apiError`.
       */
      message: string;
      /** Operator-facing cause. Log it; never put it in a response body. */
      detail?: string;
    };

/**
 * Resolves the embedding config from validated app env.
 *
 * `resolveEmbeddingConfig` takes an env-shaped record rather than the parsed
 * `env` object because it is shared with scripts/backfill-embeddings.ts, which
 * runs under plain node with no app environment at all.
 */
function embeddingConfig(): EmbeddingConfig {
  return resolveEmbeddingConfig({
    AI_EMBEDDING_BASE_URL: env.AI_EMBEDDING_BASE_URL,
    AI_EMBEDDING_FALLBACK_BASE_URL: env.AI_EMBEDDING_FALLBACK_BASE_URL,
    AI_EMBEDDING_API_KEY: env.AI_EMBEDDING_API_KEY,
    AI_EMBEDDING_MODEL: env.AI_EMBEDDING_MODEL,
    AI_EMBEDDING_TIMEOUT_MS: String(env.AI_EMBEDDING_TIMEOUT_MS),
  });
}

/**
 * Semantic neighbours for a natural-language query.
 *
 * The stored `embedding_model` is the configured `AI_EMBEDDING_MODEL` — the
 * same value the backfill writes, not whatever the endpoint reports serving —
 * so query and corpus are guaranteed to be compared within one vector space.
 */
export async function semanticSearchExercises(options: {
  query: string;
  limit: number;
  /** Whose library is searched; another person's private exercises never match. */
  viewerId: string;
  signal?: AbortSignal;
}): Promise<SemanticSearchResult> {
  if (!env.ENABLE_EMBEDDINGS) {
    return {
      ok: false,
      reason: "disabled",
      message: "Semantic search is not enabled on this deployment.",
    };
  }

  let config: EmbeddingConfig;

  // Unreachable from the app: src/server/env.ts already refuses to load when
  // ENABLE_EMBEDDINGS is true without a valid AI_EMBEDDING_BASE_URL and
  // AI_EMBEDDING_MODEL, so the process never starts in that state. The branch
  // stays because `resolveEmbeddingConfig` is shared with
  // scripts/backfill-embeddings.ts, which runs under plain node with no env.ts
  // to enforce anything — if the two validators ever drift, this returns a
  // handled result instead of a 500. It is deliberately not unit-tested: the
  // environment that would trigger it cannot be constructed here, because
  // importing this module with that env throws in env.ts first.
  try {
    config = embeddingConfig();
  } catch (error) {
    if (error instanceof EmbeddingConfigError) {
      return {
        ok: false,
        reason: "misconfigured",
        message: "Semantic search is not configured correctly.",
        detail: error.message,
      };
    }
    throw error;
  }

  let embedding: number[] | undefined;

  try {
    const batch = await createEmbeddings(
      config,
      [options.query],
      options.signal ? { signal: options.signal } : {},
    );
    embedding = batch.embeddings[0];
  } catch (error) {
    return {
      ok: false,
      reason: "upstream",
      message: "Semantic search is temporarily unavailable.",
      detail: error instanceof Error ? error.message : String(error),
    };
  }

  if (!embedding) {
    return {
      ok: false,
      reason: "upstream",
      message: "Semantic search is temporarily unavailable.",
      detail: "Embedding endpoint returned no vector for the query.",
    };
  }

  const matches = await searchByEmbedding({
    embedding,
    model: config.model,
    limit: options.limit,
    viewerId: options.viewerId,
  });

  const rows = await findExercisesByIds(
    matches.map((match) => match.exerciseId),
    options.viewerId,
  );
  const scoreById = new Map(matches.map((match) => [match.exerciseId, match.score]));

  return {
    ok: true,
    model: config.model,
    rows: rows.map((row) => ({ ...row, score: scoreById.get(row.id) ?? 0 })),
  };
}
