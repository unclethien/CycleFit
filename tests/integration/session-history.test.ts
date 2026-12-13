import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import { exercises, trainingCycles, users, workoutDays } from "@/server/db/schema";
import { findSessionDetail } from "@/server/repositories/session-history";
import { findSessionSetLogs } from "@/server/repositories/session-reads";
import { completedSetCount } from "@/lib/workouts/workout-summary";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import type { WorkoutOperation } from "@/lib/workouts/operations";
import {
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import {
  buildStartSession,
  plannedForDay,
  resetWorkouts,
  seedPlan,
  type SeededPlan,
} from "../fixtures/workout-plan";
import { listRecentSessions } from "../fixtures/recent-sessions";
import { makeDeferrable, shorterStart } from "../fixtures/time-budget-start";

/**
 * Reading a finished workout back (PRODUCT_SPEC §27 journey 14).
 *
 * Two things need holding here, and only the first is obvious.
 *
 * The counts must describe what was PERFORMED, not what was planned.
 * `start_session` materializes a set row for every set the plan asked for, so a
 * history list that counted rows would report a workout where one set was done
 * as a workout of nine — and the user would have no way to tell a session they
 * abandoned after a warm-up from one they completed.
 *
 * The second is ownership. `exercise_logs` and `set_logs` carry no `user_id` of
 * their own, so the detail read's only defence is that it scopes the SESSION by
 * user and hangs every later query off the id that query returned. Drop the
 * `user_id` predicate and the happy path still passes perfectly — on somebody
 * else's workout. The cross-user cases are what make that a failing test.
 */

let catalog: SeededCatalog;
let plan: SeededPlan;
let userId: string;
let otherUserId: string;

beforeEach(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  userId = uuidv7();
  otherUserId = uuidv7();
  await db.insert(users).values([
    { id: userId, username: "session-history-1", displayName: "Lifter" },
    { id: otherUserId, username: "session-history-2", displayName: "Other Lifter" },
  ]);

  plan = await seedPlan({ userId, catalog });
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

async function apply(operation: WorkoutOperation, asUser = userId): Promise<void> {
  const outcome = await applyWorkoutOperation({ userId: asUser, operation });
  if (outcome.status === "rejected") {
    throw new Error(`${operation.kind} rejected: ${outcome.message}`);
  }
}

/**
 * A workout begun, partly performed and finished.
 *
 * `completedSets` counts across the whole session in the order the fixture
 * produced the rows, so it spans exercises rather than filling the first one —
 * which is what a real workout looks like when someone stops early.
 */
async function performWorkout(options: {
  dayOffset?: number;
  completedSets?: number;
  startedAt?: string;
  end?: "finish" | "abandon" | null;
  painOnFirstExercise?: boolean;
  detailedMeasurements?: boolean;
}): Promise<{ sessionId: string; setIds: string[]; logIds: string[] }> {
  const start = buildStartSession({
    plan,
    dayOffset: options.dayOffset ?? 0,
    ...(options.startedAt === undefined ? {} : { startedAt: options.startedAt }),
  });
  await apply(start);

  const sessionSets = start.payload.exerciseLogs.flatMap((log) => {
    const planned = plan.planned.find((row) => row.exerciseId === log.exerciseId);
    if (!planned) throw new Error("fixture produced an unknown exercise log");
    return log.setLogs.map((set) => ({ id: set.id, modality: planned.modality }));
  });
  const setIds = sessionSets.map((set) => set.id);
  const logIds = start.payload.exerciseLogs.map((log) => log.id);

  for (const set of sessionSets.slice(0, options.completedSets ?? 0)) {
    const measurements =
      set.modality === "strength"
        ? {
            reps: 5,
            loadKg: 100,
            ...(options.detailedMeasurements
              ? { rir: 2, effortScale: "rir" as const }
              : {}),
          }
        : set.modality === "bodyweight"
          ? {
              reps: 5,
              ...(options.detailedMeasurements
                ? {
                    addedLoadKg: 10,
                    bodyweightKg: 82.5,
                    rpe: 8.5,
                    effortScale: "rpe" as const,
                  }
                : {}),
            }
          : { durationSeconds: 5 };
    await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: set.id,
      payload: { completedAt: "2026-08-25T17:30:00Z", ...measurements },
    });
  }

  if (options.painOnFirstExercise === true) {
    await apply({
      operationId: uuidv7(),
      kind: "flag_pain",
      entityId: logIds[0]!,
      payload: { painFlag: true },
    });
  }

  if (options.end === "finish") {
    await apply({
      operationId: uuidv7(),
      kind: "finish_session",
      entityId: start.entityId,
      payload: { completedAt: "2026-08-25T18:15:00Z", energy: 2, notes: "Cut short" },
    });
  } else if (options.end === "abandon") {
    await apply({
      operationId: uuidv7(),
      kind: "abandon_session",
      entityId: start.entityId,
      payload: { completedAt: "2026-08-25T17:45:00Z" },
    });
  }

  return { sessionId: start.entityId, setIds, logIds };
}

