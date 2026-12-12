import { Pool } from "pg";

import {
  assertDisposableDatabase,
  databaseNameFromUrl,
  DisposableDatabaseError,
} from "../../tests/support/disposable-database";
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
/**
 * The inspiration inbox, cleared before identity.
 *
 * `inspirations.user_id` cascades, so deleting users would take these with it —
 * but the media files under `MEDIA_STORAGE_PATH` would stay, and a candidate
 * row left over from an earlier run makes "the inbox is empty" false on the
 * first screen a journey looks at. Child tables first, like every other list
 * here, so a future foreign key fails loudly instead of leaving rows.
 */
const INSPIRATION_TABLES = [
  "exercise_candidates",
  "inspiration_segments",
  "inspiration_media",
  "inspirations",
] as const;

/**
 * Notification state, cleared before identity for the same reason as the inbox:
 * a subscription or a delivery row left over from an earlier run makes "you
 * have not enabled notifications" false on the first settings screen a journey
 * opens, and a stored `dedupe_key` would silently suppress the very send a
 * journey is asserting.
 */
const NOTIFICATION_TABLES = [
  "push_deliveries",
  "notification_preferences",
  "push_subscriptions",
] as const;

/**
 * A person's own uploaded training history.
 *
 * `import_runs` is shared with the catalog importer, whose runs have no user
 * and describe the seeded library — deleting those would throw away the
 * provenance of the exercises the journeys browse. Only per-user runs go, and
 * their child rows go first.
 */
const WORKOUT_IMPORT_TABLES = [
  "workout_import_records",
  "exercise_name_mappings",
] as const;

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
 * Clears notifications, uploaded histories, the inspiration inbox and every
 * identity table, restoring first-user bootstrap.
 *
 * Exported so a spec needing its own signed-in user can reclaim the bootstrap
 * rather than depending on another spec file having run first. Playwright gives
 * each test a fresh browser context, so the session `auth.spec.ts` establishes
 * is deliberately invisible elsewhere — and the passkey behind it lived in a
 * virtual authenticator that was disposed along with that test.
 *
 * Refuses, before the first delete, a pool connected to anything other than
 * `cyclefit_e2e` or `cyclefit_e2e_<name>` — every spec that calls this directly
 * is covered, not only the global setup.
 */
export async function resetIdentity(pool: Pool): Promise<void> {
  await assertDisposableDatabase(pool, "e2e");

  // Child tables first: explicit ordering rather than relying on cascade, so
  // a future foreign-key change surfaces here instead of silently leaving rows.
  for (const table of [
    ...NOTIFICATION_TABLES,
    ...WORKOUT_IMPORT_TABLES,
    ...INSPIRATION_TABLES,
  ]) {
    await pool.query(`delete from ${table}`);
  }

  // After the record rows that reference them, and only the runs a person
  // uploaded: a run with no user belongs to the catalog import.
  await pool.query(`delete from import_runs where user_id is not null`);

  for (const table of IDENTITY_TABLES) {
    await pool.query(`delete from ${table}`);
  }

  // Exercises a user made — by hand in the library or by approving an inbox
  // candidate — are not part of the seeded catalog, and deleting the user only
  // nulls `created_by`. Left in place they put every count the library
  // journeys predict off by one. Their provenance rows name them, so remove
  // both and let the app recreate the `user` source on the next creation.
  await pool.query(
    `delete from exercises where source_id in
       (select id from exercise_sources where kind in ('user', 'inspiration'))`,
  );
  await pool.query(
    `delete from exercise_sources where kind in ('user', 'inspiration')`,
  );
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
    // A refusal already says what to change; the setup advice below would
    // only bury it.
    if (error instanceof DisposableDatabaseError) throw error;

    const reason = error instanceof Error ? error.message : String(error);

    // One clear message beats a wall of identical journey failures.
    throw new Error(
      [
        "",
        "e2e setup could not reset the database.",
        `  Database: ${databaseNameFromUrl(E2E_DATABASE_URL)} (from E2E_DATABASE_URL)`,
        `  Reason: ${reason}`,
        "",
        "Start and migrate the database first:",
        "  docker compose -f docker-compose.dev.yml up -d",
        "  pnpm db:migrate, with DATABASE_URL pointed at cyclefit_e2e",
        '  (README.md "Running the test suites" has the full command)',
        "",
      ].join("\n"),
    );
  } finally {
    await pool.end();
  }
}
