import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import { users, workoutSessions } from "@/server/db/schema";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import { findExerciseHistory } from "@/server/repositories/session-reads";
import { getPreviousPerformance } from "@/server/services/previous-performance";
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
 * What the logger prefills from.
 *
 * Every case here goes through the real operations, so the sessions being
 * ranked were written the way a real drain writes them. The rules that matter
 * are which sessions count (completed only) and which one wins (the most
 * recent) — get either wrong and the logger proposes numbers from a workout the
 * user abandoned, or from months ago, and it looks entirely plausible.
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
    { id: userId, username: "previous-performance-1", displayName: "Lifter" },
    {
      id: otherUserId,
      username: "previous-performance-2",
      displayName: "Other Lifter",
    },
  ]);

  plan = await seedPlan({ userId, catalog });
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

/**
 * Logs a whole day and closes it, returning the session id.
 *
 * `startedAt` is explicit because the ranking is by session start — two
 * sessions sharing an instant would otherwise make the expected winner a
 * coin toss.
 */
async function logDay(input: {
  dayOffset: number;
  startedAt: string;
  reps: number;
  loadKg: number;
  finish?: "completed" | "abandoned" | "active";
}): Promise<string> {
  const operation = buildStartSession({
    plan,
    dayOffset: input.dayOffset,
    startedAt: input.startedAt,
    // Several sessions of one day is how the ranking gets its history.
    repeat: true,
  });

  const started = await applyWorkoutOperation({ userId, operation });
  if (started.status === "rejected") throw new Error(started.message);

  for (const log of operation.payload.exerciseLogs) {
    const planned = plan.planned.find((row) => row.exerciseId === log.exerciseId);
    if (!planned) throw new Error("fixture produced an unknown exercise log");

    for (const set of log.setLogs) {
      const measurements =
        planned.modality === "strength"
          ? { reps: input.reps, loadKg: input.loadKg }
          : planned.modality === "bodyweight"
            ? { reps: input.reps }
            : { durationSeconds: input.reps };
      const completed = await applyWorkoutOperation({
        userId,
        operation: {
          operationId: uuidv7(),
          kind: "complete_set",
          entityId: set.id,
          payload: {
            completedAt: input.startedAt,
            ...measurements,
          },
        },
      });
      if (completed.status === "rejected") throw new Error(completed.message);
    }
  }

  const finish = input.finish ?? "completed";
  if (finish !== "active") {
    const closed = await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: finish === "completed" ? "finish_session" : "abandon_session",
        entityId: operation.entityId,
        payload: { completedAt: input.startedAt },
      },
    });
    if (closed.status === "rejected") throw new Error(closed.message);
  }

  return operation.entityId;
}

