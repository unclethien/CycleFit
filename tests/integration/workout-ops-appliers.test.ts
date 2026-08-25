import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  bodyweightEntries,
  dailyCheckins,
  exerciseLogs,
  setLogs,
  users,
  workoutSessions,
} from "@/server/db/schema";
import type { WorkoutOperation } from "@/lib/workouts/operations";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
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

/**
 * What each of the ten operations actually writes, and whose rows it refuses to
 * touch.
 *
 * Ownership is the half that cannot be inferred from a green happy path. Every
 * applier scopes its statement to the caller by joining back to
 * `workout_sessions.user_id`; drop that join and each of these writes still
 * works perfectly — on somebody else's workout. The cross-user table at the end
 * is what makes that a failing test rather than a code review question.
 */

let catalog: SeededCatalog;
let plan: SeededPlan;
let userId: string;
let otherUserId: string;

/** A complete session belonging to the OTHER user, as a cross-user target. */
let foreign: {
  sessionId: string;
  exerciseLogId: string;
  setLogId: string;
};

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

  const otherPlan = await seedPlan({ userId: otherUserId, catalog });
  const otherStart = buildStartSession({ plan: otherPlan, dayOffset: 0 });
  const applied = await applyWorkoutOperation({
    userId: otherUserId,
    operation: otherStart,
  });
  if (applied.status === "rejected") throw new Error(applied.message);

  const log = otherStart.payload.exerciseLogs[0];
  const set = log?.setLogs[0];
  if (!log || !set) throw new Error("fixture produced no logs");
  foreign = { sessionId: otherStart.entityId, exerciseLogId: log.id, setLogId: set.id };
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

/** Applies an operation for the signed-in user, failing loudly on rejection. */
async function apply(operation: WorkoutOperation): Promise<void> {
  const outcome = await applyWorkoutOperation({ userId, operation });
  if (outcome.status === "rejected") {
    throw new Error(`${operation.kind} rejected: ${outcome.message}`);
  }
}

async function startToday(): Promise<ReturnType<typeof buildStartSession>> {
  const operation = buildStartSession({ plan, dayOffset: 0 });
  await apply(operation);
  return operation;
}