describe("listRecentSessions", () => {
  it("returns nothing for a user who has never trained", async () => {
    expect(await listRecentSessions(userId)).toEqual([]);
  });

  it("counts the sets that were performed, not the ones that were planned", async () => {
    // Three exercises of three sets each are materialized; two were done.
    const { setIds } = await performWorkout({ completedSets: 2, end: "finish" });
    expect(setIds.length).toBeGreaterThan(2);

    const [session] = await listRecentSessions(userId);

    expect(session?.completedSetCount).toBe(2);
    expect(session?.exerciseCount).toBe(3);
  });

  it("counts a one-sided set once, when both sides are done, as the finish sheet does", async () => {
    /*
     * Day 0's second exercise is one-sided: its first set is two rows. Four
     * rows done are the first exercise's three sets and one side of that set,
     * which is three sets; the fifth row finishes the set and makes four.
     */
    const { sessionId, setIds } = await performWorkout({ completedSets: 4, end: null });
    const clientCount = async () =>
      completedSetCount({
        exerciseLogs: Object.values(
          Object.groupBy(
            await findSessionSetLogs(sessionId),
            (row) => row.exerciseLogId,
          ),
        ).map((rows) => ({ setLogs: rows ?? [] })),
      });

    expect((await listRecentSessions(userId))[0]?.completedSetCount).toBe(3);
    expect(await clientCount()).toBe(3);

    await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: setIds[4]!,
      payload: { completedAt: "2026-08-25T17:31:00Z", reps: 5 },
    });

    expect((await listRecentSessions(userId))[0]?.completedSetCount).toBe(4);
    expect(await clientCount()).toBe(4);
  });

  it("carries the status and the completion the finish recorded", async () => {
    await performWorkout({ completedSets: 3, end: "finish" });

    const [session] = await listRecentSessions(userId);

    expect(session?.status).toBe("completed");
    expect(session?.completedAt).toEqual(new Date("2026-08-25T18:15:00Z"));
    expect(session?.energy).toBe(2);
  });

  it("keeps an abandoned workout, and says that is what it is", async () => {
    // The applier deletes no log, so history must not lose one either: an
    // abandoned workout still happened (§17).
    await performWorkout({ completedSets: 1, end: "abandon" });

    const [session] = await listRecentSessions(userId);

    expect(session?.status).toBe("abandoned");
    expect(session?.completedSetCount).toBe(1);
  });

  it("lists a workout still under way rather than hiding it", async () => {
    /*
     * Someone who force-quit mid-session and never came back would otherwise
     * have no record of it anywhere. The status column says what it is, and
     * labelling is the screen's job, not this query's.
     */
    await performWorkout({ completedSets: 1, end: null });

    const [session] = await listRecentSessions(userId);

    expect(session?.status).toBe("active");
    expect(session?.completedAt).toBeNull();
  });

  it("counts the exercises a pain flag was recorded against", async () => {
    await performWorkout({
      completedSets: 1,
      painOnFirstExercise: true,
      end: "finish",
    });

    const [session] = await listRecentSessions(userId);

    expect(session?.painFlagCount).toBe(1);
  });

  it("orders newest first by when the workout began", async () => {
    const older = await performWorkout({
      dayOffset: 0,
      startedAt: "2026-08-20T17:00:00Z",
      end: "finish",
    });
    const newer = await performWorkout({
      dayOffset: 2,
      startedAt: "2026-08-27T17:00:00Z",
      end: "finish",
    });

    const sessions = await listRecentSessions(userId);

    expect(sessions.map((session) => session.id)).toEqual([
      newer.sessionId,
      older.sessionId,
    ]);
  });

  it("honours the limit", async () => {
    await performWorkout({
      dayOffset: 0,
      startedAt: "2026-08-20T17:00:00Z",
      end: "finish",
    });
    await performWorkout({
      dayOffset: 2,
      startedAt: "2026-08-22T17:00:00Z",
      end: "finish",
    });

    expect(await listRecentSessions(userId, 1)).toHaveLength(1);
  });

  it("names the planned day the workout came from", async () => {
    await performWorkout({ end: "finish" });

    const [session] = await listRecentSessions(userId);

    // The fixture names its days, so a null here would mean the join is wrong
    // rather than that the workout was ad hoc.
    expect(session?.dayName).not.toBeNull();
  });

  it("keeps performed day and exercise metadata after catalog edits", async () => {
    const { sessionId } = await performWorkout({ completedSets: 1, end: "finish" });
    const before = await findSessionDetail(userId, sessionId);
    const originalExercise = before?.exercises[0];
    const originalDayName = before?.dayName;
    if (!originalExercise || originalDayName === undefined) {
      throw new Error("fixture produced no history metadata");
    }

    await db
      .update(workoutDays)
      .set({ name: "Renamed day" })
      .where(eq(workoutDays.id, plan.dayIdByOffset[0]!));
    await db
      .update(exercises)
      .set({
        name: "Renamed exercise",
        slug: `renamed-${uuidv7()}`,
        modality: "timed",
        laterality: "none",
      })
      .where(eq(exercises.id, originalExercise.exerciseId));

    const after = await findSessionDetail(userId, sessionId);
    const [summary] = await listRecentSessions(userId);
    expect(summary?.dayName).toBe(originalDayName);
    expect(after?.dayName).toBe(originalDayName);
    expect(after?.exercises[0]).toMatchObject({
      name: originalExercise.name,
      slug: originalExercise.slug,
      modality: originalExercise.modality,
      laterality: originalExercise.laterality,
    });
  });

  it("keeps an intentionally unnamed performed day null after the plan is named", async () => {
    await db
      .update(workoutDays)
      .set({ name: null })
      .where(eq(workoutDays.id, plan.dayIdByOffset[0]!));
    const { sessionId } = await performWorkout({ end: "finish" });

    await db
      .update(workoutDays)
      .set({ name: "Named later" })
      .where(eq(workoutDays.id, plan.dayIdByOffset[0]!));

    expect((await listRecentSessions(userId))[0]?.dayName).toBeNull();
    expect((await findSessionDetail(userId, sessionId))?.dayName).toBeNull();
  });

  it("keeps the performed day name when its source cycle is deleted", async () => {
    const { sessionId } = await performWorkout({ end: "finish" });
    const originalDayName = (await findSessionDetail(userId, sessionId))?.dayName;
    if (originalDayName === null || originalDayName === undefined) {
      throw new Error("fixture produced no performed day name");
    }

    await db.delete(trainingCycles).where(eq(trainingCycles.id, plan.cycleId));

    expect((await listRecentSessions(userId))[0]?.dayName).toBe(originalDayName);
    expect((await findSessionDetail(userId, sessionId))?.dayName).toBe(originalDayName);
  });

  it("shows one user nothing of another's training", async () => {
    await performWorkout({ completedSets: 2, end: "finish" });

    expect(await listRecentSessions(otherUserId)).toEqual([]);
  });
});

