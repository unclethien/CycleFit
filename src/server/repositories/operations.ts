import "server-only";
import { eq } from "drizzle-orm";

import type { TransactionRunner } from "@/server/db/client";
import { clientOperations } from "@/server/db/schema";
import type { OperationKind, OperationResult } from "@/lib/workouts/operations";

/**
 * The idempotency ledger's own reads and writes (docs/OFFLINE_SYNC.md §7, §10).
 *
 * Nothing here decides anything — the ordering that makes a replay safe lives
 * in the service, which runs all three of these inside one transaction.
 */

export type LedgerRow = {
  userId: string;
  appliedAt: Date | null;
  result: OperationResult | null;
  payloadHash: string;
};

/**
 * Claims an operation id, returning false when it was already taken.
 *
 * `ON CONFLICT DO NOTHING` rather than a read-then-insert: the primary key is
 * the only arbiter that does not race. A concurrent claim of the same id blocks
 * here on the index until the first transaction commits or aborts, which is
 * what makes a duplicate delivery a read instead of a second workout.
 */
export async function claimOperation(
  tx: TransactionRunner,
  input: {
    operationId: string;
    userId: string;
    kind: OperationKind;
    entityId: string;
    payloadHash: string;
  },
): Promise<boolean> {
  const claimed = await tx
    .insert(clientOperations)
    .values(input)
    .onConflictDoNothing({ target: clientOperations.operationId })
    .returning({ operationId: clientOperations.operationId });

  return claimed.length === 1;
}

/** The stored ledger row, for answering a replay. */
export async function findOperation(
  tx: TransactionRunner,
  operationId: string,
): Promise<LedgerRow | undefined> {
  const [row] = await tx
    .select({
      userId: clientOperations.userId,
      appliedAt: clientOperations.appliedAt,
      result: clientOperations.result,
      payloadHash: clientOperations.payloadHash,
    })
    .from(clientOperations)
    .where(eq(clientOperations.operationId, operationId))
    .limit(1);

  if (!row) return undefined;

  return {
    userId: row.userId,
    appliedAt: row.appliedAt,
    // Written by `recordResult` below and by nothing else, so the cast asserts
    // this module's own invariant rather than trusting the caller's input.
    result: row.result as OperationResult | null,
    payloadHash: row.payloadHash,
  };
}

/** Stamps the result onto the claimed row, inside the applying transaction. */
export async function recordResult(
  tx: TransactionRunner,
  operationId: string,
  result: OperationResult,
): Promise<void> {
  await tx
    .update(clientOperations)
    .set({ appliedAt: new Date(result.appliedAt), result })
    .where(eq(clientOperations.operationId, operationId));
}
