import "server-only";
import { and, eq, ne } from "drizzle-orm";
import type { PlanChangeApproval } from "@/lib/cycles/plan-controls";
import type { TransactionRunner } from "@/server/db/client";
import { planChangeRequests } from "@/server/db/schema";
import { markDecided } from "@/server/repositories/plan-drafts";
import {
  loadPlanControlContext,
  type PlanControlContext,
} from "@/server/services/plan-control-context";

/**
 * What every plan control shares once a user approves a recorded request.
 *
 * An approval names a request; it never describes the change. The request row
 * carries the kind, the revision and the context fingerprint the user reviewed,
 * so both the rotation and the replacement start by resolving that row the same
 * way and diverge only in what they do with it.
 */

export type RecordedPlanChange = typeof planChangeRequests.$inferSelect;

export type ApprovalResolution =
  | { kind: "pending"; recorded: RecordedPlanChange }
  | { kind: "replay"; recorded: RecordedPlanChange; result: unknown }
  | { kind: "refused"; reason: "not_found" | "approval_mismatch" | "not_pending" };

export async function resolveApproval(
  tx: TransactionRunner,
  userId: string,
  cycleId: string,
  approval: PlanChangeApproval,
): Promise<ApprovalResolution> {
  const [recorded] = await tx
    .select()
    .from(planChangeRequests)
    .where(
      and(
        eq(planChangeRequests.userId, userId),
        eq(planChangeRequests.requestId, approval.requestId),
      ),
    );
  if (!recorded) return { kind: "refused", reason: "not_found" };
  // The path names the cycle and the approval names the request; a mismatch is
  // a mis-addressed call, not an approval of whatever the request holds.
  if (recorded.cycleId !== cycleId) return { kind: "refused", reason: "not_found" };
  if (
    recorded.contextHash !== approval.contextHash ||
    recorded.baseRevision !== approval.expectedRevision
  )
    return { kind: "refused", reason: "approval_mismatch" };
  if (recorded.status === "applied") {
    // An applied row always carries its result; a null here is a broken row,
    // and refusing beats inventing an answer for it.
    if (recorded.result === null) return { kind: "refused", reason: "not_pending" };
    return { kind: "replay", recorded, result: recorded.result };
  }
  if (recorded.status !== "pending") return { kind: "refused", reason: "not_pending" };
  return { kind: "pending", recorded };
}

/**
 * Retires the proposal envelope behind a closed edit or rewrite request.
 *
 * Only these drafts are retired here. An edit's or a rewrite's draft *is* the
 * proposal — it holds the items or the replacement days and nothing else points
 * at it — so a closed request leaves it with nothing that could ever approve
 * it. A reset's draft owns a generated draft cycle, which has to be deleted in
 * the same breath or it is orphaned; withdrawing one is `cancelPlanChange`'s
 * job, not this one's.
 */
async function retireEditDraft(
  tx: TransactionRunner,
  row: { userId: string; kind: string; draftId: string | null },
): Promise<void> {
  if ((row.kind !== "edit" && row.kind !== "rewrite") || row.draftId === null) return;
  await markDecided(tx, row.userId, row.draftId, "rejected");
}

/** A request whose reviewed context no longer holds is closed, not retried. */
export async function markStale(
  tx: TransactionRunner,
  recorded: Pick<RecordedPlanChange, "id" | "userId" | "kind" | "draftId">,
  now: Date,
): Promise<void> {
  const [closed] = await tx
    .update(planChangeRequests)
    .set({ status: "stale", decidedAt: now })
    .where(
      and(
        eq(planChangeRequests.id, recorded.id),
        eq(planChangeRequests.status, "pending"),
      ),
    )
    .returning({ id: planChangeRequests.id });
  // Nothing to retire when the row was already decided by someone else.
  if (closed) await retireEditDraft(tx, recorded);
}

/**
 * Re-checks a recorded request that carries nothing but the plan it was made
 * for, under the cycle's row lock.
 *
 * It is as stale-sensitive as any other kind: a set logged or a workout started
 * after the user read the card changes what the change means, so the revision and
 * the fingerprint are read again here and a difference closes the request.
 */
export async function recheckWithinLock(
  tx: TransactionRunner,
  recorded: RecordedPlanChange,
  userId: string,
  now: Date,
  kind: "end" | "extend",
): Promise<
  | { ok: true; context: PlanControlContext }
  | {
      ok: false;
      reason: "stale_revision" | "not_found" | "not_active" | "context_changed";
    }
> {
  const loaded = await loadPlanControlContext(tx, {
    userId,
    cycleId: recorded.cycleId,
    kind,
    expectedRevision: recorded.baseRevision,
    now,
    lock: true,
  });
  if (!loaded.ok) {
    if (loaded.reason === "stale_revision") await markStale(tx, recorded, now);
    return loaded;
  }
  if (loaded.context.contextHash !== recorded.contextHash) {
    await markStale(tx, recorded, now);
    return { ok: false, reason: "context_changed" };
  }
  return loaded;
}

/**
 * Once one change applies, every other open request on the cycle was reviewed
 * against a plan that no longer exists. They would fail the revision check at
 * approval anyway; closing them now means a client asking about them sees the
 * answer without first trying to apply one.
 */
export async function markOthersStale(
  tx: TransactionRunner,
  userId: string,
  cycleId: string,
  appliedId: string,
  now: Date,
): Promise<void> {
  const closed = await tx
    .update(planChangeRequests)
    .set({ status: "stale", decidedAt: now })
    .where(
      and(
        // The owner is named as well as the cycle. A cycle belongs to one user,
        // so this cannot narrow the update today; it means the statement does
        // not rely on a caller having proved ownership first.
        eq(planChangeRequests.userId, userId),
        eq(planChangeRequests.cycleId, cycleId),
        eq(planChangeRequests.status, "pending"),
        ne(planChangeRequests.id, appliedId),
      ),
    )
    .returning({
      userId: planChangeRequests.userId,
      kind: planChangeRequests.kind,
      draftId: planChangeRequests.draftId,
    });
  for (const row of closed) await retireEditDraft(tx, row);
}

export async function markApplied(
  tx: TransactionRunner,
  id: string,
  result: unknown,
  now: Date,
): Promise<void> {
  await tx
    .update(planChangeRequests)
    .set({ status: "applied", result, decidedAt: now })
    .where(eq(planChangeRequests.id, id));
}

/**
 * Thrown from inside the applying transaction when writes already made must
 * not survive. Returning a refusal would commit them; throwing rolls them back
 * and the dispatcher turns the reason into an ordinary outcome.
 */
export class PlanChangeRolledBack extends Error {
  constructor(readonly reason: string) {
    super(`Plan change rolled back: ${reason}`);
    this.name = "PlanChangeRolledBack";
  }
}
