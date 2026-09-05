/**
 * Fetch exercise animations and stills for matched Knowledge Base exercises.
 *
 *   pnpm media:fetch [--dry-run] [--concurrency N]
 *
 * The media is © Gym visual and is not ours to redistribute (docs/DATA_SOURCES.md),
 * so it arrives here the way openGym's `fetch-media.sh` delivers it: the operator
 * runs this once against their own machine and the files land in their own media
 * volume. Nothing is committed and nothing is baked into an image.
 *
 * Like scripts/import-exercises.ts this does not import src/server/env.ts — a
 * media fetch needs two variables, and demanding a full app environment
 * (passkey origins, AI settings) to copy some files would block it on a partly
 * configured host. Per docs/DECISIONS/0004 it runs on Node's native type
 * stripping, so everything here stays type-annotation-only.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import * as schema from "../src/server/db/schema/index.ts";
import {
  fetchExerciseMedia,
  type FetchOutcome,
} from "../src/server/imports/exercise-media/fetch.ts";
import { summarizeMatches } from "../src/server/imports/exercise-media/match.ts";

type CliOptions = {
  dryRun: boolean;
  concurrency: number;
};

const USAGE = "Usage: pnpm media:fetch [--dry-run] [--concurrency N]";

function parseArgs(argv: string[]): CliOptions {
  let dryRun = false;
  let concurrency = 8;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--concurrency") {
      index += 1;
      const value = Number(argv[index]);

      if (!Number.isInteger(value) || value < 1 || value > 32) {
        console.error(`--concurrency takes a whole number from 1 to 32.\n${USAGE}`);
        process.exit(1);
      }

      concurrency = value;
    } else {
      console.error(`Unknown argument: ${arg ?? ""}\n${USAGE}`);
      process.exit(1);
    }
  }

  return { dryRun, concurrency };
}

/**
 * What matched, what did not, and what it cost.
 *
 * The unmatched counts are printed rather than hidden because they are the
 * honest shape of the overlap: the dataset is a gym-machine catalog and the
 * Knowledge Base is not, so most of both sides has no counterpart. An operator
 * who sees "matched 44" and knows to expect it will not go looking for a bug.
 */
function printSummary(outcome: FetchOutcome): void {
  const report = outcome.report;

  console.log("");
  console.log(outcome.dryRun ? "Dry run — no files fetched." : "Media fetch complete.");
  console.log(`  ${summarizeMatches(report)}`);

  if (!outcome.dryRun) {
    console.log(`  downloaded:  ${String(outcome.downloaded)}`);
    console.log(`  already had: ${String(outcome.skipped)}`);
    console.log(`  media rows:  ${String(outcome.mediaRowsWritten)}`);
    console.log(`  failed:      ${String(outcome.failed.length)}`);
  }

  if (report.ambiguous.length > 0) {
    console.log("");
    console.log("Ambiguous — skipped rather than guessed:");

    for (const entry of report.ambiguous.slice(0, 20)) {
      console.log(`  ${entry.datasetName} → ${entry.candidates.join(" | ")}`);
    }

    if (report.ambiguous.length > 20) {
      console.log(`  … and ${String(report.ambiguous.length - 20)} more`);
    }
  }

  if (outcome.failed.length > 0) {
    console.log("");
    console.log("Failed downloads — re-run to retry:");

    for (const failure of outcome.failed.slice(0, 20)) {
      console.log(`  ${failure.exerciseName}: ${failure.reason}`);
    }
  }
}

const options = parseArgs(process.argv.slice(2));
const databaseUrl = process.env.DATABASE_URL?.trim();
const mediaRoot = process.env.MEDIA_STORAGE_PATH?.trim();

if (!databaseUrl) {
  console.error("DATABASE_URL is required to fetch media.");
  process.exit(1);
}

if (!mediaRoot) {
  console.error("MEDIA_STORAGE_PATH is required: it is where the files are written.");
  process.exit(1);
}

const pool = new Pool({ connectionString: databaseUrl, max: 1 });

try {
  const db = drizzle(pool, { schema });

  const outcome = await fetchExerciseMedia({
    db,
    mediaRoot,
    dryRun: options.dryRun,
    concurrency: options.concurrency,
    log: (line: string) => {
      console.log(line);
    },
  });

  printSummary(outcome);

  // A failed download is not a failed run — the files that arrived are usable
  // and the next run picks up the rest — but the exit code has to say so.
  if (outcome.failed.length > 0) process.exitCode = 1;
} catch (error) {
  console.error("Media fetch failed:", error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