describe("previous performance", () => {
  it("returns the completed sets of the exercise's last session", async () => {
    await logDay({
      dayOffset: 0,
      startedAt: "2026-08-10T17:00:00Z",
      reps: 8,
      loadKg: 60,
    });

    const exerciseId = plannedForDay(plan, 0)[0]?.exerciseId;
    if (!exerciseId) throw new Error("fixture produced no planned exercises");

    const previous = await getPreviousPerformance(userId, [exerciseId]);
    const entry = previous.get(exerciseId);

    expect(entry?.sets).toHaveLength(3);
    expect(entry?.sets.map((set) => set.setNumber)).toEqual([1, 2, 3]);
    expect(entry?.sets[0]?.reps).toBe(8);
    expect(entry?.sets[0]?.loadKg).toBe("60.00");
    expect(entry?.performedAt).toBe("2026-08-10T17:00:00.000Z");
  });

  it("prefers the most recent completed session", async () => {
    await logDay({
      dayOffset: 0,
      startedAt: "2026-08-10T17:00:00Z",
      reps: 8,
      loadKg: 60,
    });
    const recent = await logDay({
      dayOffset: 0,
      startedAt: "2026-08-24T17:00:00Z",
      reps: 10,
      loadKg: 65,
    });

    const exerciseId = plannedForDay(plan, 0)[0]?.exerciseId;
    if (!exerciseId) throw new Error("fixture produced no planned exercises");

    const entry = (await getPreviousPerformance(userId, [exerciseId])).get(exerciseId);

    expect(entry?.sessionId).toBe(recent);
    expect(entry?.sets.every((set) => set.reps === 10)).toBe(true);
    // Not a blend of both sessions: three sets, all from the newer one.
    expect(entry?.sets).toHaveLength(3);
  });

  it("ignores an abandoned session even when it is the most recent", async () => {
    const completed = await logDay({
      dayOffset: 0,
      startedAt: "2026-08-10T17:00:00Z",
      reps: 8,
      loadKg: 60,
    });
    await logDay({
      dayOffset: 0,
      startedAt: "2026-08-24T17:00:00Z",
      reps: 3,
      loadKg: 20,
      finish: "abandoned",
    });

    const exerciseId = plannedForDay(plan, 0)[0]?.exerciseId;
    if (!exerciseId) throw new Error("fixture produced no planned exercises");

    const entry = (await getPreviousPerformance(userId, [exerciseId])).get(exerciseId);

    // The walked-out-of workout's twenty kilos must not become the standard to
    // beat next time.
    expect(entry?.sessionId).toBe(completed);
    expect(entry?.sets.every((set) => set.reps === 8)).toBe(true);
  });

  it("ignores the session that is still in progress", async () => {
    const completed = await logDay({
      dayOffset: 0,
      startedAt: "2026-08-10T17:00:00Z",
      reps: 8,
      loadKg: 60,
    });
    await logDay({
      dayOffset: 0,
      startedAt: "2026-08-25T17:00:00Z",
      reps: 12,
      loadKg: 70,
      finish: "active",
    });

    const exerciseId = plannedForDay(plan, 0)[0]?.exerciseId;
    if (!exerciseId) throw new Error("fixture produced no planned exercises");

    const entry = (await getPreviousPerformance(userId, [exerciseId])).get(exerciseId);

    // Otherwise the logger would prefill today's sets from today's own sets.
    expect(entry?.sessionId).toBe(completed);
  });

  it("omits unticked sets", async () => {
    const operation = buildStartSession({
      plan,
      dayOffset: 0,
      startedAt: "2026-08-10T17:00:00Z",
    });
    const started = await applyWorkoutOperation({ userId, operation });
    expect(started.status).toBe("applied");

    const log = operation.payload.exerciseLogs[0];
    const first = log?.setLogs[0];
    if (!log || !first) throw new Error("fixture produced no logs");

    // One of three sets ticked; the other two are empty rows the user skipped.
    await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "complete_set",
        entityId: first.id,
        payload: { completedAt: "2026-08-10T17:05:00Z", reps: 8, loadKg: 60 },
      },
    });
    await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "finish_session",
        entityId: operation.entityId,
        payload: { completedAt: "2026-08-10T18:00:00Z" },
      },
    });

    const entry = (await getPreviousPerformance(userId, [log.exerciseId])).get(
      log.exerciseId,
    );

    expect(entry?.sets).toHaveLength(1);
    expect(entry?.sets[0]?.reps).toBe(8);
  });

  it("is absent for an exercise never performed", async () => {
    const exerciseId = plannedForDay(plan, 0)[0]?.exerciseId;
    if (!exerciseId) throw new Error("fixture produced no planned exercises");

    const previous = await getPreviousPerformance(userId, [exerciseId]);

    // Absent, not present-and-empty: "never done this" is not "logged nothing".
    expect(previous.has(exerciseId)).toBe(false);
  });

  it("never reads another user's history", async () => {
    await logDay({
      dayOffset: 0,
      startedAt: "2026-08-10T17:00:00Z",
      reps: 8,
      loadKg: 60,
    });

    const exerciseId = plannedForDay(plan, 0)[0]?.exerciseId;
    if (!exerciseId) throw new Error("fixture produced no planned exercises");

    const previous = await getPreviousPerformance(otherUserId, [exerciseId]);

    expect(previous.size).toBe(0);
  });

  it("answers for several exercises in one pass", async () => {
    await logDay({
      dayOffset: 0,
      startedAt: "2026-08-10T17:00:00Z",
      reps: 8,
      loadKg: 60,
    });

    const exerciseIds = plannedForDay(plan, 0).map((planned) => planned.exerciseId);
    const previous = await getPreviousPerformance(userId, exerciseIds);

    expect(previous.size).toBe(exerciseIds.length);
    expect([...previous.keys()].sort()).toEqual([...exerciseIds].sort());
  });

  it("picks one session when two share an instant, never a blend", async () => {
    // Two finished sessions started at the same moment — a queue drained after
    // an offline stretch can produce exactly this. Without the id tiebreak,
    // dense_rank gives both rank 1 and previous performance becomes six sets
    // from two different workouts, which reads as a plausible session that
    // never happened.
    const first = await logDay({
      dayOffset: 0,
      startedAt: "2026-08-20T17:00:00Z",
      reps: 5,
      loadKg: 50,
    });
    const second = await logDay({
      dayOffset: 0,
      startedAt: "2026-08-20T17:00:00Z",
      reps: 11,
      loadKg: 70,
    });

    const exerciseId = plannedForDay(plan, 0)[0]?.exerciseId;
    if (!exerciseId) throw new Error("fixture produced no planned exercises");

    const entry = (await getPreviousPerformance(userId, [exerciseId])).get(exerciseId);

    expect(entry?.sets).toHaveLength(3);
    // Whichever session wins, every set comes from that one alone.
    const reps = new Set(entry?.sets.map((set) => set.reps));
    expect(reps.size).toBe(1);
    expect([first, second]).toContain(entry?.sessionId);
    // uuidv7 is time-sortable and the tiebreak is descending, so the session
    // created second is the one that wins.
    expect(entry?.sessionId).toBe(second);
  });

  it("ranks by session start, not by which row was written last", async () => {
    // Logged out of chronological order, the way a queue drained after a long
    // offline stretch would deliver them.
    const older = await logDay({
      dayOffset: 0,
      startedAt: "2026-08-24T17:00:00Z",
      reps: 10,
      loadKg: 65,
    });
    await logDay({
      dayOffset: 0,
      startedAt: "2026-08-10T17:00:00Z",
      reps: 8,
      loadKg: 60,
    });

    const exerciseId = plannedForDay(plan, 0)[0]?.exerciseId;
    if (!exerciseId) throw new Error("fixture produced no planned exercises");

    const entry = (await getPreviousPerformance(userId, [exerciseId])).get(exerciseId);

    expect(entry?.sessionId).toBe(older);
    expect(
      await db
        .select({ id: workoutSessions.id })
        .from(workoutSessions)
        .where(eq(workoutSessions.userId, userId)),
    ).toHaveLength(2);
  });
});

