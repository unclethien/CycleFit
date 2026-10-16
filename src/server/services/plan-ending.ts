import "server-only";
import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { db, type TransactionRunner } from "@/server/db/client";
import {
  planChangeRequests,
  trainingCycles,
  workoutSessions,
} from "@/server/db/schema";
import {
  advanceCycleRevision,
  captureCycleRevision,
} from "@/server/repositories/cycle-revisions";
import { deleteDraftCycleWithin } from "@/server/repositories/cycle-editor";
import { withdrawPendingRequest } from "@/server/services/plan-replacement";
import { countsAsTrained } from "@/domain/workouts/trained-session";
import { completedSetCount } from "@/server/repositories/trained-sessions";

/**
 * Stopping a plan the user no longer wants, outside the review flow.
 *
 * Ending archives an active cycle whether or not it was trained on: its
 * workouts stay in the history, it never gets a review, and the next plan
 * follows nothing. Deleting removes a plan outright, but only one nobody has
 * trained on — a cycle with an open or finished workout, or one abandoned after
 * a set was logged, can only be ended, so a logged workout never loses the plan
 * it was logged against. A workout discarded with nothing logged does not count;
 * its session row survives the delete with no cycle.
 *
 * Both take the cycle row lock a session start takes before they look at the
 * sessions, so a start racing either one lands first and is counted, or finds
 * the plan already gone. Both also withdraw every pending plan change on the
 * cycle and throw away what those changes generated: a reset's replacement
 * draft would otherwise be left behind with nothing that could approve it.
 */

export type PlanEndResult =
  | { ok: true; cycleId: string; alreadyEnded: boolean }
  | { ok: false; reason: "not_found" | "not_active" | "workout_in_progress" };

export type PlanDeleteResult =
  | { ok: true; cycleId: string }
  | { ok: false; reason: "not_found" | "has_workouts" | "finished" };

/**
 * What the in-transaction end takes beyond the cycle.
 *
 * `exceptRequestId` is the row id of the plan change being applied, when one is.
 * Ending withdraws every pending change on the cycle, and the change that is
 * ending it is pending until the moment it is marked applied: left in the sweep
 * it would be cancelled by its own approval.
 */
type EndOptions = { exceptRequestId?: string };

export async function endActiveCycle(
  userId: string,
  cycleId: string,
  now = new Date(),
): Promise<PlanEndResult> {
  if (!z.uuid().safeParse(cycleId).success) return { ok: false, reason: "not_found" };
  return db.transaction((tx) => endActiveCycleWithin(tx, userId, cycleId, now));
}

/**
 * Ends the active cycle inside the caller's transaction. The Plan page's route
 * and an approved plan change both end a plan through this one function, so the
 * two cannot disagree about what ending archives, refuses or throws away.
 */
export async function endActiveCycleWithin(
  tx: TransactionRunner,
  userId: string,
  cycleId: string,
  now: Date,
  options: EndOptions = {},
): Promise<PlanEndResult> {
  const cycle = await lockOwnedCycle(tx, userId, cycleId);
  if (!cycle) return { ok: false, reason: "not_found" };
  // A retried request whose first attempt committed is answered, not refused.
  if (cycle.status === "archived") return { ok: true, cycleId, alreadyEnded: true };
  if (cycle.status !== "active") return { ok: false, reason: "not_active" };

  const [inProgress] = await tx
    .select({ id: workoutSessions.id })
    .from(workoutSessions)
    .where(
      and(
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.cycleId, cycleId),
        eq(workoutSessions.status, "active"),
      ),
    )
    .limit(1);
  if (inProgress) return { ok: false, reason: "workout_in_progress" };

  await withdrawPendingRequests(tx, userId, cycleId, now, options.exceptRequestId);
  await discardFollowUpDrafts(tx, userId, cycleId);
  // The same order a reset archives in: the snapshot is appended after the
  // status change, so a workout recovered later from a disconnected device
  // still finds the last schedule this plan had while it was live.
  await captureCycleRevision(tx, userId, cycleId);
  await tx
    .update(trainingCycles)
    .set({ status: "archived" })
    .where(eq(trainingCycles.id, cycleId));
  await advanceCycleRevision(tx, userId, cycleId);
  return { ok: true, cycleId, alreadyEnded: false };
}

