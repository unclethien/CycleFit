/**
 * Import the pinned openGym bundle into the exercise catalog.
 *
 *   pnpm import:exercises [--adoption <map.json>] [--retire-workbook] [--dry-run]
 *
 * The bundle is the committed src/server/imports/opengym/data/exercises.json.
 * `--adoption` names the reviewed adoption map; it defaults to the committed
 * one beside the bundle. `--retire-workbook` turns off the workbook rows that
 * nothing still needs. `--dry-run` runs every statement, prints the counts and
 * rolls the transaction back.
 *
 * Back up first when running against real data (docs/BACKUP_RESTORE.md).
 *
 * Like scripts/db-migrate.ts this deliberately does not import src/server/env.ts:
 * an import needs one variable, and demanding a full app environment to run a
 * data load would block it on a partly configured host. Per docs/DECISIONS/0004
 * it runs on Node's native type stripping, so everything here stays
 * type-annotation-only.
 */
import { resolve } from "node:path";

import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import * as schema from "../src/server/db/schema/index.ts";
import {
  DEFAULT_ADOPTION_MAP_PATH,
  loadAdoptionMap,
  OpenGymImportError,
  runOpenGymImport,
  type OpenGymImportOutcome,
} from "../src/server/imports/opengym/importer.ts";

type CliOptions = {
  adoptionPath: string;
  retireWorkbook: boolean;
  dryRun: boolean;
};

const USAGE =
  "Usage: pnpm import:exercises [--adoption <map.json>] [--retire-workbook] [--dry-run]";

function fail(message: string): never {
  console.error(`${message}\n${USAGE}`);
  process.exit(1);
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    adoptionPath: DEFAULT_ADOPTION_MAP_PATH,
    retireWorkbook: false,
    dryRun: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;

    if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--retire-workbook") options.retireWorkbook = true;
    else if (arg === "--adoption" || arg.startsWith("--adoption=")) {
      const value = arg === "--adoption" ? argv[(index += 1)] : arg.slice(11);
      if (!value) fail("--adoption needs a file path.");
      options.adoptionPath = resolve(value);
    } else fail(`Unknown argument: ${arg}`);
  }

  return options;
}

function printSummary(outcome: OpenGymImportOutcome, options: CliOptions): void {
  const { counts } = outcome;

  console.log("");
  console.log(
    outcome.dryRun ? "Dry run — rolled back, nothing written." : "Import complete.",
  );
  console.log(`  run id:            ${outcome.importRunId ?? "(none)"}`);
  console.log(`  bundle commit:     ${outcome.bundleCommit}`);
  console.log(`  adoption map:      ${options.adoptionPath}`);
  console.log(`  retire workbook:   ${options.retireWorkbook ? "yes" : "no"}`);
  console.log(`  inserted:          ${String(counts.inserted)}`);
  console.log(`  updated:           ${String(counts.updated)}`);
  console.log(`  adopted:           ${String(counts.adopted)}`);
  console.log(`  legacy:            ${String(counts.legacy)}`);
  console.log(`  unchanged:         ${String(counts.unchanged)}`);
  console.log(`  retired:           ${String(counts.retired)}`);
  console.log(
    `  built-in copies:   ${String(counts.skippedBuiltinDuplicates)} skipped`,
  );

  for (const note of outcome.notes) console.log(`  note: ${note}`);
  console.log("");
}

const options = parseArgs(process.argv.slice(2));
const databaseUrl = process.env.DATABASE_URL?.trim();

if (!databaseUrl) {
  console.error("DATABASE_URL is required to import.");
  process.exit(1);
}

const pool = new Pool({ connectionString: databaseUrl, max: 1 });

try {
  const adoption = loadAdoptionMap(options.adoptionPath);
  const db = drizzle(pool, { schema });

  const outcome = await runOpenGymImport({
    db,
    adoption,
    retireWorkbook: options.retireWorkbook,
    dryRun: options.dryRun,
  });

  printSummary(outcome, options);
} catch (error) {
  if (error instanceof OpenGymImportError) {
    console.error(`Import refused, nothing written.\n${error.message}`);
  } else {
    console.error("Import failed:", error);
  }
  process.exitCode = 1;
} finally {
  await pool.end();
}
