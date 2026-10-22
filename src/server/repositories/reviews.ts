import "server-only";
import { and, asc, eq, gt, gte, inArray, lt, lte, max, ne } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import {
  checkinsInWindow,
  completedSessionsInWindow,
  instantOf,
  localDateOf,
  isWithinWindow,
  type ReviewCheckinInput,
  type ReviewCycleInput,
  type ReviewDayInput,
  type ReviewExerciseLogInput,
  type ReviewPlannedExerciseInput,
  type ReviewSessionInput,
  type ReviewSetInput,
} from "@/domain/metrics/inputs";
import type {
  ReviewCycleDay,
  ReviewCycleGroup,
  ReviewCycleStructure,
  ReviewDayCompletion,
  ReviewPlannedExercise,
} from "@/domain/review/inputs";
import type { ExerciseModality } from "@/domain/progression/from-cyclefit";
import type { Unit } from "@/domain/progression/policies";
import {
  currentBlockingReasons,
  currentExplanation,
} from "@/domain/review/legacy-explanations";
import {
  needsManualSetProgression,
  readPlannedSets,
} from "@/domain/workouts/planned-set-prescription";
import {
  readSessionStartContext,
  timeBudgetOf,
} from "@/domain/workouts/session-start-context";
import type { AllowedActionView, ReviewMetrics } from "@/lib/reviews/contract";
import { entryUnitFor, loadFromText } from "@/lib/workouts/load-units";
import { db, type TransactionRunner } from "@/server/db/client";
import {
  allowedActions,
  cycleReviews,
  dailyCheckins,
  exerciseGroups,
  exerciseLogs,
  exercises,
  personalRecords,
  plannedExercises,
  setLogs,
  trainingCycles,
  userProfiles,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import { findExerciseProgressionFacts } from "@/server/repositories/exercises";
import { findPatternSlugs } from "@/server/repositories/movement-patterns";
import { resolveTimeZone } from "@/server/time/zone";

/**
 * Reads and writes of a cycle review (DATA_MODEL.md "cycle review & allowed
 * actions").
 *
 * The review itself is computed by pure functions in `src/domain/`, so this
 * module's whole job is the two crossings: turning the cycle's rows into the
 * plain records those functions accept, and storing what they returned. No rule
 * about training lives here.
 *
 * A stored review is replaced wholesale rather than patched. Its numbers all
 * describe the same fourteen days, and half-updating them would leave a screen
 * reading a set count from one computation next to an adherence from another.
 * The review's id survives the replacement because the draft of the next cycle
 * points at it.
 */

/** One `allowed_actions` row, as unparsed as the column leaves it. */
export type StoredAllowedAction = {
  id: string;
  action: string;
  scope: string;
  exerciseId: string | null;
  workoutDayId: string | null;
  current: unknown;
  proposed: unknown;
  reasonCode: string;
  explanation: string;
  blocked: boolean;
  blockingReasons: unknown;
};

/**
 * A stored review as the columns hold it.
 *
 * `metrics` and the actions' payloads stay `unknown`: a review written by an
 * older build carries an envelope this one may not understand, and the contract
 * settles that deliberately — a review is cheap to recompute from the logs, so
 * the caller parses and treats a failure as "there is no usable review" rather
 * than showing a half-understood one.
 */
export type StoredReview = {
  id: string;
  cycleId: string;
  schemaVersion: number;
  computedAt: Date;
  /** `numeric` arrives from node-postgres as text so no precision is lost. */
  adherencePct: string;
  setCompletionPct: string;
  metrics: unknown;
  actions: StoredAllowedAction[];
};

export async function findReview(
  userId: string,
  cycleId: string,
  tx: TransactionRunner = db,
): Promise<StoredReview | null> {
  const [review] = await tx
    .select({
      id: cycleReviews.id,
      cycleId: cycleReviews.cycleId,
      schemaVersion: cycleReviews.schemaVersion,
      computedAt: cycleReviews.computedAt,
      adherencePct: cycleReviews.adherencePct,
      setCompletionPct: cycleReviews.setCompletionPct,
      metrics: cycleReviews.metrics,
    })
    .from(cycleReviews)
    .where(and(eq(cycleReviews.cycleId, cycleId), eq(cycleReviews.userId, userId)))
    .limit(1);

  if (!review) return null;

  return {
    ...review,
    metrics: review.metrics as unknown,
    actions: await findReviewActions(review.id, tx),
  };
}

/**
 * The moves one review offers, in the order the engine put them in.
 *
 * Read on its own as well as with the review because approval needs exactly
 * this and nothing else: it re-asks whether the draft still enacts decisions
 * this review made, and the metrics envelope has no bearing on that question.
 */
export async function findReviewActions(
  reviewId: string,
  tx: TransactionRunner = db,
): Promise<StoredAllowedAction[]> {
  const rows = await tx
    .select({
      id: allowedActions.id,
      action: allowedActions.action,
      scope: allowedActions.scope,
      exerciseId: allowedActions.exerciseId,
      workoutDayId: allowedActions.workoutDayId,
      current: allowedActions.current,
      proposed: allowedActions.proposed,
      reasonCode: allowedActions.reasonCode,
      explanation: allowedActions.explanation,
      blocked: allowedActions.blocked,
      blockingReasons: allowedActions.blockingReasons,
    })
    .from(allowedActions)
    .where(eq(allowedActions.cycleReviewId, reviewId))
    .orderBy(asc(allowedActions.position), asc(allowedActions.id));

  return rows.map((row) => ({
    ...row,
    explanation: currentExplanation(row.explanation),
    blockingReasons: currentBlockingReasons(row.blockingReasons),
  }));
}

/**
 * The review a draft was planned from, addressed by its own id.
 *
 * A draft records the review it descends from, not the cycle: recomputing a
 * review keeps the row's id, so the pointer survives, and the cycle it measured
 * is read back from here rather than assumed from whatever the draft's cycle
 * says it follows.
 */
export async function findReviewById(
  userId: string,
  reviewId: string,
  tx: TransactionRunner = db,
): Promise<{ id: string; cycleId: string; actions: StoredAllowedAction[] } | null> {
  const [review] = await tx
    .select({ id: cycleReviews.id, cycleId: cycleReviews.cycleId })
    .from(cycleReviews)
    .where(and(eq(cycleReviews.id, reviewId), eq(cycleReviews.userId, userId)))
    .limit(1);

  if (!review) return null;

  return { ...review, actions: await findReviewActions(review.id, tx) };
}

export type ReviewUpsert = {
  userId: string;
  cycleId: string;
  schemaVersion: number;
  computedAt: Date;
  adherencePct: number;
  setCompletionPct: number;
  metrics: ReviewMetrics;
  /** Display order is the order they arrive in; the engine decides it. */
  actions: readonly AllowedActionView[];
};

/**
 * Write the review, replacing the metrics and every action.
 *
 * Takes a runner because computing a review can also complete the cycle it
 * describes, and those two facts have to land in one commit. The unique key on
 * `cycle_id` is what makes this an update rather than a read-then-insert that
 * two recomputations could both win.
 */
export async function upsertReview(
  tx: TransactionRunner,
  input: ReviewUpsert,
): Promise<string> {
  const [stored] = await tx
    .insert(cycleReviews)
    .values({
      id: uuidv7(),
      cycleId: input.cycleId,
      userId: input.userId,
      schemaVersion: input.schemaVersion,
      computedAt: input.computedAt,
      adherencePct: input.adherencePct.toFixed(2),
      setCompletionPct: input.setCompletionPct.toFixed(2),
      metrics: input.metrics,
    })
    .onConflictDoUpdate({
      target: cycleReviews.cycleId,
      set: {
        schemaVersion: input.schemaVersion,
        computedAt: input.computedAt,
        adherencePct: input.adherencePct.toFixed(2),
        setCompletionPct: input.setCompletionPct.toFixed(2),
        metrics: input.metrics,
      },
    })
    .returning({ id: cycleReviews.id });

  if (!stored) throw new Error("The cycle review was neither inserted nor updated.");

  await tx.delete(allowedActions).where(eq(allowedActions.cycleReviewId, stored.id));

  if (input.actions.length > 0) {
    await tx.insert(allowedActions).values(
      input.actions.map((action, position) => ({
        id: action.id,
        cycleReviewId: stored.id,
        action: action.action,
        scope: action.scope,
        exerciseId: action.exerciseId,
        workoutDayId: action.workoutDayId,
        current: action.current ?? null,
        proposed: action.proposed ?? null,
        reasonCode: action.reasonCode,
        explanation: action.explanation,
        blocked: action.blocked,
        blockingReasons: [...action.blockingReasons],
        position,
      })),
    );
  }

  return stored.id;
}

/**
 * When a session of this cycle last finished after the review was computed.
 *
 * Null means nothing has landed since, which is what "not stale" means. A log
 * recovered days later is the case this exists for (PRODUCT_SPEC §17: a late
 * recovered log makes a review stale and it is recomputed) — the numbers are
 * not wrong about what they read, they are reading an incomplete log.
 */
export async function latestSessionCompletionAfter(
  userId: string,
  cycleId: string,
  computedAt: Date,
  tx: TransactionRunner = db,
): Promise<Date | null> {
  const [row] = await tx
    .select({ latest: max(workoutSessions.completedAt) })
    .from(workoutSessions)
    .where(
      and(
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.cycleId, cycleId),
        eq(workoutSessions.status, "completed"),
        gt(workoutSessions.completedAt, computedAt),
      ),
    );

  return row?.latest ?? null;
}