describe("a day trained twice on one date", () => {
  const exerciseOfDay = () => {
    const exerciseId = plannedForDay(plan, 0)[0]?.exerciseId;
    if (!exerciseId) throw new Error("fixture produced no planned exercises");
    return exerciseId;
  };

  it("prefills from the repeat, the latest thing actually done, and from nothing else", async () => {
    await logDay({
      dayOffset: 0,
      startedAt: "2026-08-10T15:00:00Z",
      reps: 8,
      loadKg: 60,
    });
    const repeat = await logDay({
      dayOffset: 0,
      startedAt: "2026-08-10T21:00:00Z",
      reps: 10,
      loadKg: 65,
    });

    const entry = (await getPreviousPerformance(userId, [exerciseOfDay()])).get(
      exerciseOfDay(),
    );

    // One session's sets, and the newest of the two: the newest-one limit is not
    // spent on a session the repeat displaced, because the prefill never folds a
    // day (only the progression history does).
    expect(entry?.sessionId).toBe(repeat);
    expect(entry?.sets).toHaveLength(3);
    expect(entry?.sets.every((set) => set.reps === 10)).toBe(true);
  });

  it("looks past a repeat that ended with the exercise untouched", async () => {
    const original = await logDay({
      dayOffset: 0,
      startedAt: "2026-08-10T15:00:00Z",
      reps: 8,
      loadKg: 60,
    });

    const empty = buildStartSession({
      plan,
      dayOffset: 0,
      startedAt: "2026-08-10T21:00:00Z",
      repeat: true,
    });
    expect((await applyWorkoutOperation({ userId, operation: empty })).status).toBe(
      "applied",
    );
    const closed = await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "finish_session",
        entityId: empty.entityId,
        payload: { completedAt: "2026-08-10T21:05:00Z" },
      },
    });
    expect(closed.status).toBe("applied");

    const entry = (await getPreviousPerformance(userId, [exerciseOfDay()])).get(
      exerciseOfDay(),
    );

    expect(entry?.sessionId).toBe(original);
    expect(entry?.sets.every((set) => set.reps === 8)).toBe(true);
  });
});

