import "server-only";
import { and, eq, ne } from "drizzle-orm";
import type { PlanChangeApproval } from "@/lib/cycles/plan-controls";
import type { TransactionRunner } from "@/server/db/client";
import { planChangeRequests } from "@/server/db/schema";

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

/** A request whose reviewed context no longer holds is closed, not retried. */
export async function markStale(
  tx: TransactionRunner,
  id: string,
  now: Date,
): Promise<void> {
  await tx
    .update(planChangeRequests)
    .set({ status: "stale", decidedAt: now })
    .where(
      and(eq(planChangeRequests.id, id), eq(planChangeRequests.status, "pending")),
    );
}

/**
 * Once one change applies, every other open request on the cycle was reviewed
 * against a plan that no longer exists. They would fail the revision check at
 * approval anyway; closing them now means a client asking about them sees the
 * answer without first trying to apply one.
 */
export async function markOthersStale(
  tx: TransactionRunner,
  cycleId: string,
  appliedId: string,
  now: Date,
): Promise<void> {
  await tx
    .update(planChangeRequests)
    .set({ status: "stale", decidedAt: now })
    .where(
      and(
        eq(planChangeRequests.cycleId, cycleId),
        eq(planChangeRequests.status, "pending"),
        ne(planChangeRequests.id, appliedId),
      ),
    );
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
