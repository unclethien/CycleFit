import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  bodyweightEntries,
  dailyCheckins,
  exerciseGroups,
  exerciseLogs,
  exerciseMovementPatterns,
  exercises,
  movementPatterns,
  plannedExercises,
  setLogs,
  trainingCycles,
  users,
  workoutSessions,
} from "@/server/db/schema";
import {
  MAX_SET_NUMBER,
  type OperationOf,
  type WorkoutOperation,
} from "@/lib/workouts/operations";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import { getWorkoutSnapshot } from "@/server/services/workout-snapshot";
import { signPreparationProof } from "@/server/workouts/preparation-token";
import { materializeSession } from "@/lib/workouts/materialize-session";
import {
  workoutSnapshotSchema,
  type SnapshotTodayPlanPayload,
  type WorkoutSnapshotPayload,
} from "@/lib/workouts/snapshot";
import {
  readPreparationFacts,
  type WorkoutPreparationFacts,
} from "@/lib/workouts/workout-preparation";
import type { SessionStartContextV2 } from "@/domain/workouts/session-start-context";
import {
  selectTimeBudgetVariant,
  type TimeBudgetSelection,
  type TimeBudgetVariant,
} from "@/domain/workouts/time-budget-variant";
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
  valueLessTargetFor,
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
    { id: userId, username: "workout-ops-appliers-1", displayName: "Lifter" },
    {
      id: otherUserId,
      username: "workout-ops-appliers-2",
      displayName: "Other Lifter",
    },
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

const SESSION_MUTATIONS = [
  "complete_set",
  "edit_set",
  "add_set",
  "remove_set",
  "substitute_exercise",
  "finish_session",
  "abandon_session",
  "flag_pain",
] as const;

function mutationForTerminalSession(
  kind: (typeof SESSION_MUTATIONS)[number],
  started: ReturnType<typeof buildStartSession>,
): WorkoutOperation {
  const log = started.payload.exerciseLogs[0];
  const set = log?.setLogs[0];
  if (!log || !set) throw new Error("fixture produced no session tree");

  const operationId = uuidv7();
  switch (kind) {
    case "complete_set":
      return {
        operationId,
        kind,
        entityId: set.id,
        payload: { completedAt: "2026-08-25T18:10:00Z", reps: 8 },
      };
    case "edit_set":
      return { operationId, kind, entityId: set.id, payload: { reps: 9 } };
    case "add_set":
      return {
        operationId,
        kind,
        entityId: uuidv7(),
        payload: { exerciseLogId: log.id, setNumber: 9 },
      };
    case "remove_set":
      return { operationId, kind, entityId: set.id, payload: {} };
    case "substitute_exercise":
      return {
        operationId,
        kind,
        entityId: log.id,
        payload: { exerciseId: log.exerciseId },
      };
    case "finish_session":
      return {
        operationId,
        kind,
        entityId: started.entityId,
        payload: { completedAt: "2026-08-25T18:10:00Z" },
      };
    case "abandon_session":
      return {
        operationId,
        kind,
        entityId: started.entityId,
        payload: { completedAt: "2026-08-25T18:10:00Z" },
      };
    case "flag_pain":
      return {
        operationId,
        kind,
        entityId: log.id,
        payload: { painFlag: true },
      };
  }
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

    expect(sets).toHaveLength(
      operation.payload.exerciseLogs.reduce(
        (count, log) => count + log.setLogs.length,
        0,
      ),
    );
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
    // Named, so a phone holding sets behind the refused start can tell this from
    // a plan problem without reading the message.
    expect(second.code).toBe("session_already_active");

    const sessions = await db
      .select({ id: workoutSessions.id })
      .from(workoutSessions)
      .where(eq(workoutSessions.userId, userId));
    expect(sessions).toHaveLength(1);
  });

  it.for([
    ["an hour", 60 * 60 * 1000],
    ["just over a quarter of an hour", 16 * 60 * 1000],
    ["a few minutes", 5 * 60 * 1000],
  ] as const)(
    "starts a workout dated %s ahead, pulling the start back to now",
    async ([, ahead]) => {
      const before = Date.now();
      const outcome = await applyWorkoutOperation({
        userId,
        operation: buildStartSession({
          plan,
          dayOffset: 0,
          startedAt: new Date(before + ahead).toISOString(),
        }),
      });
      const after = Date.now();

      expect(outcome.status).toBe("applied");
      const [session] = await db
        .select({ startedAt: workoutSessions.startedAt })
        .from(workoutSessions)
        .where(eq(workoutSessions.userId, userId));
      // Not refused, which would strand every set queued behind the start, and
      // not trusted, which would rank the workout in the future.
      expect(session?.startedAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(session?.startedAt.getTime()).toBeLessThanOrEqual(after);
    },
  );

  it("keeps a start dated in the past exactly as the phone stamped it", async () => {
    const startedAt = "2026-08-25T17:00:00.000Z";
    const outcome = await applyWorkoutOperation({
      userId,
      operation: buildStartSession({ plan, dayOffset: 0, startedAt }),
    });

    expect(outcome.status).toBe("applied");
    const [session] = await db
      .select({ startedAt: workoutSessions.startedAt })
      .from(workoutSessions)
      .where(eq(workoutSessions.userId, userId));
    expect(session?.startedAt.toISOString()).toBe(startedAt);
  });

  it("refuses a start that repeats a set number and side within one exercise", async () => {
    const operation = buildStartSession({ plan, dayOffset: 0 });
    const [log] = operation.payload.exerciseLogs;
    const first = log?.setLogs[0];
    if (!log || !first) throw new Error("fixture produced no set logs");
    log.setLogs.push({ id: uuidv7(), setNumber: first.setNumber });

    const outcome = await applyWorkoutOperation({ userId, operation });

    expect(outcome).toMatchObject({
      status: "rejected",
      reason: "conflict",
      message: expect.stringMatching(/duplicate set rows/i),
    });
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

  it.for(["draft", "completed", "archived"] as const)(
    "refuses to start a planned workout from a %s cycle",
    async (status) => {
      await db
        .update(trainingCycles)
        .set({ status })
        .where(eq(trainingCycles.id, plan.cycleId));

      const outcome = await applyWorkoutOperation({
        userId,
        operation: buildStartSession({ plan, dayOffset: 0 }),
      });

      expect(outcome.status).toBe("rejected");
      if (outcome.status !== "rejected") return;
      expect(outcome.reason).toBe("conflict");
    },
  );

  it("starts a planned workout whose plan still carries a retired exercise", async () => {
    const planned = plannedForDay(plan, 0)[0];
    if (!planned) throw new Error("fixture produced no planned exercise");
    await db
      .update(exercises)
      .set({ active: false })
      .where(eq(exercises.id, planned.exerciseId));

    const operation = buildStartSession({ plan, dayOffset: 0 });
    const outcome = await applyWorkoutOperation({ userId, operation });

    expect(outcome.status).toBe("applied");

    // The sets behind it still land: a retired exercise is only retired from
    // the library, not from the workout already carrying it.
    const setLogId = operation.payload.exerciseLogs[0]?.setLogs[0]?.id;
    if (!setLogId) throw new Error("fixture produced no set logs");
    const completed = await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "complete_set",
        entityId: setLogId,
        payload: { completedAt: "2026-08-25T17:12:00Z", loadKg: 60, reps: 8 },
      },
    });
    expect(completed.status).toBe("applied");
  });

  it("refuses modality-inappropriate targets in a planned start", async () => {
    const planned = plannedForDay(plan, 0)[0];
    if (!planned) throw new Error("fixture produced no planned exercise");
    await db
      .update(plannedExercises)
      .set({ targetDurationSeconds: 60 })
      .where(eq(plannedExercises.id, planned.id));

    const outcome = await applyWorkoutOperation({
      userId,
      operation: buildStartSession({ plan, dayOffset: 0 }),
    });

    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.reason).toBe("conflict");
  });

  it("allows an ad-hoc start only with active canonical exercises", async () => {
    const operation = buildStartSession({ plan, dayOffset: 0 });
    const adHoc: WorkoutOperation = {
      ...operation,
      payload: {
        ...operation.payload,
        cycleId: null,
        workoutDayId: null,
        exerciseLogs: await Promise.all(
          operation.payload.exerciseLogs.slice(0, 1).map(async (log) => ({
            ...log,
            plannedExerciseId: null,
            targetSnapshot: await valueLessTargetFor(log),
          })),
        ),
      },
    };

    expect((await applyWorkoutOperation({ userId, operation: adHoc })).status).toBe(
      "applied",
    );
  });

  it("refuses an inactive canonical exercise in an ad-hoc start", async () => {
    const operation = buildStartSession({ plan, dayOffset: 0 });
    const [log] = operation.payload.exerciseLogs;
    if (!log) throw new Error("fixture produced no exercise log");
    await db
      .update(exercises)
      .set({ active: false })
      .where(eq(exercises.id, log.exerciseId));
    const adHoc: WorkoutOperation = {
      ...operation,
      payload: {
        ...operation.payload,
        cycleId: null,
        workoutDayId: null,
        exerciseLogs: [
          {
            ...log,
            plannedExerciseId: null,
            targetSnapshot: await valueLessTargetFor(log),
          },
        ],
      },
    };

    const outcome = await applyWorkoutOperation({ userId, operation: adHoc });

    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.reason).toBe("conflict");
  });

  it("refuses a planned start missing one exercise from the day", async () => {
    const operation = buildStartSession({ plan, dayOffset: 0 });
    operation.payload.exerciseLogs = operation.payload.exerciseLogs.slice(1);

    const outcome = await applyWorkoutOperation({ userId, operation });

    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.reason).toBe("conflict");
  });

  it("refuses duplicate planned rows", async () => {
    const operation = buildStartSession({ plan, dayOffset: 0 });
    const first = operation.payload.exerciseLogs[0];
    const second = operation.payload.exerciseLogs[1];
    if (!first || !second) throw new Error("fixture produced no planned rows");
    second.plannedExerciseId = first.plannedExerciseId;

    const outcome = await applyWorkoutOperation({ userId, operation });

    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.reason).toBe("conflict");
  });

  it("refuses a cross-day planned row", async () => {
    const operation = buildStartSession({ plan, dayOffset: 0 });
    const first = operation.payload.exerciseLogs[0];
    const crossDay = plannedForDay(plan, 2)[0];
    if (!first || !crossDay) throw new Error("fixture produced no planned rows");

    operation.payload.exerciseLogs = [
      ...operation.payload.exerciseLogs,
      {
        ...first,
        id: uuidv7(),
        plannedExerciseId: crossDay.id,
        exerciseId: crossDay.exerciseId,
        position: crossDay.position,
        setLogs: first.setLogs.map((set) => ({ ...set, id: uuidv7() })),
      },
    ];

    const outcome = await applyWorkoutOperation({ userId, operation });

    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.reason).toBe("conflict");
  });

  it.for(["missing", "extra", "duplicate", "wrong unilateral side"] as const)(
    "refuses %s planned set rows",
    async (shape) => {
      const operation = buildStartSession({ plan, dayOffset: 0 });
      const bilateral = operation.payload.exerciseLogs[0];
      const unilateral = operation.payload.exerciseLogs[1];
      if (!bilateral || !unilateral) throw new Error("fixture produced no set tree");

      if (shape === "missing") {
        bilateral.setLogs.pop();
      } else if (shape === "extra") {
        bilateral.setLogs.push({ id: uuidv7(), setNumber: 4 });
      } else if (shape === "duplicate") {
        const second = bilateral.setLogs[1];
        if (!second) throw new Error("fixture produced too few sets");
        second.setNumber = 1;
      } else {
        const left = unilateral.setLogs.find((set) => set.side === "left");
        if (!left) throw new Error("fixture produced no unilateral left row");
        left.side = "right";
      }

      const outcome = await applyWorkoutOperation({ userId, operation });

      expect(outcome.status).toBe("rejected");
      if (outcome.status !== "rejected") return;
      expect(outcome.reason).toBe("conflict");
    },
  );

  it("refuses an exercise id that does not match its planned row", async () => {
    const operation = buildStartSession({ plan, dayOffset: 0 });
    const first = operation.payload.exerciseLogs[0];
    if (!first) throw new Error("fixture produced no exercise logs");
    first.exerciseId = catalog.idByIndex[30] as string;

    const outcome = await applyWorkoutOperation({ userId, operation });

    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.reason).toBe("conflict");
  });
});

