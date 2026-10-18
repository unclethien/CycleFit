import { chooseRowHistory, type RowHistory } from "@/domain/progression/starting-load";
import {
  needsManualSetProgression,
  readPlannedSets,
} from "@/domain/workouts/planned-set-prescription";
import {
  readExerciseTargetSnapshot,
  type ExerciseTargetSnapshot,
} from "@/domain/workouts/exercise-target-snapshot";
import {
  readSessionStartContext,
  type SessionStartContext,
  type SessionStartContextV2,
} from "@/domain/workouts/session-start-context";
import {
  isSupportedTimeBudgetVersions,
  selectTimeBudgetVariant,
  timeBudgetInputFromContext,
  timeBudgetMatchesSelection,
  UnsupportedTimeBudgetVersionError,
} from "@/domain/workouts/time-budget-variant";
import { verifyPreparationProof } from "@/server/workouts/preparation-token";
import "server-only";
import {
  type AnyColumn,
  and,
  asc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { db, type TransactionRunner } from "@/server/db/client";
import { isUniqueViolation, uniqueViolationConstraint } from "@/server/db/errors";
import {
  bodyweightEntries,
  dailyCheckins,
  exerciseLogs,
  exerciseGroups,
  exercises,
  plannedExercises,
  setLogs,
  trainingCycles,
  userProfiles,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import {
  MAX_SET_NUMBER,
  REPEAT_NOT_CONFIRMED_CODE,
  SESSION_ALREADY_ACTIVE_CODE,
  type OperationOf,
  type SetMeasurements,
} from "@/lib/workouts/operations";
import {
  activeBaselineRevision,
  plannedDate,
} from "@/server/repositories/cycle-revisions";
import {
  cycleRevisions,
  type CycleRevisionSnapshot,
} from "@/server/db/schema/cycle-revisions";
import { refreshSessionRecords } from "@/server/services/records";
import { completedSetCount } from "@/server/repositories/trained-sessions";
import { visibleExercisesFor } from "@/server/repositories/exercises";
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
  /** A conflict the client can act on, named so it need not read the message. */
  code?: typeof REPEAT_NOT_CONFIRMED_CODE | typeof SESSION_ALREADY_ACTIVE_CODE;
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

/** The partial unique index that holds a person to one open workout. */
const ONE_ACTIVE_SESSION_INDEX = "workout_sessions_one_active_per_user_idx";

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

type LockedCanonicalExercise = {
  id: string;
  active: boolean;
  name: string;
  slug: string;
  modality: ExerciseRow["modality"];
  laterality: ExerciseRow["laterality"];
};

/**
 * Locks canonical reference rows in one stable order after the session lock.
 *
 * Only exercises the user may see come back, so another person's private
 * exercise reads as missing here exactly as a deleted one does.
 */
async function lockCanonicalExercises(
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
    })
    .from(exercises)
    .where(and(inArray(exercises.id, ids), visibleExercisesFor(userId)))
    .for("share")
    .orderBy(asc(exercises.id));

  return new Map(rows.map((row) => [row.id, row]));
}

type HistoricalPlannedRow = typeof plannedExercises.$inferSelect &
  Pick<LockedCanonicalExercise, "active" | "modality" | "laterality">;

