import "server-only";
import { and, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { z } from "zod";

import {
  completedSessionsInWindow,
  daysInOrder,
  historyRowsOf,
  plannedInOrder,
  type ReviewCycleInput,
} from "@/domain/metrics/inputs";
import { computeReview } from "@/domain/metrics/review";
import { groupHistory, prescribe } from "@/domain/progression/from-cyclefit";
import type { Prescription } from "@/domain/progression/next-prescription";
import type { Unit } from "@/domain/progression/policies";
import { assembleAllowedActions, type ReviewPrescriptions } from "@/domain/review";
import {
  cycleReviewViewSchema,
  REVIEW_METRICS_SCHEMA_VERSION,
  type CycleReviewView,
  type ReviewEligibility,
} from "@/lib/reviews/contract";
import { db, type TransactionRunner } from "@/server/db/client";
import { trainingCycles, userProfiles } from "@/server/db/schema";
import {
  advanceCycleRevision,
  captureCycleRevision,
} from "@/server/repositories/cycle-revisions";
import { listApprovedInspirationExercises } from "@/server/repositories/inspirations";
import {
  findReview,
  findReviewEvidence,
  latestSessionCompletionAfter,
  upsertReview,
} from "@/server/repositories/reviews";
import { listOfferableApprovals } from "@/server/services/inspirations";
import { localDate, resolveTimeZone } from "@/server/time/zone";

/**
 * The cycle review: the fortnight's numbers and the moves they allow.
 *
 * Every decision is made by the pure functions in `src/domain/`; this service
 * only decides *when* a review may be computed and makes the writes land
 * together. A review is deterministic in its inputs, so it is never patched —
 * recomputing replaces it, and the row's id survives because the draft of the
 * next cycle points at it.
 *
 * Computing a review is also what closes a cycle. A fortnight that has run out
 * is over whether or not anyone pressed anything, and there is no scheduler
 * here to notice: the request that asks for the review completes the cycle in
 * the same transaction that stores it, so a user can never see a review of a
 * cycle the app still calls live.
 */

export type ReviewRefusal = "not_found" | "open" | "archived";

export type CycleReviewOutcome =
  { ok: true; review: CycleReviewView } | { ok: false; reason: ReviewRefusal };

/** What a screen needs to show for one cycle: the state, and the review if any. */
export type CycleReviewState = {
  eligibility: ReviewEligibility;
  review: CycleReviewView | null;
};

/**
 * The cycle's review state and its review, read together.
 *
 * One pass, because the two answers have to agree: an eligibility of
 * `reviewed` next to a null review would leave a screen saying a review exists
 * and having nothing to render.
 *
 * Null for a cycle that is not this user's; the caller turns that into a 404
 * rather than confirming whether the id exists at all.
 */
export async function readCycleReviewState(
  userId: string,
  cycleId: string,
  now = new Date(),
): Promise<CycleReviewState | null> {
  if (!z.uuid().safeParse(cycleId).success) return null;

  const cycle = await findCycle(db, userId, cycleId);
  if (!cycle) return null;

  // A cycle the user reset never gets a review: they abandoned the plan rather
  // than trained it, so its numbers would describe a fortnight nobody chose.
  if (cycle.status === "archived") {
    return { eligibility: { status: "archived" }, review: null };
  }

  const today = localDate(now, await timeZoneOf(db, userId));
  if (today <= cycle.endsOn) {
    return {
      eligibility: { status: "open", endsOn: cycle.endsOn, today },
      review: null,
    };
  }

  const review = await loadReviewView(db, userId, cycleId);
  if (!review) return { eligibility: { status: "ended" }, review: null };

  return {
    eligibility: { status: "reviewed", reviewId: review.id, stale: review.stale },
    review,
  };
}

/** Whether this cycle can be reviewed, and whether its review still holds. */
export async function reviewEligibility(
  userId: string,
  cycleId: string,
  now = new Date(),
): Promise<ReviewEligibility | null> {
  const state = await readCycleReviewState(userId, cycleId, now);
  return state?.eligibility ?? null;
}

/**
 * Compute the review, store it, and close the cycle it describes.
 *
 * One transaction for all three: the completion and the review are two halves
 * of the same event, and committing the status without the numbers would leave
 * a finished cycle with nothing to show for it — while committing the numbers
 * without the status would let the next request compute them again and change
 * what the user is reading mid-screen.
 */
export async function computeCycleReview(
  userId: string,
  cycleId: string,
  now = new Date(),
): Promise<CycleReviewOutcome> {
  if (!z.uuid().safeParse(cycleId).success) return { ok: false, reason: "not_found" };

  return db.transaction(async (tx) => {
    const evidence = await findReviewEvidence(userId, cycleId, tx);
    if (!evidence) return { ok: false, reason: "not_found" } as const;

    const { cycle } = evidence;
    if (cycle.status === "archived") return { ok: false, reason: "archived" } as const;

    const today = localDate(now, evidence.timeZone);
    if (today <= cycle.endsOn) return { ok: false, reason: "open" } as const;

    if (cycle.status === "active") {
      // The snapshot is appended after the status change, matching the archive
      // path, so recovery — which reads only revisions that were active —
      // keeps the last live schedule.
      await captureCycleRevision(tx, userId, cycleId);
      const completed = await tx
        .update(trainingCycles)
        .set({ status: "completed" })
        .where(and(eq(trainingCycles.id, cycleId), eq(trainingCycles.status, "active")))
        .returning({ id: trainingCycles.id });

      // Another request completed or archived it between the read and here.
      // Its own transaction stored whatever that meant; this one must not
      // write a second review of a cycle whose state it no longer knows.
      if (completed.length === 0) return { ok: false, reason: "not_found" } as const;
      await advanceCycleRevision(tx, userId, cycleId);
    }

    const computation = computeReview(evidence.metrics);

    // Only the approvals a plan could actually carry: the offer is stated in
    // sets and repetitions, which a timed, isometric, distance or cardio
    // exercise cannot be given.
    const inspiration = await listOfferableApprovals(
      await listApprovedInspirationExercises(userId, tx),
      tx,
    );

    const actions = assembleAllowedActions({
      metrics: computation.metrics,
      cycle: evidence.structure,
      prescriptions: prescriptionsOf(evidence.metrics, evidence.unit),
      dayCompletions: evidence.dayCompletions,
      sorenessAverage: evidence.sorenessAverage,
      inspiration,
      newId: uuidv7,
    });

    const id = await upsertReview(tx, {
      userId,
      cycleId,
      schemaVersion: REVIEW_METRICS_SCHEMA_VERSION,
      computedAt: now,
      adherencePct: computation.adherencePct,
      setCompletionPct: computation.setCompletionPct,
      metrics: computation.metrics,
      actions,
    });

    const view = cycleReviewViewSchema.parse({
      id,
      cycleId,
      computedAt: now.toISOString(),
      schemaVersion: REVIEW_METRICS_SCHEMA_VERSION,
      adherencePct: computation.adherencePct,
      setCompletionPct: computation.setCompletionPct,
      metrics: computation.metrics,
      actions,
      // Nothing can have been logged after the instant just recorded.
      stale: false,
    });

    return { ok: true, review: view } as const;
  });
}

/** The stored review, or null when there is none this build can read. */
export async function readCycleReview(
  userId: string,
  cycleId: string,
): Promise<CycleReviewView | null> {
  if (!z.uuid().safeParse(cycleId).success) return null;
  return loadReviewView(db, userId, cycleId);
}

/**
 * Reads the stored review and says whether it still describes the log.
 *
 * A stored envelope that will not parse is treated as no review at all rather
 * than as an error: the shape is versioned, a review is cheap to recompute from
 * the logs, and showing half of one that this build only partly understands
 * would put numbers on screen nobody can account for.
 */
async function loadReviewView(
  tx: TransactionRunner,
  userId: string,
  cycleId: string,
): Promise<CycleReviewView | null> {
  const stored = await findReview(userId, cycleId, tx);
  if (!stored) return null;

  const recovered = await latestSessionCompletionAfter(
    userId,
    cycleId,
    stored.computedAt,
    tx,
  );

  const view = cycleReviewViewSchema.safeParse({
    id: stored.id,
    cycleId: stored.cycleId,
    computedAt: stored.computedAt.toISOString(),
    schemaVersion: stored.schemaVersion,
    adherencePct: Number(stored.adherencePct),
    setCompletionPct: Number(stored.setCompletionPct),
    metrics: stored.metrics,
    actions: stored.actions.map((action) => ({
      ...action,
      blockingReasons: action.blockingReasons ?? [],
    })),
    stale: recovered !== null,
  });

  return view.success ? view.data : null;
}

/**
 * The engine's decision per exercise, for the actions to be built from.
 *
 * Read from the same rows and with the same call the metrics envelope's
 * statuses are read from — completed sessions only, one plan per exercise taken
 * from the first slot that asks for it — so an action can never propose a move
 * the review's own status contradicts. The integration suite pins that
 * agreement, because these are the two places one decision is expressed.
 */
function prescriptionsOf(input: ReviewCycleInput, unit: Unit): ReviewPrescriptions {
  const rows = completedSessionsInWindow(input).flatMap((session) =>
    session.exerciseLogs.flatMap((log) => historyRowsOf(session, log)),
  );
  const history = groupHistory(rows);

  const prescriptions = new Map<string, Prescription>();
  for (const day of daysInOrder(input)) {
    for (const planned of plannedInOrder(day)) {
      if (prescriptions.has(planned.exerciseId)) continue;
      prescriptions.set(
        planned.exerciseId,
        prescribe({
          planned: planned.targets,
          facts: {
            modality: planned.modality,
            targetMuscleSlugs: planned.targetMuscleSlugs,
          },
          sessions: history.get(planned.exerciseId) ?? [],
          unit,
          cyclePolicy: input.cyclePolicy,
        }),
      );
    }
  }

  return prescriptions;
}

async function findCycle(
  tx: TransactionRunner,
  userId: string,
  cycleId: string,
): Promise<{ status: string; endsOn: string } | null> {
  const [cycle] = await tx
    .select({ status: trainingCycles.status, endsOn: trainingCycles.endsOn })
    .from(trainingCycles)
    .where(and(eq(trainingCycles.id, cycleId), eq(trainingCycles.userId, userId)))
    .limit(1);

  return cycle ?? null;
}

async function timeZoneOf(tx: TransactionRunner, userId: string): Promise<string> {
  const [profile] = await tx
    .select({ timezone: userProfiles.timezone })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);

  return resolveTimeZone(profile?.timezone);
}