describe("findSessionDetail", () => {
  it("snapshots canonical metadata when an exercise is substituted", async () => {
    const { sessionId, logIds } = await performWorkout({ end: null });
    const before = await findSessionDetail(userId, sessionId);
    const original = before?.exercises[0];
    if (!original) throw new Error("fixture produced no exercise history");

    const candidateIndex = catalog.specByIndex.findIndex(
      (spec, index) =>
        spec.active &&
        catalog.idByIndex[index] !== original.exerciseId &&
        spec.modality === original.modality &&
        spec.laterality === original.laterality,
    );
    const candidate = catalog.specByIndex[candidateIndex];
    const candidateId = catalog.idByIndex[candidateIndex];
    if (!candidate || !candidateId) throw new Error("fixture produced no substitute");

    await apply({
      operationId: uuidv7(),
      kind: "substitute_exercise",
      entityId: logIds[0]!,
      payload: { exerciseId: candidateId },
    });
    await apply({
      operationId: uuidv7(),
      kind: "finish_session",
      entityId: sessionId,
      payload: { completedAt: "2026-08-25T18:15:00Z" },
    });
    await db
      .update(exercises)
      .set({
        name: "Changed later",
        slug: `changed-${uuidv7()}`,
        modality: "cardio",
        laterality: candidate.laterality === "none" ? "bilateral" : "none",
      })
      .where(eq(exercises.id, candidateId));

    expect((await findSessionDetail(userId, sessionId))?.exercises[0]).toMatchObject({
      exerciseId: candidateId,
      name: candidate.name,
      slug: candidate.slug,
      modality: candidate.modality,
      laterality: candidate.laterality,
    });
  });

  it("returns the workout with its exercises and the sets under each", async () => {
    const { sessionId } = await performWorkout({ completedSets: 4, end: "finish" });

    const detail = await findSessionDetail(userId, sessionId);

    expect(detail?.id).toBe(sessionId);
    expect(detail?.status).toBe("completed");
    expect(detail?.notes).toBe("Cut short");
    expect(detail?.exercises).toHaveLength(3);

    const completed = detail!.exercises.flatMap((exercise) =>
      exercise.sets.filter((set) => set.completed),
    );
    expect(completed).toHaveLength(4);
  });

  it("names each exercise rather than leaving the caller an id", async () => {
    const { sessionId } = await performWorkout({ end: "finish" });

    const detail = await findSessionDetail(userId, sessionId);

    for (const exercise of detail?.exercises ?? []) {
      expect(exercise.name.length).toBeGreaterThan(0);
      expect(exercise.slug.length).toBeGreaterThan(0);
      // Read by the screen to pick which measurements to show, exactly as the
      // logger's set rows do.
      expect(exercise.modality.length).toBeGreaterThan(0);
    }
  });

  it("keeps what was recorded on a completed set", async () => {
    const { sessionId } = await performWorkout({ completedSets: 1, end: "finish" });

    const detail = await findSessionDetail(userId, sessionId);
    const set = detail?.exercises
      .flatMap((exercise) => exercise.sets)
      .find((candidate) => candidate.completed);

    expect(set?.reps).toBe(5);
    // Numeric comes back as text, unparsed, so a load reads back at the scale
    // the column stores rather than as a float that prints differently.
    expect(set?.loadKg).toBe("100.00");
  });

  it("keeps bodyweight, added load, and explicit effort in completed history", async () => {
    const { sessionId } = await performWorkout({
      completedSets: 4,
      detailedMeasurements: true,
      end: "finish",
    });

    const detail = await findSessionDetail(userId, sessionId);
    const bodyweight = detail?.exercises
      .flatMap((exercise) => exercise.sets)
      .find((set) => set.bodyweightKg !== null);

    expect(bodyweight).toMatchObject({
      bodyweightKg: "82.50",
      addedLoadKg: "10.00",
      rpe: "8.5",
      effortScale: "rpe",
    });
  });

  it("orders sets by number within an exercise", async () => {
    const { sessionId } = await performWorkout({ completedSets: 3, end: "finish" });

    const detail = await findSessionDetail(userId, sessionId);
    const first = detail?.exercises[0];

    expect(first?.sets.map((set) => set.setNumber)).toEqual([1, 2, 3]);
  });

  it("carries the pain flag through to the detail", async () => {
    const { sessionId, logIds } = await performWorkout({
      painOnFirstExercise: true,
      end: "finish",
    });

    const detail = await findSessionDetail(userId, sessionId);
    const flagged = detail?.exercises.find((exercise) => exercise.id === logIds[0]);

    expect(flagged?.painFlag).toBe(true);
  });

  it("reads a shortened workout back with the whole day it set aside", async () => {
    const trailing = plannedForDay(plan, 0).at(-1);
    if (trailing === undefined) throw new Error("fixture produced no day to shorten");
    await makeDeferrable(trailing.exerciseId);

    const { operation, selection, budgetMinutes } = await shorterStart({
      userId,
      now: new Date("2026-08-24T18:00:00Z"),
    });
    await apply(operation);
    await apply({
      operationId: uuidv7(),
      kind: "finish_session",
      entityId: operation.entityId,
      payload: { completedAt: "2026-08-24T18:40:00Z" },
    });

    const detail = await findSessionDetail(userId, operation.entityId);

    // Only the accepted work has rows to read, and the reason the rest is
    // missing is on the session rather than inferred from its absence.
    expect(detail?.exercises).toHaveLength(selection.acceptedSlotIds.length);
    const context = detail?.startContext;
    expect(context?.version).toBe(2);
    if (context?.version !== 2) return;
    expect(context.timeBudget.budgetMinutes).toBe(budgetMinutes);
    expect(context.timeBudget.deferredUnitIds).toEqual(selection.deferredUnitIds);
    expect(context.baseSlots).toHaveLength(plannedForDay(plan, 0).length);
    expect(
      context.baseSlots
        .filter((slot) => !context.acceptedSlotIds.includes(slot.id))
        .map((slot) => slot.id),
    ).toEqual(selection.deferredSlotIds);
    // The deferred slot can still be named on the page: the frozen day carries
    // its own description, and no log of it exists to look one up from.
    expect(
      context.baseSlots.find((slot) => slot.id === trailing.id)?.name.length,
    ).toBeGreaterThan(0);
  });

  it("returns null for a session that does not exist", async () => {
    expect(await findSessionDetail(userId, uuidv7())).toBeNull();
  });

  /**
   * The case that fails loudly if the `user_id` predicate is ever dropped. The
   * session id is real and the logs are real; the only thing wrong is who is
   * asking.
   */
  it("refuses another user's workout even with the right session id", async () => {
    const { sessionId } = await performWorkout({ completedSets: 2, end: "finish" });

    expect(await findSessionDetail(otherUserId, sessionId)).toBeNull();
  });
});