export type ReviewCycleRow = typeof trainingCycles.$inferSelect;

/**
 * Everything a review is computed from, in the two shapes `src/domain/` accepts.
 *
 * One reader for both, because the metrics envelope and the allowed actions
 * have to describe the same fourteen days: assembling them from two queries
 * would let a session land between the two and produce a review whose actions
 * disagree with its own numbers.
 */
export type ReviewEvidence = {
  cycle: ReviewCycleRow;
  /** Resolved once here; the stored envelope records it. */
  timeZone: string;
  /**
   * The unit the review is framed in — the user's own, not the column's.
   * Every load in `structure` and in every action bundle is in it, and the
   * explanations quote it, so a lifter reads their own numbers back. The draft
   * of the next cycle converts to kilograms on the way to the plan columns.
   */
  unit: Unit;
  metrics: ReviewCycleInput;
  structure: ReviewCycleStructure;
  dayCompletions: ReviewDayCompletion[];
  /** Mean check-in soreness over the window, or null when none was recorded. */
  sorenessAverage: number | null;
  /**
   * The rank-1 movement pattern slug of each planned exercise, by exercise id.
   *
   * Read because two of the review's questions are about the pattern rather
   * than the exercise: whether a row is one of the plan's compounds, and which
   * exercises could stand in for it. Absent for an exercise with no pattern on
   * file, which is an exercise nothing may be swapped for.
   */
  patternSlugs: Map<string, string | null>;
  /**
   * How many cycles in a row have planned each exercise, this one included.
   *
   * One is a first appearance. The run is broken by a cycle that did not plan
   * it, so an exercise that left the plan and came back starts again — which is
   * the honest answer to "how long have I been doing this?".
   */
  tenureCycles: Map<string, number>;
};