describe("start_session", () => {
  it("materializes the tree with the ids the client minted", async () => {
    const operation = await startToday();

    const [session] = await db
      .select({
        id: workoutSessions.id,
        status: workoutSessions.status,
        cycleId: workoutSessions.cycleId,
        workoutDayId: workoutSessions.workoutDayId,
        timezone: workoutSessions.timezone,
      })
      .from(workoutSessions)
      .where(eq(workoutSessions.id, operation.entityId));

    // The server inserted the id it was given. A server-minted id would be
    // unreachable by every operation the phone has already queued against it.
    expect(session?.id).toBe(operation.entityId);
    expect(session?.status).toBe("active");
    expect(session?.cycleId).toBe(plan.cycleId);
    expect(session?.workoutDayId).toBe(operation.payload.workoutDayId);
    expect(session?.timezone).toBe("America/Chicago");

    const logs = await db
      .select({ id: exerciseLogs.id, exerciseId: exerciseLogs.exerciseId })
      .from(exerciseLogs)
      .where(eq(exerciseLogs.sessionId, operation.entityId));

    expect(logs.map((row) => row.id).sort()).toEqual(
      operation.payload.exerciseLogs.map((log) => log.id).sort(),
    );
    expect(logs.map((row) => row.exerciseId).sort()).toEqual(
      plannedForDay(plan, 0)
        .map((planned) => planned.exerciseId)
        .sort(),
    );

    const sets = await db
      .select({ id: setLogs.id, completed: setLogs.completed })
      .from(setLogs)
      .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
      .where(eq(exerciseLogs.sessionId, operation.entityId));

    expect(sets).toHaveLength(operation.payload.exerciseLogs.length * 3);
    expect(sets.every((row) => row.completed === false)).toBe(true);
  });

  it("answers 409 when a workout is already active", async () => {
    await startToday();

    const second = await applyWorkoutOperation({
      userId,
      operation: buildStartSession({ plan, dayOffset: 2 }),
    });

    expect(second.status).toBe("rejected");
    if (second.status !== "rejected") return;
    expect(second.reason).toBe("conflict");

    const sessions = await db
      .select({ id: workoutSessions.id })
      .from(workoutSessions)
      .where(eq(workoutSessions.userId, userId));
    expect(sessions).toHaveLength(1);
  });

  it("refuses a cycle belonging to someone else", async () => {
    const otherPlan = await seedPlan({
      userId: otherUserId,
      catalog,
      status: "draft",
    });
    const operation = buildStartSession({ plan: otherPlan, dayOffset: 0 });

    const outcome = await applyWorkoutOperation({ userId, operation });

    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.reason).toBe("not_found");
    // Nothing written: the foreign keys alone would have accepted every row.
    expect(
      await db
        .select({ id: workoutSessions.id })
        .from(workoutSessions)
        .where(eq(workoutSessions.userId, userId)),
    ).toHaveLength(0);
  });

  it("refuses a workout day from another user's cycle", async () => {
    // A crafted payload rather than anything a client would send: own cycle id,
    // someone else's day. The day's foreign key would accept it, and the
    // session would then claim to be working through a plan its author never
    // saw.
    const theirs = await seedPlan({ userId: otherUserId, catalog, status: "draft" });
    const mine = buildStartSession({ plan, dayOffset: 0 });

    const outcome = await applyWorkoutOperation({
      userId,
      operation: {
        ...mine,
        payload: {
          ...mine.payload,
          workoutDayId: theirs.dayIdByOffset[0] ?? "",
          exerciseLogs: [],
        },
      },
    });

    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.reason).toBe("not_found");
  });

  it("refuses another user's workout day even with no cycle named", async () => {
    const theirs = await seedPlan({ userId: otherUserId, catalog, status: "draft" });
    const mine = buildStartSession({ plan, dayOffset: 0 });

    const outcome = await applyWorkoutOperation({
      userId,
      operation: {
        ...mine,
        payload: {
          ...mine.payload,
          cycleId: null,
          workoutDayId: theirs.dayIdByOffset[0] ?? "",
          exerciseLogs: [],
        },
      },
    });

    // Omitting the cycle id must not skip the ownership check with it.
    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.reason).toBe("not_found");
  });

  it("refuses a planned exercise belonging to someone else", async () => {
    const otherPlan = await seedPlan({
      userId: otherUserId,
      catalog,
      status: "draft",
    });
    const mine = buildStartSession({ plan, dayOffset: 0 });
    const theirs = plannedForDay(otherPlan, 0)[0];
    if (!theirs) throw new Error("fixture produced no planned exercises");

    const firstLog = mine.payload.exerciseLogs[0];
    if (!firstLog) throw new Error("fixture produced no logs");

    const outcome = await applyWorkoutOperation({
      userId,
      operation: {
        ...mine,
        payload: {
          ...mine.payload,
          exerciseLogs: [
            { ...firstLog, plannedExerciseId: theirs.id },
            ...mine.payload.exerciseLogs.slice(1),
          ],
        },
      },
    });

    // A log claiming to fulfil a plan its author never saw.
    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.reason).toBe("not_found");
  });
});

