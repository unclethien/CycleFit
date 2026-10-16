import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { PlanChangeApproval } from "@/lib/cycles/plan-controls";
import { db, type TransactionRunner } from "@/server/db/client";
import { planChangeRequests, trainingCycles } from "@/server/db/schema";
import {
  advanceCycleRevision,
  captureCycleRevision,
} from "@/server/repositories/cycle-revisions";
import { markDecided } from "@/server/repositories/plan-drafts";
import { activateDraftCycle } from "@/server/services/cycle-activation";
import { generateFirstCycle } from "@/server/services/first-cycle-generation";
import {
  markApplied,
  markStale,
  PlanChangeRolledBack,
  type RecordedPlanChange,
} from "@/server/services/plan-change-approval";
import {
  hasTrainedSession,
  loadPlanControlContext,
} from "@/server/services/plan-control-context";

/**
 * Resetting a plan the user never started.
 *
 * Three steps, each its own request: record the intent (`recordPlanChangeRequest`),
 * generate a replacement draft while the current plan stays live, then approve.
 * Only approval archives the old cycle and activates the new one, in one commit
 * under the same row lock a session start takes. Cancelling, a failed
 * generation or an invalid replacement all leave the old plan exactly as it was.
 */

export type ReplacementFailure =
  | "not_found"
  | "not_pending"
  | "not_active"
  | "stale_revision"
  | "context_changed"
  | "started_workout"
  | "not_onboarded"
  | "unsupported_schedule"
  | "no_replacement"
  | "replacement_invalid";

export type ReplacementGeneration =
  | {
      ok: true;
      cycleId: string;
      existing: boolean;
      source?: "deterministic" | "ai";
      summary?: string;
      warnings?: string[];
    }
  | { ok: false; reason: ReplacementFailure; message?: string };

export const replacementGenerationSchema = z.strictObject({
  requestId: z.uuid(),
  /** Throw the waiting replacement draft away and plan again. */
  regenerate: z.boolean().default(false),
});

/**
 * Plans the replacement outside any lock — a model call may take seconds and
 * nothing here writes to the current cycle. Eligibility is checked so a user
 * whose plan has since started is told now rather than at approval.
 */
