import "server-only";
import type { PlannedSets } from "@/domain/workouts/planned-set-prescription";
import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";

import { db, type TransactionRunner } from "@/server/db/client";
import {
  exerciseGroups,
  plannedExercises,
  trainingCycles,
  workoutDays,
} from "@/server/db/schema";

/**
 * Reads of the plan (DATA_MODEL.md "training cycles & planning").
 *
 * Explicit selects rather than the relational query API, matching every other
 * repository here: the column list is the contract the offline snapshot is
 * built from, and spelling it out is what makes an accidental change to that
 * contract visible in a diff.
 */

export type ActiveCycle = {
  id: string;
  revision: number;
  startsOn: string;
  endsOn: string;
  goal: string | null;
  source: "manual" | "deterministic" | "ai";
};

/** A plan that was built and saved but never started. */
export type DraftCycle = {
  id: string;
  startsOn: string;
  endsOn: string;
  goal: string | null;
  /** Days written for the cycle, rest days included, as the plan list counts them. */
  dayCount: number;
};

export type PlannedDay = {
  id: string;
  dayOffset: number;
  name: string | null;
  isRest: boolean;
  estimatedMinutes: number | null;
  notes: string | null;
};

export type PlannedExerciseRow = {
  sourceType?: "established" | "progression" | "inspiration" | "refresh" | undefined;
  plannedSets?: PlannedSets | null | undefined;
  id: string;
  exerciseId: string;
  position: number;
  groupId: string | null;
  groupPosition: number | null;
  sets: number | null;
  repMin: number | null;
  repMax: number | null;
  targetLoadKg: string | null;
  /**
   * Whose number `targetLoadKg` is: a user's or Kai's own choice outranks the
   * engine, a seeded one is the engine's own answer written ahead of time, and
   * null is a load nobody vouched for (a hand-built plan, a review's carry-over).
   */
  targetLoadSource?:
    (typeof plannedExercises.targetLoadSource.enumValues)[number] | null | undefined;
  targetRir: number | null;
  targetRpe: string | null;
  targetDurationSeconds: number | null;
  targetDistanceM: string | null;
  targetAssistedLoadKg: string | null;
  restSeconds: number | null;
  progressionStrategy: string;
  note: string | null;
};

export type ExerciseGroupRow = {
  id: string;
  kind: "normal" | "superset" | "circuit";
  label: string | null;
  rounds: number | null;
  restSecondsAfter: number | null;
  position: number;
};

/** The user's live cycle, or undefined when they have none. */
export async function findActiveCycle(
  userId: string,
  tx: TransactionRunner = db,
): Promise<ActiveCycle | undefined> {
  const [row] = await tx
    .select({
      id: trainingCycles.id,
      revision: trainingCycles.revision,
      startsOn: trainingCycles.startsOn,
      endsOn: trainingCycles.endsOn,
      goal: trainingCycles.goal,
      source: trainingCycles.source,
    })
    .from(trainingCycles)
    .where(and(eq(trainingCycles.userId, userId), eq(trainingCycles.status, "active")))
    .limit(1);

  return row;
}

/**
 * The user's newest draft, or undefined when they have none. A user can hold
 * several (a regenerated plan replaces its draft, a manual one is separate), so
 * the one most recently written is the one Today offers to start.
 */
export async function findLatestDraftCycle(
  userId: string,
  tx: TransactionRunner = db,
): Promise<DraftCycle | undefined> {
  const [row] = await tx
    .select({
      id: trainingCycles.id,
      startsOn: trainingCycles.startsOn,
      endsOn: trainingCycles.endsOn,
      goal: trainingCycles.goal,
      // Table names are spelled out for the reason `listCycles` spells them: a
      // column reference renders bare inside a raw subquery.
      dayCount: sql<number>`(
        select count(*)::int from "workout_days" wd
        where wd."cycle_id" = "training_cycles"."id"
      )`,
    })
    .from(trainingCycles)
    .where(and(eq(trainingCycles.userId, userId), eq(trainingCycles.status, "draft")))
    .orderBy(desc(trainingCycles.createdAt), desc(trainingCycles.id))
    .limit(1);

  return row;
}

