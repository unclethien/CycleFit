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
import {
  assembleAllowedActions,
  exerciseRoleOf,
  rankRefreshCandidates,
  refreshCandidateIds,
  refreshOffersOf,
  refreshSignalsOf,
  skippedSessionsByExercise,
  withRefreshSignals,
  type InspirationApproval,
  type RankedRefreshCandidate,
  type RefreshCatalogCandidate,
  type RefreshInspirationCandidate,
  type ReviewPrescriptions,
} from "@/domain/review";
import {
  cycleReviewViewSchema,
  REVIEW_METRICS_SCHEMA_VERSION,
  type CycleReviewView,
  type ReviewEligibility,
  type ReviewMetrics,
  type ReviewRefreshSignals,
} from "@/lib/reviews/contract";
import { db, type TransactionRunner } from "@/server/db/client";
import { trainingCycles, userProfiles } from "@/server/db/schema";
import {
  advanceCycleRevision,
  captureCycleRevision,
} from "@/server/repositories/cycle-revisions";
import { findExerciseProgressionFacts } from "@/server/repositories/exercises";
import { listApprovedInspirationExercises } from "@/server/repositories/inspirations";
import { findPlanningCandidatesByIds } from "@/server/repositories/planning-candidates";
import {
  findBestEstimated1RMs,
  findPlannedTrainingMaxes,
} from "@/server/repositories/progression-references";
import {
  findReview,
  findReviewEvidence,
  latestSessionCompletionAfter,
  upsertReview,
  type ReviewEvidence,
} from "@/server/repositories/reviews";
import {
  listDislikedExerciseIds,
  readForUser,
  stampSuggested,
} from "@/server/repositories/user-exercise-preferences";
import { listOfferableApprovals } from "@/server/services/inspirations";
import {
  loadPlanningContext,
  type PlanningContext,
} from "@/server/services/planning-context";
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
    const found = await findReviewEvidence(userId, cycleId, tx);
    if (!found) return { ok: false, reason: "not_found" } as const;

    /*
     * The percentage rules read a maximum, and the review is the one place two
     * separate calls make the same decision — the metrics envelope's statuses
     * and the actions' prescriptions. Enriched once, before either sees it, so
     * neither can be working from a reference the other did not have.
     */
    const evidence = {
      ...found,
      metrics: await withReferenceMaxes(tx, userId, found.metrics),
    };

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
      userId,
      tx,
    );

    /*
     * The staleness half of the review, and it has to happen between the
     * computation and the actions: the classifier reads the signals off the
     * envelope, so the envelope is enriched first and the actions are then
     * assembled from the enriched one.
     */
    const planning = await loadPlanningContext(userId, tx);
    const refresh = await assembleRefresh(
      { userId, evidence, metrics: computation.metrics, planning, inspiration },
      tx,
    );
    const metrics = withRefreshSignals(computation.metrics, refresh.signals);

    const actions = assembleAllowedActions({
      metrics,
      cycle: evidence.structure,
      prescriptions: prescriptionsOf(evidence.metrics, evidence.unit),
      dayCompletions: evidence.dayCompletions,
      sorenessAverage: evidence.sorenessAverage,
      inspiration,
      noveltyPreference: planning?.profile.noveltyPreference,
      refreshCandidates: refresh.candidates,
      newId: uuidv7,
    });

    /*
     * The exercises this review has just put in front of the user. Stamped
     * from the offers rather than from the ranking so nothing that was ranked
     * but never offered — a candidate past the fifth, an offer the classifier
     * blocked — is recorded as suggested.
     */
    await stampSuggested(tx, {
      userId,
      exerciseIds: refreshCandidateIds(refreshOffersOf(actions)),
      suggestedAt: now,
    });

    const id = await upsertReview(tx, {
      userId,
      cycleId,
      schemaVersion: REVIEW_METRICS_SCHEMA_VERSION,
      computedAt: now,
      adherencePct: computation.adherencePct,
      setCompletionPct: computation.setCompletionPct,
      metrics,
      actions,
    });

    const view = cycleReviewViewSchema.parse({
      id,
      cycleId,
      computedAt: now.toISOString(),
      schemaVersion: REVIEW_METRICS_SCHEMA_VERSION,
      adherencePct: computation.adherencePct,
      setCompletionPct: computation.setCompletionPct,
      metrics,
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
  if (!stored || stored.schemaVersion !== REVIEW_METRICS_SCHEMA_VERSION) return null;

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

/** The staleness signals and the replacements, assembled for one review. */
type RefreshInputs = {
  signals: Map<string, ReviewRefreshSignals>;
  /** Ranked replacements per accessory; absent for a compound. */
  candidates: Map<string, RankedRefreshCandidate[]>;
};

/**
 * What the review needs to know about staleness, read once.
 *
 * Three reads the pure computation cannot do: how long each exercise has been
 * in the plan, what the user has said about it, and what else this user could
 * be given instead. The last one goes through `loadPlanningContext`, which is
 * the same equipment- and restriction-filtered pool the planner and its gates
 * use (docs/AI_SAFETY.md gates 3, 4 and 5) — a refresh candidate cannot be
 * something the user could not have been planned in the first place.
 *
 * Candidates are ranked for every accessory rather than only for the ones a
 * classifier would call stale, and deliberately so: whether a swap is DUE is
 * one decision, made once, in `allowed-actions.ts`. Asking the question here as
 * well — from the same envelope, through a second copy of the pain rule — is
 * how the two would come to disagree about one exercise.
 */
async function assembleRefresh(
  input: {
    userId: string;
    evidence: ReviewEvidence;
    metrics: ReviewMetrics;
    planning: PlanningContext | null;
    inspiration: readonly InspirationApproval[];
  },
  tx: TransactionRunner,
): Promise<RefreshInputs> {
  const { evidence, metrics } = input;
  const plannedExerciseIds = [
    ...new Set(
      evidence.structure.days.flatMap((day) =>
        day.exercises.map((exercise) => exercise.exerciseId),
      ),
    ),
  ];

  // One connection serves a transaction, so its queries run one after another.
  const preferences = await readForUser(
    input.userId,
    [
      ...plannedExerciseIds,
      ...input.inspiration.map((approval) => approval.exerciseId),
    ],
    tx,
  );
  const dislikedExerciseIds = await listDislikedExerciseIds(input.userId, tx);

  const skipped = skippedSessionsByExercise(evidence.metrics);
  const signals = new Map<string, ReviewRefreshSignals>();
  const roles = new Map<string, ReturnType<typeof exerciseRoleOf>>();

  for (const exercise of metrics.exercises) {
    const role = exerciseRoleOf({
      patternSlug: evidence.patternSlugs.get(exercise.exerciseId) ?? null,
      modality: exercise.modality,
    });
    roles.set(exercise.exerciseId, role);
    signals.set(
      exercise.exerciseId,
      refreshSignalsOf({
        role,
        tenureCycles: evidence.tenureCycles.get(exercise.exerciseId) ?? 1,
        skippedSessions: skipped.get(exercise.exerciseId) ?? 0,
        preference: preferences.get(exercise.exerciseId) ?? null,
      }),
    );
  }

  const accessoryIds = [...roles.entries()].flatMap(([exerciseId, role]) =>
    role === "accessory" ? [exerciseId] : [],
  );

  if (accessoryIds.length === 0 || input.planning === null) {
    return { signals, candidates: new Map() };
  }

  const catalog = await refreshCatalog(input.userId, input.planning, tx);
  const inspirations = await refreshInspirations(
    input.userId,
    input.inspiration,
    preferences,
    tx,
  );
  /*
   * Exclusions the pool itself cannot express: a dislike, and every exercise
   * this cycle flagged pain on. The planned exercises are excluded by the
   * ranking, which is handed them separately — a swap has to change something.
   */
  const excludedExerciseIds = new Set([
    ...dislikedExerciseIds,
    ...metrics.painExercises,
  ]);
  const targetMuscles = targetMusclesByExercise(evidence);
  const planned = new Set(plannedExerciseIds);
  const candidates = new Map<string, RankedRefreshCandidate[]>();

  for (const exerciseId of accessoryIds) {
    const outgoing = firstPlannedRow(evidence, exerciseId);
    if (!outgoing) continue;

    candidates.set(
      exerciseId,
      rankRefreshCandidates({
        outgoing: {
          exerciseId,
          patternSlug: evidence.patternSlugs.get(exerciseId) ?? null,
          targetMuscleSlugs: targetMuscles.get(exerciseId) ?? [],
          sets: outgoing.sets,
          repMin: outgoing.repMin,
          repMax: outgoing.repMax,
        },
        inspirations,
        catalog,
        plannedExerciseIds: planned,
        excludedExerciseIds,
      }),
    );
  }

  return { signals, candidates };
}

/**
 * The planning pool with the one fact the ranking needs and the pool does not
 * carry: which muscle groups each exercise targets.
 *
 * A shared target group is what makes a replacement a replacement rather than
 * another exercise with the same pattern name — a hip thrust and a deadlift are
 * both hinges.
 */
async function refreshCatalog(
  userId: string,
  planning: PlanningContext,
  tx: TransactionRunner,
): Promise<RefreshCatalogCandidate[]> {
  const facts = await findExerciseProgressionFacts(
    planning.pool.candidates.map((candidate) => candidate.exerciseId),
    userId,
    tx,
  );

  return planning.pool.candidates.map((candidate) => ({
    exerciseId: candidate.exerciseId,
    name: candidate.name,
    patternSlug: candidate.patternSlug,
    modality: candidate.modality,
    targetMuscleSlugs: facts.get(candidate.exerciseId)?.targetMuscleSlugs ?? [],
  }));
}

/**
 * The user's own approved exercises, as candidates for a swap.
 *
 * Resolved through the planning read rather than trusted from the inbox: an
 * approval says the user wants to try a movement, and this is where it is
 * checked that they own the equipment for it and have not restricted the
 * pattern. An approval that fails that check simply is not offered.
 */
async function refreshInspirations(
  userId: string,
  approvals: readonly InspirationApproval[],
  preferences: ReadonlyMap<string, { interestScore: number | null }>,
  tx: TransactionRunner,
): Promise<RefreshInspirationCandidate[]> {
  if (approvals.length === 0) return [];

  const plannable = await findPlanningCandidatesByIds(
    userId,
    approvals.map((approval) => approval.exerciseId),
    tx,
  );

  return plannable.map((candidate) => ({
    exerciseId: candidate.exerciseId,
    name: candidate.name,
    patternSlug: candidate.patternSlug,
    modality: candidate.modality,
    interestScore: preferences.get(candidate.exerciseId)?.interestScore ?? null,
  }));
}

/** The target muscle groups of each planned exercise, as the metrics read them. */
function targetMusclesByExercise(
  evidence: ReviewEvidence,
): Map<string, readonly string[]> {
  const muscles = new Map<string, readonly string[]>();

  for (const day of evidence.metrics.days) {
    for (const planned of day.plannedExercises) {
      if (muscles.has(planned.exerciseId)) continue;
      muscles.set(planned.exerciseId, planned.targetMuscleSlugs);
    }
  }

  return muscles;
}

/**
 * The first slot that plans this exercise, whose targets a replacement
 * inherits. The first, because that is the slot the review's own metrics and
 * prescriptions were read from.
 */
function firstPlannedRow(
  evidence: ReviewEvidence,
  exerciseId: string,
): { sets: number | null; repMin: number | null; repMax: number | null } | null {
  for (const day of [...evidence.structure.days].sort(
    (a, b) => a.dayIndex - b.dayIndex,
  )) {
    const row = day.exercises.find((exercise) => exercise.exerciseId === exerciseId);
    if (row) return { sets: row.sets, repMin: row.repMin, repMax: row.repMax };
  }

  return null;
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
/**
 * The same cycle input with the references a percentage rule works from
 * attached to every planned row: the plan's own training max, and the best
 * estimate stored for the exercise.
 *
 * Attached to the input rather than read inside the engine because the engine
 * is pure — it is given a maximum, it does not go looking for one. Rows on a
 * rule that reads neither are unchanged, so a cycle without a percentage rule
 * pays two indexed queries and nothing else.
 */
async function withReferenceMaxes(
  tx: TransactionRunner,
  userId: string,
  input: ReviewCycleInput,
): Promise<ReviewCycleInput> {
  const planned = input.days.flatMap((day) => [...day.plannedExercises]);
  if (planned.length === 0) return input;

  // One connection serves a transaction, so its queries run one after another.
  const trainingMaxes = await findPlannedTrainingMaxes(
    planned.map((row) => row.id),
    tx,
  );
  const referenceMaxes = await findBestEstimated1RMs(
    userId,
    [...new Set(planned.map((row) => row.exerciseId))],
    tx,
  );
  if (trainingMaxes.size === 0 && referenceMaxes.size === 0) return input;

  return {
    ...input,
    days: input.days.map((day) => ({
      ...day,
      plannedExercises: day.plannedExercises.map((row) => ({
        ...row,
        targets: {
          ...row.targets,
          trainingMaxKg: trainingMaxes.get(row.id) ?? null,
          referenceMaxKg: referenceMaxes.get(row.exerciseId) ?? null,
        },
      })),
    })),
  };
}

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
            assisted: planned.assisted,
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
