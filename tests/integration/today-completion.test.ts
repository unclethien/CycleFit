import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  setLogs,
  trainingCycles,
  users,
  userProfiles,
  workoutSessions,
} from "@/server/db/schema";
import { workoutOperationSchema } from "@/lib/workouts/operations";
import {
  findExerciseHistory,
  findRowHistory,
} from "@/server/repositories/session-reads";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import { getWorkoutSnapshot } from "@/server/services/workout-snapshot";
import {
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import { seedSessionWithSets } from "../fixtures/session-with-sets";
import {
  addDays,
  buildStartSession,
  plannedForDay,
  resetWorkouts,
  seedPlan,
  type SeededPlan,
} from "../fixtures/workout-plan";

/**
 * A day trained twice is one day.
 *
 * "Start another" makes a same-day repeat an ordinary thing, so everything that
 * reads sessions as a list has to be asked what a repeat does to it: Today (is
 * the day done), the cycle counter, and the history the progression engine and
 * the coach rank. Every case goes through the real operations, so the sessions
 * were written the way a drain writes them.
 */

let catalog: SeededCatalog;
let userId: string;

/** 18:00 UTC is 13:00 in Chicago on the same date: today is unambiguous. */
const NOW = new Date("2026-08-25T18:00:00Z");
const TODAY = "2026-08-25";

beforeEach(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  userId = uuidv7();
  await db
    .insert(users)
    .values({ id: userId, username: "today-completion-1", displayName: "Lifter" });
  await db.insert(userProfiles).values({ userId, timezone: "America/Chicago" });
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

/** A cycle whose day `dayOffset` is today. */
async function planWithTodayAt(dayOffset: number): Promise<SeededPlan> {
  return seedPlan({ userId, catalog, startsOn: addDays(TODAY, -dayOffset) });
}

async function start(
  plan: SeededPlan,
  dayOffset: number,
  options: { startedAt?: string; repeat?: boolean } = {},
) {
  const operation = buildStartSession({
    plan,
    dayOffset,
    ...(options.startedAt ? { startedAt: options.startedAt } : {}),
  });
  const applied = await applyWorkoutOperation({
    userId,
    operation: options.repeat
      ? { ...operation, payload: { ...operation.payload, repeat: true as const } }
      : operation,
  });
  return { operation, applied };
}

async function end(
  sessionId: string,
  kind: "finish_session" | "abandon_session",
  completedAt: string,
) {
  const applied = await applyWorkoutOperation({
    userId,
    operation: {
      operationId: uuidv7(),
      kind,
      entityId: sessionId,
      payload: { completedAt },
    },
  });
  expect(applied.status).toBe("applied");
}

describe("completedToday on today's plan", () => {
  it("is null until the day is finished, then names the finish on the current plan", async () => {
    const plan = await planWithTodayAt(0);

    expect(
      (await getWorkoutSnapshot(userId, NOW)).todayPlan?.completedToday,
    ).toBeNull();

    const { operation } = await start(plan, 0);
    expect(
      (await getWorkoutSnapshot(userId, NOW)).todayPlan?.completedToday,
    ).toBeNull();

    await end(operation.entityId, "finish_session", "2026-08-25T17:45:00Z");

    const today = (await getWorkoutSnapshot(userId, NOW)).todayPlan;
    expect(today?.completedToday).toEqual({
      sessionId: operation.entityId,
      endedAt: "2026-08-25T17:45:00.000Z",
    });
    // The moved-workout lookup is a different statement and stays unset: the
    // plan has not changed under this session.
    expect(today?.completedSessionId).toBeUndefined();
  });

  it("does not treat an abandoned session as the day done", async () => {
    const plan = await planWithTodayAt(0);
    const { operation } = await start(plan, 0);
    await end(operation.entityId, "abandon_session", "2026-08-25T17:10:00Z");

    expect(
      (await getWorkoutSnapshot(userId, NOW)).todayPlan?.completedToday,
    ).toBeNull();
  });

  it("follows the latest finish after a repeat", async () => {
    const plan = await planWithTodayAt(0);
    const first = await start(plan, 0, { startedAt: "2026-08-25T15:00:00Z" });
    await end(first.operation.entityId, "finish_session", "2026-08-25T16:00:00Z");

    const second = await start(plan, 0, {
      startedAt: "2026-08-25T17:00:00Z",
      repeat: true,
    });
    expect(second.applied.status).toBe("applied");
    await end(second.operation.entityId, "finish_session", "2026-08-25T17:30:00Z");

    const today = (await getWorkoutSnapshot(userId, NOW)).todayPlan;
    expect(today?.completedToday?.sessionId).toBe(second.operation.entityId);
  });
});

describe("a repeat has to be asked for", () => {
  it("refuses a second start of a finished day that does not say repeat", async () => {
    const plan = await planWithTodayAt(0);
    const first = await start(plan, 0, { startedAt: "2026-08-25T15:00:00Z" });
    await end(first.operation.entityId, "finish_session", "2026-08-25T16:00:00Z");

    const second = await start(plan, 0, { startedAt: "2026-08-25T17:00:00Z" });

    expect(second.applied).toMatchObject({
      status: "rejected",
      reason: "conflict",
      code: "repeat_not_confirmed",
      message: expect.stringMatching(/already completed/i),
    });
    const sessions = await db
      .select({ id: workoutSessions.id })
      .from(workoutSessions)
      .where(eq(workoutSessions.userId, userId));
    expect(sessions).toHaveLength(1);
  });

  it("starts the day again when the repeat is flagged", async () => {
    const plan = await planWithTodayAt(0);
    const first = await start(plan, 0, { startedAt: "2026-08-25T15:00:00Z" });
    await end(first.operation.entityId, "finish_session", "2026-08-25T16:00:00Z");

    const second = await start(plan, 0, {
      startedAt: "2026-08-25T17:00:00Z",
      repeat: true,
    });

    expect(second.applied.status).toBe("applied");
  });

  it("starts a day nobody has finished without the flag, as every client always has", async () => {
    const plan = await planWithTodayAt(0);

    const abandonedFirst = await start(plan, 0, { startedAt: "2026-08-25T15:00:00Z" });
    await end(
      abandonedFirst.operation.entityId,
      "abandon_session",
      "2026-08-25T15:05:00Z",
    );

    const second = await start(plan, 0, { startedAt: "2026-08-25T17:00:00Z" });

    expect(second.applied.status).toBe("applied");
  });
});

describe("a plan edit after the day was finished", () => {
  /**
   * The start a phone sends: the plan revision and date it was drawn from, which
   * is what lets the server tell this day from the same plan day on another date.
   */
  async function startOnPlan(
    plan: SeededPlan,
    options: { revision: number; startedAt: string; repeat?: boolean },
  ) {
    const operation = buildStartSession({
      plan,
      dayOffset: 0,
      startedAt: options.startedAt,
    });
    const flagged = {
      ...operation,
      payload: {
        ...operation.payload,
        planRevision: options.revision,
        plannedFor: TODAY,
        ...(options.repeat ? { repeat: true as const } : {}),
      },
    };
    const applied = await applyWorkoutOperation({ userId, operation: flagged });
    return { operation: flagged, applied };
  }

  /** A swap, a rest day or a coach edit: anything that moves the revision. */
  async function editPlan(plan: SeededPlan, revision: number) {
    await db
      .update(trainingCycles)
      .set({ revision })
      .where(eq(trainingCycles.id, plan.cycleId));
  }

  async function finishedBeforeEdit() {
    const plan = await planWithTodayAt(0);
    const first = await startOnPlan(plan, {
      revision: 0,
      startedAt: "2026-08-25T15:00:00Z",
    });
    expect(first.applied.status).toBe("applied");
    await end(first.operation.entityId, "finish_session", "2026-08-25T16:00:00Z");
    await editPlan(plan, 1);
    return { plan, first };
  }

  it("is still today's finished day, not a workout moved to another date", async () => {
    const { first } = await finishedBeforeEdit();

    const today = (await getWorkoutSnapshot(userId, NOW)).todayPlan;

    expect(today?.completedToday?.sessionId).toBe(first.operation.entityId);
    expect(today?.completedSessionId).toBeUndefined();
  });

  it("asks for the repeat the way it does before the edit, so the way out exists", async () => {
    const { plan } = await finishedBeforeEdit();

    const unflagged = await startOnPlan(plan, {
      revision: 1,
      startedAt: "2026-08-25T17:00:00Z",
    });

    expect(unflagged.applied).toMatchObject({
      status: "rejected",
      reason: "conflict",
      code: "repeat_not_confirmed",
    });
  });

  it("accepts a flagged repeat and still counts the day once", async () => {
    const { plan } = await finishedBeforeEdit();

    const repeat = await startOnPlan(plan, {
      revision: 1,
      startedAt: "2026-08-25T17:00:00Z",
      repeat: true,
    });
    expect(repeat.applied.status).toBe("applied");
    await end(repeat.operation.entityId, "finish_session", "2026-08-25T17:30:00Z");

    const today = (await getWorkoutSnapshot(userId, NOW)).todayPlan;
    expect(today?.completedToday?.sessionId).toBe(repeat.operation.entityId);
    expect(today?.completedSessionId).toBeUndefined();
    expect(today?.progress.sessionsDone).toBe(1);
  });

  it("still refuses a day that was finished for another date and has since moved", async () => {
    // Trained on the 24th, then a plan edit slid the whole cycle a day later.
    const plan = await seedPlan({ userId, catalog, startsOn: addDays(TODAY, -1) });
    const first = buildStartSession({
      plan,
      dayOffset: 0,
      startedAt: "2026-08-24T15:00:00Z",
    });
    const started = await applyWorkoutOperation({
      userId,
      operation: {
        ...first,
        payload: { ...first.payload, planRevision: 0, plannedFor: addDays(TODAY, -1) },
      },
    });
    expect(started.status).toBe("applied");
    await end(first.entityId, "finish_session", "2026-08-24T16:00:00Z");
    await db
      .update(trainingCycles)
      .set({ startsOn: TODAY, endsOn: addDays(TODAY, 13), revision: 1 })
      .where(eq(trainingCycles.id, plan.cycleId));

    const today = (await getWorkoutSnapshot(userId, NOW)).todayPlan;
    expect(today?.completedSessionId).toBe(first.entityId);

    for (const repeat of [false, true]) {
      const again = await startOnPlan(plan, {
        revision: 1,
        startedAt: "2026-08-25T17:00:00Z",
        ...(repeat ? { repeat } : {}),
      });
      expect(again.applied).toMatchObject({
        status: "rejected",
        reason: "conflict",
        message: expect.stringMatching(/original schedule/i),
      });
      expect(again.applied).not.toHaveProperty("code");
    }
  });
});

describe("a repeated day counts once", () => {
  it("counts the day once in the cycle's sessions done", async () => {
    const plan = await planWithTodayAt(2);
    const first = await start(plan, 0, { startedAt: "2026-08-23T15:00:00Z" });
    await end(first.operation.entityId, "finish_session", "2026-08-23T16:00:00Z");
    const second = await start(plan, 0, {
      startedAt: "2026-08-23T18:00:00Z",
      repeat: true,
    });
    await end(second.operation.entityId, "finish_session", "2026-08-23T19:00:00Z");
    const other = await start(plan, 2, { startedAt: "2026-08-25T15:00:00Z" });
    await end(other.operation.entityId, "finish_session", "2026-08-25T16:00:00Z");

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    // Three finished sessions, two plan days.
    expect(snapshot.todayPlan?.progress.sessionsDone).toBe(2);
  });

  /**
   * One exercise across two plan days: the fixture never shares an exercise
   * between days, so the sessions are seeded directly against its row.
   */
  async function historyFixture() {
    const plan = await planWithTodayAt(0);
    const exerciseId = plannedForDay(plan, 0)[0]!.exerciseId;
    const dayA = plan.dayIdByOffset[0]!;
    const dayB = plan.dayIdByOffset[2]!;
    const seed = (workoutDayId: string, startedAt: string) =>
      seedSessionWithSets({
        userId,
        cycleId: plan.cycleId,
        workoutDayId,
        exerciseId,
        status: "completed",
        completedSets: 3,
        startedAt: new Date(startedAt),
      });

    const older = await seed(dayB, "2026-08-10T15:00:00Z");
    const firstOfRepeat = await seed(dayA, "2026-08-20T15:00:00Z");
    const latestOfRepeat = await seed(dayA, "2026-08-20T18:00:00Z");
    return { exerciseId, older, firstOfRepeat, latestOfRepeat };
  }

  it("lets only the latest of a repeated day into the engine's history", async () => {
    const { exerciseId, older, firstOfRepeat, latestOfRepeat } = await historyFixture();

    const rows = await findExerciseHistory(userId, [exerciseId], 2);
    const sessions = new Set(rows.map((row) => row.sessionId));

    // Two slots, two days: the repeat must not fill both.
    expect(sessions).toEqual(new Set([older, latestOfRepeat]));
    expect(sessions.has(firstOfRepeat)).toBe(false);
  });

  it("reads a repeated day once in the row history too", async () => {
    const { exerciseId, older, firstOfRepeat, latestOfRepeat } = await historyFixture();

    const history = await findRowHistory(
      userId,
      // No day name: every session ranks as "any day", so the window holds
      // the two newest days and the fold is what decides who is in it.
      null,
      [exerciseId],
      { since: new Date("2026-08-01T00:00:00Z"), sessionsPerExercise: 2 },
      db,
    );

    const ids = history.get(exerciseId)?.sessions.map((session) => session.sessionId);
    expect(ids).toBeDefined();
    expect(new Set(ids)).toEqual(new Set([older, latestOfRepeat]));
    expect(ids).not.toContain(firstOfRepeat);
  });

  it("keeps one plan day trained for two plan dates, even when both were done on one evening", async () => {
    const plan = await planWithTodayAt(0);
    const exerciseId = plannedForDay(plan, 0)[0]!.exerciseId;
    const seed = (startedAt: string, originalPlannedFor: string) =>
      seedSessionWithSets({
        userId,
        cycleId: plan.cycleId,
        workoutDayId: plan.dayIdByOffset[0]!,
        exerciseId,
        status: "completed",
        completedSets: 3,
        startedAt: new Date(startedAt),
        originalPlannedFor,
      });
    // The day was planned for Monday, moved by a plan edit to Thursday, and
    // both were trained on Thursday evening. Read by the date they started they
    // would fold into one; the plan dates they were written with say two days.
    const monday = await seed("2026-08-20T15:00:00Z", "2026-08-17");
    const thursday = await seed("2026-08-20T18:00:00Z", "2026-08-20");

    const rows = await findExerciseHistory(userId, [exerciseId], 2);
    const history = await findRowHistory(
      userId,
      null,
      [exerciseId],
      { since: new Date("2026-08-01T00:00:00Z"), sessionsPerExercise: 2 },
      db,
    );

    expect(new Set(rows.map((row) => row.sessionId))).toEqual(
      new Set([monday, thursday]),
    );
    expect(
      new Set(history.get(exerciseId)?.sessions.map((session) => session.sessionId)),
    ).toEqual(new Set([monday, thursday]));
  });

  describe("a repeat that did less than the day before it", () => {
    let plan: SeededPlan;

    beforeEach(async () => {
      plan = await planWithTodayAt(0);
    });

    /** Ticks the first set of the day's `index`th exercise in a started session. */
    async function tickFirstSet(
      session: Awaited<ReturnType<typeof start>>,
      index: number,
      completedAt: string,
    ) {
      const set = session.operation.payload.exerciseLogs[index]!.setLogs[0]!;
      const planned = plannedForDay(plan, 0)[index]!;
      // Logged in the measurement the exercise has: a hold takes seconds.
      const measured =
        planned.modality === "isometric" ||
        planned.modality === "timed" ||
        planned.modality === "cardio"
          ? { durationSeconds: 60 }
          : planned.modality === "bodyweight"
            ? { reps: 8 }
            : { reps: 8, loadKg: 60 };
      const applied = await applyWorkoutOperation({
        userId,
        operation: {
          operationId: uuidv7(),
          kind: "complete_set",
          entityId: set.id,
          payload: { ...measured, completedAt },
        },
      });
      expect(applied).toMatchObject({ status: "applied" });
    }

    async function historySessions(exerciseId: string): Promise<Set<string>> {
      const rows = await findExerciseHistory(userId, [exerciseId], 3);
      const history = await findRowHistory(
        userId,
        null,
        [exerciseId],
        { since: new Date("2026-08-01T00:00:00Z"), sessionsPerExercise: 3 },
        db,
      );
      const folded = new Set(rows.map((row) => row.sessionId));
      // The two queries share one fold, so they must agree on who is in it.
      expect(
        new Set(history.get(exerciseId)?.sessions.map((session) => session.sessionId)),
      ).toEqual(folded);
      return folded;
    }

    it("does not let an empty repeat erase the workout that was done", async () => {
      const exerciseId = plannedForDay(plan, 0)[0]!.exerciseId;
      const first = await start(plan, 0, { startedAt: "2026-08-25T15:00:00Z" });
      await tickFirstSet(first, 0, "2026-08-25T15:20:00Z");
      await end(first.operation.entityId, "finish_session", "2026-08-25T16:00:00Z");
      const second = await start(plan, 0, {
        startedAt: "2026-08-25T17:00:00Z",
        repeat: true,
      });
      await end(second.operation.entityId, "finish_session", "2026-08-25T17:05:00Z");

      const sessions = await historySessions(exerciseId);

      expect(sessions.has(first.operation.entityId)).toBe(true);
    });

    it("lets a repeat displace the earlier session only for the exercises it did", async () => {
      const [one, two] = plannedForDay(plan, 0);
      const first = await start(plan, 0, { startedAt: "2026-08-25T15:00:00Z" });
      await tickFirstSet(first, 0, "2026-08-25T15:20:00Z");
      await tickFirstSet(first, 1, "2026-08-25T15:30:00Z");
      await end(first.operation.entityId, "finish_session", "2026-08-25T16:00:00Z");
      // The repeat logs only the first exercise before it is ended.
      const second = await start(plan, 0, {
        startedAt: "2026-08-25T17:00:00Z",
        repeat: true,
      });
      await tickFirstSet(second, 0, "2026-08-25T17:20:00Z");
      await end(second.operation.entityId, "finish_session", "2026-08-25T17:40:00Z");

      const doneTwice = await historySessions(one!.exerciseId);
      const doneOnce = await historySessions(two!.exerciseId);

      // Done in both: the later one speaks for the day.
      expect(doneTwice.has(second.operation.entityId)).toBe(true);
      expect(doneTwice.has(first.operation.entityId)).toBe(false);
      // Done only the first time: the repeat did not displace it.
      expect(doneOnce.has(first.operation.entityId)).toBe(true);
    });

    it("ignores a warm-up set when deciding whether the repeat did the exercise", async () => {
      const exerciseId = plannedForDay(plan, 0)[0]!.exerciseId;
      const first = await start(plan, 0, { startedAt: "2026-08-25T15:00:00Z" });
      await tickFirstSet(first, 0, "2026-08-25T15:20:00Z");
      await end(first.operation.entityId, "finish_session", "2026-08-25T16:00:00Z");
      const second = await start(plan, 0, {
        startedAt: "2026-08-25T17:00:00Z",
        repeat: true,
      });
      await tickFirstSet(second, 0, "2026-08-25T17:20:00Z");
      await db
        .update(setLogs)
        .set({ isWarmup: true })
        .where(
          eq(setLogs.id, second.operation.payload.exerciseLogs[0]!.setLogs[0]!.id),
        );
      await end(second.operation.entityId, "finish_session", "2026-08-25T17:40:00Z");

      const sessions = await historySessions(exerciseId);

      expect(sessions.has(first.operation.entityId)).toBe(true);
    });
  });

  it("folds a repeat that crosses local midnight, keyed on the plan date written at start", async () => {
    const plan = await planWithTodayAt(0);
    const exerciseId = plannedForDay(plan, 0)[0]!.exerciseId;
    const seed = (startedAt: string) =>
      seedSessionWithSets({
        userId,
        cycleId: plan.cycleId,
        workoutDayId: plan.dayIdByOffset[0]!,
        exerciseId,
        status: "completed",
        completedSets: 3,
        startedAt: new Date(startedAt),
        originalPlannedFor: TODAY,
      });
    // 23:30 and 00:30 in Chicago: two local dates, one plan day, one evening.
    const lateEvening = await seed("2026-08-26T04:30:00Z");
    const pastMidnight = await seed("2026-08-26T05:30:00Z");

    const rows = await findExerciseHistory(userId, [exerciseId], 2);
    const history = await findRowHistory(
      userId,
      null,
      [exerciseId],
      { since: new Date("2026-08-01T00:00:00Z"), sessionsPerExercise: 2 },
      db,
    );

    expect(new Set(rows.map((row) => row.sessionId))).toEqual(new Set([pastMidnight]));
    expect(rows.some((row) => row.sessionId === lateEvening)).toBe(false);
    expect(
      history.get(exerciseId)?.sessions.map((session) => session.sessionId),
    ).toEqual([pastMidnight]);
  });

  it("does not let a session with an unrecognised zone break the snapshot", async () => {
    const plan = await planWithTodayAt(0);
    const exerciseId = plannedForDay(plan, 0)[0]!.exerciseId;
    const seed = (startedAt: string) =>
      seedSessionWithSets({
        userId,
        cycleId: plan.cycleId,
        workoutDayId: plan.dayIdByOffset[0]!,
        exerciseId,
        status: "completed",
        completedSets: 3,
        startedAt: new Date(startedAt),
        timezone: "Not/A_Zone",
      });
    const first = await seed("2026-08-20T15:00:00Z");
    const second = await seed("2026-08-20T18:00:00Z");

    const rows = await findExerciseHistory(userId, [exerciseId], 2);
    await expect(getWorkoutSnapshot(userId, NOW)).resolves.toBeDefined();

    // Read as UTC, the two share a date and fold like any other repeat.
    expect(new Set(rows.map((row) => row.sessionId))).toEqual(new Set([second]));
    expect(rows.some((row) => row.sessionId === first)).toBe(false);
  });

  it("never folds an ad-hoc session, which has no day to repeat", async () => {
    const plan = await planWithTodayAt(0);
    const exerciseId = plannedForDay(plan, 0)[0]!.exerciseId;
    const [one, two] = await Promise.all(
      ["2026-08-20T15:00:00Z", "2026-08-20T18:00:00Z"].map(async (startedAt) => {
        const id = await seedSessionWithSets({
          userId,
          cycleId: plan.cycleId,
          workoutDayId: plan.dayIdByOffset[0]!,
          exerciseId,
          status: "completed",
          completedSets: 3,
          startedAt: new Date(startedAt),
        });
        await db
          .update(workoutSessions)
          .set({ cycleId: null, workoutDayId: null })
          .where(eq(workoutSessions.id, id));
        return id;
      }),
    );

    const rows = await findExerciseHistory(userId, [exerciseId], 2);

    expect(new Set(rows.map((row) => row.sessionId))).toEqual(new Set([one, two]));
  });
});

describe("the zone a started workout is dated in", () => {
  async function startedWith(timezone: unknown) {
    const plan = await planWithTodayAt(0);
    const operation = buildStartSession({ plan, dayOffset: 0 });
    // Through the same schema the route parses with, as a queued start arrives.
    const parsed = workoutOperationSchema.parse({
      ...operation,
      payload: { ...operation.payload, timezone },
    });
    const applied = await applyWorkoutOperation({ userId, operation: parsed });
    expect(applied.status).toBe("applied");
    const [row] = await db
      .select({ timezone: workoutSessions.timezone })
      .from(workoutSessions)
      .where(eq(workoutSessions.id, operation.entityId));
    return row?.timezone;
  }

  it("keeps the zone the phone named", async () => {
    expect(await startedWith("Pacific/Auckland")).toBe("Pacific/Auckland");
  });

  it("dates a start that named an unreadable zone in the profile's", async () => {
    expect(await startedWith("Not/A_Zone")).toBe("America/Chicago");
  });

  it("falls back to UTC when there is no profile zone to use", async () => {
    await db.delete(userProfiles).where(eq(userProfiles.userId, userId));

    expect(await startedWith("Not/A_Zone")).toBe("UTC");
  });
});

describe("the end time of a finish", () => {
  async function finishAt(requested: string): Promise<Date | null> {
    const plan = await planWithTodayAt(0);
    const { operation } = await start(plan, 0, { startedAt: "2026-08-25T15:00:00Z" });
    await end(operation.entityId, "finish_session", requested);
    const [row] = await db
      .select({ completedAt: workoutSessions.completedAt })
      .from(workoutSessions)
      .where(eq(workoutSessions.id, operation.entityId));
    return row?.completedAt ?? null;
  }

  it("keeps an end time inside the workout as sent", async () => {
    expect((await finishAt("2026-08-25T16:30:00Z"))?.toISOString()).toBe(
      "2026-08-25T16:30:00.000Z",
    );
  });

  it("pulls an end time before the start up to the start", async () => {
    expect((await finishAt("2026-08-25T09:00:00Z"))?.toISOString()).toBe(
      "2026-08-25T15:00:00.000Z",
    );
  });

  it("pulls an end time in the future back to now", async () => {
    const before = Date.now();
    const completedAt = await finishAt("2999-01-01T00:00:00Z");

    expect(completedAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(completedAt!.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
  });
});

describe("a cycle that has run out", () => {
  it("names its last day so a phone with no connection can say it ended", async () => {
    const plan = await seedPlan({ userId, catalog, startsOn: addDays(TODAY, -20) });
    expect(plan.cycleId).toBeDefined();

    const snapshot = await getWorkoutSnapshot(userId, NOW);

    expect(snapshot.todayPlan).toBeNull();
    expect(snapshot.preferences.endedCycleEndsOn).toBe(addDays(TODAY, -20 + 13));
  });

  it("names none while the cycle is still running", async () => {
    await planWithTodayAt(3);

    expect(
      (await getWorkoutSnapshot(userId, NOW)).preferences.endedCycleEndsOn,
    ).toBeNull();
  });
});