export async function findReviewEvidence(
  userId: string,
  cycleId: string,
  tx: TransactionRunner = db,
): Promise<ReviewEvidence | null> {
  const [cycle] = await tx
    .select()
    .from(trainingCycles)
    .where(and(eq(trainingCycles.id, cycleId), eq(trainingCycles.userId, userId)))
    .limit(1);

  if (!cycle) return null;

  const [profile] = await tx
    .select({
      timezone: userProfiles.timezone,
      unitSystem: userProfiles.unitSystem,
    })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);

  const timeZone = resolveTimeZone(profile?.timezone);
  const unit = entryUnitFor(profile?.unitSystem === "imperial" ? "imperial" : "metric");
  const window = { startsOn: cycle.startsOn, endsOn: cycle.endsOn };

  const days = await tx
    .select({
      id: workoutDays.id,
      dayOffset: workoutDays.dayOffset,
      name: workoutDays.name,
      isRest: workoutDays.isRest,
      estimatedMinutes: workoutDays.estimatedMinutes,
    })
    .from(workoutDays)
    .where(eq(workoutDays.cycleId, cycleId))
    .orderBy(asc(workoutDays.dayOffset), asc(workoutDays.id));
  const dayIds = days.map((day) => day.id);

  // One connection serves a transaction, so its queries run one after another.
  const groups =
    dayIds.length === 0
      ? []
      : await tx
          .select({
            id: exerciseGroups.id,
            workoutDayId: exerciseGroups.workoutDayId,
            kind: exerciseGroups.kind,
            label: exerciseGroups.label,
            rounds: exerciseGroups.rounds,
            restSecondsAfter: exerciseGroups.restSecondsAfter,
          })
          .from(exerciseGroups)
          .where(inArray(exerciseGroups.workoutDayId, dayIds))
          .orderBy(asc(exerciseGroups.position), asc(exerciseGroups.id));
  const planned =
    dayIds.length === 0
      ? []
      : await tx
          .select({
            id: plannedExercises.id,
            workoutDayId: plannedExercises.workoutDayId,
            exerciseId: plannedExercises.exerciseId,
            groupId: plannedExercises.groupId,
            position: plannedExercises.position,
            sets: plannedExercises.sets,
            plannedSets: plannedExercises.plannedSets,
            repMin: plannedExercises.repMin,
            repMax: plannedExercises.repMax,
            targetLoadKg: plannedExercises.targetLoadKg,
            targetRir: plannedExercises.targetRir,
            targetRpe: plannedExercises.targetRpe,
            targetDurationSeconds: plannedExercises.targetDurationSeconds,
            restSeconds: plannedExercises.restSeconds,
            progressionStrategy: plannedExercises.progressionStrategy,
            progressionConfig: plannedExercises.progressionConfig,
            name: exercises.name,
            modality: exercises.modality,
            assisted: exercises.assisted,
          })
          .from(plannedExercises)
          .innerJoin(exercises, eq(exercises.id, plannedExercises.exerciseId))
          .where(inArray(plannedExercises.workoutDayId, dayIds))
          .orderBy(asc(plannedExercises.position), asc(plannedExercises.id));

  const facts = await findExerciseProgressionFacts(
    [...new Set(planned.map((row) => row.exerciseId))],
    userId,
    tx,
  );

  const sessionRows = await tx
    .select({
      id: workoutSessions.id,
      workoutDayId: workoutSessions.workoutDayId,
      status: workoutSessions.status,
      startedAt: workoutSessions.startedAt,
      completedAt: workoutSessions.completedAt,
      startContext: workoutSessions.startContext,
    })
    .from(workoutSessions)
    .where(
      and(eq(workoutSessions.userId, userId), eq(workoutSessions.cycleId, cycleId)),
    )
    .orderBy(asc(workoutSessions.startedAt), asc(workoutSessions.id));
  const sessionIds = sessionRows.map((session) => session.id);

  const logRows =
    sessionIds.length === 0
      ? []
      : await tx
          .select({
            id: exerciseLogs.id,
            sessionId: exerciseLogs.sessionId,
            plannedExerciseId: exerciseLogs.plannedExerciseId,
            exerciseId: exerciseLogs.exerciseId,
            substituted: exerciseLogs.substituted,
            painFlag: exerciseLogs.painFlag,
            targetSnapshot: exerciseLogs.targetSnapshot,
          })
          .from(exerciseLogs)
          .where(inArray(exerciseLogs.sessionId, sessionIds))
          .orderBy(asc(exerciseLogs.position), asc(exerciseLogs.id));
  const logIds = logRows.map((log) => log.id);

  /* The same columns `findExerciseHistory` returns, so the review and the
   * logger's own prescription read one row shape and cannot disagree about
   * what a set was; `rir`/`rpe` are the effort the engine's row omits. */
  const setRows =
    logIds.length === 0
      ? []
      : await tx
          .select({
            id: setLogs.id,
            exerciseLogId: setLogs.exerciseLogId,
            setNumber: setLogs.setNumber,
            side: setLogs.side,
            isWarmup: setLogs.isWarmup,
            completed: setLogs.completed,
            loadKg: setLogs.loadKg,
            addedLoadKg: setLogs.addedLoadKg,
            assistedLoadKg: setLogs.assistedLoadKg,
            reps: setLogs.reps,
            durationSeconds: setLogs.durationSeconds,
            rir: setLogs.rir,
            rpe: setLogs.rpe,
          })
          .from(setLogs)
          .where(inArray(setLogs.exerciseLogId, logIds))
          .orderBy(asc(setLogs.setNumber), asc(setLogs.id));

  const checkinRows = await tx
    .select({ date: dailyCheckins.date, soreness: dailyCheckins.soreness })
    .from(dailyCheckins)
    .where(
      and(
        eq(dailyCheckins.userId, userId),
        gte(dailyCheckins.date, cycle.startsOn),
        lte(dailyCheckins.date, cycle.endsOn),
      ),
    )
    .orderBy(asc(dailyCheckins.date));

  const setsByLog = groupBy(setRows, (row) => row.exerciseLogId);
  const logsBySession = groupBy(logRows, (row) => row.sessionId);
  const groupsByDay = groupBy(groups, (row) => row.workoutDayId);
  const plannedByDay = groupBy(planned, (row) => row.workoutDayId);

  const metrics: ReviewCycleInput = {
    startsOn: cycle.startsOn,
    endsOn: cycle.endsOn,
    timeZone,
    unit,
    days: days.map((day): ReviewDayInput => ({
      id: day.id,
      dayOffset: day.dayOffset,
      isRest: day.isRest,
      estimatedMinutes: day.estimatedMinutes,
      plannedExercises: (plannedByDay.get(day.id) ?? []).map(
        (row): ReviewPlannedExerciseInput => ({
          id: row.id,
          exerciseId: row.exerciseId,
          position: row.position,
          name: row.name,
          modality: row.modality as ExerciseModality,
          assisted: row.assisted,
          targetMuscleSlugs: facts.get(row.exerciseId)?.targetMuscleSlugs ?? [],
          targets: engineTargets(row),
          plannedSets: readPlannedSets(row.plannedSets),
        }),
      ),
    })),
    sessions: sessionRows.map((session): ReviewSessionInput => ({
      id: session.id,
      workoutDayId: session.workoutDayId,
      status: session.status,
      startedAt: session.startedAt,
      completedAt: session.completedAt,
      startContext: session.startContext,
      exerciseLogs: (logsBySession.get(session.id) ?? []).map(
        (log): ReviewExerciseLogInput => ({
          id: log.id,
          plannedExerciseId: log.plannedExerciseId,
          exerciseId: log.exerciseId,
          substituted: log.substituted,
          painFlag: log.painFlag,
          targetSnapshot: log.targetSnapshot,
          sets: (setsByLog.get(log.id) ?? []).map((row): ReviewSetInput => ({
            setNumber: row.setNumber,
            side: row.side,
            isWarmup: row.isWarmup,
            completed: row.completed,
            loadKg: row.loadKg,
            addedLoadKg: row.addedLoadKg,
            assistedLoadKg: row.assistedLoadKg,
            reps: row.reps,
            durationSeconds: row.durationSeconds,
            rir: row.rir,
            rpe: row.rpe === null ? null : Number(row.rpe),
          })),
        }),
      ),
    })),
    checkins: checkinRows.map((row): ReviewCheckinInput => ({
      date: row.date,
      soreness: row.soreness,
    })),
    records: await countRecordsInWindow(userId, window, timeZone, tx),
  };

  const structure: ReviewCycleStructure = {
    cycleId: cycle.id,
    title: cycle.goal,
    startsOn: cycle.startsOn,
    unit,
    days: days.map((day): ReviewCycleDay => ({
      workoutDayId: day.id,
      dayIndex: day.dayOffset,
      name: day.name,
      isRest: day.isRest,
      estimatedMinutes: day.estimatedMinutes,
      groups: (groupsByDay.get(day.id) ?? []).map((group): ReviewCycleGroup => ({
        id: group.id,
        kind: group.kind,
        label: group.label,
        rounds: group.rounds,
        restSecondsAfter: group.restSecondsAfter,
      })),
      exercises: (plannedByDay.get(day.id) ?? []).map((row): ReviewPlannedExercise => ({
        plannedExerciseId: row.id,
        exerciseId: row.exerciseId,
        name: row.name,
        modality: row.modality,
        assisted: row.assisted,
        groupId: row.groupId,
        plannedSets: readPlannedSets(row.plannedSets),
        sets: row.sets,
        repMin: row.repMin,
        repMax: row.repMax,
        targetLoad: loadFromText(row.targetLoadKg, unit),
        targetDurationSeconds: row.targetDurationSeconds,
        targetRir: row.targetRir,
        targetRpe: row.targetRpe === null ? null : Number(row.targetRpe),
        restSeconds: row.restSeconds,
        progressionStrategy: row.progressionStrategy,
        progressionConfig: row.progressionConfig,
      })),
    })),
  };

  const plannedExerciseIds = [...new Set(planned.map((row) => row.exerciseId))];

  return {
    cycle,
    timeZone,
    unit,
    metrics,
    structure,
    dayCompletions: dayCompletionsOf(metrics),
    sorenessAverage: sorenessAverageOf(metrics),
    patternSlugs: await findPatternSlugs(plannedExerciseIds, tx),
    tenureCycles: await findTenureCycles(
      { userId, cycleId, startsOn: cycle.startsOn, exerciseIds: plannedExerciseIds },
      tx,
    ),
  };
}

