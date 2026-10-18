import "server-only";
import { and, eq, inArray } from "drizzle-orm";

import { valueByKey } from "@/server/db/batch-update";
import { insertBatches } from "@/server/db/bind-batches";
import type { TransactionRunner } from "@/server/db/client";
import { isUniqueViolation, uniqueViolationConstraint } from "@/server/db/errors";
import {
  exerciseLogs,
  setLogs,
  userProfiles,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import {
  SESSION_ALREADY_ACTIVE_CODE,
  type OperationOf,
} from "@/lib/workouts/operations";
import type { CycleRevisionSnapshot } from "@/server/db/schema/cycle-revisions";
import {
  conflict,
  lockCanonicalExercises,
  measurementValues,
  notAfter,
  notFound,
  type Applied,
} from "@/server/repositories/session-write-support";
import { validateStartSession } from "@/server/repositories/session-start-validation";

/** The partial unique index that holds a person to one open workout. */
const ONE_ACTIVE_SESSION_INDEX = "workout_sessions_one_active_per_user_idx";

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
    userId,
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

  // A start that named no usable zone (the schema drops one this runtime cannot
  // read) is dated in the profile's zone, or UTC without one, so it is never
  // stranded and no reader meets a zone it cannot use.
  const timezone =
    payload.timezone ??
    (
      await tx
        .select({ timezone: userProfiles.timezone })
        .from(userProfiles)
        .where(eq(userProfiles.userId, userId))
        .limit(1)
    )[0]?.timezone ??
    "UTC";

  try {
    await tx.insert(workoutSessions).values({
      id: operation.entityId,
      userId,
      cycleId: payload.cycleId ?? null,
      workoutDayId: payload.workoutDayId ?? null,
      originalPlanRevision: historical?.cycle.revision ?? payload.planRevision ?? null,
      originalPlannedFor: originalDay?.plannedFor ?? payload.plannedFor ?? null,
      startContext: payload.startContext,
      status: "active",
      startedAt: notAfter(new Date(payload.startedAt)),
      timezone,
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
      if (uniqueViolationConstraint(error) === ONE_ACTIVE_SESSION_INDEX) {
        return {
          ...conflict("A workout session is already active."),
          code: SESSION_ALREADY_ACTIVE_CODE,
        };
      }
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
  const exerciseLogRows: (typeof exerciseLogs.$inferInsert)[] = [];
  const setLogRows: (typeof setLogs.$inferInsert)[] = [];
  const originalLabels: { id: string; name: string; slug: string }[] = [];

  for (const log of payload.exerciseLogs) {
    exerciseLogIds.push(log.id);
    const performed = canonical.get(log.exerciseId);
    if (!performed) return notFound("That exercise does not exist.");
    const originalExercise = historical?.exerciseMetadata?.find(
      (row) => row.id === log.exerciseId,
    );

    exerciseLogRows.push({
      id: log.id,
      sessionId: operation.entityId,
      plannedExerciseId: log.plannedExerciseId ?? null,
      exerciseId: log.exerciseId,
      position: log.position,
      notes: log.notes,
      targetSnapshot: log.targetSnapshot,
      exerciseNameSnapshot: originalExercise?.name ?? performed.name,
      exerciseSlugSnapshot: originalExercise?.slug ?? performed.slug,
      exerciseModalitySnapshot: performed.modality,
      exerciseLateralitySnapshot: performed.laterality ?? "none",
    });
    if (originalExercise) {
      originalLabels.push({
        id: log.id,
        name: originalExercise.name,
        slug: originalExercise.slug,
      });
    }

    for (const set of log.setLogs) {
      setLogIds.push(set.id);

      setLogRows.push({
        id: set.id,
        exerciseLogId: log.id,
        setNumber: set.setNumber,
        isWarmup: set.isWarmup ?? false,
        side: set.side ?? "both",
        completed: set.completed ?? false,
        completedAt:
          set.completedAt === undefined ? null : notAfter(new Date(set.completedAt)),
        ...measurementValues(set),
      });
    }
  }

  // Exercise rows first, then their sets, each as multi-row statements: the
  // foreign key needs that order, and a workout's rows then cost a handful of
  // round trips instead of one per row.
  for (const batch of insertBatches(exerciseLogs, exerciseLogRows)) {
    await tx.insert(exerciseLogs).values(batch);
  }
  if (originalLabels.length > 0) {
    // The insert trigger overwrote the labels with the live exercise's; put the
    // saved plan's back. One statement, each row picking its own pair.
    const labelFor = (column: "name" | "slug") =>
      valueByKey(
        exerciseLogs.id,
        "text",
        originalLabels.map((label) => [label.id, label[column]] as const),
      );
    await tx
      .update(exerciseLogs)
      .set({
        exerciseNameSnapshot: labelFor("name"),
        exerciseSlugSnapshot: labelFor("slug"),
      })
      .where(
        and(
          inArray(
            exerciseLogs.id,
            originalLabels.map((label) => label.id),
          ),
          eq(exerciseLogs.sessionId, operation.entityId),
        ),
      );
  }
  for (const batch of insertBatches(setLogs, setLogRows)) {
    await tx.insert(setLogs).values(batch);
  }

  return {
    ok: true,
    detail: { sessionId: operation.entityId, exerciseLogIds, setLogIds },
  };
}
