#!/usr/bin/env node
/**
 * Stops the e2e web servers from starting against an un-migrated database.
 *
 * Playwright starts `webServer` before `globalSetup`, so the reset script
 * cannot do this. The app's `/api/health` answers 503 until the database holds
 * every migration the build ships, and Playwright would wait the full server
 * timeout (120 s) on that and then fail with no hint why. Run ahead of the
 * server command, this exits at once with the fix.
 *
 * Counts only, like the health check: rows of `drizzle.__drizzle_migrations`
 * against entries in `drizzle/meta/_journal.json`. More applied than shipped is
 * fine (a rolled-back checkout).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import pg from "pg";

/**
 * The message for a database that lags the journal, or null when it does not.
 * `migrateUrl` is what the fix command shows: the default e2e URL is a public
 * constant, an override may hold a real password and is named, never printed.
 */
export function migrationGapMessage({ applied, shipped, databaseName, migrateUrl }) {
  if (applied >= shipped) return null;

  return [
    "",
    `${databaseName} has ${applied} of ${shipped} migrations; the e2e servers would report /api/health degraded and Playwright would wait for them until it times out.`,
    "Migrate it first:",
    `  DATABASE_URL=${migrateUrl} pnpm db:migrate`,
    "",
  ].join("\n");
}

async function countApplied(databaseUrl) {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
  try {
    const { rows } = await pool.query(
      "select count(*)::int as n from drizzle.__drizzle_migrations",
    );
    return rows[0].n;
  } catch (error) {
    // 42P01: no such table, 3F000: no such schema. Neither has been migrated.
    if (error && (error.code === "42P01" || error.code === "3F000")) return 0;
    throw error;
  } finally {
    await pool.end();
  }
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is not set for the e2e server");

  const journal = JSON.parse(
    readFileSync(join(process.cwd(), "drizzle", "meta", "_journal.json"), "utf8"),
  );
  const shipped = journal.entries.length;
  const applied = await countApplied(databaseUrl);

  const message = migrationGapMessage({
    applied,
    shipped,
    databaseName: new URL(databaseUrl).pathname.slice(1) || "the e2e database",
    migrateUrl: process.env.E2E_DATABASE_URL ? "$E2E_DATABASE_URL" : databaseUrl,
  });
  if (message) {
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    // A refused connection is an AggregateError with an empty message.
    const reason =
      (error instanceof Error && (error.message || error.code || error.name)) ||
      String(error);
    process.stderr.write(
      `\ne2e preflight could not read the migration state: ${reason}\nStart the database first: docker compose -f docker-compose.dev.yml up -d\n\n`,
    );
    process.exitCode = 1;
  });
}
