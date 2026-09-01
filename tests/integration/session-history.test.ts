import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import { users } from "@/server/db/schema";
import {
  findSessionDetail,
  listRecentSessions,
} from "@/server/repositories/session-history";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import type { WorkoutOperation } from "@/lib/workouts/operations";
import {
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import {
  buildStartSession,
  resetWorkouts,
  seedPlan,
  type SeededPlan,
} from "../fixtures/workout-plan";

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
    { id: userId, displayName: "Lifter" },
    { id: otherUserId, displayName: "Other Lifter" },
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
}): Promise<{ sessionId: string; setIds: string[]; logIds: string[] }> {
  const start = buildStartSession({
    plan,
    dayOffset: options.dayOffset ?? 0,
    ...(options.startedAt === undefined ? {} : { startedAt: options.startedAt }),
  });
  await apply(start);

  const setIds = start.payload.exerciseLogs.flatMap((log) =>
    log.setLogs.map((set) => set.id),
  );
  const logIds = start.payload.exerciseLogs.map((log) => log.id);

  for (const setId of setIds.slice(0, options.completedSets ?? 0)) {
    await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: setId,
      payload: { completedAt: "2026-08-25T17:30:00Z", reps: 5, loadKg: 100 },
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

  it("shows one user nothing of another's training", async () => {
    await performWorkout({ completedSets: 2, end: "finish" });

    expect(await listRecentSessions(otherUserId)).toEqual([]);
  });
});

describe("findSessionDetail", () => {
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