describe("bounded history", () => {
  const sessionsOf = (rows: Awaited<ReturnType<typeof findExerciseHistory>>) => [
    ...new Set(rows.map((row) => row.sessionId)),
  ];

  it("keeps each exercise's newest sessions however long the history is", async () => {
    const days = [1, 2, 3, 4, 5, 6].map(
      (day) => `2026-08-${String(day).padStart(2, "0")}T17:00:00Z`,
    );
    const ids: string[] = [];
    for (const startedAt of days) {
      ids.push(await logDay({ dayOffset: 0, startedAt, reps: 8, loadKg: 60 }));
    }
    const exerciseId = plannedForDay(plan, 0)[0]?.exerciseId;
    if (!exerciseId) throw new Error("fixture produced no planned exercises");

    const rows = await findExerciseHistory(userId, [exerciseId], 3);

    // The three newest, read oldest first as the progression engine takes them.
    expect(sessionsOf(rows)).toEqual(ids.slice(-3));
    // And the earlier ones are not read at all.
    expect(rows.every((row) => !ids.slice(0, 3).includes(row.sessionId))).toBe(true);
  });

  it("counts each exercise's own sessions, so a busier one cannot crowd another out", async () => {
    const lowerIds: string[] = [];
    for (const day of [1, 2, 3]) {
      lowerIds.push(
        await logDay({
          dayOffset: 0,
          startedAt: `2026-08-0${String(day)}T17:00:00Z`,
          reps: 8,
          loadKg: 60,
        }),
      );
    }
    // Newer than every session of the other day, and a different set of exercises.
    for (const day of [10, 11, 12]) {
      await logDay({
        dayOffset: 2,
        startedAt: `2026-08-${String(day)}T17:00:00Z`,
        reps: 8,
        loadKg: 60,
      });
    }
    const first = plannedForDay(plan, 0).map((planned) => planned.exerciseId);
    const second = plannedForDay(plan, 2).map((planned) => planned.exerciseId);
    const own = first.find((id) => !second.includes(id));
    const other = second.find((id) => !first.includes(id));
    if (!own || !other) throw new Error("fixture days share every exercise");

    const rows = await findExerciseHistory(userId, [own, other], 2);

    const byExercise = (id: string) =>
      sessionsOf(rows.filter((row) => row.exerciseId === id));
    expect(byExercise(own)).toEqual(lowerIds.slice(-2));
    expect(byExercise(other)).toHaveLength(2);
  });

  it("asks nothing of the database for no exercises or a zero limit", async () => {
    expect(await findExerciseHistory(userId, [], 3)).toEqual([]);
    expect(
      await findExerciseHistory(userId, [plannedForDay(plan, 0)[0]!.exerciseId], 0),
    ).toEqual([]);
  });
});
