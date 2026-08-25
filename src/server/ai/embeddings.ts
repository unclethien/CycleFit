import { createHash } from "node:crypto";

import { z } from "zod";

import { EMBEDDING_DIMENSIONS } from "../db/schema/exercises.ts";

/**
 * Embedding generation over an OpenAI-compatible `/v1/embeddings` endpoint
 * (docs/DECISIONS/0007 — why this is a second AI boundary rather than a role on
 * the OmniRouter one).
 *
 * No `server-only` import and no dependency on src/server/env.ts: this module
 * runs under plain `node` from scripts/backfill-embeddings.ts, where the former
 * throws and the latter would demand a full app environment to run a batch job.
 * Callers pass a config in; `resolveEmbeddingConfig` is the shared validator so
 * the app and the CLI cannot disagree about what a valid setup looks like.
 */

/**
 * How many texts go in one request. Measured on qwen3-embedding:8b: 8 texts
 * ran at 9/s, 32 at 16/s, 64 at 17/s — the curve is flat past 32, so this
 * trades no real throughput for a much smaller failure blast radius.
 */
export const EMBEDDING_BATCH_SIZE = 32;

const configSchema = z
  .object({
    baseUrl: z.string().trim().url(),
    fallbackBaseUrl: z.string().trim().url().optional(),
    apiKey: z.string().trim().min(1).optional(),
    model: z.string().trim().min(1),
  })
  .transform((value) => ({
    ...value,
    // Trailing slashes would produce `//v1/embeddings` on some servers.
    baseUrl: value.baseUrl.replace(/\/+$/, ""),
    fallbackBaseUrl: value.fallbackBaseUrl?.replace(/\/+$/, ""),
  }));

export type EmbeddingConfig = z.infer<typeof configSchema>;

export class EmbeddingConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmbeddingConfigError";
  }
}

/**
 * Builds a config from an environment-shaped record.
 *
 * Kept separate from src/server/env.ts so the CLI can validate exactly the four
 * variables it needs on a host that has nothing else configured — the same
 * reasoning as scripts/db-migrate.ts.
 */
export function resolveEmbeddingConfig(
  source: Record<string, string | undefined>,
): EmbeddingConfig {
  const parsed = configSchema.safeParse({
    baseUrl: source.AI_EMBEDDING_BASE_URL,
    fallbackBaseUrl: source.AI_EMBEDDING_FALLBACK_BASE_URL,
    apiKey: source.AI_EMBEDDING_API_KEY,
    model: source.AI_EMBEDDING_MODEL,
  });

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("\n");

    // Never echo the values: one of them is a key.
    throw new EmbeddingConfigError(
      `Embedding configuration is incomplete:\n${details}\n\n` +
        `Set AI_EMBEDDING_BASE_URL and AI_EMBEDDING_MODEL (see .env.example).`,
    );
  }

  return parsed.data;
}

const responseSchema = z.object({
  data: z
    .array(z.object({ embedding: z.array(z.number()), index: z.number().optional() }))
    .min(1),
  model: z.string().optional(),
});

export type EmbeddingBatch = {
  /** Parallel to the input texts, same order. */
  embeddings: number[][];
  /** What the endpoint reported serving, when it says. */
  model: string;
  dimensions: number;
  /** Which base URL answered — the primary, or the fallback. */
  servedBy: string;
};

export class EmbeddingRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmbeddingRequestError";
  }
}

/** Text template for one exercise (phase 2 step 8). */
export type EmbeddableExercise = {
  name: string;
  description?: string | null;
  muscles?: string[];
  equipment?: string[];
  movementPatterns?: string[];
};

/**
 * The exact text that gets embedded.
 *
 * Stable field order matters more than prose quality: the content hash is taken
 * over this string, so reordering it would invalidate every stored vector and
 * silently trigger a full re-embed on the next backfill.
 */
export function buildEmbeddingText(exercise: EmbeddableExercise): string {
  const parts = [exercise.name.trim()];

  const join = (label: string, values: string[] | undefined) => {
    const cleaned = (values ?? []).map((v) => v.trim()).filter((v) => v !== "");
    if (cleaned.length > 0) parts.push(`${label}: ${cleaned.join(", ")}`);
  };

  join("Muscles", exercise.muscles);
  join("Equipment", exercise.equipment);
  join("Movement pattern", exercise.movementPatterns);

  const description = exercise.description?.trim();
  if (description) parts.push(description);

  return parts.join(". ") + ".";
}

