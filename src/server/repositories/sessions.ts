import "server-only";
import { and, asc, count, eq, gte, inArray, lte, sql } from "drizzle-orm";

import { db, type TransactionRunner } from "@/server/db/client";
import { isUniqueViolation } from "@/server/db/errors";
import {
  bodyweightEntries,
  dailyCheckins,
  exerciseLogs,
  exercises,
  plannedExercises,
  setLogs,
  trainingCycles,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import type { OperationOf, SetMeasurements } from "@/lib/workouts/operations";
import {
  activeBaselineRevision,
  plannedDate,
} from "@/server/repositories/cycle-revisions";
import {
  cycleRevisions,
  type CycleRevisionSnapshot,
} from "@/server/db/schema/cycle-revisions";
import { refreshSessionRecords } from "@/server/services/records";
import { upsertPerformed } from "@/server/repositories/user-exercise-preferences";
import {
  expectedPlannedSetRows,
  validatePlannedTargets,
  validateSetPayload,
} from "@/server/services/workout-domain-validation";

/**
 * Every write the offline queue can make (docs/OFFLINE_SYNC.md §2).
 *
 * Two rules hold throughout.
 *
 * Ownership scopes every lookup and is repeated on every write. Session-tree
 * writes first resolve an owner-scoped child, then lock its owner-scoped parent
 * row and keep the final statement scoped as defense in depth. Cross-user and
 * absent identifiers are deliberately indistinguishable.
 *
 * The client owns the ids. `workout_sessions`, `exercise_logs` and `set_logs`
 * all carry client UUIDv7s (DATA_MODEL.md), because a workout begun in airplane
 * mode already refers to ids that no server has seen.
 */

export type ApplyFailure = {
  ok: false;
  /** Maps to 404 and 409 respectively at the Route Handler boundary. */
  reason: "not_found" | "conflict";
  message: string;
};

export type Applied<T> = { ok: true; detail: T } | ApplyFailure;

const notFound = (message: string): ApplyFailure => ({
  ok: false,
  reason: "not_found",
  message,
});

const conflict = (message: string): ApplyFailure => ({
  ok: false,
  reason: "conflict",
  message,
});

/**
 * Turns wire numbers into the strings a `numeric` column takes.
 *
 * The bounds that keep these inside each column's precision are enforced by the
 * Zod schema at the boundary, so an overflow cannot reach this far.
 */
function numeric(value: number | undefined): string | undefined {
  return value === undefined ? undefined : String(value);
}

/**
 * The measurement columns of a set row, as a partial update.
 *
 * Typed against the table's own insert type rather than a loose record, so a
 * mistyped column name fails the typecheck instead of silently dropping a
 * number the user actually logged.
 */
function measurementValues(payload: SetMeasurements): Partial<SetLogValues> {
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
    entryUnit: payload.entryUnit,
  });
}

/** Switching effort scales replaces the prior scale rather than combining them. */
function opposingEffortValue(payload: SetMeasurements): Partial<SetLogValues> {
  if (payload.effortScale === "rir") return { rpe: null };
  if (payload.effortScale === "rpe") return { rir: null };
  return {};
}

type SetLogValues = typeof setLogs.$inferInsert;