describe("set operations", () => {
  it.for([
    ["strength", "durationSeconds"],
    ["bodyweight", "loadKg"],
    ["timed", "reps"],
    ["distance", "speedKmh"],
    ["cardio", "loadKg"],
    ["isometric", "reps"],
  ] as const)("rejects %s sets carrying %s", async ([modality, field]) => {
    const planned = plannedForDay(plan, 0)[0];
    if (!planned) throw new Error("fixture produced no planned exercise");
    const operation = await startToday();
    await db
      .update(exercises)
      .set({ modality, laterality: "bilateral" })
      .where(eq(exercises.id, planned.exerciseId));

    const setLogId = operation.payload.exerciseLogs[0]?.setLogs[0]?.id;
    if (!setLogId) throw new Error("fixture produced no set logs");

    const outcome = await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "complete_set",
        entityId: setLogId,
        payload: {
          completedAt: "2026-08-25T17:12:00Z",
          [field]: 1,
        },
      } as WorkoutOperation,
    });

    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.reason).toBe("conflict");
  });

  it("rejects an incoherent effort scale", async () => {
    const operation = await startToday();
    const setLogId = operation.payload.exerciseLogs[0]?.setLogs[0]?.id;
    if (!setLogId) throw new Error("fixture produced no set logs");

    const outcome = await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "complete_set",
        entityId: setLogId,
        payload: {
          completedAt: "2026-08-25T17:12:00Z",
          rir: 2,
          effortScale: "rpe",
        },
      },
    });

    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.reason).toBe("conflict");
  });

  it("replaces the prior effort scale instead of storing both", async () => {
    const operation = await startToday();
    const setLogId = operation.payload.exerciseLogs[0]?.setLogs[0]?.id;
    if (!setLogId) throw new Error("fixture produced no set logs");

    await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: setLogId,
      payload: {
        completedAt: "2026-08-25T17:12:00Z",
        rir: 2,
        effortScale: "rir",
      },
    });
    await apply({
      operationId: uuidv7(),
      kind: "edit_set",
      entityId: setLogId,
      payload: { rpe: 8.5, effortScale: "rpe" },
    });

    const [row] = await db
      .select({ rir: setLogs.rir, rpe: setLogs.rpe, effortScale: setLogs.effortScale })
      .from(setLogs)
      .where(eq(setLogs.id, setLogId));
    expect(row).toEqual({ rir: null, rpe: "8.5", effortScale: "rpe" });
  });

  it("rejects a bilateral side for a unilateral exercise", async () => {
    const operation = await startToday();
    const unilateralLog = operation.payload.exerciseLogs[1];
    const setLogId = unilateralLog?.setLogs[0]?.id;
    if (!setLogId) throw new Error("fixture produced no unilateral set");

    const outcome = await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "complete_set",
        entityId: setLogId,
        payload: {
          completedAt: "2026-08-25T17:12:00Z",
          side: "both",
          reps: 8,
        },
      },
    });

    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.reason).toBe("conflict");
  });

  it.for(["complete_set", "edit_set"] as const)(
    "does not let %s reclassify a unilateral row's side",
    async (kind) => {
      const operation = await startToday();
      const unilateralLog = operation.payload.exerciseLogs[1];
      const left = unilateralLog?.setLogs.find((set) => set.side === "left");
      if (!left) throw new Error("fixture produced no unilateral left row");

      const outcome = await applyWorkoutOperation({
        userId,
        operation:
          kind === "complete_set"
            ? {
                operationId: uuidv7(),
                kind,
                entityId: left.id,
                payload: {
                  completedAt: "2026-08-25T17:12:00Z",
                  side: "right",
                  reps: 8,
                },
              }
            : {
                operationId: uuidv7(),
                kind,
                entityId: left.id,
                payload: { side: "right" },
              },
      });

      expect(outcome.status).toBe("rejected");
      if (outcome.status !== "rejected") return;
      expect(outcome.reason).toBe("conflict");

      const [row] = await db
        .select({ side: setLogs.side })
        .from(setLogs)
        .where(eq(setLogs.id, left.id));
      expect(row?.side).toBe("left");
    },
  );

  it("validates against canonical metadata locked after the session", async () => {
    const operation = await startToday();
    const strength = operation.payload.exerciseLogs[0];
    const setLogId = strength?.setLogs[0]?.id;
    if (!strength || !setLogId) throw new Error("fixture produced no strength set");

    const holder = await pool.connect();
    try {
      await holder.query("begin");
      await holder.query("update exercises set modality = 'cardio' where id = $1", [
        strength.exerciseId,
      ]);

      let settled = false;
      const completion = applyWorkoutOperation({
        userId,
        operation: {
          operationId: uuidv7(),
          kind: "complete_set",
          entityId: setLogId,
          payload: {
            completedAt: "2026-08-25T17:12:00Z",
            loadKg: 60,
            reps: 8,
          },
        },
      }).then((outcome) => {
        settled = true;
        return outcome;
      });

      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(settled).toBe(false);

      await holder.query("commit");
      const outcome = await completion;
      expect(outcome.status).toBe("rejected");
      if (outcome.status !== "rejected") return;
      expect(outcome.reason).toBe("conflict");

      const [row] = await db
        .select({ completed: setLogs.completed })
        .from(setLogs)
        .where(eq(setLogs.id, setLogId));
      expect(row?.completed).toBe(false);
    } finally {
      await holder.query("rollback");
      holder.release();
    }
  });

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

  it.for(["complete_set", "edit_set", "add_set"] as const)(
    "pulls a %s time from a fast clock back to now",
    async (kind) => {
      const operation = await startToday();
      const exerciseLogId = operation.payload.exerciseLogs[0]?.id;
      const setLogId = operation.payload.exerciseLogs[0]?.setLogs[0]?.id;
      if (!exerciseLogId || !setLogId) throw new Error("fixture produced no set logs");

      const before = Date.now();
      const future = new Date(before + 60 * 60 * 1000).toISOString();
      const addedId = uuidv7();
      if (kind === "complete_set") {
        await apply({
          operationId: uuidv7(),
          kind,
          entityId: setLogId,
          payload: { completedAt: future, reps: 8 },
        });
      } else if (kind === "edit_set") {
        await apply({
          operationId: uuidv7(),
          kind,
          entityId: setLogId,
          payload: { completedAt: future, reps: 8 },
        });
      } else {
        await apply({
          operationId: uuidv7(),
          kind,
          entityId: addedId,
          payload: {
            exerciseLogId,
            setNumber: 9,
            completed: true,
            completedAt: future,
          },
        });
      }
      const after = Date.now();

      const [row] = await db
        .select({ completedAt: setLogs.completedAt })
        .from(setLogs)
        .where(eq(setLogs.id, kind === "add_set" ? addedId : setLogId));
      expect(row?.completedAt?.getTime()).toBeGreaterThanOrEqual(before);
      expect(row?.completedAt?.getTime()).toBeLessThanOrEqual(after);
    },
  );

  it("keeps a tick time in the past exactly as the phone stamped it", async () => {
    const operation = await startToday();
    const setLogId = operation.payload.exerciseLogs[0]?.setLogs[0]?.id;
    if (!setLogId) throw new Error("fixture produced no set logs");

    await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: setLogId,
      payload: { completedAt: "2026-08-25T17:12:00Z", reps: 8 },
    });

    const [row] = await db
      .select({ completedAt: setLogs.completedAt })
      .from(setLogs)
      .where(eq(setLogs.id, setLogId));
    expect(row?.completedAt?.toISOString()).toBe("2026-08-25T17:12:00.000Z");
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

  it("clears a stored load when edit_set says null for it, keeping what it leaves out", async () => {
    const operation = await startToday();
    const setLogId = operation.payload.exerciseLogs[0]?.setLogs[0]?.id;
    if (!setLogId) throw new Error("fixture produced no set logs");

    await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: setLogId,
      payload: {
        completedAt: "2026-08-25T17:12:00Z",
        loadKg: 60,
        entryUnit: "kg",
        reps: 8,
      },
    });
    await apply({
      operationId: uuidv7(),
      kind: "edit_set",
      entityId: setLogId,
      payload: { loadKg: null },
    });

    const [row] = await db
      .select({
        completed: setLogs.completed,
        reps: setLogs.reps,
        loadKg: setLogs.loadKg,
        entryUnit: setLogs.entryUnit,
      })
      .from(setLogs)
      .where(eq(setLogs.id, setLogId));

    // The unit the load was typed in goes with it: nothing is left to describe.
    expect(row).toEqual({ completed: true, reps: 8, loadKg: null, entryUnit: null });
  });

  it("clears stored reps when edit_set says null for them", async () => {
    const operation = await startToday();
    const setLogId = operation.payload.exerciseLogs[0]?.setLogs[0]?.id;
    if (!setLogId) throw new Error("fixture produced no set logs");

    await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: setLogId,
      payload: {
        completedAt: "2026-08-25T17:12:00Z",
        loadKg: 60,
        entryUnit: "kg",
        reps: 8,
      },
    });
    await apply({
      operationId: uuidv7(),
      kind: "edit_set",
      entityId: setLogId,
      payload: { reps: null },
    });

    const [row] = await db
      .select({
        reps: setLogs.reps,
        loadKg: setLogs.loadKg,
        entryUnit: setLogs.entryUnit,
      })
      .from(setLogs)
      .where(eq(setLogs.id, setLogId));

    // The load stands, and so does the unit it was typed in.
    expect(row).toEqual({ reps: null, loadKg: "60.00", entryUnit: "kg" });
  });

  it("clears a load emptied between an untick and a re-tick on complete_set", async () => {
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
      payload: { completed: false },
    });
    await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: setLogId,
      payload: { completedAt: "2026-08-25T17:20:00Z", loadKg: null, reps: 8 },
    });

    const [row] = await db
      .select({
        completed: setLogs.completed,
        reps: setLogs.reps,
        loadKg: setLogs.loadKg,
      })
      .from(setLogs)
      .where(eq(setLogs.id, setLogId));

    expect(row).toEqual({ completed: true, reps: 8, loadKg: null });
  });

  it("refuses a clear of a cell the exercise never shows", async () => {
    const planned = plannedForDay(plan, 0)[0];
    if (!planned) throw new Error("fixture produced no planned exercise");
    const operation = await startToday();
    await db
      .update(exercises)
      .set({ modality: "strength", laterality: "bilateral" })
      .where(eq(exercises.id, planned.exerciseId));
    const setLogId = operation.payload.exerciseLogs[0]?.setLogs[0]?.id;
    if (!setLogId) throw new Error("fixture produced no set logs");

    const outcome = await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "edit_set",
        entityId: setLogId,
        payload: { durationSeconds: null },
      },
    });

    expect(outcome.status).toBe("rejected");
  });

  it("refuses a unit sent with a cleared load, since no load is left to describe", async () => {
    const operation = await startToday();
    const setLogId = operation.payload.exerciseLogs[0]?.setLogs[0]?.id;
    if (!setLogId) throw new Error("fixture produced no set logs");

    const outcome = await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "edit_set",
        entityId: setLogId,
        payload: { loadKg: null, entryUnit: "kg" },
      },
    });

    expect(outcome.status).toBe("rejected");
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

  it("takes a tick back on edit_set with completed false, keeping the numbers", async () => {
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
      payload: { completed: false },
    });

    const [row] = await db
      .select({
        completed: setLogs.completed,
        completedAt: setLogs.completedAt,
        reps: setLogs.reps,
        loadKg: setLogs.loadKg,
      })
      .from(setLogs)
      .where(eq(setLogs.id, setLogId));

    expect(row?.completed).toBe(false);
    expect(row?.completedAt).toBeNull();
    expect(row?.reps).toBe(8);
    expect(row?.loadKg).toBe("60.00");

    // And the set can be ticked again afterwards, as itself.
    await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: setLogId,
      payload: { completedAt: "2026-08-25T17:20:00Z", loadKg: 60, reps: 9 },
    });
    const [again] = await db
      .select({ completed: setLogs.completed, reps: setLogs.reps })
      .from(setLogs)
      .where(eq(setLogs.id, setLogId));
    expect(again).toEqual({ completed: true, reps: 9 });
  });

  it("treats an untick of a set that was never ticked as already done", async () => {
    const operation = await startToday();
    const setLogId = operation.payload.exerciseLogs[0]?.setLogs[0]?.id;
    if (!setLogId) throw new Error("fixture produced no set logs");

    await apply({
      operationId: uuidv7(),
      kind: "edit_set",
      entityId: setLogId,
      payload: { completed: false },
    });

    const [row] = await db
      .select({ completed: setLogs.completed })
      .from(setLogs)
      .where(eq(setLogs.id, setLogId));
    expect(row?.completed).toBe(false);
  });

  it("answers a second add of the same set id without adding another row", async () => {
    const operation = await startToday();
    const exerciseLogId = operation.payload.exerciseLogs[0]?.id;
    if (!exerciseLogId) throw new Error("fixture produced no logs");

    const setLogId = uuidv7();
    const payload = { exerciseLogId, setNumber: 4, reps: 6, loadKg: 65 };
    await apply({
      operationId: uuidv7(),
      kind: "add_set",
      entityId: setLogId,
      payload,
    });
    // A different operation id: a client that re-sent it after losing the answer.
    await apply({
      operationId: uuidv7(),
      kind: "add_set",
      entityId: setLogId,
      payload,
    });

    const rows = await db
      .select({ id: setLogs.id })
      .from(setLogs)
      .where(eq(setLogs.exerciseLogId, exerciseLogId));
    expect(rows).toHaveLength(4);
  });

  it("gives an added set that collides on number and side the next free number", async () => {
    const operation = await startToday();
    const exerciseLogId = operation.payload.exerciseLogs[0]?.id;
    if (!exerciseLogId) throw new Error("fixture produced no logs");

    // The plan holds sets 1 to 3; two devices both add "set 4", then a third
    // asks for 2.
    const ids = [uuidv7(), uuidv7(), uuidv7()];
    for (const [index, setNumber] of [4, 4, 2].entries()) {
      await apply({
        operationId: uuidv7(),
        kind: "add_set",
        entityId: ids[index]!,
        payload: { exerciseLogId, setNumber, reps: 5 },
      });
    }

    const rows = await db
      .select({ id: setLogs.id, setNumber: setLogs.setNumber })
      .from(setLogs)
      .where(eq(setLogs.exerciseLogId, exerciseLogId));
    const numbers = rows.map((row) => row.setNumber).sort((a, b) => a - b);
    expect(numbers).toEqual([1, 2, 3, 4, 5, 6]);
    expect(rows.find((row) => row.id === ids[0])?.setNumber).toBe(4);
    expect(rows.find((row) => row.id === ids[1])?.setNumber).toBe(5);
    expect(rows.find((row) => row.id === ids[2])?.setNumber).toBe(6);
  });

  it("keeps the two sides of an added unilateral set on one number when they collide", async () => {
    const operation = await startToday();
    const unilateralLog = operation.payload.exerciseLogs[1];
    if (!unilateralLog) throw new Error("fixture produced no unilateral log");
    const highest = Math.max(...unilateralLog.setLogs.map((set) => set.setNumber));

    // An existing pair already holds this number, so both sides collide.
    const left = uuidv7();
    const right = uuidv7();
    await apply({
      operationId: uuidv7(),
      kind: "add_set",
      entityId: left,
      payload: {
        exerciseLogId: unilateralLog.id,
        setNumber: 1,
        side: "left",
        siblingSetLogId: right,
      },
    });
    await apply({
      operationId: uuidv7(),
      kind: "add_set",
      entityId: right,
      payload: {
        exerciseLogId: unilateralLog.id,
        setNumber: 1,
        side: "right",
        siblingSetLogId: left,
      },
    });

    const rows = await db
      .select({ id: setLogs.id, setNumber: setLogs.setNumber, side: setLogs.side })
      .from(setLogs)
      .where(eq(setLogs.exerciseLogId, unilateralLog.id));
    const added = rows.filter((row) => row.id === left || row.id === right);
    expect(added.map((row) => row.setNumber)).toEqual([highest + 1, highest + 1]);
    expect(added.map((row) => row.side).sort()).toEqual(["left", "right"]);
  });

  it("refuses an added set when no number is left for it", async () => {
    const operation = await startToday();
    const exerciseLogId = operation.payload.exerciseLogs[0]?.id;
    if (!exerciseLogId) throw new Error("fixture produced no logs");

    await apply({
      operationId: uuidv7(),
      kind: "add_set",
      entityId: uuidv7(),
      payload: { exerciseLogId, setNumber: MAX_SET_NUMBER },
    });

    const outcome = await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "add_set",
        entityId: uuidv7(),
        payload: { exerciseLogId, setNumber: MAX_SET_NUMBER },
      },
    });

    expect(outcome).toMatchObject({ status: "rejected", reason: "conflict" });
  });

  it("cannot hold two rows with one number and side, whatever writes them", async () => {
    const operation = await startToday();
    const log = operation.payload.exerciseLogs[0];
    const first = log?.setLogs[0];
    if (!log || !first) throw new Error("fixture produced no set logs");

    await expect(
      db.insert(setLogs).values({
        id: uuidv7(),
        exerciseLogId: log.id,
        setNumber: first.setNumber,
        side: "both",
      }),
    ).rejects.toMatchObject({
      cause: expect.objectContaining({
        constraint: "set_logs_exercise_log_id_set_number_side_idx",
      }),
    });
  });

  it("records two rows for the two sides of a unilateral set", async () => {
    const operation = await startToday();
    const unilateralLog = operation.payload.exerciseLogs[1];
    const left = unilateralLog?.setLogs.find(
      (set) => set.setNumber === 1 && set.side === "left",
    );
    const right = unilateralLog?.setLogs.find(
      (set) => set.setNumber === 1 && set.side === "right",
    );
    if (!unilateralLog || !left || !right) throw new Error("fixture produced no logs");

    await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: left.id,
      payload: { completedAt: "2026-08-25T17:12:00Z", reps: 8, side: "left" },
    });

    await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: right.id,
      payload: { completedAt: "2026-08-25T17:13:00Z", reps: 7, side: "right" },
    });

    const rows = await db
      .select({ side: setLogs.side, reps: setLogs.reps })
      .from(setLogs)
      .where(
        and(eq(setLogs.exerciseLogId, unilateralLog.id), eq(setLogs.setNumber, 1)),
      );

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

    const original = plannedForDay(plan, 0)[0];
    if (!original) throw new Error("fixture produced no planned exercise");
    const replacementSpec = catalog.specByIndex.find(
      (spec) =>
        spec.active &&
        spec.index !== 0 &&
        spec.modality === original.modality &&
        spec.laterality === original.laterality,
    );
    const replacement =
      replacementSpec === undefined
        ? undefined
        : catalog.idByIndex[replacementSpec.index];
    if (!replacement) throw new Error("catalog has no compatible replacement");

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

  it("stores when the swap was made, and a second swap moves it forward", async () => {
    const operation = await startToday();
    const exerciseLogId = operation.payload.exerciseLogs[0]?.id;
    const original = plannedForDay(plan, 0)[0];
    if (!exerciseLogId || !original) throw new Error("fixture produced no logs");
    const replacementSpec = catalog.specByIndex.find(
      (spec) =>
        spec.active &&
        spec.index !== 0 &&
        spec.modality === original.modality &&
        spec.laterality === original.laterality,
    );
    const replacement =
      replacementSpec === undefined
        ? undefined
        : catalog.idByIndex[replacementSpec.index];
    if (!replacement) throw new Error("catalog has no compatible replacement");
    const swappedAt = async () => {
      const [row] = await db
        .select({ substitutedAt: exerciseLogs.substitutedAt })
        .from(exerciseLogs)
        .where(eq(exerciseLogs.id, exerciseLogId));
      return row?.substitutedAt ?? null;
    };

    const [before] = await db
      .select({ substitutedAt: exerciseLogs.substitutedAt })
      .from(exerciseLogs)
      .where(eq(exerciseLogs.id, exerciseLogId));
    expect(before?.substitutedAt).toBeNull();

    const first = new Date(Date.now() - 10 * 60_000);
    await apply({
      operationId: uuidv7(),
      kind: "substitute_exercise",
      entityId: exerciseLogId,
      payload: { exerciseId: replacement, substitutedAt: first.toISOString() },
    });
    expect((await swappedAt())?.toISOString()).toBe(first.toISOString());

    // Swapped back: the latest swap is the one that counts.
    const second = new Date(Date.now() - 60_000);
    await apply({
      operationId: uuidv7(),
      kind: "substitute_exercise",
      entityId: exerciseLogId,
      payload: { exerciseId: original.exerciseId, substitutedAt: second.toISOString() },
    });
    expect((await swappedAt())?.toISOString()).toBe(second.toISOString());
  });

  it("pulls a swap time ahead of the server back to now, as it does a tick", async () => {
    const operation = await startToday();
    const exerciseLogId = operation.payload.exerciseLogs[0]?.id;
    const original = plannedForDay(plan, 0)[0];
    if (!exerciseLogId || !original) throw new Error("fixture produced no logs");
    const replacementSpec = catalog.specByIndex.find(
      (spec) =>
        spec.active &&
        spec.index !== 0 &&
        spec.modality === original.modality &&
        spec.laterality === original.laterality,
    );
    const replacement =
      replacementSpec === undefined
        ? undefined
        : catalog.idByIndex[replacementSpec.index];
    if (!replacement) throw new Error("catalog has no compatible replacement");

    const ahead = new Date(Date.now() + 60 * 60_000);
    const sent = Date.now();
    await apply({
      operationId: uuidv7(),
      kind: "substitute_exercise",
      entityId: exerciseLogId,
      payload: { exerciseId: replacement, substitutedAt: ahead.toISOString() },
    });
    const [row] = await db
      .select({ substitutedAt: exerciseLogs.substitutedAt })
      .from(exerciseLogs)
      .where(eq(exerciseLogs.id, exerciseLogId));
    const stored = row?.substitutedAt?.getTime() ?? Number.NaN;
    expect(stored).toBeGreaterThanOrEqual(sent);
    expect(stored).toBeLessThanOrEqual(Date.now());

    const other = operation.payload.exerciseLogs[1]?.id;
    const otherPlanned = plannedForDay(plan, 0)[1];
    if (!other || !otherPlanned) throw new Error("fixture produced one log");
    const otherSpec = catalog.specByIndex.find(
      (spec) =>
        spec.active &&
        catalog.idByIndex[spec.index] !== otherPlanned.exerciseId &&
        spec.modality === otherPlanned.modality &&
        spec.laterality === otherPlanned.laterality,
    );
    const otherReplacement =
      otherSpec === undefined ? undefined : catalog.idByIndex[otherSpec.index];
    if (!otherReplacement) throw new Error("catalog has no compatible replacement");
    // A swap queued by a build that sent no time takes the server's now.
    const plain = Date.now();
    await apply({
      operationId: uuidv7(),
      kind: "substitute_exercise",
      entityId: other,
      payload: { exerciseId: otherReplacement },
    });
    const [untimed] = await db
      .select({ substitutedAt: exerciseLogs.substitutedAt })
      .from(exerciseLogs)
      .where(eq(exerciseLogs.id, other));
    expect(untimed?.substitutedAt?.getTime() ?? Number.NaN).toBeGreaterThanOrEqual(
      plain,
    );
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

  it.for([
    ["inactive", 55],
    ["different modality", 1],
    ["different laterality", 3],
  ] as const)("refuses an %s substitute", async ([_label, catalogIndex]) => {
    const operation = await startToday();
    const exerciseLogId = operation.payload.exerciseLogs[0]?.id;
    const replacement = catalog.idByIndex[catalogIndex];
    if (!exerciseLogId || !replacement) throw new Error("fixture is incomplete");

    const outcome = await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "substitute_exercise",
        entityId: exerciseLogId,
        payload: { exerciseId: replacement },
      },
    });

    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.reason).toBe("conflict");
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
  it("serializes finish behind an in-flight set mutation", async () => {
    const started = await startToday();
    const setLogId = started.payload.exerciseLogs[0]?.setLogs[0]?.id;
    if (!setLogId) throw new Error("fixture produced no set logs");

    const holder = await pool.connect();
    try {
      await holder.query("begin");
      await holder.query("select id from set_logs where id = $1 for update", [
        setLogId,
      ]);

      let completionSettled = false;
      const completion = applyWorkoutOperation({
        userId,
        operation: {
          operationId: uuidv7(),
          kind: "complete_set",
          entityId: setLogId,
          payload: {
            completedAt: "2026-08-25T18:00:00Z",
            reps: 8,
            loadKg: 60,
          },
        },
      }).then((outcome) => {
        completionSettled = true;
        return outcome;
      });

      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(completionSettled).toBe(false);

      let finishSettled = false;
      const finish = applyWorkoutOperation({
        userId,
        operation: {
          operationId: uuidv7(),
          kind: "finish_session",
          entityId: started.entityId,
          payload: { completedAt: "2026-08-25T18:01:00Z" },
        },
      }).then((outcome) => {
        finishSettled = true;
        return outcome;
      });

      await new Promise((resolve) => setTimeout(resolve, 300));
      // The set transaction owns the parent-session lock while waiting on its
      // child row, so finish cannot classify the session as terminal first.
      expect(finishSettled).toBe(false);

      await holder.query("commit");
      const [completionOutcome, finishOutcome] = await Promise.all([
        completion,
        finish,
      ]);
      expect(completionOutcome.status).toBe("applied");
      expect(finishOutcome.status).toBe("applied");

      const [row] = await db
        .select({ completed: setLogs.completed, status: workoutSessions.status })
        .from(setLogs)
        .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
        .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
        .where(eq(setLogs.id, setLogId));
      expect(row).toEqual({ completed: true, status: "completed" });
    } finally {
      await holder.query("rollback");
      holder.release();
    }
  });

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

  it("refuses a set on a workout that ended, saying it ended whether finished or abandoned", async () => {
    for (const kind of ["abandon_session", "finish_session"] as const) {
      const operation = await startToday();
      await apply({
        operationId: uuidv7(),
        kind,
        entityId: operation.entityId,
        payload: { completedAt: "2026-08-25T17:20:00Z" },
      } as WorkoutOperation);
      const setLogId = operation.payload.exerciseLogs[0]?.setLogs[0]?.id;
      if (!setLogId) throw new Error("fixture produced no set logs");

      const outcome = await applyWorkoutOperation({
        userId,
        operation: {
          operationId: uuidv7(),
          kind: "complete_set",
          entityId: setLogId,
          payload: { completedAt: "2026-08-25T17:25:00Z" },
        } as WorkoutOperation,
      });

      expect(outcome).toMatchObject({
        status: "rejected",
        reason: "conflict",
        message: "That workout has already ended.",
      });
    }
  });

  it("bounds an abandon time by the session's start and by now, as a finish does", async () => {
    const early = await startToday();
    await apply({
      operationId: uuidv7(),
      kind: "abandon_session",
      entityId: early.entityId,
      // Before the session began.
      payload: { completedAt: "2026-08-25T16:00:00Z" },
    });

    const late = buildStartSession({ plan, dayOffset: 2 });
    await apply(late);
    const before = Date.now();
    await apply({
      operationId: uuidv7(),
      kind: "abandon_session",
      entityId: late.entityId,
      // A phone clock an hour ahead of the server's.
      payload: { completedAt: new Date(before + 60 * 60 * 1000).toISOString() },
    });
    const after = Date.now();

    const endOf = async (sessionId: string) => {
      const [row] = await db
        .select({ completedAt: workoutSessions.completedAt })
        .from(workoutSessions)
        .where(eq(workoutSessions.id, sessionId));
      return row?.completedAt?.getTime();
    };

    expect(await endOf(early.entityId)).toBe(Date.parse(early.payload.startedAt));
    const pulledBack = await endOf(late.entityId);
    expect(pulledBack).toBeGreaterThanOrEqual(before);
    expect(pulledBack).toBeLessThanOrEqual(after);
  });

  it.for(
    (["finish_session", "abandon_session"] as const).flatMap((terminalKind) =>
      SESSION_MUTATIONS.map((mutationKind) => ({ terminalKind, mutationKind })),
    ),
  )(
    "rejects $mutationKind after $terminalKind",
    async ({ terminalKind, mutationKind }) => {
      const started = await startToday();
      await apply(
        terminalKind === "finish_session"
          ? {
              operationId: uuidv7(),
              kind: terminalKind,
              entityId: started.entityId,
              payload: { completedAt: "2026-08-25T18:00:00Z" },
            }
          : {
              operationId: uuidv7(),
              kind: terminalKind,
              entityId: started.entityId,
              payload: { completedAt: "2026-08-25T18:00:00Z" },
            },
      );

      const outcome = await applyWorkoutOperation({
        userId,
        operation: mutationForTerminalSession(mutationKind, started),
      });

      expect(outcome.status).toBe("rejected");
      if (outcome.status !== "rejected") return;
      expect(outcome.reason).toBe("conflict");
    },
  );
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

    // A recovery-only check-in patches only the fields it carries, and an
    // omitted weight is a question not answered — it must not erase the
    // morning's reading.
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

  it("keeps recovery answers when a weigh-in carries only a weight", async () => {
    await apply({
      operationId: uuidv7(),
      kind: "checkin",
      entityId: uuidv7(),
      payload: {
        date: "2026-08-25",
        energy: 4,
        soreness: 2,
        sleepQuality: 5,
        notes: "Slept well",
      },
    });

    // What the bodyweight sheet sends: a weight and the date, nothing else.
    await apply({
      operationId: uuidv7(),
      kind: "checkin",
      entityId: uuidv7(),
      payload: { date: "2026-08-25", bodyweightKg: 82.5 },
    });

    const [row] = await db
      .select({
        energy: dailyCheckins.energy,
        soreness: dailyCheckins.soreness,
        sleepQuality: dailyCheckins.sleepQuality,
        notes: dailyCheckins.notes,
      })
      .from(dailyCheckins)
      .where(eq(dailyCheckins.userId, userId));

    // Recording a weight answers no recovery question, so it must not erase
    // the morning's answers.
    expect(row?.energy).toBe(4);
    expect(row?.soreness).toBe(2);
    expect(row?.sleepQuality).toBe(5);
    expect(row?.notes).toBe("Slept well");
  });

  it("updates only the named field on a sparse recovery correction", async () => {
    await apply({
      operationId: uuidv7(),
      kind: "checkin",
      entityId: uuidv7(),
      payload: {
        date: "2026-08-25",
        energy: 4,
        soreness: 2,
        sleepQuality: 5,
        notes: "Slept well",
      },
    });

    await apply({
      operationId: uuidv7(),
      kind: "checkin",
      entityId: uuidv7(),
      payload: { date: "2026-08-25", energy: 2 },
    });

    const [row] = await db
      .select({
        energy: dailyCheckins.energy,
        soreness: dailyCheckins.soreness,
        sleepQuality: dailyCheckins.sleepQuality,
        notes: dailyCheckins.notes,
      })
      .from(dailyCheckins)
      .where(eq(dailyCheckins.userId, userId));

    expect(row?.energy).toBe(2);
    expect(row?.soreness).toBe(2);
    expect(row?.sleepQuality).toBe(5);
    expect(row?.notes).toBe("Slept well");
  });

  it("clears only the field an explicit null names", async () => {
    await apply({
      operationId: uuidv7(),
      kind: "checkin",
      entityId: uuidv7(),
      payload: {
        date: "2026-08-25",
        energy: 4,
        soreness: 2,
        sleepQuality: 5,
        notes: "Slept well",
      },
    });

    await apply({
      operationId: uuidv7(),
      kind: "checkin",
      entityId: uuidv7(),
      payload: { date: "2026-08-25", notes: null },
    });

    const [row] = await db
      .select({
        energy: dailyCheckins.energy,
        soreness: dailyCheckins.soreness,
        sleepQuality: dailyCheckins.sleepQuality,
        notes: dailyCheckins.notes,
      })
      .from(dailyCheckins)
      .where(eq(dailyCheckins.userId, userId));

    // Null is the deliberate erase — "actually I have nothing to note" — and
    // it reaches exactly the field that carried it.
    expect(row?.notes).toBeNull();
    expect(row?.energy).toBe(4);
    expect(row?.soreness).toBe(2);
    expect(row?.sleepQuality).toBe(5);
  });

  it("records nulls on a first check-in that clears fields it never held", async () => {
    await apply({
      operationId: uuidv7(),
      kind: "checkin",
      entityId: uuidv7(),
      payload: { date: "2026-08-25", energy: 3, notes: null },
    });

    const [row] = await db
      .select({
        energy: dailyCheckins.energy,
        soreness: dailyCheckins.soreness,
        notes: dailyCheckins.notes,
      })
      .from(dailyCheckins)
      .where(eq(dailyCheckins.userId, userId));

    expect(row?.energy).toBe(3);
    expect(row?.soreness).toBeNull();
    expect(row?.notes).toBeNull();
  });

  it("keeps the day's weight through a recovery-only edit", async () => {
    await apply({
      operationId: uuidv7(),
      kind: "checkin",
      entityId: uuidv7(),
      payload: { date: "2026-08-25", energy: 3, bodyweightKg: 82.5 },
    });

    await apply({
      operationId: uuidv7(),
      kind: "checkin",
      entityId: uuidv7(),
      payload: { date: "2026-08-25", soreness: 4 },
    });

    const weights = await db
      .select({ weightKg: bodyweightEntries.weightKg })
      .from(bodyweightEntries)
      .where(eq(bodyweightEntries.userId, userId));

    expect(weights).toHaveLength(1);
    expect(weights[0]?.weightKg).toBe("82.50");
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

  it("answers a redelivered check-in from the ledger without patching again", async () => {
    const queued: WorkoutOperation = {
      operationId: uuidv7(),
      kind: "checkin",
      entityId: uuidv7(),
      payload: { date: "2026-08-25", energy: 4, notes: "Slept well" },
    };

    const first = await applyWorkoutOperation({ userId, operation: queued });

    // Between the two deliveries the row moves on, as a later weigh-in or a
    // correction would move it.
    await apply({
      operationId: uuidv7(),
      kind: "checkin",
      entityId: uuidv7(),
      payload: { date: "2026-08-25", energy: 2 },
    });

    const second = await applyWorkoutOperation({ userId, operation: queued });

    expect(first.status).toBe("applied");
    expect(second.status).toBe("replayed");
    if (first.status === "rejected" || second.status === "rejected") return;
    expect(second.result).toEqual(first.result);

    const [row] = await db
      .select({ energy: dailyCheckins.energy, notes: dailyCheckins.notes })
      .from(dailyCheckins)
      .where(eq(dailyCheckins.userId, userId));

    // A replay is an answer, never a second write — the redelivered payload's
    // energy of 4 must not overwrite the correction that followed it.
    expect(row?.energy).toBe(2);
    expect(row?.notes).toBe("Slept well");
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
    const strength = operation.payload.exerciseLogs[0];
    const bodyweight = operation.payload.exerciseLogs[1];
    const cardio = operation.payload.exerciseLogs[2];
    const strengthRirSet = strength?.setLogs[0];
    const strengthRpeSet = strength?.setLogs[1];
    const bodyweightSet = bodyweight?.setLogs[0];
    const assistedSet = bodyweight?.setLogs[2];
    const cardioSet = cardio?.setLogs[0];
    if (
      !strength ||
      !bodyweight ||
      !cardio ||
      !strengthRirSet ||
      !strengthRpeSet ||
      !bodyweightSet ||
      !assistedSet ||
      !cardioSet
    ) {
      throw new Error("fixture produced no set logs");
    }

    await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: strengthRirSet.id,
      payload: {
        completedAt: "2026-08-25T17:12:00Z",
        loadKg: 9999.99,
        reps: 10_000,
        rir: 30,
        effortScale: "rir",
      },
    });
    await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: strengthRpeSet.id,
      payload: {
        completedAt: "2026-08-25T17:12:10Z",
        rpe: 10,
        effortScale: "rpe",
      },
    });
    await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: bodyweightSet.id,
      payload: {
        completedAt: "2026-08-25T17:12:20Z",
        addedLoadKg: 9999.99,
        bodyweightKg: 999.99,
        reps: 10_000,
        side: bodyweightSet.side,
      },
    });

    await db
      .update(plannedExercises)
      .set({ targetAssistedLoadKg: "1.00" })
      .where(eq(plannedExercises.id, bodyweight.plannedExerciseId));
    await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: assistedSet.id,
      payload: {
        completedAt: "2026-08-25T17:12:30Z",
        assistedLoadKg: 9999.99,
        side: assistedSet.side,
      },
    });

    await db
      .update(exercises)
      .set({ modality: "cardio" })
      .where(eq(exercises.id, cardio.exerciseId));
    await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: cardioSet.id,
      payload: {
        completedAt: "2026-08-25T17:12:40Z",
        distanceM: 999999.99,
        speedKmh: 999.99,
        inclinePct: 999.9,
        durationSeconds: 86_400,
      },
    });

    // Each maximum is sent through a modality that can actually record it. If
    // a wire bound ever exceeds its numeric column, one of these writes raises
    // an overflow and would otherwise leave offline sync retrying forever.
    const [strengthRir, strengthRpe, bodyweightRow, assistedRow, cardioRow] =
      await Promise.all([
        db.select().from(setLogs).where(eq(setLogs.id, strengthRirSet.id)).limit(1),
        db.select().from(setLogs).where(eq(setLogs.id, strengthRpeSet.id)).limit(1),
        db.select().from(setLogs).where(eq(setLogs.id, bodyweightSet.id)).limit(1),
        db.select().from(setLogs).where(eq(setLogs.id, assistedSet.id)).limit(1),
        db.select().from(setLogs).where(eq(setLogs.id, cardioSet.id)).limit(1),
      ]);

    expect(strengthRir[0]).toMatchObject({
      loadKg: "9999.99",
      reps: 10_000,
      rir: 30,
      effortScale: "rir",
    });
    expect(strengthRpe[0]).toMatchObject({ rpe: "10.0", effortScale: "rpe" });
    expect(bodyweightRow[0]).toMatchObject({
      addedLoadKg: "9999.99",
      bodyweightKg: "999.99",
      reps: 10_000,
    });
    expect(assistedRow[0]).toMatchObject({ assistedLoadKg: "9999.99" });
    expect(cardioRow[0]).toMatchObject({
      distanceM: "999999.99",
      speedKmh: "999.99",
      inclinePct: "999.9",
      durationSeconds: 86_400,
    });
  });

  it("stores a negative incline without losing the sign", async () => {
    const operation = await startToday();
    const cardio = operation.payload.exerciseLogs[2];
    const setLogId = cardio?.setLogs[0]?.id;
    if (!cardio || !setLogId) throw new Error("fixture produced no set logs");

    await db
      .update(exercises)
      .set({ modality: "cardio" })
      .where(eq(exercises.id, cardio.exerciseId));

    await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: setLogId,
      payload: { completedAt: "2026-08-25T17:12:00Z", inclinePct: -999.9 },
    });

    const [row] = await db
      .select({
        inclinePct: setLogs.inclinePct,
      })
      .from(setLogs)
      .where(eq(setLogs.id, setLogId));

    // A decline is a real treadmill setting, and the sign does not count
    // against the column's precision.
    expect(row?.inclinePct).toBe("-999.9");
  });
});