describe("set operations", () => {
  it("records what was performed on complete_set", async () => {
    const operation = await startToday();
    const setLogId = operation.payload.exerciseLogs[0]?.setLogs[0]?.id;
    if (!setLogId) throw new Error("fixture produced no set logs");

    await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: setLogId,
      payload: {
        completedAt: "2026-08-25T17:12:00Z",
        loadKg: 62.5,
        reps: 9,
        rir: 2,
        effortScale: "rir",
        entryUnit: "lb",
      },
    });

    const [row] = await db
      .select({
        completed: setLogs.completed,
        completedAt: setLogs.completedAt,
        loadKg: setLogs.loadKg,
        reps: setLogs.reps,
        rir: setLogs.rir,
        effortScale: setLogs.effortScale,
        entryUnit: setLogs.entryUnit,
      })
      .from(setLogs)
      .where(eq(setLogs.id, setLogId));

    expect(row?.completed).toBe(true);
    expect(row?.completedAt?.toISOString()).toBe("2026-08-25T17:12:00.000Z");
    expect(row?.loadKg).toBe("62.50");
    expect(row?.reps).toBe(9);
    expect(row?.rir).toBe(2);
    // RIR and RPE are never conflated: the scale the user recorded is stored.
    expect(row?.effortScale).toBe("rir");
    expect(row?.entryUnit).toBe("lb");
  });

  it("leaves a set completed when edit_set corrects it", async () => {
    const operation = await startToday();
    const setLogId = operation.payload.exerciseLogs[0]?.setLogs[0]?.id;
    if (!setLogId) throw new Error("fixture produced no set logs");

    await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: setLogId,
      payload: { completedAt: "2026-08-25T17:12:00Z", loadKg: 60, reps: 8 },
    });
    await apply({
      operationId: uuidv7(),
      kind: "edit_set",
      entityId: setLogId,
      payload: { reps: 10 },
    });

    const [row] = await db
      .select({
        completed: setLogs.completed,
        reps: setLogs.reps,
        loadKg: setLogs.loadKg,
      })
      .from(setLogs)
      .where(eq(setLogs.id, setLogId));

    expect(row?.reps).toBe(10);
    // An edit changes what it names and nothing else — the load is untouched
    // and the set is still done.
    expect(row?.loadKg).toBe("60.00");
    expect(row?.completed).toBe(true);
  });

  it("adds a set the plan did not contain", async () => {
    const operation = await startToday();
    const exerciseLogId = operation.payload.exerciseLogs[0]?.id;
    if (!exerciseLogId) throw new Error("fixture produced no logs");

    const setLogId = uuidv7();
    await apply({
      operationId: uuidv7(),
      kind: "add_set",
      entityId: setLogId,
      payload: {
        exerciseLogId,
        setNumber: 4,
        completed: true,
        completedAt: "2026-08-25T17:30:00Z",
        reps: 6,
        loadKg: 65,
      },
    });

    const rows = await db
      .select({ id: setLogs.id, setNumber: setLogs.setNumber })
      .from(setLogs)
      .where(eq(setLogs.exerciseLogId, exerciseLogId));

    expect(rows).toHaveLength(4);
    expect(rows.find((row) => row.id === setLogId)?.setNumber).toBe(4);
  });

  it("records two rows for the two sides of a unilateral set", async () => {
    const operation = await startToday();
    const exerciseLogId = operation.payload.exerciseLogs[0]?.id;
    const setLogId = operation.payload.exerciseLogs[0]?.setLogs[0]?.id;
    if (!exerciseLogId || !setLogId) throw new Error("fixture produced no logs");

    await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: setLogId,
      payload: { completedAt: "2026-08-25T17:12:00Z", reps: 8, side: "left" },
    });

    const rightId = uuidv7();
    await apply({
      operationId: uuidv7(),
      kind: "add_set",
      entityId: rightId,
      payload: {
        exerciseLogId,
        // Sharing the set number is the convention DATA_MODEL.md fixes —
        // never one row with the reps doubled.
        setNumber: 1,
        side: "right",
        completed: true,
        completedAt: "2026-08-25T17:13:00Z",
        reps: 7,
      },
    });

    const rows = await db
      .select({ side: setLogs.side, reps: setLogs.reps })
      .from(setLogs)
      .where(and(eq(setLogs.exerciseLogId, exerciseLogId), eq(setLogs.setNumber, 1)));

    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.side).sort()).toEqual(["left", "right"]);
  });

  it("removes a set, and a second removal finds nothing", async () => {
    const operation = await startToday();
    const setLogId = operation.payload.exerciseLogs[0]?.setLogs[0]?.id;
    if (!setLogId) throw new Error("fixture produced no set logs");

    await apply({
      operationId: uuidv7(),
      kind: "remove_set",
      entityId: setLogId,
      payload: {},
    });

    expect(
      await db.select({ id: setLogs.id }).from(setLogs).where(eq(setLogs.id, setLogId)),
    ).toHaveLength(0);

    // A DIFFERENT operation id removing the same set is not a replay; there is
    // simply nothing left to remove.
    const again = await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "remove_set",
        entityId: setLogId,
        payload: {},
      },
    });

    expect(again.status).toBe("rejected");
    if (again.status !== "rejected") return;
    expect(again.reason).toBe("not_found");
  });
});