/**
 * The run of consecutive cycles ending at this one that planned each exercise.
 *
 * Counted over the user's own cycles in date order, archived ones excluded: a
 * cycle the user reset was abandoned rather than trained, and counting it would
 * age an exercise for a fortnight nobody did.
 *
 * The reviewed cycle itself counts as one, so an accessory in its first
 * fortnight reads as one rather than as zero — the number is answering "how
 * many cycles has this been in my plan", which the review then says out loud.
 */
async function findTenureCycles(
  input: {
    userId: string;
    cycleId: string;
    startsOn: string;
    exerciseIds: readonly string[];
  },
  tx: TransactionRunner,
): Promise<Map<string, number>> {
  const tenure = new Map(input.exerciseIds.map((exerciseId) => [exerciseId, 1]));
  if (input.exerciseIds.length === 0) return tenure;

  const rows = await tx
    .select({
      cycleId: trainingCycles.id,
      startsOn: trainingCycles.startsOn,
      exerciseId: plannedExercises.exerciseId,
    })
    .from(plannedExercises)
    .innerJoin(workoutDays, eq(workoutDays.id, plannedExercises.workoutDayId))
    .innerJoin(trainingCycles, eq(trainingCycles.id, workoutDays.cycleId))
    .where(
      and(
        eq(trainingCycles.userId, input.userId),
        lt(trainingCycles.startsOn, input.startsOn),
        ne(trainingCycles.status, "archived"),
        inArray(plannedExercises.exerciseId, [...input.exerciseIds]),
      ),
    );

  /*
   * Newest first, and by id after the date so two cycles starting on one day
   * still yield one order — the walk below stops at the first cycle that did
   * not plan an exercise, and an unstable order would stop it in a different
   * place each time the review was computed.
   */
  const earlier = [...groupBy(rows, (row) => row.cycleId).entries()]
    .map(([cycleId, cycleRows]) => ({
      cycleId,
      startsOn: cycleRows[0]?.startsOn ?? "",
      exerciseIds: new Set(cycleRows.map((row) => row.exerciseId)),
    }))
    .sort(
      (a, b) =>
        b.startsOn.localeCompare(a.startsOn) || b.cycleId.localeCompare(a.cycleId),
    );

  const running = new Set(input.exerciseIds);
  for (const cycle of earlier) {
    for (const exerciseId of [...running]) {
      if (!cycle.exerciseIds.has(exerciseId)) {
        running.delete(exerciseId);
        continue;
      }
      tenure.set(exerciseId, (tenure.get(exerciseId) ?? 1) + 1);
    }
    if (running.size === 0) break;
  }

  return tenure;
}

