import "server-only";
import { and, eq, inArray } from "drizzle-orm";

import type { TransactionRunner } from "@/server/db/client";
import { isUniqueViolation } from "@/server/db/errors";
import {
  bodyweightEntries,
  dailyCheckins,
  exerciseLogs,
  setLogs,
  workoutSessions,
} from "@/server/db/schema";
import { MAX_SET_NUMBER, type OperationOf } from "@/lib/workouts/operations";
import { refreshSessionRecords } from "@/server/services/records";
import { upsertPerformed } from "@/server/repositories/user-exercise-preferences";
import { validateSetPayload } from "@/server/services/workout-domain-validation";
import {
  conflict,
  findOwnedExerciseLogContext,
  findOwnedSetContext,
  lockCanonicalExercises,
  lockOwnedActiveSession,
  measurementValues,
  notAfter,
  notFound,
  opposingEffortValue,
  ownedExerciseLog,
  ownedSetLog,
  stripUndefined,
  type Applied,
} from "@/server/repositories/session-write-support";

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
    candidate.laterality !== original.laterality ||
    candidate.assisted !== original.assisted
  ) {
    return conflict(
      "A substitute has to be the same type of exercise, on the same sides, with the same assistance.",
    );
  }

  const updated = await tx
    .update(exerciseLogs)
    .set({
      exerciseId: payload.exerciseId,
      substituted: true,
      substitutionReason: payload.reason,
      // The tap's own time, bounded like a tick's, so a second swap moves it
      // forward and sets ticked since compare on the same clock.
      substitutedAt:
        payload.substitutedAt === undefined
          ? new Date()
          : notAfter(new Date(payload.substitutedAt)),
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

/** The time a session closing now may record, bounded by `boundedEndTime`. */
async function sessionEndTime(
  tx: TransactionRunner,
  sessionId: string,
  requested: string,
): Promise<Date> {
  const [started] = await tx
    .select({ startedAt: workoutSessions.startedAt })
    .from(workoutSessions)
    .where(eq(workoutSessions.id, sessionId))
    .limit(1);
  return boundedEndTime(new Date(requested), started?.startedAt ?? null, new Date());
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

  const completedAt = await sessionEndTime(tx, operation.entityId, payload.completedAt);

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

  if (updated.length === 0) return notFound("That workout does not exist.");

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

  // Bounded like a finish: an abandoned session's end is still its duration.
  const completedAt = await sessionEndTime(
    tx,
    operation.entityId,
    operation.payload.completedAt,
  );

  const updated = await tx
    .update(workoutSessions)
    .set({ status: "abandoned", completedAt })
    .where(
      and(
        eq(workoutSessions.id, operation.entityId),
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.status, "active"),
      ),
    )
    .returning({ id: workoutSessions.id });

  if (updated.length === 0) return notFound("That workout does not exist.");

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