/** Drops absent keys so a partial update never writes a null it was not given. */
function stripUndefined<T extends object>(values: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

/** Set-log ids the caller owns, as a subquery for an UPDATE or DELETE. */
function ownedSetLog(tx: TransactionRunner, setLogId: string, userId: string) {
  return tx
    .select({ id: setLogs.id })
    .from(setLogs)
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .where(and(eq(setLogs.id, setLogId), eq(workoutSessions.userId, userId)));
}

/** Exercise-log ids the caller owns. */
function ownedExerciseLog(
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
async function lockOwnedActiveSession(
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
  },
): Promise<string | null> {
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

async function findOwnedSetContext(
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
      side: setLogs.side,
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

async function findOwnedExerciseLogContext(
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

type LockedCanonicalExercise = {
  id: string;
  active: boolean;
  name: string;
  slug: string;
  modality: ExerciseRow["modality"];
  laterality: ExerciseRow["laterality"];
};

/** Locks canonical reference rows in one stable order after the session lock. */
async function lockCanonicalExercises(
  tx: TransactionRunner,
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
    })
    .from(exercises)
    .where(inArray(exercises.id, ids))
    .for("share")
    .orderBy(asc(exercises.id));

  return new Map(rows.map((row) => [row.id, row]));
}

type HistoricalPlannedRow = typeof plannedExercises.$inferSelect &
  Pick<LockedCanonicalExercise, "active" | "modality" | "laterality">;

async function resolveHistoricalPlannedRows(
  tx: TransactionRunner,
  snapshot: CycleRevisionSnapshot,
  dayId: string,
): Promise<Applied<HistoricalPlannedRow[]>> {
  if (!snapshot.exerciseMetadata)
    return conflict(
      "The saved plan lacks original exercise metadata. Keep this workout queued for reconciliation.",
    );
  const planned = snapshot.plannedExercises.filter((row) => row.workoutDayId === dayId);
  const ids = planned.map((row) => row.id);
  const retained =
    ids.length === 0
      ? []
      : await tx
          .select({
            id: plannedExercises.id,
            workoutDayId: plannedExercises.workoutDayId,
            exerciseId: plannedExercises.exerciseId,
          })
          .from(plannedExercises)
          .where(inArray(plannedExercises.id, ids))
          .orderBy(asc(plannedExercises.id))
          .for("share");
  const canonical = await lockCanonicalExercises(
    tx,
    planned.map((row) => row.exerciseId),
  );
  const rows: HistoricalPlannedRow[] = [];
  for (const row of planned) {
    const live = retained.find((candidate) => candidate.id === row.id);
    const exercise = canonical.get(row.exerciseId);
    const original = snapshot.exerciseMetadata.find(
      (candidate) => candidate.id === row.exerciseId,
    );
    if (
      !live ||
      live.workoutDayId !== dayId ||
      live.exerciseId !== row.exerciseId ||
      !exercise ||
      !original ||
      !exercise.active ||
      exercise.modality !== original.modality ||
      exercise.laterality !== original.laterality
    ) {
      return conflict(
        "The original exercise identities are no longer compatible. Keep this workout queued for reconciliation.",
      );
    }
    rows.push({
      ...row,
      active: exercise.active,
      modality: exercise.modality,
      laterality: exercise.laterality,
    });
  }
  return { ok: true, detail: rows };
}

async function validateStartSession(
  tx: TransactionRunner,
  userId: string,
  operation: OperationOf<"start_session">,
  historical?: CycleRevisionSnapshot,
): Promise<ApplyFailure | null> {
  const { payload } = operation;
  if (
    historical &&
    (historical.cycle.status !== "active" ||
      historical.cycle.id !== payload.cycleId ||
      historical.cycle.userId !== userId ||
      !payload.workoutDayId)
  ) {
    return conflict("The original active plan cannot be verified.");
  }
  const exerciseLogIds = new Set<string>();
  const setLogIds = new Set<string>();
  const positions = new Set<number>();

  for (const log of payload.exerciseLogs) {
    if (exerciseLogIds.has(log.id) || positions.has(log.position)) {
      return conflict("The workout contains duplicate exercise rows.");
    }
    exerciseLogIds.add(log.id);
    positions.add(log.position);

    for (const set of log.setLogs) {
      if (setLogIds.has(set.id)) {
        return conflict("The workout contains duplicate set rows.");
      }
      setLogIds.add(set.id);
    }
  }

  if ((payload.cycleId == null) !== (payload.workoutDayId == null)) {
    if (payload.cycleId) {
      const [cycle] = await tx
        .select({ id: trainingCycles.id })
        .from(trainingCycles)
        .where(
          and(
            eq(trainingCycles.id, payload.cycleId),
            eq(trainingCycles.userId, userId),
          ),
        )
        .limit(1);
      if (!cycle) return notFound("That training cycle does not exist.");
    }

    if (payload.workoutDayId) {
      const [day] = await tx
        .select({ id: workoutDays.id })
        .from(workoutDays)
        .innerJoin(trainingCycles, eq(trainingCycles.id, workoutDays.cycleId))
        .where(
          and(
            eq(workoutDays.id, payload.workoutDayId),
            eq(trainingCycles.userId, userId),
          ),
        )
        .limit(1);
      if (!day) return notFound("That workout day does not exist.");
    }

    return conflict("A planned workout must name both its cycle and day.");
  }

  if (payload.cycleId == null || payload.workoutDayId == null) {
    if (payload.planRevision !== undefined || payload.plannedFor !== undefined) {
      return conflict("An ad-hoc workout cannot claim planned provenance.");
    }
    if (payload.exerciseLogs.some((log) => log.plannedExerciseId != null)) {
      return conflict("An ad-hoc workout cannot claim planned exercise rows.");
    }

    const exerciseIds = [...new Set(payload.exerciseLogs.map((log) => log.exerciseId))];
    const canonical =
      exerciseIds.length === 0
        ? []
        : await tx
            .select({
              id: exercises.id,
              active: exercises.active,
              modality: exercises.modality,
              laterality: exercises.laterality,
            })
            .from(exercises)
            .where(inArray(exercises.id, exerciseIds))
            .for("share");

    if (canonical.length !== exerciseIds.length) {
      return notFound("That exercise does not exist.");
    }

    const byId = new Map(canonical.map((exercise) => [exercise.id, exercise]));
    for (const log of payload.exerciseLogs) {
      const exercise = byId.get(log.exerciseId);
      if (!exercise) return notFound("That exercise does not exist.");
      if (!exercise.active) return conflict("That exercise is no longer active.");

      for (const set of log.setLogs) {
        const error = validateSetPayload(exercise, {
          ...set,
          side: set.side ?? "both",
        });
        if (error) return conflict(error);
      }
    }

    return null;
  }

  const [cycle] = await tx
    .select({
      id: trainingCycles.id,
      status: trainingCycles.status,
      revision: trainingCycles.revision,
      startsOn: trainingCycles.startsOn,
    })
    .from(trainingCycles)
    .where(
      and(eq(trainingCycles.id, payload.cycleId), eq(trainingCycles.userId, userId)),
    )
    .for("update")
    .limit(1);

  if (!cycle) return notFound("That training cycle does not exist.");
  if (cycle.status !== "active" && !(historical && cycle.status === "archived")) {
    return conflict("Only the active cycle can start a planned workout.");
  }

  const [day] = await tx
    .select({
      id: workoutDays.id,
      isRest: workoutDays.isRest,
      dayOffset: workoutDays.dayOffset,
    })
    .from(workoutDays)
    .where(
      and(
        eq(workoutDays.id, payload.workoutDayId),
        eq(workoutDays.cycleId, payload.cycleId),
      ),
    )
    .limit(1);

  if (!day) return notFound("That workout day does not exist.");
  const originalDay = historical?.days.find(
    (row) => row.id === payload.workoutDayId && row.cycleId === cycle.id,
  );
  if (historical && !originalDay)
    return conflict("The original workout day cannot be verified.");
  if ((originalDay ?? day).isRest)
    return conflict("A rest day cannot start a planned workout.");
  const effectiveRevision = historical?.cycle.revision ?? cycle.revision;
  const effectiveDate =
    originalDay?.plannedFor ?? plannedDate(cycle.startsOn, day.dayOffset);
  if (
    (payload.planRevision !== undefined &&
      payload.planRevision !== effectiveRevision) ||
    (payload.plannedFor !== undefined && payload.plannedFor !== effectiveDate) ||
    (!historical &&
      (payload.planRevision === undefined || payload.plannedFor === undefined) &&
      cycle.revision !== (await activeBaselineRevision(tx, userId, cycle.id)))
  ) {
    return conflict(
      "The original workout plan has changed. Keep this workout queued for reconciliation.",
    );
  }
  const [alreadyCompleted] = await tx
    .select({ id: workoutSessions.id })
    .from(workoutSessions)
    .where(
      and(
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.cycleId, cycle.id),
        eq(workoutSessions.workoutDayId, day.id),
        eq(workoutSessions.status, "completed"),
        historical
          ? undefined
          : sql`${workoutSessions.originalPlanRevision} is not null and ${workoutSessions.originalPlanRevision} <> ${cycle.revision}`,
      ),
    )
    .limit(1);
  if (alreadyCompleted)
    return conflict("This workout was already completed on its original schedule.");

  const historicalRows = historical
    ? await resolveHistoricalPlannedRows(tx, historical, day.id)
    : undefined;
  if (historicalRows && !historicalRows.ok) return historicalRows;
  const planned = historicalRows?.ok
    ? historicalRows.detail
    : await tx
        .select({
          id: plannedExercises.id,
          exerciseId: plannedExercises.exerciseId,
          position: plannedExercises.position,
          sets: plannedExercises.sets,
          plannedSets: plannedExercises.plannedSets,
          repMin: plannedExercises.repMin,
          repMax: plannedExercises.repMax,
          targetLoadKg: plannedExercises.targetLoadKg,
          targetAssistedLoadKg: plannedExercises.targetAssistedLoadKg,
          targetRir: plannedExercises.targetRir,
          targetRpe: plannedExercises.targetRpe,
          targetDurationSeconds: plannedExercises.targetDurationSeconds,
          targetDistanceM: plannedExercises.targetDistanceM,
          active: exercises.active,
          modality: exercises.modality,
          laterality: exercises.laterality,
        })
        .from(plannedExercises)
        .innerJoin(exercises, eq(exercises.id, plannedExercises.exerciseId))
        .where(eq(plannedExercises.workoutDayId, payload.workoutDayId))
        .for("share")
        .orderBy(asc(plannedExercises.position), asc(plannedExercises.id));

  if (planned.some((row) => !row.active)) {
    return conflict("The plan contains an exercise that is no longer active.");
  }
  if (
    planned.some((row) =>
      validatePlannedTargets(row, {
        plannedSets: row.plannedSets,
        repMin: row.repMin,
        repMax: row.repMax,
        targetLoadKg: row.targetLoadKg,
        targetAssistedLoadKg: row.targetAssistedLoadKg,
        targetRir: row.targetRir,
        targetRpe: row.targetRpe,
        targetDurationSeconds: row.targetDurationSeconds,
        targetDistanceM: row.targetDistanceM,
      }),
    )
  ) {
    return conflict("The plan contains targets that do not match its exercises.");
  }

  const byPlannedId = new Map(planned.map((row) => [row.id, row]));
  const suppliedPlannedIds = payload.exerciseLogs.map((log) => log.plannedExerciseId);
  const unknownPlannedIds = [
    ...new Set(
      suppliedPlannedIds.filter(
        (id): id is string => id !== null && id !== undefined && !byPlannedId.has(id),
      ),
    ),
  ];
  if (unknownPlannedIds.length > 0) {
    const owned = await tx
      .select({ id: plannedExercises.id })
      .from(plannedExercises)
      .innerJoin(workoutDays, eq(workoutDays.id, plannedExercises.workoutDayId))
      .innerJoin(trainingCycles, eq(trainingCycles.id, workoutDays.cycleId))
      .where(
        and(
          inArray(plannedExercises.id, unknownPlannedIds),
          eq(trainingCycles.userId, userId),
        ),
      );

    if (owned.length !== unknownPlannedIds.length) {
      return notFound("That planned exercise does not exist.");
    }
    return conflict("A planned exercise belongs to a different day.");
  }

  if (
    payload.exerciseLogs.length !== planned.length ||
    suppliedPlannedIds.some((id) => id == null) ||
    new Set(suppliedPlannedIds).size !== planned.length
  ) {
    return conflict("The workout must contain every planned exercise exactly once.");
  }

  for (const log of payload.exerciseLogs) {
    const row = log.plannedExerciseId
      ? byPlannedId.get(log.plannedExerciseId)
      : undefined;
    if (!row) return conflict("A planned exercise belongs to a different day.");
    if (log.exerciseId !== row.exerciseId || log.position !== row.position) {
      return conflict("The workout exercise does not match its planned row.");
    }

    const expected = expectedPlannedSetRows(row.sets, row.laterality)
      .map((set) => `${String(set.setNumber)}:${set.side}`)
      .sort();
    const supplied = log.setLogs
      .map((set) => `${String(set.setNumber)}:${set.side ?? "both"}`)
      .sort();
    if (
      expected.length !== supplied.length ||
      expected.some((key, i) => key !== supplied[i])
    ) {
      return conflict("The workout set rows do not match the plan.");
    }

    for (const set of log.setLogs) {
      const error = validateSetPayload(row, {
        ...set,
        side: set.side ?? "both",
      });
      if (error) return conflict(error);
    }
  }

  return null;
}

/**
 * Materializes a whole session tree as the client generated it.
 *
 * The plan references are checked against the caller before anything is
 * written: the foreign keys would happily accept another user's planned
 * exercise, producing a log that claims to fulfil a plan its author never saw.
 */
export async function startSession(
  tx: TransactionRunner,
  userId: string,
  operation: OperationOf<"start_session">,
): Promise<
  Applied<{ sessionId: string; exerciseLogIds: string[]; setLogIds: string[] }>
> {
  const invalid = await validateStartSession(tx, userId, operation);
  if (invalid) return invalid;
  return materializeSession(tx, userId, operation);
}

/** Server-owned historical evidence only; no wire option can enable this path. */
export function validateRecoveredSession(
  tx: TransactionRunner,
  userId: string,
  operation: OperationOf<"start_session">,
  snapshot: CycleRevisionSnapshot,
) {
  return validateStartSession(tx, userId, operation, snapshot);
}

export async function startRecoveredSession(
  tx: TransactionRunner,
  userId: string,
  operation: OperationOf<"start_session">,
  snapshot: CycleRevisionSnapshot,
) {
  const invalid = await validateRecoveredSession(tx, userId, operation, snapshot);
  if (invalid) return invalid;
  return materializeSession(tx, userId, operation, snapshot);
}

async function materializeSession(
  tx: TransactionRunner,
  userId: string,
  operation: OperationOf<"start_session">,
  historical?: CycleRevisionSnapshot,
): Promise<
  Applied<{ sessionId: string; exerciseLogIds: string[]; setLogIds: string[] }>
> {
  const { payload } = operation;
  const originalDay = historical?.days.find((day) => day.id === payload.workoutDayId);

  const canonical = await lockCanonicalExercises(
    tx,
    payload.exerciseLogs.map((log) => log.exerciseId),
  );
  const [day] =
    payload.workoutDayId === null || payload.workoutDayId === undefined
      ? []
      : await tx
          .select({ name: workoutDays.name })
          .from(workoutDays)
          .where(eq(workoutDays.id, payload.workoutDayId))
          .limit(1);

  try {
    await tx.insert(workoutSessions).values({
      id: operation.entityId,
      userId,
      cycleId: payload.cycleId ?? null,
      workoutDayId: payload.workoutDayId ?? null,
      originalPlanRevision: historical?.cycle.revision ?? payload.planRevision ?? null,
      originalPlannedFor: originalDay?.plannedFor ?? payload.plannedFor ?? null,
      status: "active",
      startedAt: new Date(payload.startedAt),
      timezone: payload.timezone,
      energy: payload.energy,
      soreness: payload.soreness,
      notes: payload.notes,
      dayNameSnapshot: originalDay ? originalDay.name : (day?.name ?? null),
      dayNameSnapshotCaptured: true,
    });
  } catch (error) {
    // Either another workout is already active — the partial unique index, not
    // a pre-read, is what decides that — or this session id has been used
    // before. Both are permanent for this operation; neither is a retry.
    if (isUniqueViolation(error)) {
      return conflict("A workout session is already active.");
    }
    throw error;
  }

  // Legacy INSERT triggers capture live labels. Only these newly inserted,
  // uncommitted recovery rows are corrected from the selected immutable plan.
  if (originalDay) {
    await tx
      .update(workoutSessions)
      .set({ dayNameSnapshot: originalDay.name })
      .where(
        and(
          eq(workoutSessions.id, operation.entityId),
          eq(workoutSessions.userId, userId),
        ),
      );
  }

  const exerciseLogIds: string[] = [];
  const setLogIds: string[] = [];

  for (const log of payload.exerciseLogs) {
    exerciseLogIds.push(log.id);
    const performed = canonical.get(log.exerciseId);
    if (!performed) return notFound("That exercise does not exist.");
    const originalExercise = historical?.exerciseMetadata?.find(
      (row) => row.id === log.exerciseId,
    );

    await tx.insert(exerciseLogs).values({
      id: log.id,
      sessionId: operation.entityId,
      plannedExerciseId: log.plannedExerciseId ?? null,
      exerciseId: log.exerciseId,
      position: log.position,
      notes: log.notes,
      exerciseNameSnapshot: originalExercise?.name ?? performed.name,
      exerciseSlugSnapshot: originalExercise?.slug ?? performed.slug,
      exerciseModalitySnapshot: performed.modality,
      exerciseLateralitySnapshot: performed.laterality ?? "none",
    });
    if (originalExercise) {
      await tx
        .update(exerciseLogs)
        .set({
          exerciseNameSnapshot: originalExercise.name,
          exerciseSlugSnapshot: originalExercise.slug,
        })
        .where(
          and(
            eq(exerciseLogs.id, log.id),
            eq(exerciseLogs.sessionId, operation.entityId),
          ),
        );
    }

    for (const set of log.setLogs) {
      setLogIds.push(set.id);

      await tx.insert(setLogs).values({
        id: set.id,
        exerciseLogId: log.id,
        setNumber: set.setNumber,
        isWarmup: set.isWarmup ?? false,
        side: set.side ?? "both",
        completed: set.completed ?? false,
        completedAt: set.completedAt === undefined ? null : new Date(set.completedAt),
        ...measurementValues(set),
      });
    }
  }

  return {
    ok: true,
    detail: { sessionId: operation.entityId, exerciseLogIds, setLogIds },
  };
}

/** Marks a set done, recording what was actually performed. */
export async function completeSet(
  tx: TransactionRunner,
  userId: string,
  operation: OperationOf<"complete_set">,
): Promise<Applied<{ setLogId: string }>> {
  let context = await findOwnedSetContext(tx, operation.entityId, userId);
  if (!context) return notFound("That set does not exist.");

  const locked = await lockOwnedActiveSession(tx, userId, context.sessionId);
  if (!locked.ok) return locked;

  context = await findOwnedSetContext(tx, operation.entityId, userId);
  if (!context) return notFound("That set does not exist.");

  const canonical = (await lockCanonicalExercises(tx, [context.exerciseId])).get(
    context.exerciseId,
  );
  if (!canonical) return notFound("That exercise does not exist.");
  if (operation.payload.side !== undefined && operation.payload.side !== context.side) {
    return conflict("A set row cannot change sides.");
  }

  const invalid = validateSetPayload(
    { ...canonical, targetAssistedLoadKg: context.targetAssistedLoadKg },
    {
      ...operation.payload,
      side: operation.payload.side ?? context.side,
    },
  );
  if (invalid) return conflict(invalid);

  const updated = await tx
    .update(setLogs)
    .set({
      completed: true,
      completedAt: new Date(operation.payload.completedAt),
      ...(operation.payload.isWarmup === undefined
        ? {}
        : { isWarmup: operation.payload.isWarmup }),
      ...(operation.payload.side === undefined ? {} : { side: operation.payload.side }),
      ...opposingEffortValue(operation.payload),
      ...measurementValues(operation.payload),
    })
    .where(inArray(setLogs.id, ownedSetLog(tx, operation.entityId, userId)))
    .returning({ id: setLogs.id });

  if (updated.length === 0) return notFound("That set does not exist.");

  return { ok: true, detail: { setLogId: operation.entityId } };
}

/**
 * Corrects an already-recorded set. Never clears `completed` — removing a set
 * is what `remove_set` is for, and PRODUCT_SPEC's "never silently modified"
 * rule makes an edit an explicit, ledgered act rather than a side effect.
 */
export async function editSet(
  tx: TransactionRunner,
  userId: string,
  operation: OperationOf<"edit_set">,
): Promise<Applied<{ setLogId: string }>> {
  const { payload } = operation;

  let context = await findOwnedSetContext(tx, operation.entityId, userId);
  if (!context) return notFound("That set does not exist.");

  const locked = await lockOwnedActiveSession(tx, userId, context.sessionId);
  if (!locked.ok) return locked;

  context = await findOwnedSetContext(tx, operation.entityId, userId);
  if (!context) return notFound("That set does not exist.");

  const canonical = (await lockCanonicalExercises(tx, [context.exerciseId])).get(
    context.exerciseId,
  );
  if (!canonical) return notFound("That exercise does not exist.");
  if (payload.side !== undefined && payload.side !== context.side) {
    return conflict("A set row cannot change sides.");
  }

  const invalid = validateSetPayload(
    { ...canonical, targetAssistedLoadKg: context.targetAssistedLoadKg },
    {
      ...payload,
      side: payload.side ?? context.side,
    },
  );
  if (invalid) return conflict(invalid);

  const updated = await tx
    .update(setLogs)
    .set({
      ...(payload.isWarmup === undefined ? {} : { isWarmup: payload.isWarmup }),
      ...(payload.side === undefined ? {} : { side: payload.side }),
      ...(payload.completedAt === undefined
        ? {}
        : { completedAt: new Date(payload.completedAt) }),
      ...opposingEffortValue(payload),
      ...measurementValues(payload),
    })
    .where(inArray(setLogs.id, ownedSetLog(tx, operation.entityId, userId)))
    .returning({ id: setLogs.id });

  if (updated.length === 0) return notFound("That set does not exist.");

  return { ok: true, detail: { setLogId: operation.entityId } };
}

/**
 * Adds a set the plan did not contain.
 *
 * The ownership check is a read rather than a join into the INSERT because the
 * row does not exist yet. It cannot go stale inside the transaction: a
 * session's owner is never reassigned, and a duplicate delivery of this same
 * operation is already settled by the ledger before reaching here.
 */
export async function addSet(
  tx: TransactionRunner,
  userId: string,
  operation: OperationOf<"add_set">,
): Promise<Applied<{ setLogId: string }>> {
  const { payload } = operation;

  let context = await findOwnedExerciseLogContext(tx, payload.exerciseLogId, userId);
  if (!context) return notFound("That exercise log does not exist.");

  const locked = await lockOwnedActiveSession(tx, userId, context.sessionId);
  if (!locked.ok) return locked;

  context = await findOwnedExerciseLogContext(tx, payload.exerciseLogId, userId);
  if (!context) return notFound("That exercise log does not exist.");

  const canonical = (await lockCanonicalExercises(tx, [context.exerciseId])).get(
    context.exerciseId,
  );
  if (!canonical) return notFound("That exercise does not exist.");

  const invalid = validateSetPayload(
    { ...canonical, targetAssistedLoadKg: context.targetAssistedLoadKg },
    {
      ...payload,
      side: payload.side ?? "both",
    },
  );
  if (invalid) return conflict(invalid);

  try {
    await tx.insert(setLogs).values({
      id: operation.entityId,
      exerciseLogId: payload.exerciseLogId,
      setNumber: payload.setNumber,
      isWarmup: payload.isWarmup ?? false,
      side: payload.side ?? "both",
      completed: payload.completed ?? false,
      completedAt:
        payload.completedAt === undefined ? null : new Date(payload.completedAt),
      ...measurementValues(payload),
    });
  } catch (error) {
    if (isUniqueViolation(error)) return conflict("That set already exists.");
    throw error;
  }

  return { ok: true, detail: { setLogId: operation.entityId } };
}

export async function removeSet(
  tx: TransactionRunner,
  userId: string,
  operation: OperationOf<"remove_set">,
): Promise<Applied<{ setLogId: string }>> {
  const context = await findOwnedSetContext(tx, operation.entityId, userId);
  if (!context) return notFound("That set does not exist.");

  const locked = await lockOwnedActiveSession(tx, userId, context.sessionId);
  if (!locked.ok) return locked;

  const deleted = await tx
    .delete(setLogs)
    .where(inArray(setLogs.id, ownedSetLog(tx, operation.entityId, userId)))
    .returning({ id: setLogs.id });

  if (deleted.length === 0) return notFound("That set does not exist.");

  return { ok: true, detail: { setLogId: operation.entityId } };
}

/** Records that something else was performed in a planned exercise's place. */
export async function substituteExercise(
  tx: TransactionRunner,
  userId: string,
  operation: OperationOf<"substitute_exercise">,
): Promise<Applied<{ exerciseLogId: string; exerciseId: string }>> {
  const { payload } = operation;

  let context = await findOwnedExerciseLogContext(tx, operation.entityId, userId);
  if (!context) return notFound("That exercise log does not exist.");

  const locked = await lockOwnedActiveSession(tx, userId, context.sessionId);
  if (!locked.ok) return locked;

  context = await findOwnedExerciseLogContext(tx, operation.entityId, userId);
  if (!context) return notFound("That exercise log does not exist.");

  const canonical = await lockCanonicalExercises(tx, [
    context.exerciseId,
    payload.exerciseId,
  ]);
  const original = canonical.get(context.exerciseId);
  const candidate = canonical.get(payload.exerciseId);
  if (!original || !candidate) return notFound("That exercise does not exist.");
  if (!candidate.active) return conflict("That exercise is no longer active.");
  if (
    candidate.modality !== original.modality ||
    candidate.laterality !== original.laterality
  ) {
    return conflict("A substitute must match the exercise modality and laterality.");
  }

  const updated = await tx
    .update(exerciseLogs)
    .set({
      exerciseId: payload.exerciseId,
      substituted: true,
      substitutionReason: payload.reason,
      exerciseNameSnapshot: candidate.name,
      exerciseSlugSnapshot: candidate.slug,
      exerciseModalitySnapshot: candidate.modality,
      exerciseLateralitySnapshot: candidate.laterality ?? "none",
    })
    .where(inArray(exerciseLogs.id, ownedExerciseLog(tx, operation.entityId, userId)))
    .returning({ id: exerciseLogs.id });

  if (updated.length === 0) return notFound("That exercise log does not exist.");

  return {
    ok: true,
    detail: { exerciseLogId: operation.entityId, exerciseId: payload.exerciseId },
  };
}

/** Closes a session, releasing the one-active-session constraint. */
export async function finishSession(
  tx: TransactionRunner,
  userId: string,
  operation: OperationOf<"finish_session">,
): Promise<Applied<{ sessionId: string; status: "completed" }>> {
  const { payload } = operation;

  const locked = await lockOwnedActiveSession(tx, userId, operation.entityId);
  if (!locked.ok) return locked;

  const updated = await tx
    .update(workoutSessions)
    .set({
      status: "completed",
      completedAt: new Date(payload.completedAt),
      ...stripUndefined({
        notes: payload.notes,
        energy: payload.energy,
        soreness: payload.soreness,
      }),
    })
    .where(
      and(
        eq(workoutSessions.id, operation.entityId),
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.status, "active"),
      ),
    )
    .returning({ id: workoutSessions.id });

  if (updated.length === 0) return notFound("That workout session does not exist.");

  // Records and estimated one-rep maxes are written here, in the transaction
  // that closes the session: a finished workout and the records it set commit
  // together. Replaying the finish re-runs this and changes nothing.
  await refreshSessionRecords(tx, userId, operation.entityId);

  /*
   * What the user actually trained, counted once per session.
   *
   * Only exercises with a completed working set: opening the logger and
   * skipping an exercise is not having performed it, and that distinction is
   * what the review's own skip counting reads. The performed exercise rather
   * than the planned one — a substitution means they did the substitute.
   *
   * Counted exactly once because a replayed finish never reaches here: the
   * lock above refuses a session that is no longer active.
   */
  await upsertPerformed(tx, {
    userId,
    exerciseIds: await performedExerciseIds(tx, operation.entityId),
    performedAt: new Date(payload.completedAt),
  });

  return { ok: true, detail: { sessionId: operation.entityId, status: "completed" } };
}