describe("exercise-log operations", () => {
  it("swaps the performed exercise on substitute_exercise", async () => {
    const operation = await startToday();
    const exerciseLogId = operation.payload.exerciseLogs[0]?.id;
    if (!exerciseLogId) throw new Error("fixture produced no logs");

    const replacement = catalog.idByIndex[50];
    if (!replacement) throw new Error("catalog is smaller than the fixture assumes");

    await apply({
      operationId: uuidv7(),
      kind: "substitute_exercise",
      entityId: exerciseLogId,
      payload: { exerciseId: replacement, reason: "Rack was busy" },
    });

    const [row] = await db
      .select({
        exerciseId: exerciseLogs.exerciseId,
        substituted: exerciseLogs.substituted,
        substitutionReason: exerciseLogs.substitutionReason,
        plannedExerciseId: exerciseLogs.plannedExerciseId,
      })
      .from(exerciseLogs)
      .where(eq(exerciseLogs.id, exerciseLogId));

    expect(row?.exerciseId).toBe(replacement);
    expect(row?.substituted).toBe(true);
    expect(row?.substitutionReason).toBe("Rack was busy");
    // The plan row it replaced is still recorded, which is what makes the
    // substitution legible later rather than looking like a different workout.
    expect(row?.plannedExerciseId).not.toBeNull();
  });

  it("refuses to substitute in an exercise that does not exist", async () => {
    const operation = await startToday();
    const exerciseLogId = operation.payload.exerciseLogs[0]?.id;
    if (!exerciseLogId) throw new Error("fixture produced no logs");

    const outcome = await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "substitute_exercise",
        entityId: exerciseLogId,
        payload: { exerciseId: uuidv7() },
      },
    });

    // A 404 the client can surface, not the raw foreign-key violation, which
    // would be a 500 and therefore retried forever (OFFLINE_SYNC.md §6).
    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.reason).toBe("not_found");
  });

  it("sets and clears the pain flag", async () => {
    const operation = await startToday();
    const exerciseLogId = operation.payload.exerciseLogs[0]?.id;
    if (!exerciseLogId) throw new Error("fixture produced no logs");

    await apply({
      operationId: uuidv7(),
      kind: "flag_pain",
      entityId: exerciseLogId,
      payload: { painFlag: true, note: "Left shoulder pinch" },
    });

    let [row] = await db
      .select({ painFlag: exerciseLogs.painFlag, notes: exerciseLogs.notes })
      .from(exerciseLogs)
      .where(eq(exerciseLogs.id, exerciseLogId));
    expect(row?.painFlag).toBe(true);
    expect(row?.notes).toBe("Left shoulder pinch");

    await apply({
      operationId: uuidv7(),
      kind: "flag_pain",
      entityId: exerciseLogId,
      payload: { painFlag: false },
    });

    [row] = await db
      .select({ painFlag: exerciseLogs.painFlag, notes: exerciseLogs.notes })
      .from(exerciseLogs)
      .where(eq(exerciseLogs.id, exerciseLogId));
    expect(row?.painFlag).toBe(false);
    // Clearing the flag does not erase why it was raised.
    expect(row?.notes).toBe("Left shoulder pinch");
  });
});

describe("session lifecycle", () => {
  it("finishes a session and frees the next one to start", async () => {
    const first = await startToday();

    await apply({
      operationId: uuidv7(),
      kind: "finish_session",
      entityId: first.entityId,
      payload: {
        completedAt: "2026-08-25T18:05:00Z",
        notes: "Solid",
        energy: 4,
        soreness: 2,
      },
    });

    const [row] = await db
      .select({
        status: workoutSessions.status,
        completedAt: workoutSessions.completedAt,
        notes: workoutSessions.notes,
        energy: workoutSessions.energy,
      })
      .from(workoutSessions)
      .where(eq(workoutSessions.id, first.entityId));

    expect(row?.status).toBe("completed");
    expect(row?.completedAt?.toISOString()).toBe("2026-08-25T18:05:00.000Z");
    expect(row?.notes).toBe("Solid");
    expect(row?.energy).toBe(4);

    // The partial unique index only constrains active rows, so the next
    // workout can begin.
    const second = await applyWorkoutOperation({
      userId,
      operation: buildStartSession({ plan, dayOffset: 2 }),
    });
    expect(second.status).toBe("applied");
  });

  it("abandons a session without deleting what was logged", async () => {
    const operation = await startToday();

    await apply({
      operationId: uuidv7(),
      kind: "abandon_session",
      entityId: operation.entityId,
      payload: { completedAt: "2026-08-25T17:20:00Z" },
    });

    const [row] = await db
      .select({ status: workoutSessions.status })
      .from(workoutSessions)
      .where(eq(workoutSessions.id, operation.entityId));
    expect(row?.status).toBe("abandoned");

    // An abandoned workout still happened; its sets are history.
    const sets = await db
      .select({ id: setLogs.id })
      .from(setLogs)
      .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
      .where(eq(exerciseLogs.sessionId, operation.entityId));
    expect(sets.length).toBeGreaterThan(0);
  });
});

