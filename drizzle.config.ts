import { defineConfig } from "drizzle-kit";

/**
 * drizzle-kit config.
 *
 * `generate` + `migrate` only — never `push`. drizzle-kit#5792: `push` can
 * regenerate HNSW index DDL without the `vector_cosine_ops` operator class,
 * which Postgres then rejects. Generated SQL files are static and reviewable,
 * so the vector indexes Phase 2 adds stay intact.
 */
export default defineConfig({
  schema: "./src/server/db/schema/index.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "",
  },
  strict: true,
  verbose: true,
});