/** The exercises of one session that finished with a completed working set. */
async function performedExerciseIds(
  tx: TransactionRunner,
  sessionId: string,
): Promise<string[]> {
  const rows = await tx
    .select({ exerciseId: exerciseLogs.exerciseId })
    .from(setLogs)
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .where(
      and(
        eq(exerciseLogs.sessionId, sessionId),
        eq(setLogs.completed, true),
        eq(setLogs.isWarmup, false),
      ),
    );

  return [...new Set(rows.map((row) => row.exerciseId))];
}

/** Abandons a session. The logs stay — an abandoned workout still happened. */
export async function abandonSession(
  tx: TransactionRunner,
  userId: string,
  operation: OperationOf<"abandon_session">,
): Promise<Applied<{ sessionId: string; status: "abandoned" }>> {
  const locked = await lockOwnedActiveSession(tx, userId, operation.entityId);
  if (!locked.ok) return locked;

  const updated = await tx
    .update(workoutSessions)
    .set({
      status: "abandoned",
      completedAt: new Date(operation.payload.completedAt),
    })
    .where(
      and(
        eq(workoutSessions.id, operation.entityId),
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.status, "active"),
      ),
    )
    .returning({ id: workoutSessions.id });

  if (updated.length === 0) return notFound("That workout session does not exist.");

  return { ok: true, detail: { sessionId: operation.entityId, status: "abandoned" } };
}

