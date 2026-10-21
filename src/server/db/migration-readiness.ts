import "server-only";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

/**
 * Whether the database has every migration this image ships.
 *
 * Migrations run by hand before `web` starts (ARCHITECTURE.md "Deployment"), so
 * a new image started against an unmigrated database serves pages that query
 * columns which do not exist. A health check that only answers `select 1`
 * reports that container healthy; this is what makes it say otherwise.
 *
 * The count is compared, not the content. The migrations table has one row per
 * applied migration and the journal one entry per shipped one, so fewer applied
 * than shipped means something is pending.
 *
 * More applied than shipped is healthy. It is what an image rolled back to the
 * previous release sees, and migrations are written to be compatible with the
 * release before them (docs/DATA_MODEL.md names the rollback window), so the
 * older code still runs against the newer schema. Failing the check there would
 * take down the very rollback it is meant to protect.
 */

/** How long a passing answer stands; a failing one is asked again every time. */
export const MIGRATION_CHECK_TTL_MS = 30_000;

const journalSchema = z.object({ entries: z.array(z.unknown()) });

type MigrationCheckDeps = {
  /** The journal file's text; throws when it cannot be read. */
  readJournal: () => string;
  /** How many migrations the database has applied. */
  countApplied: () => Promise<number>;
  now?: () => number;
  ttlMs?: number;
  warn?: (message: string) => void;
};

/**
 * The shipped migration count, or null when the journal cannot be read.
 *
 * The journal is part of the image, so an unreadable one is a packaging fault
 * and not a database fault; `null` lets the check stand down instead of
 * reporting every container unhealthy for it.
 */
export function shippedMigrationCount(readJournal: () => string): number | null {
  try {
    const parsed = journalSchema.safeParse(JSON.parse(readJournal()));
    return parsed.success ? parsed.data.entries.length : null;
  } catch {
    return null;
  }
}

/**
 * A check that answers whether the database is migrated up to this image.
 *
 * A pending migration is never cached, so the answer flips as soon as the
 * migration lands. A database error is not caught here: the caller already
 * turns a failed query into "degraded".
 */
export function createMigrationCheck(deps: MigrationCheckDeps): () => Promise<boolean> {
  const now = deps.now ?? Date.now;
  const ttlMs = deps.ttlMs ?? MIGRATION_CHECK_TTL_MS;
  const warn = deps.warn ?? ((message: string) => void console.warn(message));

  let shipped: number | null | undefined;
  let passingUntil = 0;

  return async () => {
    if (shipped === undefined) {
      shipped = shippedMigrationCount(deps.readJournal);
      if (shipped === null) {
        warn(
          "Migration journal is unreadable; the health check cannot compare migrations and checks the database connection only.",
        );
      }
    }
    if (shipped === null) return true;
    if (now() < passingUntil) return true;

    const applied = await deps.countApplied();
    if (applied < shipped) return false;

    passingUntil = now() + ttlMs;
    return true;
  };
}

/**
 * The journal beside the migrations the image carries. The migrator reads
 * `./drizzle` relative to the working directory (`scripts/db-migrate.ts`), so
 * this does too; the image copies that folder and traces it for the route.
 */
export function readMigrationJournal(): string {
  return readFileSync(join(process.cwd(), "drizzle", "meta", "_journal.json"), "utf8");
}