describe("what a second write replaces", () => {
  it("clears a check-in field only when the new submission names it null", async () => {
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
      payload: { date: "2026-08-25", energy: 5, soreness: null },
    });

    const [row] = await db
      .select({
        energy: dailyCheckins.energy,
        soreness: dailyCheckins.soreness,
        notes: dailyCheckins.notes,
      })
      .from(dailyCheckins)
      .where(eq(dailyCheckins.userId, userId));

    // A check-in is not one form submitted whole — a weigh-in and the Today
    // card both write this row. So a field REPLACES only when the submission
    // carries it: a value overwrites, an explicit null clears ("actually I'm
    // not sore"), and a field nobody asked about keeps its answer.
    expect(row?.energy).toBe(5);
    expect(row?.soreness).toBeNull();
    expect(row?.notes).toBe("Stiff");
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

/**
 * A workout the user asked to make shorter.
 *
 * The device decides which whole blocks to set aside while it may be offline,
 * and the server decides the same thing again, from the signed statement of the
 * plan the choice was made against plus the plan rows it still holds. These
 * cases are about the second decision: it must accept exactly the variant its
 * own rules produce, and refuse everything that merely looks like one — a
 * half-kept superset, a retained row whose targets were edited on the way, a
 * proof from another workout, a deferral that still carries a performance.
 *
 * The fixture day is reshaped first, because the seeded one cannot be shortened
 * at all: every exercise in it is a pressing pattern, and pressing patterns are
 * protected.
 */
const SHORTER_NOW = new Date("2026-08-24T18:00:00Z");

/** The fourth slot, and the superset that skips over the third to reach it. */
let shortenable: { groupId: string; fourthSlotId: string };

/**
 * Gives day zero a deferrable shape: four slots, the second and fourth in one
 * superset, and a pattern outside the protected set on everything but the first.
 *
 * The superset is deliberately NOT contiguous. A group whose members sit at
 * positions one and three is one unit all the same, and the only way to see
 * that the server agrees is to shape a day where treating it as two would
 * produce a different, plausible-looking answer.
 */
async function reshapeDayZero(): Promise<void> {
  const workoutDayId = plan.dayIdByOffset[0];
  const rows = plannedForDay(plan, 0);
  const [first, second, third] = rows;
  if (workoutDayId === undefined || !first || !second || !third)
    throw new Error("fixture produced no day to reshape");

  const fourthSlotId = uuidv7();
  const fourthExerciseId = catalog.idByIndex[21] as string;
  await db.insert(plannedExercises).values({
    id: fourthSlotId,
    workoutDayId,
    exerciseId: fourthExerciseId,
    position: 3,
    sets: 3,
    repMin: 8,
    repMax: 12,
    targetLoadKg: "40.00",
    restSeconds: 120,
    progressionStrategy: "double_progression",
    sourceType: "established",
  });

  const groupId = uuidv7();
  await db.insert(exerciseGroups).values({
    id: groupId,
    workoutDayId,
    kind: "superset",
    label: "A",
    restSecondsAfter: 90,
    position: 0,
  });
  await db
    .update(plannedExercises)
    .set({ groupId, groupPosition: 1 })
    .where(eq(plannedExercises.id, second.id));
  await db
    .update(plannedExercises)
    .set({ groupId, groupPosition: 2 })
    .where(eq(plannedExercises.id, fourthSlotId));

  const [unprotected] = await db
    .select({ id: movementPatterns.id })
    .from(movementPatterns)
    .where(eq(movementPatterns.slug, "squat"));
  if (unprotected === undefined) throw new Error("catalog has no unprotected pattern");

  for (const exerciseId of [second.exerciseId, third.exerciseId, fourthExerciseId]) {
    await db
      .delete(exerciseMovementPatterns)
      .where(eq(exerciseMovementPatterns.exerciseId, exerciseId));
    await db.insert(exerciseMovementPatterns).values({
      exerciseId,
      movementPatternId: unprotected.id,
      rank: 1,
    });
  }

  shortenable = { groupId, fourthSlotId };
}

/** Today's plan as the device caches it, with the proof the server signed. */
async function cachedToday(): Promise<{
  snapshot: WorkoutSnapshotPayload;
  today: SnapshotTodayPlanPayload;
  proof: string;
}> {
  const snapshot = workoutSnapshotSchema.parse(
    await getWorkoutSnapshot(userId, SHORTER_NOW),
  );
  const today = snapshot.todayPlan;
  if (!today?.preparation) throw new Error("today's plan carries no preparation proof");
  return { snapshot, today, proof: today.preparation };
}

/** What the duration chooser computes on the device, from that cache alone. */
function previewSelection(
  snapshot: WorkoutSnapshotPayload,
  today: SnapshotTodayPlanPayload,
  proof: string,
  budgetMinutes: number,
): TimeBudgetSelection {
  const facts = readPreparationFacts(proof);
  if (!facts) throw new Error("the proof does not read back on the device");
  const bucket = new Map(facts.slots.map((slot) => [slot.id, slot.patternBucket]));
  const cardio = new Map(facts.slots.map((slot) => [slot.id, slot.cardio]));
  const laterality = new Map(
    snapshot.exerciseNames.map((name) => [name.id, name.laterality ?? null]),
  );

  return selectTimeBudgetVariant({
    slots: today.plannedExercises.map((row) => ({
      id: row.id,
      position: row.position,
      groupId: row.groupId,
      groupPosition: row.groupPosition,
      laterality: laterality.get(row.exerciseId) ?? null,
      sets: row.sets,
      repMin: row.repMin,
      repMax: row.repMax,
      targetDurationSeconds: row.targetDurationSeconds,
      restSeconds: row.restSeconds,
      plannedSets: row.plannedSets ?? null,
      patternBucket: bucket.get(row.id) ?? null,
      cardio: cardio.get(row.id) === true,
    })),
    groups: today.groups,
    budgetMinutes,
    versions: {
      selector: facts.selectorVersion,
      protection: facts.protectionPolicyVersion,
      estimator: facts.durationEstimatorVersion,
    },
  });
}

/** The whole day's estimate, so a budget can be chosen relative to it. */
async function baseMinutes(): Promise<number> {
  const { snapshot, today, proof } = await cachedToday();
  const selection = previewSelection(snapshot, today, proof, 240);
  if (selection.status !== "full-fits")
    throw new Error(`the whole day does not fit four hours: ${selection.status}`);
  return selection.estimatedMinutes;
}

/** The start operation a device would queue for `budgetMinutes`. */
async function shorterStart(budgetMinutes: number): Promise<{
  operation: OperationOf<"start_session">;
  selection: TimeBudgetVariant;
  today: SnapshotTodayPlanPayload;
}> {
  const { snapshot, today, proof } = await cachedToday();
  const selection = previewSelection(snapshot, today, proof, budgetMinutes);
  if (selection.status !== "variant")
    throw new Error(`expected a shorter version, got ${selection.status}`);

  const session = materializeSession(today, {
    now: SHORTER_NOW,
    timezone: "America/Chicago",
    exerciseNames: snapshot.exerciseNames,
    timeBudget: { selection, budgetMinutes, proof },
  });

  return {
    operation: {
      operationId: uuidv7(),
      kind: "start_session",
      entityId: session.sessionId,
      payload: session.payload,
    },
    selection,
    today,
  };
}

/** The v2 context of a start under test, for the cases that corrupt one field. */
function contextOf(operation: OperationOf<"start_session">): SessionStartContextV2 {
  const context = operation.payload.startContext;
  if (!context || context.version !== 2)
    throw new Error("the start under test carries no time budget");
  return context;
}

describe("a shorter workout", () => {
  beforeEach(async () => {
    await reshapeDayZero();
  });

  it("writes only the work the user accepted, and remembers why", async () => {
    const base = await baseMinutes();
    const { operation, selection } = await shorterStart(base - 1);

    // One whole unit set aside, and the superset kept intact behind it.
    expect(selection.deferredUnitIds).toHaveLength(1);
    expect(selection.retainedUnitIds).toContain(shortenable.groupId);

    const outcome = await applyWorkoutOperation({ userId, operation });
    if (outcome.status === "rejected") throw new Error(outcome.message);

    const logs = await db
      .select({ plannedExerciseId: exerciseLogs.plannedExerciseId })
      .from(exerciseLogs)
      .where(eq(exerciseLogs.sessionId, operation.entityId));
    expect(logs.map((row) => row.plannedExerciseId).sort()).toEqual(
      [...selection.acceptedSlotIds].sort(),
    );

    const [session] = await db
      .select({ startContext: workoutSessions.startContext })
      .from(workoutSessions)
      .where(eq(workoutSessions.id, operation.entityId));
    // The whole day is still on the session, deferred rows included: the reason
    // a workout was short has to outlive the device that decided it.
    expect(session?.startContext?.version).toBe(2);
    expect(session?.startContext?.baseSlots).toHaveLength(4);
    expect(
      session?.startContext?.version === 2
        ? session.startContext.timeBudget.deferredUnitIds
        : null,
    ).toEqual(selection.deferredUnitIds);
  });

  it("keeps a superset whole, or defers all of it", async () => {
    const base = await baseMinutes();
    const { operation, selection } = await shorterStart(Math.max(base - 20, 5));

    // A budget small enough to reach past the ungrouped tail into the superset
    // takes both of its members, one of which is not adjacent to the other.
    expect(selection.deferredUnitIds).toContain(shortenable.groupId);
    expect(selection.deferredSlotIds).toContain(shortenable.fourthSlotId);

    expect((await applyWorkoutOperation({ userId, operation })).status).toBe("applied");
  });

  it("refuses a start that keeps half a superset", async () => {
    const base = await baseMinutes();
    const { operation } = await shorterStart(Math.max(base - 20, 5));
    const context = contextOf(operation);
    const half = context.baseSlots.find((slot) => slot.id === shortenable.fourthSlotId);
    const partner = context.baseSlots.find(
      (slot) => slot.groupId === shortenable.groupId && slot.id !== half?.id,
    );
    if (!half || !partner) throw new Error("the start under test has no superset");

    // Declared as if the group could be split in two. The payload agrees with
    // itself, which is exactly the story the server must not buy.
    context.timeBudget.deferredUnitIds = [
      ...context.timeBudget.deferredUnitIds.filter((id) => id !== shortenable.groupId),
      partner.id,
    ];
    context.timeBudget.retainedUnitIds = [
      ...context.timeBudget.retainedUnitIds,
      half.id,
    ];

    const outcome = await applyWorkoutOperation({ userId, operation });

    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.reason).toBe("conflict");
  });

  it("refuses an omission that declares no reason for itself", async () => {
    const base = await baseMinutes();
    const { operation } = await shorterStart(base - 1);
    const context = contextOf(operation);

    // The same short payload, with the intent removed. An ordinary start is a
    // promise to log the whole day; dropping the declaration must not turn a
    // deliberate shorter workout into an unexplained one.
    operation.payload.startContext = {
      ...context,
      version: 1,
      timeBudget: undefined,
    } as unknown as SessionStartContextV2;

    const outcome = await applyWorkoutOperation({ userId, operation });

    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.reason).toBe("conflict");
  });

  it("refuses a retained slot whose targets were edited on the way", async () => {
    const base = await baseMinutes();
    const { operation, selection } = await shorterStart(base - 1);
    const context = contextOf(operation);
    const retained = context.baseSlots.find((slot) =>
      selection.acceptedSlotIds.includes(slot.id),
    );
    if (!retained) throw new Error("the start under test retained nothing");

    // Halving the reps of kept work would make a longer workout look like it
    // fit the budget. The frozen slot is checked against the plan row for
    // exactly the fields the estimator reads.
    retained.repMax = 6;

    const outcome = await applyWorkoutOperation({ userId, operation });

    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.reason).toBe("conflict");
  });

  it("refuses a deferred slot that still carries a performance", async () => {
    const base = await baseMinutes();
    const { operation, selection } = await shorterStart(base - 1);
    const context = contextOf(operation);
    const deferredId = selection.deferredSlotIds[0];
    const kept = operation.payload.exerciseLogs[0];
    if (deferredId === undefined || !kept)
      throw new Error("the start under test deferred nothing");

    operation.payload.exerciseLogs = [
      ...operation.payload.exerciseLogs,
      {
        ...kept,
        id: uuidv7(),
        plannedExerciseId: deferredId,
        exerciseId:
          context.baseSlots.find((slot) => slot.id === deferredId)?.exerciseId ??
          kept.exerciseId,
        position: 9,
        setLogs: kept.setLogs.map((set) => ({ ...set, id: uuidv7() })),
      },
    ];

    const outcome = await applyWorkoutOperation({ userId, operation });

    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.reason).toBe("conflict");
  });

  it("refuses a start that leaves a planned slot out of the frozen day", async () => {
    const base = await baseMinutes();
    const { operation, selection } = await shorterStart(base - 1);
    const context = contextOf(operation);
    const deferredId = selection.deferredSlotIds[0];
    if (deferredId === undefined)
      throw new Error("the start under test deferred nothing");

    // Dropping the deferred slot from `baseSlots` would hide the work rather
    // than defer it, and the review would never know it had been set aside.
    context.baseSlots = context.baseSlots.filter((slot) => slot.id !== deferredId);
    context.timeBudget.deferredUnitIds = context.timeBudget.deferredUnitIds.filter(
      (id) => id !== deferredId,
    );

    const outcome = await applyWorkoutOperation({ userId, operation });

    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.reason).toBe("conflict");
  });

  it("refuses a proof whose bytes were altered", async () => {
    const base = await baseMinutes();
    const { operation } = await shorterStart(base - 1);
    const context = contextOf(operation);
    const [body, signature] = context.timeBudget.proof.split(".");
    if (body === undefined || signature === undefined)
      throw new Error("the proof is not a two-part token");

    // The first character, not the last: a 32-byte signature's last base64url
    // character carries two unused bits, so swapping it can leave the decoded
    // bytes, and the proof, unchanged.
    context.timeBudget.proof = `${body}.${signature.startsWith("A") ? "B" : "A"}${signature.slice(1)}`;

    const outcome = await applyWorkoutOperation({ userId, operation });

    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.reason).toBe("conflict");
  });

  it("refuses a genuine proof issued to somebody else", async () => {
    const base = await baseMinutes();
    const { operation } = await shorterStart(base - 1);
    const context = contextOf(operation);
    const borrowed = readPreparationFacts(context.timeBudget.proof);
    if (!borrowed) throw new Error("the proof does not read back");

    // Correctly signed, and about this very plan — for another account. A proof
    // is a statement about one user's day, and reading it as anyone's would let
    // one account authorize another's shorter workout.
    context.timeBudget.proof = signPreparationProof({
      ...borrowed,
      userId: otherUserId,
    });

    const outcome = await applyWorkoutOperation({ userId, operation });

    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.reason).toBe("conflict");
  });

  it("refuses a budget the accepted variant does not actually meet", async () => {
    const base = await baseMinutes();
    const { operation } = await shorterStart(base - 1);
    const context = contextOf(operation);

    // Same deferral, a budget it no longer satisfies: the server reruns the
    // selector against the budget it was given rather than trusting the split.
    context.timeBudget.budgetMinutes = 5;

    const outcome = await applyWorkoutOperation({ userId, operation });

    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.reason).toBe("conflict");
  });

  /**
   * The same day, proved by a server that still signed with an older
   * implementation: what a phone queued offline before a deploy carries.
   */
  async function staleProofStart(
    shaveMinutes: number,
    rewrite: (facts: WorkoutPreparationFacts) => WorkoutPreparationFacts,
  ) {
    const { snapshot, today, proof } = await cachedToday();
    const facts = readPreparationFacts(proof);
    if (!facts) throw new Error("the proof does not read back");
    const oldProof = signPreparationProof(rewrite(facts));

    const whole = previewSelection(snapshot, today, oldProof, 240);
    if (whole.status !== "full-fits") throw new Error(whole.status);
    const budgetMinutes = whole.estimatedMinutes - shaveMinutes;

    const selection = previewSelection(snapshot, today, oldProof, budgetMinutes);
    if (selection.status !== "variant")
      throw new Error(`expected a shorter version, got ${selection.status}`);

    const session = materializeSession(today, {
      now: SHORTER_NOW,
      timezone: "America/Chicago",
      exerciseNames: snapshot.exerciseNames,
      timeBudget: { selection, budgetMinutes, proof: oldProof },
    });
    return {
      budgetMinutes,
      selection,
      operation: {
        operationId: uuidv7(),
        kind: "start_session",
        entityId: session.sessionId,
        payload: session.payload,
      } satisfies OperationOf<"start_session">,
    };
  }

  /** A proof signed before protection knew about cardio states no cardio at all. */
  const withoutCardio = (facts: WorkoutPreparationFacts): WorkoutPreparationFacts => ({
    ...facts,
    protectionPolicyVersion: 1,
    slots: facts.slots.map(({ cardio: _cardio, ...slot }) => slot),
  });

  const firstEstimatorStart = (shaveMinutes: number) =>
    staleProofStart(shaveMinutes, (facts) => ({
      ...withoutCardio(facts),
      durationEstimatorVersion: 1,
    }));

  const firstPolicyStart = (shaveMinutes: number) =>
    staleProofStart(shaveMinutes, withoutCardio);

  it("still accepts a start proved with the first estimator, judged by that estimator", async () => {
    const { operation, selection, budgetMinutes } = await firstEstimatorStart(1);
    // The same budget under the current estimator reports different minutes for
    // the same deferral, which is what makes judging this start by the current
    // one a conflict: the five reported fields must all agree.
    const current = await shorterStart(budgetMinutes);

    expect(contextOf(operation).timeBudget.durationEstimatorVersion).toBe(1);
    expect(current.selection.baseEstimatedMinutes).not.toBe(
      selection.baseEstimatedMinutes,
    );
    expect(current.selection.acceptedEstimatedMinutes).not.toBe(
      selection.acceptedEstimatedMinutes,
    );

    const outcome = await applyWorkoutOperation({ userId, operation });
    if (outcome.status === "rejected") throw new Error(outcome.message);
    expect(outcome.status).toBe("applied");
  });

  it("refuses a first-estimator claim against a proof issued under the current one", async () => {
    const base = await baseMinutes();
    const { operation } = await shorterStart(base - 1);
    // A pair the server still supports, so the refusal is about the proof.
    contextOf(operation).timeBudget.durationEstimatorVersion = 1;
    contextOf(operation).timeBudget.protectionPolicyVersion = 1;

    const outcome = await applyWorkoutOperation({ userId, operation });

    expect(outcome).toMatchObject({
      status: "rejected",
      reason: "conflict",
      message:
        "The time-budget proof describes a different workout. Keep this workout on this phone.",
    });
  });

  it("records the current protection policy on a new start, and accepts it", async () => {
    const base = await baseMinutes();
    const { operation } = await shorterStart(base - 1);

    expect(contextOf(operation).timeBudget.protectionPolicyVersion).toBe(2);

    const outcome = await applyWorkoutOperation({ userId, operation });
    if (outcome.status === "rejected") throw new Error(outcome.message);
    expect(outcome.status).toBe("applied");
  });

  it("still accepts a start queued under the first protection policy, judged by it", async () => {
    const { operation } = await firstPolicyStart(1);

    expect(contextOf(operation).timeBudget.protectionPolicyVersion).toBe(1);

    const outcome = await applyWorkoutOperation({ userId, operation });
    if (outcome.status === "rejected") throw new Error(outcome.message);
    expect(outcome.status).toBe("applied");
  });

  it("refuses a first-policy claim against a proof issued under the current one", async () => {
    const base = await baseMinutes();
    const { operation } = await shorterStart(base - 1);
    contextOf(operation).timeBudget.protectionPolicyVersion = 1;

    const outcome = await applyWorkoutOperation({ userId, operation });

    expect(outcome).toMatchObject({
      status: "rejected",
      reason: "conflict",
      message:
        "The time-budget proof describes a different workout. Keep this workout on this phone.",
    });
  });

  it("refuses an estimator claim that differs from a proof issued under the same policy", async () => {
    // Policy 1 with the current estimator is a pair the server supports, so the
    // refusal can only be about the proof and the claim disagreeing.
    const { operation } = await staleProofStart(1, withoutCardio);
    expect(contextOf(operation).timeBudget.durationEstimatorVersion).toBe(3);
    contextOf(operation).timeBudget.durationEstimatorVersion = 1;

    const outcome = await applyWorkoutOperation({ userId, operation });

    expect(outcome).toMatchObject({
      status: "rejected",
      reason: "conflict",
      message:
        "The time-budget proof describes a different workout. Keep this workout on this phone.",
    });
  });

  it("refuses a second-policy claim against a proof issued under the first", async () => {
    const { operation } = await firstPolicyStart(1);
    contextOf(operation).timeBudget.protectionPolicyVersion = 2;

    const outcome = await applyWorkoutOperation({ userId, operation });

    expect(outcome).toMatchObject({
      status: "rejected",
      reason: "conflict",
      message:
        "The time-budget proof describes a different workout. Keep this workout on this phone.",
    });
  });

  /**
   * The ungrouped tail of the fixture day, made into a cardio block: the unit
   * the first policy would set aside first.
   */
  async function makeTailCardio(): Promise<void> {
    const workoutDayId = plan.dayIdByOffset[0];
    const tail = plannedForDay(plan, 0)[2];
    if (workoutDayId === undefined || !tail) throw new Error("fixture has no tail");
    await db
      .update(exercises)
      .set({ modality: "cardio" })
      .where(eq(exercises.id, tail.exerciseId));
    await db
      .update(plannedExercises)
      .set({
        sets: 1,
        repMin: null,
        repMax: null,
        targetLoadKg: null,
        targetDurationSeconds: 1800,
        restSeconds: 0,
      })
      .where(eq(plannedExercises.id, tail.id));
  }

  it("keeps a cardio block and sets the superset aside instead, and the server agrees", async () => {
    await makeTailCardio();
    const tail = plannedForDay(plan, 0)[2]!;
    const base = await baseMinutes();
    const { operation, selection } = await shorterStart(base - 1);

    expect(selection.deferredUnitIds).toEqual([shortenable.groupId]);
    expect(selection.retainedUnitIds).toContain(tail.id);
    expect(contextOf(operation).timeBudget.protectionPolicyVersion).toBe(2);

    const outcome = await applyWorkoutOperation({ userId, operation });
    if (outcome.status === "rejected") throw new Error(outcome.message);
    expect(outcome.status).toBe("applied");
  });

  it("keeps setting a cardio block aside for a start queued under the first policy", async () => {
    await makeTailCardio();
    const tail = plannedForDay(plan, 0)[2]!;
    const { operation, selection } = await firstPolicyStart(1);

    expect(selection.deferredUnitIds).toEqual([tail.id]);

    const outcome = await applyWorkoutOperation({ userId, operation });
    if (outcome.status === "rejected") throw new Error(outcome.message);
    expect(outcome.status).toBe("applied");
  });
});
