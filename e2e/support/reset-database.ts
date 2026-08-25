import { Pool } from "pg";

/**
 * Resets identity state before the e2e run.
 *
 * Without this the suite depends on ambient database state: a user left over
 * from an earlier run makes registration invite-only, so the "first visitor
 * registers" journey redirects to /login and fails for a reason unrelated to
 * whatever change is being tested. That is the failure mode that teaches people
 * to ignore red runs. The integration suite already resets its own tables in
 * `beforeEach`; this brings the e2e suite in line.
 *
 * DELETE, never `TRUNCATE ... CASCADE`. TRUNCATE ignores `ON DELETE SET NULL`
 * and empties every table with a foreign key into the target, transitively —
 * `exercises.created_by` references `users`, so truncating identity would take
 * the whole exercise catalog and its embeddings with it. DELETE honours the
 * foreign-key action and merely nulls `created_by`.
 *
 * Only identity is cleared. Exercise data is expensive to rebuild (an import
 * plus an embedding backfill) and no journey depends on it being absent.
 */
const IDENTITY_TABLES = [
  "sessions",
  "auth_challenges",
  "user_credentials",
  "user_invites",
  "user_profiles",
  "users",
] as const;

export default async function resetDatabase(): Promise<void> {
  const databaseUrl =
    process.env.E2E_DATABASE_URL ??
    "postgres://cyclefit:cyclefit@localhost:5433/cyclefit_e2e";

  const pool = new Pool({ connectionString: databaseUrl, max: 1 });

  try {
    // Child tables first: explicit ordering rather than relying on cascade, so
    // a future foreign-key change surfaces here instead of silently leaving rows.
    for (const table of IDENTITY_TABLES) {
      await pool.query(`delete from ${table}`);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);

    // One clear message beats a wall of identical journey failures.
    throw new Error(
      [
        "",
        "e2e setup could not reset the identity tables.",
        `  DATABASE_URL: ${databaseUrl}`,
        `  Reason: ${reason}`,
        "",
        "Start and migrate the database first:",
        "  docker compose -f docker-compose.dev.yml up -d",
        "  DATABASE_URL=postgres://cyclefit:cyclefit@localhost:5433/cyclefit_e2e pnpm db:migrate",
        "",
      ].join("\n"),
    );
  } finally {
    await pool.end();
  }
}