/**
 * Records a day's check-in, replacing an earlier one for the same date.
 *
 * The client mints an id for the insert, but the unique key is (user, date), so
 * a second check-in on the same day updates the row that already exists and the
 * result reports the id that actually holds the data.
 */
export async function upsertCheckin(
  tx: TransactionRunner,
  userId: string,
  operation: OperationOf<"checkin">,
): Promise<Applied<{ checkinId: string; date: string }>> {
  const { payload } = operation;

  const [row] = await tx
    .insert(dailyCheckins)
    .values({
      id: operation.entityId,
      userId,
      date: payload.date,
      energy: payload.energy,
      soreness: payload.soreness,
      sleepQuality: payload.sleepQuality,
      notes: payload.notes,
    })
    .onConflictDoUpdate({
      target: [dailyCheckins.userId, dailyCheckins.date],
      set: {
        energy: payload.energy ?? null,
        soreness: payload.soreness ?? null,
        sleepQuality: payload.sleepQuality ?? null,
        notes: payload.notes ?? null,
        // Set explicitly: Drizzle's `$onUpdate` applies to `.update()`, not to
        // the SET list of an upsert.
        updatedAt: new Date(),
      },
    })
    .returning({ id: dailyCheckins.id });

  if (!row) return notFound("That check-in could not be recorded.");

  /**
   * Bodyweight lands in its own table, keyed on (user, date) like the check-in
   * itself, so a corrected weight replaces the day's reading rather than
   * appending a second one. Written inside the same transaction as the check-in
   * because the two came from one form: a weight accepted without the check-in
   * beside it would show up in the series with nothing to explain it.
   *
   * Absent means "not measured", not "measured as nothing", so an omitted field
   * leaves whatever is already recorded for the day alone.
   */
  if (payload.bodyweightKg !== undefined) {
    await tx
      .insert(bodyweightEntries)
      .values({
        userId,
        measuredOn: payload.date,
        // Normalized to the column's scale on the way in, so what is written
        // and what is read back are the same string. node-postgres would
        // serialize the number acceptably on its own; this is about the value
        // being unambiguous in a log or a dump, not about correctness.
        weightKg: payload.bodyweightKg.toFixed(2),
      })
      .onConflictDoUpdate({
        target: [bodyweightEntries.userId, bodyweightEntries.measuredOn],
        set: { weightKg: payload.bodyweightKg.toFixed(2) },
      });
  }

  return { ok: true, detail: { checkinId: row.id, date: payload.date } };
}

