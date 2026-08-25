import { Pool } from "pg";

import { seedCatalog } from "./seed-catalog";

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
 * Identity is cleared, then the exercise catalog is replaced with a small
 * deterministic fixture. This database holds no catalog of its own — the
 * reference dataset lives in `cyclefit`, and pointing the suite there would let
 * a reset destroy an import plus a five-minute embedding backfill. The library
 * journeys (PRODUCT_SPEC.md §27 journeys 4 and 5) need something to browse, and
 * counts they can predict.
 */
const IDENTITY_TABLES = [
  "sessions",
  "auth_challenges",
  "user_credentials",
  "user_invites",
  "user_profiles",
  "users",
] as const;

/** The e2e database, unless an env override points somewhere else. */
export const E2E_DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  "postgres://cyclefit:cyclefit@localhost:5433/cyclefit_e2e";

/**
 * Clears every identity table, restoring first-user bootstrap.
 *
 * Exported so a spec needing its own signed-in user can reclaim the bootstrap
 * rather than depending on another spec file having run first. Playwright gives
 * each test a fresh browser context, so the session `auth.spec.ts` establishes
 * is deliberately invisible elsewhere — and the passkey behind it lived in a
 * virtual authenticator that was disposed along with that test.
 */
export async function resetIdentity(pool: Pool): Promise<void> {
  // Child tables first: explicit ordering rather than relying on cascade, so
  // a future foreign-key change surfaces here instead of silently leaving rows.
  for (const table of IDENTITY_TABLES) {
    await pool.query(`delete from ${table}`);
  }
}

export default async function resetDatabase(): Promise<void> {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });

  try {
    await resetIdentity(pool);

    // After identity, not before: `exercises.created_by` references `users`
    // with ON DELETE SET NULL, so clearing users first leaves the catalog rows
    // intact and merely unowned — which is what the seed then replaces anyway.
    await seedCatalog(pool);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);

    // One clear message beats a wall of identical journey failures.
    throw new Error(
      [
        "",
        "e2e setup could not reset the database.",
        `  DATABASE_URL: ${E2E_DATABASE_URL}`,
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
