/**
 * Generate embeddings for exercises that need them.
 *
 *   pnpm backfill:embeddings [--all] [--limit N] [--dry-run]
 *
 * Safe to re-run: a row is skipped when its stored content_hash still matches
 * the text the template produces, so the normal case after an import is that
 * only new or changed exercises cost anything.
 *
 * Per docs/DECISIONS/0004 this runs on Node's native type stripping, so it stays
 * type-annotation-only. It reads its own environment rather than importing
 * src/server/env.ts, for the same reason scripts/db-migrate.ts does.
 */
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import {
  buildEmbeddingText,
  createEmbeddings,
  EMBEDDING_BATCH_SIZE,
  embeddingContentHash,
  EmbeddingConfigError,
  resolveEmbeddingConfig,
} from "../src/server/ai/embeddings.ts";
import * as schema from "../src/server/db/schema/index.ts";

type CliOptions = {
  all: boolean;
  limit: number | null;
  dryRun: boolean;
};

const USAGE = "Usage: pnpm backfill:embeddings [--all] [--limit N] [--dry-run]";

function parseArgs(argv: string[]): CliOptions {
  let all = false;
  let dryRun = false;
  let limit: number | null = null;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === "--all") all = true;
    else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--limit") {
      const raw = argv[index + 1];
      index += 1;
      const parsed = Number.parseInt(raw ?? "", 10);

      if (!Number.isFinite(parsed) || parsed <= 0) {
        console.error(`--limit needs a positive integer.\n${USAGE}`);
        process.exit(1);
      }

      limit = parsed;
    } else {
      console.error(`Unknown argument: ${arg}\n${USAGE}`);
      process.exit(1);
    }
  }

  return { all, limit, dryRun };
}

const options = parseArgs(process.argv.slice(2));
const databaseUrl = process.env.DATABASE_URL?.trim();

if (!databaseUrl) {
  console.error("DATABASE_URL is required to backfill embeddings.");
  process.exit(1);
}

let config;