/**
 * The plan as the progression engine reads it, exactly as the logger's own
 * prescription reads it (`workout-prescriptions.ts`).
 *
 * A uniform set sequence is the same target written out per set, so its own
 * numbers are the target. A sequence with warm-ups or varying targets
 * progresses by hand (PROGRESSION_ENGINE.md), and reporting it as `manual`
 * here is what makes the review say "progression is off" for it rather than
 * offering a move the draft would then refuse to apply.
 */
function engineTargets(row: {
  sets: number | null;
  plannedSets: unknown;
  repMin: number | null;
  repMax: number | null;
  targetDurationSeconds: number | null;
  progressionStrategy: string;
  progressionConfig: unknown;
}): ReviewPlannedExerciseInput["targets"] {
  const sequence = readPlannedSets(row.plannedSets);
  const manual = needsManualSetProgression(sequence);
  const uniform = manual ? undefined : sequence?.items[0];

  return {
    sets: row.sets,
    repMin: uniform?.reps ?? row.repMin,
    repMax: uniform?.reps ?? row.repMax,
    targetDurationSeconds: uniform?.durationSeconds ?? row.targetDurationSeconds,
    progressionStrategy: manual ? "manual" : row.progressionStrategy,
    progressionConfig: row.progressionConfig,
  };
}