export async function generateReplacementCycle(
  userId: string,
  cycleId: string,
  input: z.infer<typeof replacementGenerationSchema>,
  now = new Date(),
): Promise<ReplacementGeneration> {
  if (!z.uuid().safeParse(cycleId).success) return { ok: false, reason: "not_found" };
  const recorded = await findResetRequest(db, userId, cycleId, input.requestId);
  if (!recorded.ok) return recorded;
  const eligible = await db.transaction(
    (tx) => resetEligibility(tx, userId, recorded.request, now, false),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  if (!eligible.ok) return eligible;

  const generated = await generateFirstCycle(userId, {
    regenerate: input.regenerate,
    replacement: true,
    // Only this request's own draft is handed back: one drafted for an earlier
    // request never saw this request's wish.
    reuseDraftId: recorded.request.draftId,
    // Read from the recorded intent, never from this request: the user
    // reviewed the wish with the proposal, and drafting again plans the same one.
    ...(recorded.request.payload.wish === undefined
      ? {}
      : { wish: recorded.request.payload.wish }),
  });
  if (!generated.ok) {
    if (generated.reason === "already_active")
      throw new Error("Replacement generation must not refuse a live cycle.");
    // A replacement takes today, never a date from the request, so the
    // generator has nothing to refuse here.
    if (generated.reason === "invalid_start_date")
      throw new Error("Replacement generation never asks for a start date.");
    return generated.reason === "unsupported_schedule"
      ? { ok: false, reason: "unsupported_schedule", message: generated.message }
      : { ok: false, reason: generated.reason };
  }

  // Bind the draft to the intent so approval activates the plan the user
  // reviewed, not whichever draft happens to be newest.
  const [draft] = await db
    .select({ planDraftId: trainingCycles.planDraftId })
    .from(trainingCycles)
    .where(
      and(eq(trainingCycles.id, generated.cycleId), eq(trainingCycles.userId, userId)),
    );
  await db
    .update(planChangeRequests)
    .set({ draftId: draft?.planDraftId ?? null })
    .where(
      and(
        eq(planChangeRequests.id, recorded.request.id),
        eq(planChangeRequests.status, "pending"),
      ),
    );

  return generated.existing
    ? { ok: true, cycleId: generated.cycleId, existing: true }
    : {
        ok: true,
        cycleId: generated.cycleId,
        existing: false,
        source: generated.source,
        summary: generated.summary,
        warnings: generated.warnings,
      };
}

export type PlanReplacementResult = {
  kind: "reset";
  archivedCycleId: string;
  replacementCycleId: string;
  appliedAt: string;
};

/**
 * Archives the current cycle and activates its replacement in the caller's
 * transaction, which already holds the request row. Refusals before any write
 * return normally so a stale mark can commit; a refusal after the archive
 * throws so the archive is undone with it.
 */
export async function approveReplacementWithin(
  tx: TransactionRunner,
  userId: string,
  recorded: RecordedPlanChange,
  _approval: PlanChangeApproval,
  now: Date,
): Promise<
  | { ok: true; result: PlanReplacementResult }
  | { ok: false; reason: ReplacementFailure }
> {
  const eligible = await resetEligibility(tx, userId, recorded, now, true);
  if (!eligible.ok) return eligible;
  if (recorded.draftId === null) return { ok: false, reason: "no_replacement" };

  const [replacement] = await tx
    .select({ id: trainingCycles.id, status: trainingCycles.status })
    .from(trainingCycles)
    .where(
      and(
        eq(trainingCycles.planDraftId, recorded.draftId),
        eq(trainingCycles.userId, userId),
        eq(trainingCycles.status, "draft"),
      ),
    )
    .for("update");
  if (!replacement) return { ok: false, reason: "no_replacement" };

  // The archived snapshot is appended after the status change so recovery,
  // which reads only revisions that were active, keeps the last live schedule.
  await captureCycleRevision(tx, userId, recorded.cycleId);
  const archived = await tx
    .update(trainingCycles)
    .set({ status: "archived" })
    .where(
      and(eq(trainingCycles.id, recorded.cycleId), eq(trainingCycles.status, "active")),
    )
    .returning({ id: trainingCycles.id });
  if (archived.length === 0) throw new PlanChangeRolledBack("not_active");
  await advanceCycleRevision(tx, userId, recorded.cycleId);

  await tx
    .update(trainingCycles)
    .set({ previousCycleId: recorded.cycleId })
    .where(eq(trainingCycles.id, replacement.id));
  const activated = await activateDraftCycle(tx, userId, replacement.id, now);
  if (!activated.ok) {
    // Nothing the user can approve into: the old plan must come back as it was.
    throw new PlanChangeRolledBack(
      activated.reason === "invalid" ? "replacement_invalid" : "no_replacement",
    );
  }

  const result: PlanReplacementResult = {
    kind: "reset",
    archivedCycleId: recorded.cycleId,
    replacementCycleId: replacement.id,
    appliedAt: now.toISOString(),
  };
  await markApplied(tx, recorded.id, result, now);
  return { ok: true, result };
}

export type PlanChangeCancellation =
  | { ok: true; status: "cancelled"; discardedCycleId: string | null }
  | { ok: false; reason: "not_found" | "not_pending" };

/**
 * Withdraws a pending request. A generated replacement draft is thrown away
 * the same way a rejected first draft is, so the run history records that the
 * user declined it; the current plan is never touched.
 */
export async function cancelPlanChange(
  userId: string,
  cycleId: string,
  requestId: string,
  now = new Date(),
): Promise<PlanChangeCancellation> {
  if (!z.uuid().safeParse(cycleId).success) return { ok: false, reason: "not_found" };
  return db.transaction(async (tx) => {
    const [recorded] = await tx
      .select()
      .from(planChangeRequests)
      .where(
        and(
          eq(planChangeRequests.userId, userId),
          eq(planChangeRequests.requestId, requestId),
        ),
      )
      .for("update");
    if (!recorded || recorded.cycleId !== cycleId)
      return { ok: false, reason: "not_found" };
    if (recorded.status === "cancelled")
      return { ok: true, status: "cancelled", discardedCycleId: null };
    if (recorded.status !== "pending") return { ok: false, reason: "not_pending" };

    const discardedCycleId = await withdrawPendingRequest(tx, userId, recorded, now);
    return { ok: true, status: "cancelled", discardedCycleId };
  });
}

/**
 * Cancels one pending request the caller already holds, in its transaction,
 * and throws away what it generated: a reset's replacement draft cycle is
 * deleted and its run recorded as declined, and an edit's or rewrite's proposal
 * envelope is declined with it. Returns the discarded draft cycle's id, if there was one.
 */
export async function withdrawPendingRequest(
  tx: TransactionRunner,
  userId: string,
  recorded: Pick<RecordedPlanChange, "id" | "kind" | "draftId">,
  now: Date,
): Promise<string | null> {
  let discardedCycleId: string | null = null;
  if (recorded.draftId !== null) {
    const [discarded] = await tx
      .delete(trainingCycles)
      .where(
        and(
          eq(trainingCycles.planDraftId, recorded.draftId),
          eq(trainingCycles.userId, userId),
          eq(trainingCycles.status, "draft"),
        ),
      )
      .returning({ id: trainingCycles.id });
    if (discarded) {
      discardedCycleId = discarded.id;
      await markDecided(tx, userId, recorded.draftId, "rejected");
    }
    // An edit's or a rewrite's draft is the proposal envelope itself: withdrawn
    // with the request.
    if (recorded.kind === "edit" || recorded.kind === "rewrite")
      await markDecided(tx, userId, recorded.draftId, "rejected");
  }
  await tx
    .update(planChangeRequests)
    .set({ status: "cancelled", decidedAt: now })
    .where(eq(planChangeRequests.id, recorded.id));
  return discardedCycleId;
}

async function findResetRequest(
  tx: TransactionRunner,
  userId: string,
  cycleId: string,
  requestId: string,
): Promise<
  { ok: true; request: RecordedPlanChange } | { ok: false; reason: ReplacementFailure }
> {
  const [recorded] = await tx
    .select()
    .from(planChangeRequests)
    .where(
      and(
        eq(planChangeRequests.userId, userId),
        eq(planChangeRequests.requestId, requestId),
      ),
    );
  if (!recorded || recorded.cycleId !== cycleId || recorded.kind !== "reset")
    return { ok: false, reason: "not_found" };
  if (recorded.status !== "pending") return { ok: false, reason: "not_pending" };
  return { ok: true, request: recorded };
}

/**
 * Reset needs a plan nobody has trained on. A session counts unless it was
 * abandoned with nothing logged, and the fingerprint must still be the one the
 * user reviewed. Under the lock a failed check also closes the request.
 */
async function resetEligibility(
  tx: TransactionRunner,
  userId: string,
  recorded: RecordedPlanChange,
  now: Date,
  lock: boolean,
): Promise<{ ok: true } | { ok: false; reason: ReplacementFailure }> {
  const loaded = await loadPlanControlContext(tx, {
    userId,
    cycleId: recorded.cycleId,
    kind: "reset",
    expectedRevision: recorded.baseRevision,
    now,
    lock,
  });
  const refuse = async (reason: ReplacementFailure) => {
    if (lock) await markStale(tx, recorded, now);
    return { ok: false as const, reason };
  };
  if (!loaded.ok) return refuse(loaded.reason);
  if (hasTrainedSession(loaded.context)) return refuse("started_workout");
  if (loaded.context.contextHash !== recorded.contextHash)
    return refuse("context_changed");
  return { ok: true };
}