/** Identity of an embedding's input, so a backfill can skip unchanged rows. */
export function embeddingContentHash(text: string, model: string): string {
  return createHash("sha256").update(`${model}\n${text}`).digest("hex");
}

async function postBatch(
  baseUrl: string,
  config: EmbeddingConfig,
  texts: string[],
  signal: AbortSignal | undefined,
): Promise<EmbeddingBatch> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;

  const response = await fetch(`${baseUrl}/embeddings`, {
    method: "POST",
    headers,
    body: JSON.stringify({ model: config.model, input: texts }),
    ...(signal ? { signal } : {}),
  });

  if (!response.ok) {
    // Body may carry the provider's own explanation; it is not a secret.
    const detail = await response.text().catch(() => "");
    throw new EmbeddingRequestError(
      `Embedding endpoint returned ${String(response.status)} ${response.statusText}` +
        (detail ? `: ${detail.slice(0, 300)}` : ""),
    );
  }

  const parsed = responseSchema.safeParse(await response.json());

  if (!parsed.success) {
    throw new EmbeddingRequestError(
      "Embedding endpoint returned a body that is not an OpenAI-compatible " +
        "embeddings response.",
    );
  }

  const embeddings = parsed.data.data.map((row) => row.embedding);

  if (embeddings.length !== texts.length) {
    throw new EmbeddingRequestError(
      `Asked for ${String(texts.length)} embeddings, received ${String(embeddings.length)}.`,
    );
  }

  const dimensions = embeddings[0]?.length ?? 0;

  // The column width is fixed; a model swap that changes it must fail here with
  // a clear message rather than as an opaque insert error 3,000 rows later.
  if (dimensions !== EMBEDDING_DIMENSIONS) {
    throw new EmbeddingRequestError(
      `Endpoint returned ${String(dimensions)}-dimension vectors but ` +
        `exercise_embeddings.embedding is vector(${String(EMBEDDING_DIMENSIONS)}). ` +
        `A different model needs its own additive table, not a rewrite of this one.`,
    );
  }

  if (embeddings.some((vector) => vector.length !== dimensions)) {
    throw new EmbeddingRequestError(
      "Endpoint returned vectors of differing lengths in one batch.",
    );
  }

  return {
    embeddings,
    model: parsed.data.model ?? config.model,
    dimensions,
    servedBy: baseUrl,
  };
}

/**
 * Embeds one batch, falling back to the secondary base URL.
 *
 * The fallback covers the primary being unreachable or erroring, which is the
 * case that motivated it: the public HTTPS host sits behind a proxy that has
 * been observed down while the LAN address answered fine. It deliberately does
 * NOT retry the same URL — a failing endpoint usually keeps failing, and this
 * runs 100+ times in a backfill.
 */
export async function createEmbeddings(
  config: EmbeddingConfig,
  texts: string[],
  options: { signal?: AbortSignal } = {},
): Promise<EmbeddingBatch> {
  if (texts.length === 0) {
    return {
      embeddings: [],
      model: config.model,
      dimensions: EMBEDDING_DIMENSIONS,
      servedBy: config.baseUrl,
    };
  }

  const targets = [config.baseUrl, config.fallbackBaseUrl].filter(
    (value): value is string => value !== undefined,
  );

  const failures: string[] = [];

  for (const target of targets) {
    try {
      return await postBatch(target, config, texts, options.signal);
    } catch (error) {
      // A dimension mismatch is a configuration error, not a transport one:
      // the fallback would return the same wrong width, so fail immediately
      // instead of hiding it behind a second attempt.
      if (
        error instanceof EmbeddingRequestError &&
        error.message.includes("dimension")
      ) {
        throw error;
      }

      failures.push(
        `${target}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  throw new EmbeddingRequestError(
    `Every embedding endpoint failed.\n${failures.map((f) => `  - ${f}`).join("\n")}`,
  );
}