/**
 * What each workout day actually cost, for the actions that move or shorten it.
 *
 * Wall clock from start to finish, which is what the user experienced; a day
 * trained twice contributes both sessions to the mean.
 *
 * A session that accepted a time budget is counted as trained but contributes
 * no minutes: it is short because the user asked it to be, and a mean that
 * mixed the two would read a deliberate 25-minute version as evidence that the
 * day is comfortably inside its estimate.
 */
function dayCompletionsOf(input: ReviewCycleInput): ReviewDayCompletion[] {
  const minutes = new Map<string, number[]>();
  const counts = new Map<string, number>();
  const shortened = new Map<string, number>();

  for (const session of completedSessionsInWindow(input)) {
    const dayId = session.workoutDayId;
    if (dayId === null) continue;
    counts.set(dayId, (counts.get(dayId) ?? 0) + 1);
    if (timeBudgetOf(readSessionStartContext(session.startContext))) {
      shortened.set(dayId, (shortened.get(dayId) ?? 0) + 1);
      continue;
    }
    if (session.completedAt === null) continue;
    const spent =
      (Date.parse(instantOf(session.completedAt)) -
        Date.parse(instantOf(session.startedAt))) /
      60_000;
    if (spent < 0) continue;
    minutes.set(dayId, [...(minutes.get(dayId) ?? []), spent]);
  }

  return input.days.map((day) => {
    const spent = minutes.get(day.id) ?? [];
    return {
      workoutDayId: day.id,
      completedSessions: counts.get(day.id) ?? 0,
      timeBudgetSessions: shortened.get(day.id) ?? 0,
      averageActualMinutes:
        spent.length === 0
          ? null
          : spent.reduce((sum, value) => sum + value, 0) / spent.length,
    };
  });
}