/** Flags (or clears) pain on one logged exercise. */
export async function flagPain(
  tx: TransactionRunner,
  userId: string,
  operation: OperationOf<"flag_pain">,
): Promise<Applied<{ exerciseLogId: string; painFlag: boolean }>> {
  const { payload } = operation;

  let context = await findOwnedExerciseLogContext(tx, operation.entityId, userId);
  if (!context) return notFound("That exercise log does not exist.");

  const locked = await lockOwnedActiveSession(tx, userId, context.sessionId);
  if (!locked.ok) return locked;

  context = await findOwnedExerciseLogContext(tx, operation.entityId, userId);
  if (!context) return notFound("That exercise log does not exist.");

  const updated = await tx
    .update(exerciseLogs)
    .set({
      painFlag: payload.painFlag,
      ...(payload.note === undefined ? {} : { notes: payload.note }),
    })
    .where(inArray(exerciseLogs.id, ownedExerciseLog(tx, operation.entityId, userId)))
    .returning({ id: exerciseLogs.id });

  if (updated.length === 0) return notFound("That exercise log does not exist.");

  return {
    ok: true,
    detail: { exerciseLogId: operation.entityId, painFlag: payload.painFlag },
  };
}

export type PreviousSetRow = {
  exerciseId: string;
  sessionId: string;
  startedAt: Date;
  setLogId: string;
  setNumber: number;
  side: "both" | "left" | "right";
  isWarmup: boolean;
  loadKg: string | null;
  addedLoadKg: string | null;
  assistedLoadKg: string | null;
  bodyweightKg: string | null;
  reps: number | null;
  durationSeconds: number | null;
  distanceM: string | null;
  speedKmh: string | null;
  inclinePct: string | null;
  rir: number | null;
  rpe: string | null;
  effortScale: "rir" | "rpe" | null;
  entryUnit: "lb" | "kg" | null;
};