try {
  config = resolveEmbeddingConfig(process.env);
} catch (error) {
  if (error instanceof EmbeddingConfigError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}

const pool = new Pool({ connectionString: databaseUrl, max: 1 });

try {
  const db = drizzle(pool, { schema });

  /**
   * One row per exercise with its taxonomy flattened. Aggregating in SQL keeps
   * this to a single query instead of 3,240 round trips for the join rows.
   */
  const rows = await db
    .select({
      id: schema.exercises.id,
      name: schema.exercises.name,
      description: schema.exercises.description,
      muscles: sql<
        string[]
      >`coalesce(array_agg(distinct ${schema.muscles.name}) filter (where ${schema.muscles.name} is not null), '{}')`,
      equipment: sql<string[]>`coalesce((
        select array_agg(distinct q.name)
        from exercise_equipment ee join equipment q on q.id = ee.equipment_id
        where ee.exercise_id = ${schema.exercises.id}
      ), '{}')`,
      movementPatterns: sql<string[]>`coalesce((
        select array_agg(distinct mp.name)
        from exercise_movement_patterns emp
        join movement_patterns mp on mp.id = emp.movement_pattern_id
        where emp.exercise_id = ${schema.exercises.id}
      ), '{}')`,
      storedHash: schema.exerciseEmbeddings.contentHash,
    })
    .from(schema.exercises)
    .leftJoin(
      schema.exerciseMuscles,
      eq(schema.exerciseMuscles.exerciseId, schema.exercises.id),
    )
    .leftJoin(schema.muscles, eq(schema.muscles.id, schema.exerciseMuscles.muscleId))
    .leftJoin(
      schema.exerciseEmbeddings,
      and(
        eq(schema.exerciseEmbeddings.exerciseId, schema.exercises.id),
        eq(schema.exerciseEmbeddings.embeddingModel, config.model),
      ),
    )
    .where(options.all ? undefined : eq(schema.exercises.active, true))
    .groupBy(
      schema.exercises.id,
      schema.exercises.name,
      schema.exercises.description,
      schema.exerciseEmbeddings.contentHash,
    );

  type Pending = { id: string; text: string; hash: string };

  const pending: Pending[] = [];
  let unchanged = 0;

  for (const row of rows) {
    const text = buildEmbeddingText({
      name: row.name,
      description: row.description,
      muscles: row.muscles,
      equipment: row.equipment,
      movementPatterns: row.movementPatterns,
    });

    const hash = embeddingContentHash(text, config.model);

    // `--all` re-embeds regardless, for a deliberate refresh.
    if (!options.all && row.storedHash === hash) {
      unchanged += 1;
      continue;
    }

    pending.push({ id: row.id, text, hash });
  }

  const queue = options.limit === null ? pending : pending.slice(0, options.limit);

  console.log(`Exercises:        ${String(rows.length)}`);
  console.log(`Already current:  ${String(unchanged)}`);
  console.log(`Need embedding:   ${String(pending.length)}`);
  console.log(`This run:         ${String(queue.length)}`);
  console.log(`Model:            ${config.model}`);

  if (options.dryRun) {
    console.log("\nDry run — nothing was embedded or written.");
  } else if (queue.length === 0) {
    console.log("\nNothing to do.");
  } else {
    const startedAt = Date.now();
    let written = 0;
    let servedBy = "";

    for (let index = 0; index < queue.length; index += EMBEDDING_BATCH_SIZE) {
      const batch = queue.slice(index, index + EMBEDDING_BATCH_SIZE);

      const result = await createEmbeddings(
        config,
        batch.map((item) => item.text),
      );

      servedBy = result.servedBy;

      // One transaction per batch, not one for the whole run: a 3,240-row
      // backfill against a local model takes minutes, and losing all of it to
      // one late network blip would be worse than a resumable partial run —
      // which is safe here precisely because content_hash makes re-running cheap.
      await db.transaction(async (tx) => {
        for (let offset = 0; offset < batch.length; offset += 1) {
          const item = batch[offset];
          const embedding = result.embeddings[offset];
          if (!item || !embedding) continue;

          await tx
            .insert(schema.exerciseEmbeddings)
            .values({
              exerciseId: item.id,
              embeddingModel: config.model,
              embeddingDimensions: result.dimensions,
              embedding,
              contentHash: item.hash,
            })
            .onConflictDoUpdate({
              target: [
                schema.exerciseEmbeddings.exerciseId,
                schema.exerciseEmbeddings.embeddingModel,
              ],
              set: {
                embedding,
                embeddingDimensions: result.dimensions,
                contentHash: item.hash,
                updatedAt: new Date(),
              },
            });

          written += 1;
        }
      });

      const elapsed = (Date.now() - startedAt) / 1000;
      const rate = written / Math.max(elapsed, 0.001);
      const remaining = (queue.length - written) / Math.max(rate, 0.001);

      process.stdout.write(
        `\r  ${String(written)}/${String(queue.length)} ` +
          `(${rate.toFixed(1)}/s, ~${Math.round(remaining)}s left)   `,
      );
    }

    const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(`\n\nEmbedded ${String(written)} exercises in ${seconds}s.`);
    console.log(`Served by: ${servedBy}`);
  }

  // Reported unconditionally: it is the number semantic search actually depends
  // on, and it is the first thing to check when search returns nothing.
  const [coverage] = await db
    .select({
      total: sql<number>`count(*)::int`,
      embedded: sql<number>`count(${schema.exerciseEmbeddings.id})::int`,
    })
    .from(schema.exercises)
    .leftJoin(
      schema.exerciseEmbeddings,
      and(
        eq(schema.exerciseEmbeddings.exerciseId, schema.exercises.id),
        eq(schema.exerciseEmbeddings.embeddingModel, config.model),
      ),
    )
    .where(eq(schema.exercises.active, true));

  console.log(
    `\nCoverage: ${String(coverage?.embedded ?? 0)}/${String(coverage?.total ?? 0)} active exercises have a ${config.model} embedding.`,
  );
} catch (error) {
  console.error("\nBackfill failed:", error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
