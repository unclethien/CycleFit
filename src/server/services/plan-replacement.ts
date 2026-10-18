import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { PlanChangeApproval } from "@/lib/cycles/plan-controls";
import { db, type TransactionRunner } from "@/server/db/client";
import { planChangeRequests, planDrafts, trainingCycles } from "@/server/db/schema";
import {
  advanceCycleRevision,
  captureCycleRevision,
} from "@/server/repositories/cycle-revisions";
import { readDraftDigest } from "@/server/repositories/plan-drafts";
import { findSessionsOn } from "@/server/repositories/session-reads";
import { activateDraftCycle } from "@/server/services/cycle-activation";
import { generateFirstCycle } from "@/server/services/first-cycle-generation";
import {
  discardRequestDraft,
  markApplied,
  markStale,
  PlanChangeRolledBack,
  type RecordedPlanChange,
} from "@/server/services/plan-change-approval";
import {
  hasActiveSession,
  hasTrainedSession,
  loadPlanControlContext,
  type PlanControlContext,
} from "@/server/services/plan-control-context";
import { countsAsTrained } from "@/domain/workouts/trained-session";
import { resetStartDateIssue } from "@/lib/cycles/start-date";

/**
 * Resetting a plan, trained on or not, to a fresh one that opens today or on a
 * day within the next week.
 *
 * Three steps, each its own request: record the intent (`recordPlanChangeRequest`),
 * generate a replacement draft while the current plan stays live, then approve.
 * Only approval archives the old cycle and activates the new one, in one commit
 * under the same row lock a session start takes. Cancelling, a failed
 * generation or an invalid replacement all leave the old plan exactly as it was.
 *
 * Archiving keeps every session, so the history and the stats still read them;
 * what a trained plan gives up is its review, which an archived plan never gets.
 */

export type ReplacementFailure =
  | "not_found"
  | "not_pending"
  | "not_active"
  | "stale_revision"
  | "context_changed"
  | "workout_in_progress"
  | "trained_today"
  | "invalid_start_date"
  | "not_onboarded"
  | "unsupported_schedule"
  | "no_replacement"
  | "replacement_invalid"
  | "replacement_changed"
  /** Another plan is being drafted for this user; this request planned nothing. */
  | "planning_in_progress"
  /** The draft being replaced was decided or replaced while the new one was written. */
  | "draft_changed";