/**
 * The completed sets of each exercise's most recent COMPLETED session
 * (DATA_MODEL.md "Cross-cutting queries").
 *
 * `dense_rank` rather than a per-exercise query: the logger asks about every
 * exercise on today's plan at once, and one ranked pass is what keeps that a
 * single round trip. Ties break on the session id, matching the tiebreak every
 * other sort in this codebase carries — without it, two sessions started in the
 * same instant would return an arbitrary mixture of both.
 *
 * Active and abandoned sessions are excluded. Prefilling today's targets from a
 * workout that was walked out of halfway would quietly propose the abandoned
 * numbers as the standard to beat.
 */
export async function findPreviousPerformance(
  userId: string,
  exerciseIds: string[],
  tx: TransactionRunner = db,
): Promise<PreviousSetRow[]> {
  if (exerciseIds.length === 0) return [];

  const ranked = tx
    .select({
      exerciseId: exerciseLogs.exerciseId,
      // Aliased explicitly: `workout_sessions.id` and `set_logs.id` both
      // project as a bare "id", which the enclosing select cannot tell apart.
      sessionId: sql<string>`${workoutSessions.id}`.as("session_id"),
      startedAt: workoutSessions.startedAt,
      setLogId: sql<string>`${setLogs.id}`.as("set_log_id"),
      setNumber: setLogs.setNumber,
      side: setLogs.side,
      isWarmup: setLogs.isWarmup,
      loadKg: setLogs.loadKg,
      addedLoadKg: setLogs.addedLoadKg,
      assistedLoadKg: setLogs.assistedLoadKg,
      bodyweightKg: setLogs.bodyweightKg,
      reps: setLogs.reps,
      durationSeconds: setLogs.durationSeconds,
      distanceM: setLogs.distanceM,
      speedKmh: setLogs.speedKmh,
      inclinePct: setLogs.inclinePct,
      rir: setLogs.rir,
      rpe: setLogs.rpe,
      effortScale: setLogs.effortScale,
      entryUnit: setLogs.entryUnit,
      rank: sql<number>`dense_rank() over (
        partition by ${exerciseLogs.exerciseId}
        order by ${workoutSessions.startedAt} desc, ${workoutSessions.id} desc
      )`.as("session_rank"),
    })
    .from(setLogs)
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .where(
      and(
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.status, "completed"),
        // An unticked set row carries no numbers to prefill from.
        eq(setLogs.completed, true),
        inArray(exerciseLogs.exerciseId, exerciseIds),
      ),
    )
    .as("ranked");

  // Selected wholesale rather than by re-listing all twenty columns. The
  // duplicate list was a drift hazard: adding a measurement to the inner select
  // and forgetting the outer one would drop it from every prefill silently. The
  // extra ranking column rides along unused.
  return tx
    .select()
    .from(ranked)
    .where(eq(ranked.rank, 1))
    .orderBy(ranked.exerciseId, ranked.setNumber, ranked.setLogId);
}

