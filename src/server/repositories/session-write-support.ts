import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";

import { readExerciseTargetSnapshot } from "@/domain/workouts/exercise-target-snapshot";
import type { TransactionRunner } from "@/server/db/client";
import {
  exerciseLogs,
  exercises,
  plannedExercises,
  setLogs,
  workoutSessions,
} from "@/server/db/schema";
import {
  clearsLoad,
  type REPEAT_NOT_CONFIRMED_CODE,
  type SESSION_ALREADY_ACTIVE_CODE,
  type SetMeasurementCorrection,
} from "@/lib/workouts/operations";
import { cycleRevisions } from "@/server/db/schema/cycle-revisions";
import { visibleExercisesFor } from "@/server/repositories/exercises";

/**
 * What every session-tree write shares: the result shapes, the lookups that
 * resolve an owner-scoped row, and the locks taken before a mutation.
 */

export type ApplyFailure = {
  ok: false;
  /** Maps to 404 and 409 respectively at the Route Handler boundary. */
  reason: "not_found" | "conflict";
  message: string;
  /** A conflict the client can act on, named so it need not read the message. */
  code?: typeof REPEAT_NOT_CONFIRMED_CODE | typeof SESSION_ALREADY_ACTIVE_CODE;
};

export type Applied<T> = { ok: true; detail: T } | ApplyFailure;

export const notFound = (message: string): ApplyFailure => ({
  ok: false,
  reason: "not_found",
  message,
});

export const conflict = (message: string): ApplyFailure => ({
  ok: false,
  reason: "conflict",
  message,
});

/**
 * A moment the server can stand behind: never later than now.
 *
 * A phone's clock can run ahead, by minutes or by a wrong time zone, and a
 * workout started offline days ago is far in the past and always true. Only a
 * time in the future is pulled back, because start and tick times decide where
 * a workout and its sets rank in history. Refusing instead would park the
 * whole queue behind the start, and the stamp is frozen in the queued payload,
 * so nothing on the phone could repair it.
 */
export function notAfter(requested: Date, now: Date = new Date()): Date {
  return requested.getTime() > now.getTime() ? now : requested;
}

/**
 * Turns wire numbers into the strings a `numeric` column takes.
 *
 * The bounds that keep these inside each column's precision are enforced by the
 * Zod schema at the boundary, so an overflow cannot reach this far.
 */
function numeric(value: number | null | undefined): string | null | undefined {
  return value === undefined || value === null ? value : String(value);
}

/**
 * The measurement columns of a set row, as a partial update.
 *
 * Typed against the table's own insert type rather than a loose record, so a
 * mistyped column name fails the typecheck instead of silently dropping a
 * number the user actually logged.
 *
 * A `null` measurement survives into the update and clears the column: the
 * lifter emptied that cell on a stored set. An absent one is dropped, so the
 * stored value stands. Every measurement column is nullable, so a clear needs
 * no migration.
 */
export function measurementValues(
  payload: SetMeasurementCorrection,
): Partial<SetLogValues> {
  return stripUndefined({
    loadKg: numeric(payload.loadKg),
    addedLoadKg: numeric(payload.addedLoadKg),
    assistedLoadKg: numeric(payload.assistedLoadKg),
    bodyweightKg: numeric(payload.bodyweightKg),
    reps: payload.reps,
    durationSeconds: payload.durationSeconds,
    distanceM: numeric(payload.distanceM),
    speedKmh: numeric(payload.speedKmh),
    inclinePct: numeric(payload.inclinePct),
    rir: payload.rir,
    rpe: numeric(payload.rpe),
    effortScale: payload.effortScale,
    entryUnit: payload.entryUnit ?? (clearsLoad(payload) ? null : undefined),
  });
}

/** Switching effort scales replaces the prior scale rather than combining them. */
export function opposingEffortValue(
  payload: SetMeasurementCorrection,
): Partial<SetLogValues> {
  if (payload.effortScale === "rir") return { rpe: null };
  if (payload.effortScale === "rpe") return { rir: null };
  return {};
}

type SetLogValues = typeof setLogs.$inferInsert;

