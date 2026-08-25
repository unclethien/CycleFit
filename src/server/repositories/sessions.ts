import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";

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

/**
 * Every write the offline queue can make (docs/OFFLINE_SYNC.md §2).
 *
 * Two rules hold throughout.
 *
 * Ownership is a WHERE clause, never a pre-read. Each statement joins its way
 * back to `workout_sessions.user_id` and treats zero affected rows as "not
 * yours or not there" — one statement, so there is no window between deciding
 * and writing. A read followed by a write is the shape that had to be fixed in
 * the custom-exercise create.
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
  const { payload } = operation;

  if (payload.cycleId) {
    const owned = await tx
      .select({ id: trainingCycles.id })
      .from(trainingCycles)
      .where(
        and(eq(trainingCycles.id, payload.cycleId), eq(trainingCycles.userId, userId)),
      )
      .limit(1);

    if (owned.length === 0) return notFound("That training cycle does not exist.");
  }

  if (payload.workoutDayId) {
    const owned = await tx
      .select({ id: workoutDays.id })
      .from(workoutDays)
      .innerJoin(trainingCycles, eq(trainingCycles.id, workoutDays.cycleId))
      .where(
        and(
          eq(workoutDays.id, payload.workoutDayId),
          eq(trainingCycles.userId, userId),
          // Both ids arrive from the same snapshot, so a day belonging to a
          // different cycle than the one named is a client bug, not a request
          // to log against someone else's plan.
          payload.cycleId ? eq(workoutDays.cycleId, payload.cycleId) : sql`true`,
        ),
      )
      .limit(1);

    if (owned.length === 0) return notFound("That workout day does not exist.");
  }

  const plannedIds = [
    ...new Set(
      payload.exerciseLogs
        .map((log) => log.plannedExerciseId)
        .filter((id): id is string => typeof id === "string"),
    ),
  ];

  if (plannedIds.length > 0) {
    const owned = await tx
      .select({ id: plannedExercises.id })
      .from(plannedExercises)
      .innerJoin(workoutDays, eq(workoutDays.id, plannedExercises.workoutDayId))
      .innerJoin(trainingCycles, eq(trainingCycles.id, workoutDays.cycleId))
      .where(
        and(
          inArray(plannedExercises.id, plannedIds),
          eq(trainingCycles.userId, userId),
        ),
      );

    if (owned.length !== plannedIds.length) {
      return notFound("That planned exercise does not exist.");
    }
  }

  try {
    await tx.insert(workoutSessions).values({
      id: operation.entityId,
      userId,
      cycleId: payload.cycleId ?? null,
      workoutDayId: payload.workoutDayId ?? null,
      status: "active",
      startedAt: new Date(payload.startedAt),
      timezone: payload.timezone,
      energy: payload.energy,
      soreness: payload.soreness,
      notes: payload.notes,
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

  const exerciseLogIds: string[] = [];
  const setLogIds: string[] = [];

  for (const log of payload.exerciseLogs) {
    exerciseLogIds.push(log.id);

    await tx.insert(exerciseLogs).values({
      id: log.id,
      sessionId: operation.entityId,
      plannedExerciseId: log.plannedExerciseId ?? null,
      exerciseId: log.exerciseId,
      position: log.position,
      notes: log.notes,
    });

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
  const updated = await tx
    .update(setLogs)
    .set({
      completed: true,
      completedAt: new Date(operation.payload.completedAt),
      ...(operation.payload.isWarmup === undefined
        ? {}
        : { isWarmup: operation.payload.isWarmup }),
      ...(operation.payload.side === undefined ? {} : { side: operation.payload.side }),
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

  const updated = await tx
    .update(setLogs)
    .set({
      ...(payload.isWarmup === undefined ? {} : { isWarmup: payload.isWarmup }),
      ...(payload.side === undefined ? {} : { side: payload.side }),
      ...(payload.completedAt === undefined
        ? {}
        : { completedAt: new Date(payload.completedAt) }),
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

  const owned = await ownedExerciseLog(tx, payload.exerciseLogId, userId).limit(1);
  if (owned.length === 0) return notFound("That exercise log does not exist.");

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

  // Checked rather than left to the foreign key: an unknown exercise id is a
  // 404 the client can surface, where the raw constraint violation would be a
  // 500 that OFFLINE_SYNC.md §6 then retries forever.
  const exercise = await tx
    .select({ id: exercises.id })
    .from(exercises)
    .where(eq(exercises.id, payload.exerciseId))
    .limit(1);

  if (exercise.length === 0) return notFound("That exercise does not exist.");

  const updated = await tx
    .update(exerciseLogs)
    .set({
      exerciseId: payload.exerciseId,
      substituted: true,
      substitutionReason: payload.reason,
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
      ),
    )
    .returning({ id: workoutSessions.id });

  if (updated.length === 0) return notFound("That workout session does not exist.");

  return { ok: true, detail: { sessionId: operation.entityId, status: "completed" } };
}

/** Abandons a session. The logs stay — an abandoned workout still happened. */
export async function abandonSession(
  tx: TransactionRunner,
  userId: string,
  operation: OperationOf<"abandon_session">,
): Promise<Applied<{ sessionId: string; status: "abandoned" }>> {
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
): Promise<PreviousSetRow[]> {
  if (exerciseIds.length === 0) return [];

  const ranked = db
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
  return db
    .select()
    .from(ranked)
    .where(eq(ranked.rank, 1))
    .orderBy(ranked.exerciseId, ranked.setNumber, ranked.setLogId);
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
export async function findActiveSession(
  userId: string,
): Promise<ActiveSessionRow | undefined> {
  const [row] = await db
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
): Promise<SessionExerciseLogRow[]> {
  return db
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
): Promise<SessionSetLogRow[]> {
  return db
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