describe("checkin", () => {
  it("records a day and replaces it on the second check-in", async () => {
    const first = uuidv7();
    await apply({
      operationId: uuidv7(),
      kind: "checkin",
      entityId: first,
      payload: { date: "2026-08-25", energy: 3, soreness: 4 },
    });

    await apply({
      operationId: uuidv7(),
      kind: "checkin",
      entityId: uuidv7(),
      payload: { date: "2026-08-25", energy: 5, soreness: 1, sleepQuality: 4 },
    });

    const rows = await db
      .select({
        id: dailyCheckins.id,
        energy: dailyCheckins.energy,
        soreness: dailyCheckins.soreness,
        sleepQuality: dailyCheckins.sleepQuality,
      })
      .from(dailyCheckins)
      .where(eq(dailyCheckins.userId, userId));

    // One row per calendar day: the second check-in updated the first rather
    // than creating a day the history screen would show twice.
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(first);
    expect(rows[0]?.energy).toBe(5);
    expect(rows[0]?.sleepQuality).toBe(4);
  });

  it("keeps separate days separate", async () => {
    await apply({
      operationId: uuidv7(),
      kind: "checkin",
      entityId: uuidv7(),
      payload: { date: "2026-08-25", energy: 3 },
    });
    await apply({
      operationId: uuidv7(),
      kind: "checkin",
      entityId: uuidv7(),
      payload: { date: "2026-08-26", energy: 4 },
    });

    expect(
      await db
        .select({ id: dailyCheckins.id })
        .from(dailyCheckins)
        .where(eq(dailyCheckins.userId, userId)),
    ).toHaveLength(2);
  });

  it("records an optional bodyweight alongside the check-in", async () => {
    await apply({
      operationId: uuidv7(),
      kind: "checkin",
      entityId: uuidv7(),
      payload: { date: "2026-08-25", energy: 3, bodyweightKg: 82.55 },
    });

    const weights = await db
      .select({
        measuredOn: bodyweightEntries.measuredOn,
        weightKg: bodyweightEntries.weightKg,
      })
      .from(bodyweightEntries)
      .where(eq(bodyweightEntries.userId, userId));

    expect(weights).toHaveLength(1);
    expect(weights[0]?.measuredOn).toBe("2026-08-25");
    // Read back at the column's scale, which is what the weight series and any
    // later comparison against it work in.
    expect(weights[0]?.weightKg).toBe("82.55");
  });

  it("writes no weight row when none was measured", async () => {
    await apply({
      operationId: uuidv7(),
      kind: "checkin",
      entityId: uuidv7(),
      payload: { date: "2026-08-25", energy: 3 },
    });

    // Absent means "not measured", not "measured as nothing".
    expect(
      await db
        .select()
        .from(bodyweightEntries)
        .where(eq(bodyweightEntries.userId, userId)),
    ).toEqual([]);
  });

  it("replaces the day's weight rather than appending a second reading", async () => {
    for (const bodyweightKg of [82.5, 83.1]) {
      await apply({
        operationId: uuidv7(),
        kind: "checkin",
        entityId: uuidv7(),
        payload: { date: "2026-08-25", bodyweightKg },
      });
    }

    const weights = await db
      .select({ weightKg: bodyweightEntries.weightKg })
      .from(bodyweightEntries)
      .where(eq(bodyweightEntries.userId, userId));

    expect(weights).toHaveLength(1);
    expect(weights[0]?.weightKg).toBe("83.10");
  });

  it("leaves an existing weight alone when a later check-in omits one", async () => {
    await apply({
      operationId: uuidv7(),
      kind: "checkin",
      entityId: uuidv7(),
      payload: { date: "2026-08-25", bodyweightKg: 82.5 },
    });
    await apply({
      operationId: uuidv7(),
      kind: "checkin",
      entityId: uuidv7(),
      payload: { date: "2026-08-25", energy: 4 },
    });

    // The check-in replaces its own row wholesale, but an omitted weight is a
    // question not answered — it must not erase the morning's reading.
    const weights = await db
      .select({ weightKg: bodyweightEntries.weightKg })
      .from(bodyweightEntries)
      .where(eq(bodyweightEntries.userId, userId));

    expect(weights).toHaveLength(1);
    expect(weights[0]?.weightKg).toBe("82.50");
  });

  it("takes a weight at the very top of what the column holds", async () => {
    await apply({
      operationId: uuidv7(),
      kind: "checkin",
      entityId: uuidv7(),
      payload: { date: "2026-08-25", bodyweightKg: 999.99 },
    });

    const [weight] = await db
      .select({ weightKg: bodyweightEntries.weightKg })
      .from(bodyweightEntries)
      .where(eq(bodyweightEntries.userId, userId));

    // One more decimal place and numeric(5,2) raises an overflow, which the
    // drain reads as a 5xx and retries forever on a value it will never accept.
    expect(weight?.weightKg).toBe("999.99");
  });

  it("keeps one user's weight out of another's day", async () => {
    await apply({
      operationId: uuidv7(),
      kind: "checkin",
      entityId: uuidv7(),
      payload: { date: "2026-08-25", bodyweightKg: 82.5 },
    });

    expect(
      await db
        .select()
        .from(bodyweightEntries)
        .where(eq(bodyweightEntries.userId, otherUserId)),
    ).toEqual([]);
  });
});