function sorenessAverageOf(input: ReviewCycleInput): number | null {
  const rated = checkinsInWindow(input).flatMap((checkin) =>
    checkin.soreness === null ? [] : [checkin.soreness],
  );
  if (rated.length === 0) return null;
  return rated.reduce((sum, value) => sum + value, 0) / rated.length;
}

/**
 * Personal records standing inside the window.
 *
 * `personal_records` holds the current best per category, so a record later
 * beaten is not counted — the row that replaced it carries its own date. The
 * coarse timestamp bound keeps the scan small; which local day an instant fell
 * on is decided in the review's own zone, like every other date it reports.
 */
async function countRecordsInWindow(
  userId: string,
  window: { startsOn: string; endsOn: string },
  timeZone: string,
  tx: TransactionRunner,
): Promise<number> {
  const rows = await tx
    .select({ achievedAt: personalRecords.achievedAt })
    .from(personalRecords)
    .where(
      and(
        eq(personalRecords.userId, userId),
        // A day either side of the window covers every zone offset.
        gte(personalRecords.achievedAt, dayBoundary(window.startsOn, -1)),
        lte(personalRecords.achievedAt, dayBoundary(window.endsOn, 2)),
      ),
    );

  return rows.filter((row) =>
    isWithinWindow(localDateOf(row.achievedAt, timeZone), window),
  ).length;
}

function dayBoundary(date: string, offsetDays: number): Date {
  const boundary = new Date(`${date}T00:00:00.000Z`);
  boundary.setUTCDate(boundary.getUTCDate() + offsetDays);
  return boundary;
}

function groupBy<T, K>(rows: readonly T[], key: (row: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const row of rows) {
    const bucket = out.get(key(row));
    if (bucket) bucket.push(row);
    else out.set(key(row), [row]);
  }
  return out;
}
