/**
 * Development seed.
 *
 * Phase 1 has nothing meaningful to seed: the only tables are identity, and a
 * user cannot be created without a real passkey ceremony — a fabricated
 * credential row would not authenticate, so seeding one would produce an
 * account nobody can sign into.
 *
 * The script exists now so `pnpm db:seed` is wired from M0 (Phase 1 step 7) and
 * later phases have somewhere obvious to add exercise and workout fixtures.
 *
 * Run with: DATABASE_URL=... pnpm db:seed
 */
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL?.trim();

if (!databaseUrl) {
  console.error("DATABASE_URL is required to seed.");
  process.exit(1);
}

const pool = new Pool({ connectionString: databaseUrl, max: 1 });

try {
  const db = drizzle(pool);

  // Confirms the database is reachable and migrated before a later phase's
  // seed data starts inserting into tables that may not exist yet.
  const [{ rows }] = [await db.execute(sql`select count(*)::int as count from users`)];
  const count = rows[0]?.count ?? 0;

  console.log(`Database reachable. users: ${String(count)}`);
  console.log("Nothing to seed in Phase 1 — sign up through the app to create a user.");
} catch (error) {
  console.error("Seed failed:", error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