describe("somebody else's rows", () => {
  it.for([
    ["complete_set", () => setOperation("complete_set")],
    ["edit_set", () => setOperation("edit_set")],
    ["add_set", () => setOperation("add_set")],
    ["remove_set", () => setOperation("remove_set")],
    ["substitute_exercise", () => setOperation("substitute_exercise")],
    ["finish_session", () => setOperation("finish_session")],
    ["abandon_session", () => setOperation("abandon_session")],
    ["flag_pain", () => setOperation("flag_pain")],
  ] as const)("are not writable by %s", async ([kind, build]) => {
    const outcome = await applyWorkoutOperation({ userId, operation: build() });

    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.reason).toBe("not_found");

    // And the other user's session is exactly as they left it.
    const [session] = await db
      .select({ status: workoutSessions.status })
      .from(workoutSessions)
      .where(eq(workoutSessions.id, foreign.sessionId));
    expect(session?.status).toBe("active");
    expect(kind).toBeTypeOf("string");
  });

  /** An operation of `kind` aimed at the other user's session tree. */
  function setOperation(kind: string): WorkoutOperation {
    const operationId = uuidv7();

    switch (kind) {
      case "complete_set":
        return {
          operationId,
          kind: "complete_set",
          entityId: foreign.setLogId,
          payload: { completedAt: "2026-08-25T17:12:00Z", reps: 8 },
        };
      case "edit_set":
        return {
          operationId,
          kind: "edit_set",
          entityId: foreign.setLogId,
          payload: { reps: 99 },
        };
      case "add_set":
        return {
          operationId,
          kind: "add_set",
          entityId: uuidv7(),
          payload: { exerciseLogId: foreign.exerciseLogId, setNumber: 9 },
        };
      case "remove_set":
        return {
          operationId,
          kind: "remove_set",
          entityId: foreign.setLogId,
          payload: {},
        };
      case "substitute_exercise":
        return {
          operationId,
          kind: "substitute_exercise",
          entityId: foreign.exerciseLogId,
          payload: { exerciseId: catalog.idByIndex[50] ?? "" },
        };
      case "finish_session":
        return {
          operationId,
          kind: "finish_session",
          entityId: foreign.sessionId,
          payload: { completedAt: "2026-08-25T18:00:00Z" },
        };
      case "abandon_session":
        return {
          operationId,
          kind: "abandon_session",
          entityId: foreign.sessionId,
          payload: { completedAt: "2026-08-25T18:00:00Z" },
        };
      case "flag_pain":
        return {
          operationId,
          kind: "flag_pain",
          entityId: foreign.exerciseLogId,
          payload: { painFlag: true },
        };
      default:
        throw new Error(`No cross-user case for ${kind}`);
    }
  }
});

