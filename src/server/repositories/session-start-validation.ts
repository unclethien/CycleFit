import {
  needsManualSetProgression,
  readPlannedSets,
} from "@/domain/workouts/planned-set-prescription";
import type { SessionStartContextV2 } from "@/domain/workouts/session-start-context";
import {
  isSupportedTimeBudgetVersions,
  selectTimeBudgetVariant,
  timeBudgetInputFromContext,
  timeBudgetMatchesSelection,
  UnsupportedTimeBudgetVersionError,
} from "@/domain/workouts/time-budget-variant";
import { verifyPreparationProof } from "@/server/workouts/preparation-token";
import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";

import type { TransactionRunner } from "@/server/db/client";
import {
  exerciseGroups,
  exercises,
  plannedExercises,
  trainingCycles,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import { REPEAT_NOT_CONFIRMED_CODE, type OperationOf } from "@/lib/workouts/operations";
import {
  plannedDate,
  activeBaselineRevision,
} from "@/server/repositories/cycle-revisions";
import type { CycleRevisionSnapshot } from "@/server/db/schema/cycle-revisions";
import { visibleExercisesFor } from "@/server/repositories/exercises";
import {
  conflict,
  lockCanonicalExercises,
  notFound,
  type Applied,
  type ApplyFailure,
  type LockedCanonicalExercise,
} from "@/server/repositories/session-write-support";
import {
  expectedPlannedSetRows,
  validatePlannedTargets,
  validateSetPayload,
} from "@/server/services/workout-domain-validation";

type HistoricalPlannedRow = typeof plannedExercises.$inferSelect &
  Pick<LockedCanonicalExercise, "active" | "modality" | "laterality" | "assisted">;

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
      assisted: exercise.assisted,
    });
  }
  return { ok: true, detail: rows };
}

type StartPayload = OperationOf<"start_session">["payload"];
type StartContext = NonNullable<StartPayload["startContext"]>;

type PlannedRow = Pick<
  typeof plannedExercises.$inferSelect,
  | "id"
  | "exerciseId"
  | "position"
  | "groupId"
  | "groupPosition"
  | "restSeconds"
  | "progressionStrategy"
  | "sets"
  | "plannedSets"
  | "repMin"
  | "repMax"
  | "targetLoadKg"
  | "targetAssistedLoadKg"
  | "targetRir"
  | "targetRpe"
  | "targetDurationSeconds"
  | "targetDistanceM"
> &
  Pick<LockedCanonicalExercise, "active" | "modality" | "laterality" | "assisted">;

/** Whether a recovered start still describes the plan it was made against. */
function validateHistoricalProvenance(
  userId: string,
  payload: StartPayload,
  historical: CycleRevisionSnapshot | undefined,
): ApplyFailure | null {
  if (
    historical &&
    (historical.cycle.status !== "active" ||
      historical.cycle.id !== payload.cycleId ||
      historical.cycle.userId !== userId ||
      !payload.workoutDayId)
  ) {
    return conflict("The original active plan cannot be verified.");
  }
  return null;
}

/** The frozen context against the start's own provenance and its logged slots. */
function validateFrozenContextIdentity(payload: StartPayload): ApplyFailure | null {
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
  return null;
}

/** Each captured prescription against the exercise slot and sets it rides on. */
function validateCapturedTargets(payload: StartPayload): ApplyFailure | null {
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
  return null;
}

/** Previous-performance sessions a prescription cites must be the user's own. */
async function validatePreviousSessions(
  tx: TransactionRunner,
  userId: string,
  payload: StartPayload,
): Promise<ApplyFailure | null> {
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
      return notFound(
        "The earlier workout these targets were based on no longer exists.",
      );
  }
  return null;
}

/** No exercise position, set id, or set number and side may repeat. */
function validateRowUniqueness(payload: StartPayload): ApplyFailure | null {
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
  return null;
}

/**
 * A start that names a cycle or a day but not both. Always a refusal; the only
 * question is whether the one it named exists, which decides 404 over 409.
 */
async function validateHalfPlannedStart(
  tx: TransactionRunner,
  userId: string,
  payload: StartPayload,
): Promise<ApplyFailure | null> {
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
  return null;
}

/**
 * What a workout outside the plan captures for each exercise: no target value,
 * no source, no prescription and no earlier workout. The engine reads that as
 * evidence it cannot grade, so it never raises a planned target.
 *
 * Without it a log would read as a record from before targets were captured and
 * be graded against whatever the plan says today, which is the one thing an
 * unplanned workout must not do.
 */
function isValueLessTarget(
  target: NonNullable<StartPayload["exerciseLogs"][number]["targetSnapshot"]>,
): boolean {
  return (
    !target.manual &&
    target.previousSessionId === null &&
    target.displayPrescription == null &&
    target.sets.every((set) =>
      Object.values(set.values).every((value) => value === null),
    )
  );
}