/** One set of one finished session, as the progression engine reads history. */
export type HistorySetRow = {
  exerciseId: string;
  sessionId: string;
  startedAt: Date;
  setNumber: number;
  isWarmup: boolean;
  completed: boolean;
  loadKg: string | null;
  addedLoadKg: string | null;
  assistedLoadKg: string | null;
  reps: number | null;
  durationSeconds: number | null;
  painFlag: boolean;
};

/**
 * Every set of each exercise's last `sessionsPerExercise` COMPLETED sessions.
 *
 * The same ranked pass as `findPreviousPerformance`, differing in two ways
 * that are the whole point. It keeps several sessions, because a progression
 * rule that deloads after three misses has to see three sessions. And it keeps
 * UNTICKED working sets: "planned three, did two" is a miss the engine must
 * count, whereas the prefill query drops those rows because an unticked row has
 * no numbers to prefill from.
 */
export async function findExerciseHistory(
  userId: string,
  exerciseIds: string[],
  sessionsPerExercise: number,
  tx: TransactionRunner = db,
): Promise<HistorySetRow[]> {
  if (exerciseIds.length === 0 || sessionsPerExercise < 1) return [];

  const ranked = tx
    .select({
      exerciseId: exerciseLogs.exerciseId,
      sessionId: sql<string>`${workoutSessions.id}`.as("session_id"),
      startedAt: workoutSessions.startedAt,
      setLogId: sql<string>`${setLogs.id}`.as("set_log_id"),
      setNumber: setLogs.setNumber,
      isWarmup: setLogs.isWarmup,
      completed: setLogs.completed,
      loadKg: setLogs.loadKg,
      addedLoadKg: setLogs.addedLoadKg,
      assistedLoadKg: setLogs.assistedLoadKg,
      reps: setLogs.reps,
      durationSeconds: setLogs.durationSeconds,
      painFlag: exerciseLogs.painFlag,
      rank: sql<number>`dense_rank() over (
        partition by ${exerciseLogs.exerciseId}
        order by ${workoutSessions.startedAt} desc, ${workoutSessions.id} desc
      )`.as("session_rank"),
    })
    .from(setLogs)
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .where(
      and(
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.status, "completed"),
        inArray(exerciseLogs.exerciseId, exerciseIds),
      ),
    )
    .as("ranked");

  const rows = await tx
    .select()
    .from(ranked)
    .where(lte(ranked.rank, sessionsPerExercise))
    .orderBy(
      ranked.exerciseId,
      ranked.startedAt,
      ranked.sessionId,
      ranked.setNumber,
      ranked.setLogId,
    );

  return rows.map(({ rank: _rank, setLogId: _setLogId, ...row }) => row);
}