export type ReplacementGeneration =
  | {
      ok: true;
      cycleId: string;
      existing: boolean;
      source?: "deterministic" | "ai";
      summary?: string;
      warnings?: string[];
      /** Set when the plan was asked to open on a named session and does not. */
      startWithUnmet?: { requested: string; actual: string | null };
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

  const startsOn = recorded.request.payload.startsOn;
  const generated = await generateFirstCycle(userId, {
    regenerate: input.regenerate,
    replacement: true,
    // The same instant the eligibility above was judged at, so the plan opens
    // on a day that check accepted.
    now,
    // Read from the recorded intent like the wish: the date the user reviewed,
    // never one from this request.
    ...(startsOn === undefined ? {} : { startsOn }),
    // Only this request's own draft is handed back: one drafted for an earlier
    // request never saw this request's wish.
    reuseDraftId: recorded.request.draftId,
    // Read from the recorded intent, never from this request: the user
    // reviewed the wish with the proposal, and drafting again plans the same one.
    ...(recorded.request.payload.wish === undefined
      ? {}
      : { wish: recorded.request.payload.wish }),
    // Read from the recorded intent for the same reason: the session the user
    // reviewed on the card, not one named by this request.
    ...(recorded.request.payload.startWith === undefined
      ? {}
      : { startWith: recorded.request.payload.startWith }),
  });
  if (!generated.ok) {
    if (generated.reason === "already_active")
      throw new Error("Replacement generation must not refuse a live cycle.");
    // Eligibility accepted the date a moment ago, so this only fires when the
    // clock crossed midnight between the two reads: the same stale refusal as
    // a date that has passed, not a fault.
    if (generated.reason === "invalid_start_date")
      return { ok: false, reason: "invalid_start_date", message: generated.message };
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
  const bound = await db.transaction(async (tx) => {
    const updated = await tx
      .update(planChangeRequests)
      .set({ draftId: draft?.planDraftId ?? null })
      .where(
        and(
          eq(planChangeRequests.id, recorded.request.id),
          eq(planChangeRequests.status, "pending"),
        ),
      )
      .returning({ id: planChangeRequests.id });
    if (updated.length > 0) return true;
    // The request was cancelled or closed while the plan was being drafted, so
    // nothing will ever approve this draft. Left in place it would block
    // planning the next cycle.
    if (!generated.existing)
      await discardRequestDraft(tx, userId, {
        kind: "reset",
        draftId: draft?.planDraftId ?? null,
      });
    return false;
  });
  if (!bound) return { ok: false, reason: "not_pending" };

  return generated.existing
    ? { ok: true, cycleId: generated.cycleId, existing: true }
    : draftedReplacement(generated.cycleId, generated);
}

type DraftedReplacement = Required<
  Pick<Extract<ReplacementGeneration, { ok: true }>, "source" | "summary" | "warnings">
> &
  Pick<Extract<ReplacementGeneration, { ok: true }>, "startWithUnmet">;

/** What a replacement that was just drafted reads like, to the POST and to a read-back alike. */
function draftedReplacement(
  cycleId: string,
  drafted: DraftedReplacement,
): ReplacementGeneration {
  return {
    ok: true,
    cycleId,
    existing: false,
    source: drafted.source,
    summary: drafted.summary,
    warnings: drafted.warnings,
    ...(drafted.startWithUnmet === undefined
      ? {}
      : { startWithUnmet: drafted.startWithUnmet }),
  };
}

/**
 * The replacement already bound to a request, for a screen whose long request
 * was cut by the connection and is asking whether the server finished anyway.
 * Null while none is bound; it never plans anything.
 *
 * Told as a draft that was just made, so what the screen shows is the same
 * whichever answer reached it. The summary, warnings and the unmet start day come
 * from the stored draft, which is what the plan's own review reads later.
 */
export async function readReplacementDraft(
  userId: string,
  cycleId: string,
  requestId: string,
): Promise<
  | { ok: true; replacement: ReplacementGeneration | null }
  | { ok: false; reason: "not_found" | "not_pending" }
> {
  if (!z.uuid().safeParse(cycleId).success) return { ok: false, reason: "not_found" };
  const recorded = await findResetRequest(db, userId, cycleId, requestId);
  if (!recorded.ok)
    return {
      ok: false,
      reason: recorded.reason === "not_found" ? "not_found" : "not_pending",
    };
  const draftId = recorded.request.draftId;
  if (draftId === null) return { ok: true, replacement: null };

  const [bound] = await db
    .select({
      cycleId: trainingCycles.id,
      source: trainingCycles.source,
      payload: planDrafts.payload,
    })
    .from(trainingCycles)
    .innerJoin(planDrafts, eq(planDrafts.id, trainingCycles.planDraftId))
    .where(
      and(
        eq(trainingCycles.planDraftId, draftId),
        eq(trainingCycles.userId, userId),
        eq(trainingCycles.status, "draft"),
        eq(planDrafts.userId, userId),
        eq(planDrafts.status, "draft"),
      ),
    );
  const digest = bound ? readDraftDigest(bound.payload) : null;
  if (!bound || bound.source === "manual" || digest === null)
    return { ok: true, replacement: null };
  return {
    ok: true,
    replacement: draftedReplacement(bound.cycleId, {
      source: bound.source,
      summary: digest.summary,
      warnings: digest.warnings,
      ...(digest.startWithUnmet === undefined
        ? {}
        : { startWithUnmet: digest.startWithUnmet }),
    }),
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
  approval: PlanChangeApproval,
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
  // The bound draft is not the one the user reviewed: refuse before any write,
  // leaving the request pending so the new draft can be reviewed and approved.
  if (
    approval.replacementCycleId !== undefined &&
    approval.replacementCycleId !== replacement.id
  )
    return { ok: false, reason: "replacement_changed" };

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
      activated.reason === "invalid"
        ? "replacement_invalid"
        : activated.reason === "window_passed"
          ? "invalid_start_date"
          : "no_replacement",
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
  const discardedCycleId = await discardRequestDraft(tx, userId, recorded);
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
 * Why a reset to `startsOn` cannot happen right now, or null when it can.
 *
 * Read against state the caller already loaded, so a preview and an approval
 * under the lock ask the same question of their own snapshot of it. A workout
 * open on the plan is refused, as ending it is. The date has to be today or
 * within the next week of the user's zone. And a replacement that opens today
 * needs a today nobody has trained: the plan context sees only this cycle's
 * sessions, so another plan's and ad-hoc ones are read by date. That check runs
 * for an explicit date and for a trained plan, whose replacement otherwise
 * opens today; an untrained plan reset with no date is judged as it always was.
 */
export async function resetRefusal(
  tx: TransactionRunner,
  userId: string,
  context: PlanControlContext,
  startsOn: string | undefined,
): Promise<"workout_in_progress" | "invalid_start_date" | "trained_today" | null> {
  if (hasActiveSession(context)) return "workout_in_progress";
  if (startsOn !== undefined && resetStartDateIssue(startsOn, context.today) !== null)
    return "invalid_start_date";
  const opensToday = (startsOn ?? context.today) === context.today;
  if (opensToday && (startsOn !== undefined || hasTrainedSession(context))) {
    const today = await findSessionsOn(userId, context.today, context.timeZone, tx);
    if (today.some(countsAsTrained)) return "trained_today";
  }
  return null;
}

/**
 * A reset needs no open workout and a start day that is still available, and
 * the fingerprint must still be the one the user reviewed. Under the lock a
 * failed check also closes the request.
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
  // Before the fingerprint, which holds today and so also changes once the day
  // moves: a start day that has passed is told as that, not as "plan changed".
  const refusal = await resetRefusal(
    tx,
    userId,
    loaded.context,
    recorded.payload.startsOn,
  );
  if (refusal !== null) return refuse(refusal);
  if (loaded.context.contextHash !== recorded.contextHash)
    return refuse("context_changed");
  return { ok: true };
}