export async function deleteCycle(
  userId: string,
  cycleId: string,
  now = new Date(),
): Promise<PlanDeleteResult> {
  if (!z.uuid().safeParse(cycleId).success) return { ok: false, reason: "not_found" };
  return db.transaction(async (tx) => {
    const cycle = await lockOwnedCycle(tx, userId, cycleId);
    if (!cycle) return { ok: false, reason: "not_found" };
    if (cycle.status === "draft") {
      const deleted = await deleteDraftCycleWithin(tx, userId, cycleId);
      return deleted ? { ok: true, cycleId } : { ok: false, reason: "not_found" };
    }
    if (cycle.status === "completed") return { ok: false, reason: "finished" };

    if (await hasLoggedWorkouts(userId, cycleId, tx))
      return { ok: false, reason: "has_workouts" };

    await withdrawPendingRequests(tx, userId, cycleId, now);
    await discardFollowUpDrafts(tx, userId, cycleId);
    // Days, revisions, requests and reviews go with the row; coach threads and
    // any cycle that named this one as its predecessor keep themselves.
    await tx
      .delete(trainingCycles)
      .where(and(eq(trainingCycles.id, cycleId), eq(trainingCycles.userId, userId)));
    return { ok: true, cycleId };
  });
}

/**
 * Whether the cycle has any training on it: a session that is open, finished,
 * or abandoned after a set was logged. One discarded with nothing logged does
 * not count. The plan page asks this to decide whether to offer Delete;
 * `deleteCycle` asks it again under the lock, since a workout may start in
 * between.
 */
export async function hasLoggedWorkouts(
  userId: string,
  cycleId: string,
  runner: TransactionRunner | typeof db = db,
): Promise<boolean> {
  const sessions = await runner
    .select({
      status: workoutSessions.status,
      completedSets: completedSetCount(),
    })
    .from(workoutSessions)
    .where(
      and(eq(workoutSessions.userId, userId), eq(workoutSessions.cycleId, cycleId)),
    );
  return sessions.some(countsAsTrained);
}

async function lockOwnedCycle(
  tx: TransactionRunner,
  userId: string,
  cycleId: string,
): Promise<{ status: (typeof trainingCycles.$inferSelect)["status"] } | undefined> {
  const [cycle] = await tx
    .select({ status: trainingCycles.status })
    .from(trainingCycles)
    .where(and(eq(trainingCycles.id, cycleId), eq(trainingCycles.userId, userId)))
    .for("update")
    .limit(1);
  return cycle;
}

async function withdrawPendingRequests(
  tx: TransactionRunner,
  userId: string,
  cycleId: string,
  now: Date,
  exceptRequestId?: string,
): Promise<void> {
  const pending = await tx
    .select({
      id: planChangeRequests.id,
      kind: planChangeRequests.kind,
      draftId: planChangeRequests.draftId,
    })
    .from(planChangeRequests)
    .where(
      and(
        eq(planChangeRequests.userId, userId),
        eq(planChangeRequests.cycleId, cycleId),
        eq(planChangeRequests.status, "pending"),
        ...(exceptRequestId === undefined
          ? []
          : [ne(planChangeRequests.id, exceptRequestId)]),
      ),
    )
    .for("update");
  for (const request of pending) await withdrawPendingRequest(tx, userId, request, now);
}

/**
 * A next plan already drafted from this one is thrown away with it. Left
 * behind, it would come back as the "existing" plan the next time the user
 * asks for one, and once this cycle's review is deleted it would activate
 * without the review it was built to carry out.
 */
async function discardFollowUpDrafts(
  tx: TransactionRunner,
  userId: string,
  cycleId: string,
): Promise<void> {
  const followUps = await tx
    .select({ id: trainingCycles.id })
    .from(trainingCycles)
    .where(
      and(
        eq(trainingCycles.userId, userId),
        eq(trainingCycles.previousCycleId, cycleId),
        eq(trainingCycles.status, "draft"),
      ),
    );
  for (const draft of followUps) await deleteDraftCycleWithin(tx, userId, draft.id);
}
