import { Pool } from "pg";

/**
 * Preflight for the integration suite.
 *
 * Without this, a stopped database turns into a wall of identical connection
 * stack traces — one per test — which reads like a code regression rather than
 * "you forgot to start Postgres". One clear message is worth the extra second.
 */
export default async function globalSetup(): Promise<void> {
  const databaseUrl =
    process.env.DATABASE_URL ??
    "postgres://cyclefit:cyclefit@localhost:5433/cyclefit_test";

  const pool = new Pool({ connectionString: databaseUrl, max: 1 });

  try {
    // Also proves migrations have been applied, not just that Postgres answers.
    await pool.query("select 1 from users limit 1");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);

    throw new Error(
      [
        "",
        "Integration tests need a migrated Postgres and could not reach one.",
        `  DATABASE_URL: ${databaseUrl}`,
        `  Reason: ${reason}`,
        "",
        "Set it up with:",
        "  docker compose -f docker-compose.dev.yml up -d",
        "  docker compose -f docker-compose.dev.yml exec postgres \\",
        '    psql -U cyclefit -d cyclefit -c "CREATE DATABASE cyclefit_test;"',
        "  DATABASE_URL=postgres://cyclefit:cyclefit@localhost:5433/cyclefit_test pnpm db:migrate",
        "",
      ].join("\n"),
    );
  } finally {
    await pool.end();
  }
}
