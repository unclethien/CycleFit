import { Client } from "pg";

import { assertDisposableDatabase } from "../support/disposable-database";

/**
 * Integration-test environment.
 *
 * Runs before the server modules are imported, because `src/server/env.ts`
 * validates at module evaluation and would otherwise abort the suite.
 *
 * Requires a real Postgres — start it with:
 *   docker compose -f docker-compose.dev.yml up -d
 *   DATABASE_URL=postgres://cyclefit:cyclefit@localhost:5433/cyclefit_test pnpm db:migrate
 */

process.env.APP_URL ??= "http://localhost:3000";
process.env.AUTH_SECRET ??= "integration-test-secret-value-0123456789abcdef";
process.env.PASSKEY_RP_ID ??= "localhost";
process.env.PASSKEY_RP_NAME ??= "CycleFit test";
process.env.PASSKEY_ORIGIN ??= "http://localhost:3000";
process.env.ENABLE_AI ??= "false";
process.env.DEFAULT_TIMEZONE ??= "America/Chicago";
process.env.DATABASE_URL ??=
  "postgres://cyclefit:cyclefit@localhost:5433/cyclefit_test";

// Checked here, before every test file, on the exact value the app's client and
// any child process a test starts will read. The global setup connects from
// another process and cannot vouch for what this one ends up with. Top-level
// await holds the test file's import until the check settles, so nothing writes
// first.
const guard = new Client({ connectionString: process.env.DATABASE_URL });
try {
  await guard.connect();
  await assertDisposableDatabase(guard, "integration");
} finally {
  await guard.end();
}