describe("the numeric bounds", () => {
  it("stores the largest value each column can hold", async () => {
    const operation = await startToday();
    const setLogId = operation.payload.exerciseLogs[0]?.setLogs[0]?.id;
    if (!setLogId) throw new Error("fixture produced no set logs");

    // Every one of these is the maximum its `numeric(p,s)` column can hold, and
    // every one is exactly the ceiling the wire schema enforces. If a bound is
    // ever loosened past its column, this insert raises a numeric overflow —
    // which is a 500, and OFFLINE_SYNC.md §6 retries a 5xx forever, so the
    // queue would never drain past that operation.
    await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: setLogId,
      payload: {
        completedAt: "2026-08-25T17:12:00Z",
        loadKg: 9999.99,
        addedLoadKg: 9999.99,
        assistedLoadKg: 9999.99,
        bodyweightKg: 999.99,
        distanceM: 999999.99,
        speedKmh: 999.99,
        inclinePct: 999.9,
        reps: 10_000,
        durationSeconds: 86_400,
        rir: 30,
        rpe: 10,
      },
    });

    const [row] = await db
      .select({
        loadKg: setLogs.loadKg,
        addedLoadKg: setLogs.addedLoadKg,
        assistedLoadKg: setLogs.assistedLoadKg,
        bodyweightKg: setLogs.bodyweightKg,
        distanceM: setLogs.distanceM,
        speedKmh: setLogs.speedKmh,
        inclinePct: setLogs.inclinePct,
        reps: setLogs.reps,
        durationSeconds: setLogs.durationSeconds,
        rir: setLogs.rir,
        rpe: setLogs.rpe,
      })
      .from(setLogs)
      .where(eq(setLogs.id, setLogId));

    expect(row).toEqual({
      loadKg: "9999.99",
      addedLoadKg: "9999.99",
      assistedLoadKg: "9999.99",
      bodyweightKg: "999.99",
      distanceM: "999999.99",
      speedKmh: "999.99",
      inclinePct: "999.9",
      reps: 10_000,
      durationSeconds: 86_400,
      rir: 30,
      rpe: "10.0",
    });
  });

  it("stores a negative incline without losing the sign", async () => {
    const operation = await startToday();
    const setLogId = operation.payload.exerciseLogs[0]?.setLogs[0]?.id;
    if (!setLogId) throw new Error("fixture produced no set logs");

    await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: setLogId,
      payload: { completedAt: "2026-08-25T17:12:00Z", inclinePct: -999.9 },
    });

    const [row] = await db
      .select({ inclinePct: setLogs.inclinePct })
      .from(setLogs)
      .where(eq(setLogs.id, setLogId));

    // A decline is a real treadmill setting, and the sign does not count
    // against the column's precision.
    expect(row?.inclinePct).toBe("-999.9");
  });
});

describe("what a second write replaces", () => {
  it("clears a check-in field the new submission left blank", async () => {
    await apply({
      operationId: uuidv7(),
      kind: "checkin",
      entityId: uuidv7(),
      payload: { date: "2026-08-25", energy: 3, soreness: 4, notes: "Stiff" },
    });

    await apply({
      operationId: uuidv7(),
      kind: "checkin",
      entityId: uuidv7(),
      payload: { date: "2026-08-25", energy: 5 },
    });

    const [row] = await db
      .select({
        energy: dailyCheckins.energy,
        soreness: dailyCheckins.soreness,
        notes: dailyCheckins.notes,
      })
      .from(dailyCheckins)
      .where(eq(dailyCheckins.userId, userId));

    // A check-in is a whole form, so the second submission REPLACES the first
    // rather than merging into it. Merging would make clearing a value
    // impossible: there would be no way to say "actually I'm not sore".
    expect(row?.energy).toBe(5);
    expect(row?.soreness).toBeNull();
    expect(row?.notes).toBeNull();
  });

  it("replaces an earlier pain note with a later one", async () => {
    const operation = await startToday();
    const exerciseLogId = operation.payload.exerciseLogs[0]?.id;
    if (!exerciseLogId) throw new Error("fixture produced no logs");

    await apply({
      operationId: uuidv7(),
      kind: "flag_pain",
      entityId: exerciseLogId,
      payload: { painFlag: true, note: "Twinge" },
    });
    await apply({
      operationId: uuidv7(),
      kind: "flag_pain",
      entityId: exerciseLogId,
      payload: { painFlag: true, note: "Sharp, stopped the set" },
    });

    const [row] = await db
      .select({ notes: exerciseLogs.notes })
      .from(exerciseLogs)
      .where(eq(exerciseLogs.id, exerciseLogId));

    // The later description of the same pain is the accurate one; this column
    // has exactly one writer, so there is no other text to lose.
    expect(row?.notes).toBe("Sharp, stopped the set");
  });
});
