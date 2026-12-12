/**
 * Delete idempotency-ledger rows older than the retention window.
 *
 *   pnpm sweep:ledger [--days N] [--dry-run]
 *
 * The client operation ledger (docs/OFFLINE_SYNC.md §7) exists to make a
 * duplicate delivery safe, and a queued operation normally drains within
 * minutes of reconnecting. Ninety days later the row protects nothing and is
 * only taking space, so §10 sweeps it.
 *
 * Run manually or from the host:
 *   docker compose exec web pnpm sweep:ledger
 *
 * Per docs/DECISIONS/0004 this runs on Node's native type stripping, so it
 * stays type-annotation-only. It reads its own environment rather than
 * importing src/server/env.ts, for the same reason scripts/db-migrate.ts does.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import {
  countOperationsWithoutResult,
  countSweepableOperations,
  LEDGER_RETENTION_DAYS,
  retentionCutoff,
  sweepLedger,
} from "../src/server/workouts/ledger-sweep.ts";

type CliOptions = {
  days: number;
  dryRun: boolean;
};

const USAGE = "Usage: pnpm sweep:ledger [--days N] [--dry-run]";

function parseArgs(argv: string[]): CliOptions {
  let days: number = LEDGER_RETENTION_DAYS;
  let dryRun = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }

    if (arg === "--days") {
      const value = Number(argv[index + 1]);
      if (!Number.isInteger(value) || value < 1) {
        throw new Error(`--days needs a positive whole number. ${USAGE}`);
      }
      days = value;
      index += 1;
      continue;
    }

    throw new Error(`Unrecognised argument "${arg}". ${USAGE}`);
  }

  return { days, dryRun };
}

const databaseUrl = process.env.DATABASE_URL?.trim();

if (!databaseUrl) {
  console.error("DATABASE_URL is required to sweep the ledger.");
  process.exit(1);
}

let options: CliOptions;
try {
  options = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

const pool = new Pool({ connectionString: databaseUrl, max: 1 });

try {
  const db = drizzle(pool);
  const cutoff = retentionCutoff(new Date(), options.days);

  // Reported BEFORE anything is deleted. A row claimed without a result should
  // be impossible — the applying transaction writes both together — so if one
  // exists, the operator wants to see it rather than have it swept away.
  const unfinished = await countOperationsWithoutResult(db);
  if (unfinished > 0) {
    console.warn(
      `${unfinished} ledger row(s) carry no result. That should not happen; ` +
        "inspect them before the next sweep.",
    );
  }

  if (options.dryRun) {
    const wouldDelete = await countSweepableOperations(db, cutoff);
    console.log(
      `Dry run: would delete ${wouldDelete} ledger row(s) created before ` +
        `${cutoff.toISOString()}.`,
    );
  } else {
    const { deleted } = await sweepLedger(db, cutoff);
    console.log(
      `Swept ${deleted} ledger row(s) created before ${cutoff.toISOString()}.`,
    );
  }
} catch (error) {
  console.error("Ledger sweep failed:", error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
