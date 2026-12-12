import { Pool } from "pg";

import {
  assertDisposableDatabase,
  databaseNameFromUrl,
  DisposableDatabaseError,
} from "../support/disposable-database";

/**
 * Preflight for the integration suite.
 *
 * Without this, a stopped database turns into a wall of identical connection
 * stack traces — one per test — which reads like a code regression rather than
 * "you forgot to start Postgres". One clear message is worth the extra second.
 *
 * It also refuses, before anything writes, a database that is not one of the
 * suite's own (`tests/support/disposable-database.ts`). The worker setup repeats
 * that check on the value the tests themselves read.
 */
export default async function globalSetup(): Promise<void> {
  const databaseUrl =
    process.env.DATABASE_URL ??
    "postgres://cyclefit:cyclefit@localhost:5433/cyclefit_test";

  const pool = new Pool({ connectionString: databaseUrl, max: 1 });

  try {
    await assertDisposableDatabase(pool, "integration");

    // Probe the final rollout contracts, not merely the oldest table. A test
    // database at migration 0007 has the snapshot columns but is still missing
    // the compatibility triggers and singleton-source arbiter.
    const current = await pool.query<{ ready: boolean }>(`
      select exists (
        select 1
        from information_schema.columns
        where table_schema = 'public'
          and table_name = 'exercise_logs'
          and column_name = 'exercise_laterality_snapshot'
          and is_nullable = 'NO'
      )
      and exists (
        select 1
        from pg_trigger
        where tgrelid = 'public.exercise_logs'::regclass
          and tgname = 'exercise_logs_capture_performed_metadata'
          and not tgisinternal
          and tgenabled <> 'D'
      )
      and exists (
        select 1
        from pg_trigger
        where tgrelid = 'public.workout_sessions'::regclass
          and tgname = 'workout_sessions_capture_day_name'
          and not tgisinternal
          and tgenabled <> 'D'
      )
      and to_regclass('public.exercise_sources_one_user_idx') is not null
      and to_regclass('public.set_logs_exercise_log_id_set_number_side_idx') is not null
      as ready
    `);
    if (current.rows[0]?.ready !== true) {
      throw new Error("the latest workout rollout migrations are not applied");
    }
  } catch (error) {
    // A refusal already says what to change; the setup advice below would
    // only bury it.
    if (error instanceof DisposableDatabaseError) throw error;

    const reason = error instanceof Error ? error.message : String(error);

    throw new Error(
      [
        "",
        "Integration tests need a migrated Postgres and could not reach one.",
        `  Database: ${databaseNameFromUrl(databaseUrl)} (from DATABASE_URL)`,
        `  Reason: ${reason}`,
        "",
        "Set it up with:",
        "  docker compose -f docker-compose.dev.yml up -d",
        "  docker compose -f docker-compose.dev.yml exec postgres \\",
        '    psql -U cyclefit -d cyclefit -c "CREATE DATABASE cyclefit_test;"',
        "  pnpm db:migrate, with DATABASE_URL pointed at cyclefit_test",
        '  (README.md "Running the test suites" has the full command)',
        "",
      ].join("\n"),
    );
  } finally {
    await pool.end();
  }
}