export type ActiveSessionRow = {
  id: string;
  cycleId: string | null;
  workoutDayId: string | null;
  startedAt: Date;
  timezone: string | null;
  energy: number | null;
  soreness: number | null;
  notes: string | null;
};

export type SessionExerciseLogRow = {
  id: string;
  plannedExerciseId: string | null;
  exerciseId: string;
  position: number;
  substituted: boolean;
  substitutionReason: string | null;
  painFlag: boolean;
  notes: string | null;
};

export type SessionSetLogRow = {
  id: string;
  exerciseLogId: string;
  setNumber: number;
  isWarmup: boolean;
  completed: boolean;
  side: "both" | "left" | "right";
  loadKg: string | null;
  addedLoadKg: string | null;
  assistedLoadKg: string | null;
  bodyweightKg: string | null;
  reps: number | null;
  durationSeconds: number | null;
  distanceM: string | null;
  speedKmh: string | null;
  inclinePct: string | null;
  rir: number | null;
  rpe: string | null;
  effortScale: "rir" | "rpe" | null;
  entryUnit: "lb" | "kg" | null;
  completedAt: Date | null;
};

/** The user's live session, or undefined when no workout is in progress. */
/** Sessions of one cycle that were brought to an end rather than abandoned. */
export async function countCompletedSessions(
  cycleId: string,
  tx: TransactionRunner = db,
): Promise<number> {
  const [row] = await tx
    .select({ count: count() })
    .from(workoutSessions)
    .where(
      and(
        eq(workoutSessions.cycleId, cycleId),
        eq(workoutSessions.status, "completed"),
      ),
    );

  return row?.count ?? 0;
}

/**
 * When the user's finished sessions began, with the zone each was logged in,
 * so a caller can place them on the user's own calendar. Bounded by `since`:
 * the streak that reads these looks back a year at most.
 */
export async function findCompletedSessionStarts(
  userId: string,
  since: Date,
  tx: TransactionRunner = db,
): Promise<{ startedAt: Date; timezone: string | null }[]> {
  return tx
    .select({
      startedAt: workoutSessions.startedAt,
      timezone: workoutSessions.timezone,
    })
    .from(workoutSessions)
    .where(
      and(
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.status, "completed"),
        gte(workoutSessions.startedAt, since),
      ),
    );
}

export async function findActiveSession(
  userId: string,
  tx: TransactionRunner = db,
): Promise<ActiveSessionRow | undefined> {
  const [row] = await tx
    .select({
      id: workoutSessions.id,
      cycleId: workoutSessions.cycleId,
      workoutDayId: workoutSessions.workoutDayId,
      startedAt: workoutSessions.startedAt,
      timezone: workoutSessions.timezone,
      energy: workoutSessions.energy,
      soreness: workoutSessions.soreness,
      notes: workoutSessions.notes,
    })
    .from(workoutSessions)
    .where(
      and(eq(workoutSessions.userId, userId), eq(workoutSessions.status, "active")),
    )
    .limit(1);

  return row;
}

export async function findSessionExerciseLogs(
  sessionId: string,
  tx: TransactionRunner = db,
): Promise<SessionExerciseLogRow[]> {
  return tx
    .select({
      id: exerciseLogs.id,
      plannedExerciseId: exerciseLogs.plannedExerciseId,
      exerciseId: exerciseLogs.exerciseId,
      position: exerciseLogs.position,
      substituted: exerciseLogs.substituted,
      substitutionReason: exerciseLogs.substitutionReason,
      painFlag: exerciseLogs.painFlag,
      notes: exerciseLogs.notes,
    })
    .from(exerciseLogs)
    .where(eq(exerciseLogs.sessionId, sessionId))
    .orderBy(asc(exerciseLogs.position), asc(exerciseLogs.id));
}

/** Every set of a session, ordered so the client can group them as they come. */
export async function findSessionSetLogs(
  sessionId: string,
  tx: TransactionRunner = db,
): Promise<SessionSetLogRow[]> {
  return tx
    .select({
      id: setLogs.id,
      exerciseLogId: setLogs.exerciseLogId,
      setNumber: setLogs.setNumber,
      isWarmup: setLogs.isWarmup,
      completed: setLogs.completed,
      side: setLogs.side,
      loadKg: setLogs.loadKg,
      addedLoadKg: setLogs.addedLoadKg,
      assistedLoadKg: setLogs.assistedLoadKg,
      bodyweightKg: setLogs.bodyweightKg,
      reps: setLogs.reps,
      durationSeconds: setLogs.durationSeconds,
      distanceM: setLogs.distanceM,
      speedKmh: setLogs.speedKmh,
      inclinePct: setLogs.inclinePct,
      rir: setLogs.rir,
      rpe: setLogs.rpe,
      effortScale: setLogs.effortScale,
      entryUnit: setLogs.entryUnit,
      completedAt: setLogs.completedAt,
    })
    .from(setLogs)
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .where(eq(exerciseLogs.sessionId, sessionId))
    .orderBy(asc(setLogs.setNumber), asc(setLogs.side), asc(setLogs.id));
}