/** A workout with no plan: only visible, active exercises with valid sets. */
async function validateAdHocStart(
  tx: TransactionRunner,
  userId: string,
  payload: StartPayload,
): Promise<ApplyFailure | null> {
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
            assisted: exercises.assisted,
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

    const target = log.targetSnapshot;
    if (
      !target ||
      target.modality !== exercise.modality ||
      !isValueLessTarget(target)
    ) {
      return conflict(
        "An ad-hoc workout must record each exercise with empty targets of its own kind.",
      );
    }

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

type PlannedDayFacts = {
  dayId: string;
  /** The plan revision the workout is judged against. */
  effectiveRevision: number;
  /** The date the day falls on under that revision. */
  effectiveDate: string;
};

/**
 * The cycle and day a planned start names: that they exist, can host a workout,
 * still match the plan the start was made under, and have not already been
 * trained on that plan.
 */
async function validatePlannedDay(
  tx: TransactionRunner,
  userId: string,
  payload: StartPayload,
  cycleId: string,
  workoutDayId: string,
  historical: CycleRevisionSnapshot | undefined,
): Promise<Applied<PlannedDayFacts>> {
  const [cycle] = await tx
    .select({
      id: trainingCycles.id,
      status: trainingCycles.status,
      revision: trainingCycles.revision,
      startsOn: trainingCycles.startsOn,
    })
    .from(trainingCycles)
    .where(and(eq(trainingCycles.id, cycleId), eq(trainingCycles.userId, userId)))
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
    .where(and(eq(workoutDays.id, workoutDayId), eq(workoutDays.cycleId, cycleId)))
    .limit(1);

  if (!day) return notFound("That workout day does not exist.");
  const originalDay = historical?.days.find(
    (row) => row.id === workoutDayId && row.cycleId === cycle.id,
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

  return { ok: true, detail: { dayId: day.id, effectiveRevision, effectiveDate } };
}

/** The day's planned rows: the saved plan for a recovery, the live ones otherwise. */
async function loadPlannedRows(
  tx: TransactionRunner,
  userId: string,
  workoutDayId: string,
  dayId: string,
  historical: CycleRevisionSnapshot | undefined,
): Promise<Applied<PlannedRow[]>> {
  const historicalRows = historical
    ? await resolveHistoricalPlannedRows(tx, userId, historical, dayId)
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
          assisted: exercises.assisted,
        })
        .from(plannedExercises)
        .innerJoin(
          exercises,
          and(
            eq(exercises.id, plannedExercises.exerciseId),
            visibleExercisesFor(userId),
          ),
        )
        .where(eq(plannedExercises.workoutDayId, workoutDayId))
        .for("share")
        .orderBy(asc(plannedExercises.position), asc(plannedExercises.id));
  return { ok: true, detail: planned };
}

/**
 * The frozen context's groups, slots and (for a shorter workout) time budget
 * against the planned rows the server holds.
 */
async function validateFrozenPlan(
  tx: TransactionRunner,
  userId: string,
  context: StartContext,
  historical: CycleRevisionSnapshot | undefined,
  dayId: string,
  planned: readonly PlannedRow[],
  plan: Pick<PlannedDayFacts, "effectiveRevision" | "effectiveDate">,
): Promise<ApplyFailure | null> {
  const groups = historical
    ? historical.groups.filter((group) => group.workoutDayId === dayId)
    : await tx
        .select()
        .from(exerciseGroups)
        .where(eq(exerciseGroups.workoutDayId, dayId))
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
      revision: plan.effectiveRevision,
      plannedFor: plan.effectiveDate,
    });
    if (invalid) return invalid;
  }
  return null;
}

/**
 * A retired exercise a plan day still carries is startable: the plan is the
 * person's own, the logger notes the exercise is retired, and it can be
 * substituted or set aside there. Refusing the whole start over it would park
 * a workout nobody can fix from the gym floor.
 */
function validatePlanTargets(planned: readonly PlannedRow[]): ApplyFailure | null {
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
  return null;
}

/** Every logged exercise and set against the planned row it claims to fulfil. */
async function validateLogsAgainstPlan(
  tx: TransactionRunner,
  userId: string,
  payload: StartPayload,
  planned: readonly PlannedRow[],
): Promise<ApplyFailure | null> {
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

/**
 * Decides whether a start may be written, or why not.
 *
 * The checks run in a fixed order and the first refusal wins, so an earlier
 * check shadows a later one: payload-only checks first, then the ones that read
 * the database, then the day's planned rows against the frozen context and the
 * logs. `historical` is set only on the server-owned recovery path.
 */
export async function validateStartSession(
  tx: TransactionRunner,
  userId: string,
  operation: OperationOf<"start_session">,
  historical?: CycleRevisionSnapshot,
): Promise<ApplyFailure | null> {
  const { payload } = operation;

  const provenance = validateHistoricalProvenance(userId, payload, historical);
  if (provenance) return provenance;
  const identity = validateFrozenContextIdentity(payload);
  if (identity) return identity;
  const captured = validateCapturedTargets(payload);
  if (captured) return captured;
  const previous = await validatePreviousSessions(tx, userId, payload);
  if (previous) return previous;
  const unique = validateRowUniqueness(payload);
  if (unique) return unique;
  const halfPlanned = await validateHalfPlannedStart(tx, userId, payload);
  if (halfPlanned) return halfPlanned;

  const { cycleId, workoutDayId } = payload;
  if (cycleId == null || workoutDayId == null) {
    return validateAdHocStart(tx, userId, payload);
  }

  const plannedDay = await validatePlannedDay(
    tx,
    userId,
    payload,
    cycleId,
    workoutDayId,
    historical,
  );
  if (!plannedDay.ok) return plannedDay;
  const { dayId, effectiveRevision, effectiveDate } = plannedDay.detail;

  const plannedRows = await loadPlannedRows(
    tx,
    userId,
    workoutDayId,
    dayId,
    historical,
  );
  if (!plannedRows.ok) return plannedRows;
  const planned = plannedRows.detail;

  if (payload.startContext) {
    const frozen = await validateFrozenPlan(
      tx,
      userId,
      payload.startContext,
      historical,
      dayId,
      planned,
      { effectiveRevision, effectiveDate },
    );
    if (frozen) return frozen;
  }

  const targets = validatePlanTargets(planned);
  if (targets) return targets;

  return validateLogsAgainstPlan(tx, userId, payload, planned);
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
