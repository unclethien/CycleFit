/**
 * Import the exercise workbook into the Knowledge Base.
 *
 *   pnpm import:exercises <file.xlsx> [--dry-run] [--force]
 *
 * Back up first when running against real data (docs/BACKUP_RESTORE.md).
 *
 * Like scripts/db-migrate.ts this deliberately does not import src/server/env.ts:
 * an import needs one variable, and demanding a full app environment (passkey
 * origins, AI settings) to run a data load would block it on a partly
 * configured host. Per docs/DECISIONS/0004 it runs on Node's native type
 * stripping, so everything here stays type-annotation-only.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import * as schema from "../src/server/db/schema/index.ts";
import {
  runImport,
  type ImportOutcome,
} from "../src/server/imports/exercise-database/importer.ts";

type CliOptions = {
  filePath: string;
  dryRun: boolean;
  force: boolean;
};

const USAGE = "Usage: pnpm import:exercises <file.xlsx> [--dry-run] [--force]";

function parseArgs(argv: string[]): CliOptions {
  const positional: string[] = [];
  let dryRun = false;
  let force = false;

  for (const arg of argv) {
    if (arg === "--dry-run") dryRun = true;
    else if (arg === "--force") force = true;
    else if (arg.startsWith("-")) {
      console.error(`Unknown flag: ${arg}\n${USAGE}`);
      process.exit(1);
    } else positional.push(arg);
  }

  const filePath = positional[0];

  // No default path on purpose: the workbook is a provenance artifact, not a
  // build input. Its tracking and redistribution constraint is documented in
  // docs/DATA_SOURCES.md; production images exclude every .xlsx file.
  if (!filePath) {
    console.error(`A workbook path is required.\n${USAGE}`);
    process.exit(1);
  }

  if (positional.length > 1) {
    console.error(`Expected exactly one file path.\n${USAGE}`);
    process.exit(1);
  }

  return { filePath, dryRun, force };
}

function printSummary(outcome: ImportOutcome): void {
  const counts = outcome.report.countsByStatus;

  console.log("");
  console.log(outcome.dryRun ? "Dry run — no exercises written." : "Import complete.");
  console.log(`  run id:      ${outcome.importRunId ?? "(none)"}`);
  console.log(`  file sha256: ${outcome.fileHash}`);
  console.log(`  rows seen:   ${String(outcome.rowsSeen)}`);
  console.log(`  created:     ${String(counts.created)}`);
  console.log(`  updated:     ${String(counts.updated)}`);
  console.log(`  skipped:     ${String(counts.skipped_duplicate)}`);
  console.log(`  failed:      ${String(counts.failed)}`);
  console.log(`  warnings:    ${String(outcome.report.totalWarnings)}`);
  console.log(`  duration:    ${String(outcome.report.durationMs)} ms`);

  const violations = Object.entries(outcome.report.enumViolations);

  if (violations.length > 0) {
    console.log("  value warnings by field:");

    for (const [field, values] of violations) {
      const detail = Object.entries(values)
        .map(([value, count]) => `${value} x${String(count)}`)
        .join(", ");

      console.log(`    ${field}: ${detail}`);
    }
  }

  console.log("");
  console.log(
    `Full per-row detail is in exercise_import_records for run ${outcome.importRunId ?? "(none)"}.`,
  );
}

const options = parseArgs(process.argv.slice(2));
const databaseUrl = process.env.DATABASE_URL?.trim();

if (!databaseUrl) {
  console.error("DATABASE_URL is required to import.");
  process.exit(1);
}

const pool = new Pool({ connectionString: databaseUrl, max: 1 });

try {
  const db = drizzle(pool, { schema });

  const outcome = await runImport({
    db,
    filePath: options.filePath,
    dryRun: options.dryRun,
    force: options.force,
  });

  if (outcome.status === "refused") {
    console.error(outcome.message ?? "Import refused.");
    process.exitCode = 1;
  } else if (outcome.status === "failed") {
    console.error(outcome.message ?? "Import failed.");
    console.error(`Recorded as import run ${outcome.importRunId ?? "(none)"}.`);
    process.exitCode = 1;
  } else {
    printSummary(outcome);
  }
} catch (error) {
  console.error("Import failed:", error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