async function resolveHistoricalPlannedRows(
  tx: TransactionRunner,
  userId: string,
  snapshot: CycleRevisionSnapshot,
  dayId: string,
): Promise<Applied<HistoricalPlannedRow[]>> {
  if (!snapshot.exerciseMetadata)
    return conflict(
      "The saved plan lacks original exercise metadata. Keep this workout on this phone for reconciliation.",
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
    userId,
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
      // Recovery reconstructs a workout from evidence of what was done; an
      // exercise retired since cannot confirm that evidence, so it stays
      // unresolved. A live start of the same plan is allowed (see below).
      !exercise.active ||
      exercise.modality !== original.modality ||
      exercise.laterality !== original.laterality
    ) {
      return conflict(
        "The original exercise identities are no longer compatible. Keep this workout on this phone for reconciliation.",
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
  if (payload.startContext) {
    const context = payload.startContext;
    if (
      context.cycleId !== payload.cycleId ||
      context.workoutDayId !== payload.workoutDayId ||
      context.plannedFor !== payload.plannedFor ||
      context.planRevision !== (payload.planRevision ?? null)
    )
      return conflict("Frozen session provenance does not match the start.");
    if (context.version === 1) {
      if (
        context.baseSlots.length !== payload.exerciseLogs.length ||
        context.acceptedSlotIds.length !== context.baseSlots.length
      )
        return conflict("An ordinary start must retain every original slot.");
    } else if (payload.exerciseLogs.length !== context.acceptedSlotIds.length) {
      // A shorter workout logs its accepted work and nothing else; the base
      // slots still describe the whole original day.
      return conflict("A shorter workout must log exactly the work it accepted.");
    }
    const accepted = new Set(context.acceptedSlotIds);
    for (const slot of context.baseSlots) {
      if (!accepted.has(slot.id)) {
        if (
          context.version === 1 ||
          slot.exerciseLogId !== null ||
          payload.exerciseLogs.some((log) => log.plannedExerciseId === slot.id)
        )
          return conflict("Deferred work cannot carry a logged exercise.");
        continue;
      }
      const log = payload.exerciseLogs.find((log) => log.id === slot.exerciseLogId);
      if (
        !log ||
        !log.targetSnapshot ||
        log.plannedExerciseId !== slot.id ||
        log.exerciseId !== slot.exerciseId ||
        log.position !== slot.position
      )
        return conflict("Frozen slot identities do not match the workout.");
    }
  }
  for (const log of payload.exerciseLogs) {
    const target = log.targetSnapshot;
    if (!target) continue;
    if (
      target.exerciseId !== log.exerciseId ||
      target.plannedExerciseId !== (log.plannedExerciseId ?? null) ||
      target.sets.length !== log.setLogs.length
    )
      return conflict("Captured targets do not match their exercise slot.");
    if (
      target.sets.some(
        (targetSet) =>
          !log.setLogs.some(
            (set) =>
              set.setNumber === targetSet.setNumber &&
              (set.side ?? "both") === targetSet.side &&
              (set.isWarmup ?? false) === targetSet.isWarmup,
          ),
      )
    )
      return conflict("Captured target set identities do not match the workout.");
  }
  const previousIds = [
    ...new Set(
      payload.exerciseLogs.flatMap((log) =>
        log.targetSnapshot?.previousSessionId
          ? [log.targetSnapshot.previousSessionId]
          : [],
      ),
    ),
  ];
  if (previousIds.length) {
    const owned = await tx
      .select({ id: workoutSessions.id })
      .from(workoutSessions)
      .where(
        and(
          eq(workoutSessions.userId, userId),
          inArray(workoutSessions.id, previousIds),
        ),
      );
    if (owned.length !== previousIds.length)
      return notFound("A previous performance session does not exist.");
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

    // One row per number and side, which the table's unique index enforces: a
    // payload repeating a pair would otherwise fail at insert as a raw error.
    const setKeys = new Set<string>();
    for (const set of log.setLogs) {
      const key = `${String(set.setNumber)}:${set.side ?? "both"}`;
      if (setLogIds.has(set.id) || setKeys.has(key)) {
        return conflict("The workout contains duplicate set rows.");
      }
      setLogIds.add(set.id);
      setKeys.add(key);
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
            .where(and(inArray(exercises.id, exerciseIds), visibleExercisesFor(userId)))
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
      "The original workout plan has changed. Keep this workout on this phone for reconciliation.",
    );
  }
  // A finish under an older revision of the plan means the day moved since,
  // and this date is not the one it was trained for. A finish on this very
  // plan date is a repeat however many edits followed it: a swap or a coach
  // change the same afternoon does not make the day another one, so it is asked
  // about below like any other repeat.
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
          : sql`${workoutSessions.originalPlanRevision} is not null
              and ${workoutSessions.originalPlanRevision} <> ${cycle.revision}
              and ${workoutSessions.originalPlannedFor} is distinct from ${effectiveDate}::date`,
      ),
    )
    .limit(1);
  if (alreadyCompleted)
    return conflict("This workout was already completed on its original schedule.");

  // A second start of a day already finished on the plan as it stands has to
  // be asked for. Today offers it as "Start another", which says `repeat`; a
  // screen that never learned the day was done (a stale snapshot, another
  // phone) does not, and is refused rather than quietly doubling the day.
  if (!historical && payload.repeat !== true) {
    const [finishedAlready] = await tx
      .select({ id: workoutSessions.id })
      .from(workoutSessions)
      .where(
        and(
          eq(workoutSessions.userId, userId),
          eq(workoutSessions.cycleId, cycle.id),
          eq(workoutSessions.workoutDayId, day.id),
          eq(workoutSessions.status, "completed"),
        ),
      )
      .limit(1);
    if (finishedAlready)
      return {
        ...conflict("This workout day was already completed."),
        code: REPEAT_NOT_CONFIRMED_CODE,
      };
  }

  const historicalRows = historical
    ? await resolveHistoricalPlannedRows(tx, userId, historical, day.id)
    : undefined;
  if (historicalRows && !historicalRows.ok) return historicalRows;
  const planned = historicalRows?.ok
    ? historicalRows.detail
    : await tx
        .select({
          id: plannedExercises.id,
          exerciseId: plannedExercises.exerciseId,
          position: plannedExercises.position,
          groupId: plannedExercises.groupId,
          groupPosition: plannedExercises.groupPosition,
          restSeconds: plannedExercises.restSeconds,
          progressionStrategy: plannedExercises.progressionStrategy,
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
        .innerJoin(
          exercises,
          and(
            eq(exercises.id, plannedExercises.exerciseId),
            visibleExercisesFor(userId),
          ),
        )
        .where(eq(plannedExercises.workoutDayId, payload.workoutDayId))
        .for("share")
        .orderBy(asc(plannedExercises.position), asc(plannedExercises.id));

  if (payload.startContext) {
    const context = payload.startContext;
    const groups = historical
      ? historical.groups.filter((group) => group.workoutDayId === day.id)
      : await tx
          .select()
          .from(exerciseGroups)
          .where(eq(exerciseGroups.workoutDayId, day.id))
          // Held for the transaction like the planned rows above: the frozen
          // context is checked against these, so an edit landing mid-check
          // would decide a start against half of two plans.
          .for("share");
    const groupShape = (group: (typeof context.groups)[number]) => ({
      id: group.id,
      kind: group.kind,
      label: group.label,
      rounds: group.rounds,
      restSecondsAfter: group.restSecondsAfter,
      position: group.position,
    });
    if (
      groups.length !== context.groups.length ||
      context.groups.some((group) => {
        const original = groups.find((row) => row.id === group.id);
        return (
          !original ||
          JSON.stringify(groupShape(original)) !== JSON.stringify(groupShape(group))
        );
      })
    )
      return conflict("Frozen groups do not match the original workout.");
    // Every original slot, exactly once. For an ordinary start the per-log
    // checks already force this; a shorter workout logs fewer rows than the day
    // has, so an omission the client never declared would otherwise pass.
    if (
      context.version === 2 &&
      (context.baseSlots.length !== planned.length ||
        planned.some((row) => !context.baseSlots.some((slot) => slot.id === row.id)))
    )
      return conflict("A shorter workout must still describe every planned exercise.");
    for (const slot of context.baseSlots) {
      const row = planned.find((row) => row.id === slot.id);
      if (
        !row ||
        slot.groupId !== row.groupId ||
        slot.groupPosition !== row.groupPosition ||
        slot.restSeconds !== row.restSeconds ||
        slot.sets !== row.sets ||
        JSON.stringify(slot.plannedSets) !==
          JSON.stringify(readPlannedSets(row.plannedSets)) ||
        (slot.modality !== null && slot.modality !== row.modality)
      )
        return conflict("Frozen slot structure does not match the original workout.");
      // The estimator reads reps, duration and whether the work is performed
      // per side. For an ordinary start those only decorate the display; for a
      // shorter workout they are what the accepted minutes were computed from,
      // so a frozen copy that disagrees with the plan would let a device buy a
      // shorter session with numbers the plan never prescribed.
      //
      // Laterality is compared on the one thing the estimate depends on —
      // whether the work doubles — rather than string for string: a snapshot
      // cached before the field existed carries null for a bilateral exercise,
      // and that is agreement, not drift.
      if (
        context.version === 2 &&
        (slot.repMin !== row.repMin ||
          slot.repMax !== row.repMax ||
          slot.targetDurationSeconds !== row.targetDurationSeconds ||
          isUnilateral(slot.laterality) !== isUnilateral(row.laterality))
      )
        return conflict("Frozen slot targets do not match the original workout.");
      const expectedWorking = expectedPlannedSetRows(row.sets, row.laterality)
        .filter(
          (set) =>
            row.plannedSets?.items.find((item) => item.setNumber === set.setNumber)
              ?.role !== "warmup",
        )
        .map((set) => `${set.setNumber}:${set.side}`)
        .sort();
      const suppliedWorking = slot.workingSets
        .flatMap((set) => set.sides.map((side) => `${set.setNumber}:${side}`))
        .sort();
      if (JSON.stringify(expectedWorking) !== JSON.stringify(suppliedWorking))
        return conflict("Original working-set identities do not match the plan.");
    }
    if (context.version === 2) {
      const invalid = validateTimeBudget(context, {
        userId,
        revision: effectiveRevision,
        plannedFor: effectiveDate,
      });
      if (invalid) return invalid;
    }
  }

  // A retired exercise a plan day still carries is startable: the plan is the
  // person's own, the logger notes the exercise is retired, and it can be
  // substituted or set aside there. Refusing the whole start over it would park
  // a workout nobody can fix from the gym floor.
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

  // A shorter workout logs its accepted slots; the frozen context above has
  // already proven those are a complete, disjoint partition of the same planned
  // rows, so the day is still fully accounted for.
  const expectedLogCount =
    payload.startContext?.version === 2
      ? payload.startContext.acceptedSlotIds.length
      : planned.length;
  if (
    payload.exerciseLogs.length !== expectedLogCount ||
    suppliedPlannedIds.some((id) => id == null) ||
    new Set(suppliedPlannedIds).size !== expectedLogCount
  ) {
    return conflict("The workout must contain every planned exercise exactly once.");
  }

  for (const log of payload.exerciseLogs) {
    const row = log.plannedExerciseId
      ? byPlannedId.get(log.plannedExerciseId)
      : undefined;
    if (!row) return conflict("A planned exercise belongs to a different day.");
    if (
      log.targetSnapshot &&
      (log.targetSnapshot.manual !== needsManualSetProgression(row.plannedSets) ||
        log.targetSnapshot.sets.some(
          (set) =>
            set.isWarmup !==
            (row.plannedSets?.items.find((item) => item.setNumber === set.setNumber)
              ?.role ===
              "warmup"),
        ))
    )
      return conflict("Captured target roles do not match the original prescription.");
    if (
      log.targetSnapshot?.modality != null &&
      log.targetSnapshot.modality !== row.modality
    )
      return conflict("Captured target modality does not match its original exercise.");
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

/** Whether a set of rows describes the same things, ignoring order. */
function sameSet<A, B>(
  left: readonly A[],
  right: readonly B[],
  leftKey: (row: A) => string,
  rightKey: (row: B) => string,
): boolean {
  const keys = new Set(right.map(rightKey));
  return (
    left.length === right.length &&
    keys.size === right.length &&
    left.every((row) => keys.has(leftKey(row)))
  );
}

/** The estimator doubles the work of a unilateral exercise and nothing else. */
function isUnilateral(laterality: string | null | undefined): boolean {
  return laterality === "unilateral";
}

/**
 * A claimed shorter workout, re-decided from the server's own evidence.
 *
 * The device chose offline, possibly days ago, so nothing it says about WHY the
 * choice was legitimate is taken on trust. The proof is this server's own
 * signature over the plan's identity, structure and movement patterns; the
 * frozen context has already been matched against the planned rows above; and
 * the selector is then re-run over exactly those two, through the same input
 * builder the device used. Agreement on all five reported fields is the only
 * thing that makes this a shorter version of the plan rather than a shorter
 * workout somebody asked for.
 *
 * A disagreement is a conflict, never a silent acceptance and never a strip:
 * the operation stays queued and actionable, with the user's intent intact.
 */
function validateTimeBudget(
  context: SessionStartContextV2,
  plan: { userId: string; revision: number; plannedFor: string },
): ApplyFailure | null {
  const intent = context.timeBudget;
  const versions = {
    selector: intent.selectorVersion,
    protection: intent.protectionPolicyVersion,
    estimator: intent.durationEstimatorVersion,
  };
  if (!isSupportedTimeBudgetVersions(versions))
    return conflict(new UnsupportedTimeBudgetVersionError(versions).message);

  const facts = verifyPreparationProof(intent.proof);
  if (!facts)
    return conflict(
      "The time-budget proof cannot be verified. Keep this workout on this phone.",
    );
  if (
    facts.userId !== plan.userId ||
    facts.cycleId !== context.cycleId ||
    facts.workoutDayId !== context.workoutDayId ||
    facts.planRevision !== plan.revision ||
    facts.plannedFor !== plan.plannedFor ||
    facts.selectorVersion !== intent.selectorVersion ||
    facts.protectionPolicyVersion !== intent.protectionPolicyVersion ||
    facts.durationEstimatorVersion !== intent.durationEstimatorVersion
  )
    return conflict(
      "The time-budget proof describes a different workout. Keep this workout on this phone.",
    );

  // Compared as sets: the proof carries the order the snapshot was built in and
  // the context the order the device materialized in, and neither ordering is a
  // claim about the plan.
  if (
    !sameSet(
      facts.slots,
      context.baseSlots,
      (slot) =>
        `${slot.id}|${slot.exerciseId}|${String(slot.position)}|${slot.groupId ?? ""}`,
      (slot) =>
        `${slot.id}|${slot.exerciseId}|${String(slot.position)}|${slot.groupId ?? ""}`,
    ) ||
    !sameSet(
      facts.groups,
      context.groups,
      (group) =>
        `${group.id}|${group.kind}|${String(group.restSecondsAfter)}|${String(group.position)}`,
      (group) =>
        `${group.id}|${group.kind}|${String(group.restSecondsAfter)}|${String(group.position)}`,
    )
  )
    return conflict(
      "The time-budget proof does not describe this plan's blocks. Keep this workout on this phone.",
    );

  let selection;
  try {
    selection = selectTimeBudgetVariant(timeBudgetInputFromContext(context, facts));
  } catch (error) {
    if (error instanceof UnsupportedTimeBudgetVersionError)
      return conflict(error.message);
    throw error;
  }
  if (
    selection.status !== "variant" ||
    !timeBudgetMatchesSelection(intent, context.acceptedSlotIds, selection)
  )
    return conflict("The accepted time-budget variant does not match the plan.");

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
      targetSnapshot: log.targetSnapshot,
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
        completedAt:
          set.completedAt === undefined ? null : notAfter(new Date(set.completedAt)),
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

  const canonical = (
    await lockCanonicalExercises(tx, userId, [context.exerciseId])
  ).get(context.exerciseId);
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
      completedAt: notAfter(new Date(operation.payload.completedAt)),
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
 * Corrects an already-recorded set. An edit never makes a set done — that is
 * `complete_set` — but `completed: false` takes a tick back, clearing
 * `completedAt` with it. PRODUCT_SPEC's "never silently modified" rule makes
 * either an explicit, ledgered act rather than a side effect, and removing a
 * set is what `remove_set` is for.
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

  const canonical = (
    await lockCanonicalExercises(tx, userId, [context.exerciseId])
  ).get(context.exerciseId);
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
      ...(payload.completed === false ? { completed: false, completedAt: null } : {}),
      ...(payload.completedAt === undefined
        ? {}
        : { completedAt: notAfter(new Date(payload.completedAt)) }),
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

  const canonical = (
    await lockCanonicalExercises(tx, userId, [context.exerciseId])
  ).get(context.exerciseId);
  if (!canonical) return notFound("That exercise does not exist.");

  const invalid = validateSetPayload(
    { ...canonical, targetAssistedLoadKg: context.targetAssistedLoadKg },
    {
      ...payload,
      side: payload.side ?? "both",
    },
  );
  if (invalid) return conflict(invalid);

  // The session row is locked, so no other write to this exercise's sets can
  // land between this read and the insert.
  const rows = await tx
    .select({ id: setLogs.id, setNumber: setLogs.setNumber, side: setLogs.side })
    .from(setLogs)
    .where(eq(setLogs.exerciseLogId, payload.exerciseLogId));

  // A second delivery of the same set under another operation id: it is
  // already there, which is what the caller asked for.
  if (rows.some((row) => row.id === operation.entityId)) {
    return { ok: true, detail: { setLogId: operation.entityId } };
  }

  // Two adds that picked the same number (a double tap, or two devices on one
  // workout) cannot both keep it. The later one takes the next free number
  // rather than failing, so the set the lifter logged is never refused over a
  // label. A left/right pair stays paired: when one side has already been
  // placed, the other takes its number so long as that is free for its side.
  const side = payload.side ?? "both";
  const sibling =
    payload.siblingSetLogId === undefined
      ? undefined
      : rows.find((row) => row.id === payload.siblingSetLogId && row.side !== side);
  const wanted = sibling?.setNumber ?? payload.setNumber;
  const setNumber = rows.some((row) => row.setNumber === wanted && row.side === side)
    ? Math.max(...rows.map((row) => row.setNumber)) + 1
    : wanted;
  if (setNumber > MAX_SET_NUMBER) {
    return conflict("This exercise has no set numbers left.");
  }

  try {
    await tx.insert(setLogs).values({
      id: operation.entityId,
      exerciseLogId: payload.exerciseLogId,
      setNumber,
      isWarmup: payload.isWarmup ?? false,
      side,
      completed: payload.completed ?? false,
      completedAt:
        payload.completedAt === undefined
          ? null
          : notAfter(new Date(payload.completedAt)),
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

  const canonical = await lockCanonicalExercises(tx, userId, [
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

/**
 * An end time that can be true: never before the session began, never after
 * now.
 *
 * The finish sheet can name an earlier moment (the last set, for a workout
 * left open for hours), and a phone's clock may run ahead of the server's. A
 * refused finish would strand a logged workout, so an impossible time is
 * pulled to the nearest possible one instead: duration and ordering stay
 * sane and nothing is lost.
 */
export function boundedEndTime(
  requested: Date,
  startedAt: Date | null,
  now: Date,
): Date {
  const earliest = startedAt ?? requested;
  const bounded = requested.getTime() < earliest.getTime() ? earliest : requested;
  return bounded.getTime() > now.getTime() && earliest.getTime() <= now.getTime()
    ? now
    : bounded;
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

  const [started] = await tx
    .select({ startedAt: workoutSessions.startedAt })
    .from(workoutSessions)
    .where(eq(workoutSessions.id, operation.entityId))
    .limit(1);
  const completedAt = boundedEndTime(
    new Date(payload.completedAt),
    started?.startedAt ?? null,
    new Date(),
  );

  const updated = await tx
    .update(workoutSessions)
    .set({
      status: "completed",
      completedAt,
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
    performedAt: completedAt,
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
 * Records a day's check-in, patching an earlier one for the same date.
 *
 * The client mints an id for the insert, but the unique key is (user, date), so
 * a second check-in on the same day updates the row that already exists and the
 * result reports the id that actually holds the data.
 *
 * A check-in is not one form submitted whole. The bodyweight sheet sends a
 * weight, the logger sends another, and the Today card sends recovery answers —
 * all against the same row. So each recovery field carries its own answer or no
 * answer at all: an omitted field is a question this submission did not ask and
 * leaves the stored answer standing, while an explicit null is the user saying
 * the value should be empty. Writing `?? null` here instead is what let a
 * weigh-in erase the morning's energy, soreness, sleep and note.
 */
export async function upsertCheckin(
  tx: TransactionRunner,
  userId: string,
  operation: OperationOf<"checkin">,
): Promise<Applied<{ checkinId: string; date: string }>> {
  const { payload } = operation;

  /**
   * Only the fields this submission actually answered.
   *
   * Built from presence rather than from truthiness, so a deliberate null
   * survives into the write while an absent field never reaches it. On the
   * insert side the unanswered columns are simply left out and the row starts
   * with their nulls; on the update side they are not in the SET list at all.
   */
  const answered = stripUndefined({
    energy: payload.energy,
    soreness: payload.soreness,
    sleepQuality: payload.sleepQuality,
    notes: payload.notes,
  });

  const [row] = await tx
    .insert(dailyCheckins)
    .values({
      id: operation.entityId,
      userId,
      date: payload.date,
      ...answered,
    })
    .onConflictDoUpdate({
      target: [dailyCheckins.userId, dailyCheckins.date],
      set: {
        ...answered,
        // Set explicitly: Drizzle's `$onUpdate` applies to `.update()`, not to
        // the SET list of an upsert. It also keeps the SET list non-empty when
        // a weight-only check-in answers no recovery question at all.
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
  exerciseLogId?: string;
  targetSnapshot?: unknown;
  side?: "both" | "left" | "right";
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
  /** Effort the set was rated with; RPE is converted from its numeric column. */
  rir: number | null;
  rpe: number | null;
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
      ...historyColumns(),
      rank: sql<number>`dense_rank() over (
        partition by ${exerciseLogs.exerciseId}
        order by ${workoutSessions.startedAt} desc, ${workoutSessions.id} desc
      )`.as("session_rank"),
    })
    .from(exerciseLogs)
    .leftJoin(setLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .where(
      and(
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.status, "completed"),
        inArray(exerciseLogs.exerciseId, exerciseIds),
        latestOfRepeatedDay(tx),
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

  return rows.map(({ rank: _rank, setLogId: _setLogId, rpe, ...row }) => ({
    ...row,
    rpe: rpe === null ? null : Number(rpe),
    setNumber: row.setNumber ?? 0,
    side: row.side ?? "both",
    isWarmup: row.isWarmup ?? false,
    completed: row.completed ?? false,
  }));
}

/**
 * Keeps one session per exercise, plan day and local date: when a day was
 * trained more than once on one date, only the latest finished session speaks
 * for it in the progression engine's history.
 *
 * "Start another" makes a same-day repeat a normal thing, and the engine reads
 * history as "the last N sessions". Without this a repeat would fill two of
 * three deload or miss slots with one day's work, and could set Kai's anchor to
 * a second, tired attempt. Both history queries share this one predicate so the
 * prescription and the coach cannot disagree about which session counts.
 *
 * The date is the plan date written when the session started, so a repeat that
 * runs past local midnight is still the same day of training, and a plan day
 * trained again on a later date once a plan edit moved it is another one. A
 * session that predates that column falls back to the date in the zone it
 * recorded. A session with no plan day (an ad-hoc workout) is its own day and
 * is never folded. Rank is by start time with the id as the tiebreak, the order
 * every other history sort here uses, and the later session must have
 * performed the same exercise to displace this one: a completed working set of
 * it, since every planned exercise gets a log row the moment a session starts.
 * A repeat that was ended with that exercise untouched is not a second go at
 * the day, and must not erase the real one.
 */
function latestOfRepeatedDay(tx: TransactionRunner) {
  const later = alias(workoutSessions, "later_session");
  const laterLog = alias(exerciseLogs, "later_exercise_log");
  const laterSet = alias(setLogs, "later_set_log");

  return or(
    isNull(workoutSessions.workoutDayId),
    notExists(
      tx
        .select({ one: sql`1` })
        .from(later)
        .innerJoin(laterLog, eq(laterLog.sessionId, later.id))
        .innerJoin(laterSet, eq(laterSet.exerciseLogId, laterLog.id))
        .where(
          and(
            eq(later.userId, workoutSessions.userId),
            eq(laterSet.completed, true),
            eq(laterSet.isWarmup, false),
            eq(later.workoutDayId, workoutSessions.workoutDayId),
            eq(later.status, "completed"),
            eq(laterLog.exerciseId, exerciseLogs.exerciseId),
            sql`(${later.startedAt}, ${later.id}) > (${workoutSessions.startedAt}, ${workoutSessions.id})`,
            sql`${trainedOn(later)} = ${trainedOn(workoutSessions)}`,
          ),
        ),
    ),
  );
}

/**
 * The calendar day a session counts as, for deciding whether two sessions of a
 * plan day are one training day.
 *
 * `coalesce` evaluates left to right and stops at the first value, so the zone
 * is only read for a session with no recorded plan date. There the zone is free
 * text from the device, and `at time zone` raises on a name Postgres does not
 * know, which would take the whole snapshot down with it; an unrecognised name
 * reads as UTC instead. The list of known names is an uncorrelated subquery,
 * built when first needed and not at all while every session has a plan date.
 */
function trainedOn(session: {
  originalPlannedFor: AnyColumn;
  startedAt: AnyColumn;
  timezone: AnyColumn;
}) {
  return sql`coalesce(
    ${session.originalPlannedFor},
    (${session.startedAt} at time zone case
      when ${session.timezone} = any(array(select name from pg_timezone_names))
      then ${session.timezone}
      else 'UTC'
    end)::date
  )`;
}

/**
 * The columns both history queries return, listed once. A measurement added to
 * one list and forgotten in the other would drop out of the progression engine's
 * view silently, which is the failure that kept the prefill query from sharing a
 * hand-copied list.
 */
function historyColumns() {
  return {
    exerciseId: exerciseLogs.exerciseId,
    exerciseLogId: exerciseLogs.id,
    targetSnapshot: exerciseLogs.targetSnapshot,
    side: setLogs.side,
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
    rir: setLogs.rir,
    rpe: setLogs.rpe,
    painFlag: exerciseLogs.painFlag,
  };
}

/**
 * Each exercise's history as a planned row on a day called `dayName` reads it:
 * the last `sessionsPerExercise` finished sessions on a day of that name, or
 * when none of them performed the exercise, the last that many on any day. Only
 * sessions that started at or after `since` count, so an exercise last done
 * months ago has no history here at all.
 *
 * Ranked per exercise inside the name filter. `findExerciseHistory` takes the
 * newest eight of an exercise across every day, so filtering its result by name
 * could leave a day that was last run nine sessions ago with nothing. Two ranks
 * are computed instead — over all days, and over the same-named ones — and a row
 * is kept when it is inside either window.
 *
 * The day name is the one the session recorded when it ran (`captured` says the
 * column was written, since null is also a legitimate recorded name), falling
 * back to the day row for a session that predates the snapshot. Compared trimmed
 * and case-insensitively; "Pull" and "Pull A" are different days. A blank name
 * matches nothing. The clock is the caller's, never `now()`.
 */
export async function findRowHistory(
  userId: string,
  dayName: string | null,
  exerciseIds: string[],
  window: { since: Date; sessionsPerExercise: number },
  tx: TransactionRunner = db,
): Promise<Map<string, RowHistory>> {
  if (exerciseIds.length === 0 || window.sessionsPerExercise < 1) return new Map();

  const wanted = dayName?.trim() ?? "";
  const recordedName = sql`lower(trim(case
    when ${workoutSessions.dayNameSnapshotCaptured} then ${workoutSessions.dayNameSnapshot}
    else ${workoutDays.name}
  end))`;
  const sameDay = sql<boolean>`coalesce(${
    wanted === "" ? sql`false` : sql`${recordedName} = lower(${wanted})`
  }, false)`;

  const ranked = tx
    .select({
      ...historyColumns(),
      sameDay: sameDay.as("same_day"),
      rankAny: sql<number>`dense_rank() over (
        partition by ${exerciseLogs.exerciseId}
        order by ${workoutSessions.startedAt} desc, ${workoutSessions.id} desc
      )`.as("rank_any"),
      rankSame: sql<number>`dense_rank() over (
        partition by ${exerciseLogs.exerciseId}, ${sameDay}
        order by ${workoutSessions.startedAt} desc, ${workoutSessions.id} desc
      )`.as("rank_same"),
    })
    .from(exerciseLogs)
    .leftJoin(setLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .leftJoin(workoutDays, eq(workoutDays.id, workoutSessions.workoutDayId))
    .where(
      and(
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.status, "completed"),
        gte(workoutSessions.startedAt, window.since),
        inArray(exerciseLogs.exerciseId, exerciseIds),
        latestOfRepeatedDay(tx),
      ),
    )
    .as("ranked");

  const rows = await tx
    .select()
    .from(ranked)
    .where(
      or(
        lte(ranked.rankAny, window.sessionsPerExercise),
        and(ranked.sameDay, lte(ranked.rankSame, window.sessionsPerExercise)),
      ),
    )
    .orderBy(
      ranked.exerciseId,
      ranked.startedAt,
      ranked.sessionId,
      ranked.setNumber,
      ranked.setLogId,
    );

  return chooseRowHistory(
    rows.map(
      ({ rankAny: _any, rankSame: _same, setLogId: _setLogId, rpe, ...row }) => ({
        ...row,
        rpe: rpe === null ? null : Number(rpe),
        setNumber: row.setNumber ?? 0,
        side: row.side ?? "both",
        isWarmup: row.isWarmup ?? false,
        completed: row.completed ?? false,
      }),
    ),
  );
}

/** One exercise log of a finished session, as the pain read sees it. */
export type PainFlagRow = {
  exerciseId: string;
  sessionId: string;
  startedAt: Date;
  painFlag: boolean;
};

/**
 * The pain flag of every finished session in the window that logged one of
 * these exercises, with no regard for whether any set was ticked off. A user who
 * flags pain and stops has a flagged session with nothing performed, which
 * `findRowHistory` drops; this read keeps it, so the newest flag per exercise is
 * never lost to an empty session. A repeated plan day folds to its latest
 * session through the same predicate the history reads use.
 */
export async function findPainFlagRows(
  userId: string,
  exerciseIds: string[],
  since: Date,
  tx: TransactionRunner = db,
): Promise<PainFlagRow[]> {
  if (exerciseIds.length === 0) return [];
  return tx
    .select({
      exerciseId: exerciseLogs.exerciseId,
      sessionId: workoutSessions.id,
      startedAt: workoutSessions.startedAt,
      painFlag: exerciseLogs.painFlag,
    })
    .from(exerciseLogs)
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .where(
      and(
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.status, "completed"),
        gte(workoutSessions.startedAt, since),
        inArray(exerciseLogs.exerciseId, exerciseIds),
        latestOfRepeatedDay(tx),
      ),
    );
}

export type ActiveSessionRow = {
  startContext?: SessionStartContext | null | undefined;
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
  targetSnapshot?: ExerciseTargetSnapshot | null | undefined;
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

/**
 * Days of one cycle that were trained and brought to an end rather than
 * abandoned. A day done twice counts once: "sessions done" is how much of the
 * plan is behind the person, and a repeat is the same slice of it again. A
 * session with no day left (a plan edit removed it) still counts on its own.
 */
export async function countCompletedSessions(
  cycleId: string,
  tx: TransactionRunner = db,
): Promise<number> {
  const [row] = await tx
    .select({
      count: sql<number>`count(distinct coalesce(${workoutSessions.workoutDayId}::text, ${workoutSessions.id}::text))::int`,
    })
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

/**
 * Every session of the user that began on one calendar day of their zone,
 * whatever it was logged against: a planned day of any cycle, or an ad-hoc
 * workout with none. The cycle-scoped plan context has neither another cycle's
 * sessions nor ad-hoc ones, so a question about a whole day has to read here.
 * Each carries its completed sets, so the caller can tell a workout that was
 * trained from one discarded with nothing logged.
 */
export async function findSessionsOn(
  userId: string,
  day: string,
  timeZone: string,
  tx: TransactionRunner = db,
): Promise<{ id: string; status: string; completedSets: number }[]> {
  return tx
    .select({
      id: workoutSessions.id,
      status: workoutSessions.status,
      completedSets: completedSetCount(),
    })
    .from(workoutSessions)
    .where(
      and(
        eq(workoutSessions.userId, userId),
        sql`(${workoutSessions.startedAt} at time zone ${timeZone})::date = ${day}::date`,
      ),
    )
    .orderBy(asc(workoutSessions.id));
}

export async function findActiveSession(
  userId: string,
  tx: TransactionRunner = db,
): Promise<ActiveSessionRow | undefined> {
  const [row] = await tx
    .select({
      id: workoutSessions.id,
      startContext: workoutSessions.startContext,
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

  return row
    ? { ...row, startContext: readSessionStartContext(row.startContext) }
    : row;
}

export async function findSessionExerciseLogs(
  sessionId: string,
  tx: TransactionRunner = db,
): Promise<SessionExerciseLogRow[]> {
  return tx
    .select({
      id: exerciseLogs.id,
      targetSnapshot: exerciseLogs.targetSnapshot,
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