/** Drops absent keys so a partial update never writes a null it was not given. */
export function stripUndefined<T extends object>(values: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

/** Set-log ids the caller owns, as a subquery for an UPDATE or DELETE. */
export function ownedSetLog(tx: TransactionRunner, setLogId: string, userId: string) {
  return tx
    .select({ id: setLogs.id })
    .from(setLogs)
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .where(and(eq(setLogs.id, setLogId), eq(workoutSessions.userId, userId)));
}

/** Exercise-log ids the caller owns. */
export function ownedExerciseLog(
  tx: TransactionRunner,
  exerciseLogId: string,
  userId: string,
) {
  return tx
    .select({ id: exerciseLogs.id })
    .from(exerciseLogs)
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .where(and(eq(exerciseLogs.id, exerciseLogId), eq(workoutSessions.userId, userId)));
}

type LockedSession = { ok: true; sessionId: string } | ApplyFailure;

/**
 * Serializes every session-tree mutation on the owning session row.
 *
 * Child rows live in separate tables, so status predicates on their writes do
 * not serialize against a concurrent finish. Locking the parent first gives
 * every operation the same order and makes terminal state irreversible.
 */
export async function lockOwnedActiveSession(
  tx: TransactionRunner,
  userId: string,
  sessionId: string,
): Promise<LockedSession> {
  const [session] = await tx
    .select({ id: workoutSessions.id, status: workoutSessions.status })
    .from(workoutSessions)
    .where(and(eq(workoutSessions.id, sessionId), eq(workoutSessions.userId, userId)))
    .for("update")
    .limit(1);

  if (!session) return notFound("That workout session does not exist.");
  if (session.status !== "active") {
    return conflict("That workout session is already finalized.");
  }

  return { ok: true, sessionId: session.id };
}

type SetContext = {
  sessionId: string;
  exerciseId: string;
  targetAssistedLoadKg: string | null;
  side: "both" | "left" | "right";
};

async function originalAssistedTarget(
  tx: TransactionRunner,
  row: {
    cycleId: string | null;
    originalPlanRevision: number | null;
    plannedExerciseId: string | null;
    exerciseId: string;
    targetAssistedLoadKg: string | null;
    targetSnapshot?: unknown;
    setNumber?: number;
    side?: string;
  },
): Promise<string | null> {
  const target = readExerciseTargetSnapshot(row.targetSnapshot);
  if (target) {
    const set =
      target.sets.find(
        (set) => set.setNumber === row.setNumber && set.side === row.side,
      ) ?? target.sets.find((set) => !set.isWarmup);
    return set?.values.assistedLoadKg == null
      ? null
      : String(set.values.assistedLoadKg);
  }
  if (!row.cycleId || row.originalPlanRevision === null || !row.plannedExerciseId)
    return row.targetAssistedLoadKg;
  const [revision] = await tx
    .select({ snapshot: cycleRevisions.snapshot })
    .from(cycleRevisions)
    .where(
      and(
        eq(cycleRevisions.cycleId, row.cycleId),
        eq(cycleRevisions.revision, row.originalPlanRevision),
      ),
    )
    .limit(1);
  const original = revision?.snapshot.plannedExercises.find(
    (planned) =>
      planned.id === row.plannedExerciseId && planned.exerciseId === row.exerciseId,
  );
  return original ? original.targetAssistedLoadKg : row.targetAssistedLoadKg;
}

export async function findOwnedSetContext(
  tx: TransactionRunner,
  setLogId: string,
  userId: string,
): Promise<SetContext | undefined> {
  const [row] = await tx
    .select({
      sessionId: workoutSessions.id,
      cycleId: workoutSessions.cycleId,
      originalPlanRevision: workoutSessions.originalPlanRevision,
      plannedExerciseId: exerciseLogs.plannedExerciseId,
      exerciseId: exerciseLogs.exerciseId,
      targetAssistedLoadKg: plannedExercises.targetAssistedLoadKg,
      targetSnapshot: exerciseLogs.targetSnapshot,
      side: setLogs.side,
      setNumber: setLogs.setNumber,
    })
    .from(setLogs)
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .leftJoin(plannedExercises, eq(plannedExercises.id, exerciseLogs.plannedExerciseId))
    .where(and(eq(setLogs.id, setLogId), eq(workoutSessions.userId, userId)))
    .limit(1);

  return row
    ? { ...row, targetAssistedLoadKg: await originalAssistedTarget(tx, row) }
    : undefined;
}

type ExerciseLogContext = {
  sessionId: string;
  exerciseId: string;
  targetAssistedLoadKg: string | null;
};

export async function findOwnedExerciseLogContext(
  tx: TransactionRunner,
  exerciseLogId: string,
  userId: string,
): Promise<ExerciseLogContext | undefined> {
  const [row] = await tx
    .select({
      sessionId: workoutSessions.id,
      cycleId: workoutSessions.cycleId,
      originalPlanRevision: workoutSessions.originalPlanRevision,
      plannedExerciseId: exerciseLogs.plannedExerciseId,
      exerciseId: exerciseLogs.exerciseId,
      targetAssistedLoadKg: plannedExercises.targetAssistedLoadKg,
      targetSnapshot: exerciseLogs.targetSnapshot,
    })
    .from(exerciseLogs)
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .leftJoin(plannedExercises, eq(plannedExercises.id, exerciseLogs.plannedExerciseId))
    .where(and(eq(exerciseLogs.id, exerciseLogId), eq(workoutSessions.userId, userId)))
    .limit(1);

  return row
    ? { ...row, targetAssistedLoadKg: await originalAssistedTarget(tx, row) }
    : undefined;
}

type ExerciseRow = typeof exercises.$inferSelect;

export type LockedCanonicalExercise = {
  id: string;
  active: boolean;
  name: string;
  slug: string;
  modality: ExerciseRow["modality"];
  laterality: ExerciseRow["laterality"];
  /** Whether a set of it records assistance, never a load. */
  assisted: boolean;
};

/**
 * Locks canonical reference rows in one stable order after the session lock.
 *
 * Only exercises the user may see come back, so another person's private
 * exercise reads as missing here exactly as a deleted one does.
 */
export async function lockCanonicalExercises(
  tx: TransactionRunner,
  userId: string,
  exerciseIds: string[],
): Promise<Map<string, LockedCanonicalExercise>> {
  const ids = [...new Set(exerciseIds)].sort();
  if (ids.length === 0) return new Map();

  const rows = await tx
    .select({
      id: exercises.id,
      active: exercises.active,
      name: exercises.name,
      slug: exercises.slug,
      modality: exercises.modality,
      laterality: exercises.laterality,
      assisted: exercises.assisted,
    })
    .from(exercises)
    .where(and(inArray(exercises.id, ids), visibleExercisesFor(userId)))
    .for("share")
    .orderBy(asc(exercises.id));

  return new Map(rows.map((row) => [row.id, row]));
}