/** Whether the user has a plan behind this one: one that was ended, reset away or finished. */
export async function hasEarlierCycle(
  userId: string,
  cycleId: string,
  tx: TransactionRunner = db,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: trainingCycles.id })
    .from(trainingCycles)
    .where(
      and(
        eq(trainingCycles.userId, userId),
        ne(trainingCycles.id, cycleId),
        inArray(trainingCycles.status, ["archived", "completed"]),
      ),
    )
    .limit(1);

  return row !== undefined;
}

export async function findWorkoutDay(
  cycleId: string,
  dayOffset: number,
  tx: TransactionRunner = db,
): Promise<PlannedDay | undefined> {
  const [row] = await tx
    .select({
      id: workoutDays.id,
      dayOffset: workoutDays.dayOffset,
      name: workoutDays.name,
      isRest: workoutDays.isRest,
      estimatedMinutes: workoutDays.estimatedMinutes,
      notes: workoutDays.notes,
    })
    .from(workoutDays)
    .where(and(eq(workoutDays.cycleId, cycleId), eq(workoutDays.dayOffset, dayOffset)))
    .limit(1);

  return row;
}

/** A day's planned exercises, in the order they are meant to be performed. */
export async function findPlannedExercises(
  workoutDayId: string,
  tx: TransactionRunner = db,
): Promise<PlannedExerciseRow[]> {
  return (
    tx
      .select({
        id: plannedExercises.id,
        exerciseId: plannedExercises.exerciseId,
        position: plannedExercises.position,
        groupId: plannedExercises.groupId,
        groupPosition: plannedExercises.groupPosition,
        sets: plannedExercises.sets,
        plannedSets: plannedExercises.plannedSets,
        repMin: plannedExercises.repMin,
        repMax: plannedExercises.repMax,
        targetLoadKg: plannedExercises.targetLoadKg,
        targetLoadSource: plannedExercises.targetLoadSource,
        targetRir: plannedExercises.targetRir,
        targetRpe: plannedExercises.targetRpe,
        targetDurationSeconds: plannedExercises.targetDurationSeconds,
        targetDistanceM: plannedExercises.targetDistanceM,
        targetAssistedLoadKg: plannedExercises.targetAssistedLoadKg,
        restSeconds: plannedExercises.restSeconds,
        progressionStrategy: plannedExercises.progressionStrategy,
        sourceType: plannedExercises.sourceType,
        note: plannedExercises.note,
      })
      .from(plannedExercises)
      .where(eq(plannedExercises.workoutDayId, workoutDayId))
      // The id tiebreak keeps two exercises sharing a position from swapping
      // places between requests, which in a snapshot means the offline order
      // silently disagreeing with the online one.
      .orderBy(asc(plannedExercises.position), asc(plannedExercises.id))
  );
}

/**
 * A day's groups. Carried in the snapshot because a superset's rest fires after
 * the last exercise in the group, and that grouping has to be known offline.
 */
/**
 * `progression_config` for a set of planned exercises, keyed by id.
 *
 * Kept out of `PlannedExerciseRow` on purpose: that row is the offline
 * snapshot's contract, and the config is an input the server consumes to
 * compute a prescription — the device never needs the raw jsonb.
 */
export async function findPlannedExerciseProgressionConfigs(
  ids: string[],
  tx: TransactionRunner = db,
): Promise<Map<string, unknown>> {
  if (ids.length === 0) return new Map();

  const rows = await tx
    .select({
      id: plannedExercises.id,
      progressionConfig: plannedExercises.progressionConfig,
    })
    .from(plannedExercises)
    .where(inArray(plannedExercises.id, ids));

  return new Map(rows.map((row) => [row.id, row.progressionConfig]));
}

export async function findExerciseGroups(
  workoutDayId: string,
  tx: TransactionRunner = db,
): Promise<ExerciseGroupRow[]> {
  return tx
    .select({
      id: exerciseGroups.id,
      kind: exerciseGroups.kind,
      label: exerciseGroups.label,
      rounds: exerciseGroups.rounds,
      restSecondsAfter: exerciseGroups.restSecondsAfter,
      position: exerciseGroups.position,
    })
    .from(exerciseGroups)
    .where(eq(exerciseGroups.workoutDayId, workoutDayId))
    .orderBy(asc(exerciseGroups.position), asc(exerciseGroups.id));
}
