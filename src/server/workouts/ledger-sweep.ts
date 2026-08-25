import { isNull, lt, or } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import { clientOperations } from "../db/schema/operations.ts";

/**
 * The 90-day ledger sweep (docs/OFFLINE_SYNC.md §10).
 *
 * No `server-only` import, relative module paths and no dependency on
 * src/server/env.ts — for the same reason as src/server/ai/embeddings.ts: this
 * runs under plain `node` from scripts/sweep-ledger.ts, where `server-only`
 * throws and requiring a full app environment (passkey origins, AI settings) to
 * run a cleanup job would be absurd. The database handle is passed in, so the
 * app and the CLI cannot end up sweeping by different rules.
 */

/** DATA_MODEL.md: `client_operations` rows are swept after ninety days. */
export const LEDGER_RETENTION_DAYS = 90;

/** Just enough of a Drizzle handle to read and delete. */
export type LedgerDatabase = Pick<NodePgDatabase, "select" | "delete">;

/** The instant before which a ledger row is old enough to remove. */
export function retentionCutoff(now: Date, days = LEDGER_RETENTION_DAYS): Date {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

/**
 * Deletes ledger rows created before `cutoff`, returning how many went.
 *
 * Ages rows by `created_at`, which the server stamps. The operation id encodes
 * the device's own clock — wrong by days on a phone that has been in airplane
 * mode — and `applied_at` is nullable in shape, so neither is safe to measure
 * ninety days against.
 */
export async function sweepLedger(
  db: LedgerDatabase,
  cutoff: Date,
): Promise<{ deleted: number }> {
  const deleted = await db
    .delete(clientOperations)
    .where(lt(clientOperations.createdAt, cutoff))
    .returning({ operationId: clientOperations.operationId });

  return { deleted: deleted.length };
}

/**
 * Ledger rows claimed but never given a result.
 *
 * The applying transaction writes the row and its result together, so this is
 * expected to be zero. It is surfaced before a sweep rather than after, because
 * deleting the only evidence of an anomaly is not a cleanup.
 */
export async function countOperationsWithoutResult(
  db: LedgerDatabase,
): Promise<number> {
  const rows = await db
    .select({ operationId: clientOperations.operationId })
    .from(clientOperations)
    .where(or(isNull(clientOperations.appliedAt), isNull(clientOperations.result)));

  return rows.length;
}
