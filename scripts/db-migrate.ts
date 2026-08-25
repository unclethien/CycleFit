/**
 * Apply pending migrations from `drizzle/`.
 *
 * Run explicitly, never on container boot (ARCHITECTURE.md "Deployment"):
 *   docker compose run --rm web pnpm db:migrate
 *
 * Back up first when running against real data (docs/BACKUP_RESTORE.md) — a
 * half-applied migration is far cheaper to undo from a same-day dump.
 *
 * This deliberately does not import src/server/env.ts: migrations need exactly
 * one variable, and requiring a full app environment (passkey origins, AI
 * settings) just to run them would block recovery on a partly-configured host.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL?.trim();

if (!databaseUrl) {
  console.error("DATABASE_URL is required to run migrations.");
  process.exit(1);
}

const pool = new Pool({ connectionString: databaseUrl, max: 1 });

try {
  const db = drizzle(pool);
  console.log("Applying migrations from ./drizzle …");
  await migrate(db, { migrationsFolder: "./drizzle" });
  console.log("Migrations applied.");
} catch (error) {
  console.error("Migration failed:", error);
  // Non-zero exit matters: `docker compose run` surfaces it, and the deploy
  // runbook tells the operator to stop rather than `up -d` a half-migrated DB.
  process.exitCode = 1;
} finally {
  await pool.end();
}
