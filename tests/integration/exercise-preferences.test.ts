import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import { users } from "@/server/db/schema";
import { apiError } from "@/server/http/request";
import { resetRateLimits } from "@/server/http/rate-limit";
import {
  listDislikedExerciseIds,
  readForUser,
  readOne,
  stampSuggested,
  upsertInterest,
  upsertPerformed,
} from "@/server/repositories/user-exercise-preferences";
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
 * What the app records about how a user feels about an exercise.
 *
 * One row, four writers, and each of them owns different columns — so what has
 * to hold against real Postgres is that they compose: finishing a session must
 * not clear a dislike, a dislike must not reset the count of times performed,
 * and two of them arriving out of order must not move a "last performed"
 * timestamp backwards. The refresh classifier reads all of it, so a lost
 * column here is a swap the next review either makes or withholds wrongly.
 */

const signedInUser = { id: "", displayName: "Lifter", isAdmin: false };
let authenticated = true;

vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () =>
    Promise.resolve(
      authenticated
        ? { ok: true, user: signedInUser }
        : { ok: false, response: apiError("unauthorized", "Sign in required.") },
    ),
}));

const { PUT } = await import("@/app/api/exercises/[exerciseId]/preference/route");

let catalog: SeededCatalog;
let plan: SeededPlan;
let userId: string;
let otherUserId: string;

beforeEach(async () => {
  resetRateLimits();
  authenticated = true;
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  userId = uuidv7();
  otherUserId = uuidv7();
  signedInUser.id = userId;
  await db.insert(users).values([
    { id: userId, username: "exercise-preferences-1", displayName: "Lifter" },
    {
      id: otherUserId,
      username: "exercise-preferences-2",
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

/** Two catalog exercises, which is all most of these cases need. */
function exerciseIds(): [string, string] {
  const [first, second] = catalog.idByIndex;
  if (!first || !second) throw new Error("the catalog fixture seeded nothing");
  return [first, second];
}

async function put(exerciseId: string, body: unknown): Promise<Response> {
  return PUT(
    new Request(`http://localhost/api/exercises/${exerciseId}/preference`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ exerciseId }) },
  );
}

/** Logs and finishes one training day, ticking every set of `logged`. */
async function trainDay(input: {
  dayOffset: number;
  loggedExerciseId: string;
  at: string;
}): Promise<void> {
  const operation = buildStartSession({
    plan,
    dayOffset: input.dayOffset,
    startedAt: input.at,
    repeat: true,
  });

  const started = await applyWorkoutOperation({ userId, operation });
  if (started.status === "rejected") throw new Error(started.message);

  const log = operation.payload.exerciseLogs.find(
    (entry) => entry.exerciseId === input.loggedExerciseId,
  );
  if (!log) throw new Error("that exercise is not planned on that day");

  const planned = plan.planned.find((row) => row.exerciseId === input.loggedExerciseId);
  if (!planned) throw new Error("the fixture lost the planned row");

  for (const set of log.setLogs) {
    const measurements =
      planned.modality === "strength"
        ? { reps: 8, loadKg: 60 }
        : planned.modality === "bodyweight"
          ? { reps: 8 }
          : { durationSeconds: 45 };
    const completed = await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "complete_set",
        entityId: set.id,
        payload: { completedAt: input.at, ...measurements },
      },
    });
    if (completed.status === "rejected") throw new Error(completed.message);
  }

  const finished = await applyWorkoutOperation({
    userId,
    operation: {
      operationId: uuidv7(),
      kind: "finish_session",
      entityId: operation.entityId,
      payload: { completedAt: input.at },
    },
  });
  if (finished.status === "rejected") throw new Error(finished.message);
}

describe("the preference route", () => {
  it("stores a dislike and answers with the whole verdict", async () => {
    const [exerciseId] = exerciseIds();

    const response = await put(exerciseId, { disliked: true });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      preference: { exerciseId, favorite: false, disliked: true },
    });
    expect(await listDislikedExerciseIds(userId)).toEqual([exerciseId]);
  });

  it("clears the opposite flag rather than storing both", async () => {
    const [exerciseId] = exerciseIds();
    await put(exerciseId, { disliked: true });

    const response = await put(exerciseId, { favorite: true });

    expect(await response.json()).toEqual({
      preference: { exerciseId, favorite: true, disliked: false },
    });
    // And the exercise is offerable again: a dislike is a veto, so lifting it
    // has to actually lift it.
    expect(await listDislikedExerciseIds(userId)).toEqual([]);
  });

  it("leaves the other flag alone when a press releases one", async () => {
    const [exerciseId] = exerciseIds();
    await put(exerciseId, { disliked: true });
    await put(exerciseId, { favorite: false });

    expect(await readOne(userId, exerciseId)).toMatchObject({
      favorite: false,
      disliked: true,
    });
  });

  it("refuses a body claiming both, or claiming nothing", async () => {
    const [exerciseId] = exerciseIds();

    for (const body of [{ favorite: true, disliked: true }, {}, { favorite: "yes" }]) {
      expect((await put(exerciseId, body)).status).toBe(400);
    }
    expect(await readOne(userId, exerciseId)).toBeNull();
  });

  it("refuses an exercise that does not exist, and a malformed id", async () => {
    expect((await put(uuidv7(), { disliked: true })).status).toBe(404);
    // Not a 500: a mistyped link is a missing exercise, not a database error.
    expect((await put("not-a-uuid", { disliked: true })).status).toBe(404);
  });

  it("refuses an unauthenticated press", async () => {
    const [exerciseId] = exerciseIds();
    authenticated = false;

    expect((await put(exerciseId, { disliked: true })).status).toBe(401);
    expect(await readOne(userId, exerciseId)).toBeNull();
  });

  it("keeps one user's verdict out of another's", async () => {
    const [exerciseId] = exerciseIds();
    await put(exerciseId, { disliked: true });

    expect(await listDislikedExerciseIds(otherUserId)).toEqual([]);
    expect(await readOne(otherUserId, exerciseId)).toBeNull();
  });
});

describe("what finishing a session records", () => {
  it("counts the exercises actually trained, once per session", async () => {
    const trained = plannedForDay(plan, 0)[0];
    const skipped = plannedForDay(plan, 0)[1];
    if (!trained || !skipped) throw new Error("the fixture lost a planned row");

    await trainDay({
      dayOffset: 0,
      loggedExerciseId: trained.exerciseId,
      at: "2026-08-10T17:00:00Z",
    });

    const first = await readOne(userId, trained.exerciseId);
    expect(first?.timesPerformed).toBe(1);
    expect(first?.lastPerformedAt?.toISOString()).toBe("2026-08-10T17:00:00.000Z");
    // Opening the logger and ticking nothing is not having performed it: that
    // is exactly the distinction the review's skip counting reads.
    expect(await readOne(userId, skipped.exerciseId)).toBeNull();
  });

  it("keeps counting across sessions without touching what the user said", async () => {
    const trained = plannedForDay(plan, 0)[0];
    if (!trained) throw new Error("the fixture lost a planned row");
    await put(trained.exerciseId, { disliked: true });

    await trainDay({
      dayOffset: 0,
      loggedExerciseId: trained.exerciseId,
      at: "2026-08-10T17:00:00Z",
    });
    await trainDay({
      dayOffset: 0,
      loggedExerciseId: trained.exerciseId,
      at: "2026-08-17T17:00:00Z",
    });

    expect(await readOne(userId, trained.exerciseId)).toMatchObject({
      timesPerformed: 2,
      disliked: true,
    });
  });

  it("never moves the last performed instant backwards", async () => {
    // A session recovered days later drains after a newer one has been written,
    // and "last performed" is read as recency rather than as write order.
    const trained = plannedForDay(plan, 0)[0];
    if (!trained) throw new Error("the fixture lost a planned row");

    await trainDay({
      dayOffset: 0,
      loggedExerciseId: trained.exerciseId,
      at: "2026-08-17T17:00:00Z",
    });
    await trainDay({
      dayOffset: 0,
      loggedExerciseId: trained.exerciseId,
      at: "2026-08-10T17:00:00Z",
    });

    expect(
      (await readOne(userId, trained.exerciseId))?.lastPerformedAt?.toISOString(),
    ).toBe("2026-08-17T17:00:00.000Z");
  });
});

describe("the other two writers", () => {
  it("records how interesting the user's own inbox found an exercise", async () => {
    const [exerciseId] = exerciseIds();

    await upsertInterest(db, {
      userId,
      exerciseId,
      interestScore: 0.5,
      decidedAt: new Date("2026-08-10T17:00:00Z"),
    });
    // The newest decision is the current opinion, so the score replaces.
    await upsertInterest(db, {
      userId,
      exerciseId,
      interestScore: 1,
      decidedAt: new Date("2026-08-17T17:00:00Z"),
    });

    expect(await readOne(userId, exerciseId)).toMatchObject({ interestScore: 1 });
  });

  it("stamps what a review offered without claiming it was performed", async () => {
    const [first, second] = exerciseIds();

    await stampSuggested(db, {
      userId,
      exerciseIds: [first, second, first],
      suggestedAt: new Date("2026-08-17T17:00:00Z"),
    });
    await stampSuggested(db, {
      userId,
      exerciseIds: [first],
      suggestedAt: new Date("2026-08-10T17:00:00Z"),
    });

    const rows = await readForUser(userId, [first, second]);
    expect(rows.get(first)?.lastSuggestedAt?.toISOString()).toBe(
      "2026-08-17T17:00:00.000Z",
    );
    expect(rows.get(second)?.lastSuggestedAt?.toISOString()).toBe(
      "2026-08-17T17:00:00.000Z",
    );
    // Offered is not trained, and not a verdict either.
    expect(rows.get(first)).toMatchObject({
      timesPerformed: 0,
      favorite: false,
      disliked: false,
    });
  });

  it("writes nothing when there is nothing to write", async () => {
    const before = new Date();
    await stampSuggested(db, { userId, exerciseIds: [], suggestedAt: before });
    await upsertPerformed(db, { userId, exerciseIds: [], performedAt: before });

    expect(await readForUser(userId, exerciseIds())).toEqual(new Map());
    expect(await readForUser(userId, [])).toEqual(new Map());
  });

  it("lets the four writers interleave without losing a column", async () => {
    const [exerciseId] = exerciseIds();

    await upsertPerformed(db, {
      userId,
      exerciseIds: [exerciseId],
      performedAt: new Date("2026-08-10T17:00:00Z"),
    });
    await upsertInterest(db, {
      userId,
      exerciseId,
      interestScore: 0.75,
      decidedAt: new Date("2026-08-11T17:00:00Z"),
    });
    await stampSuggested(db, {
      userId,
      exerciseIds: [exerciseId],
      suggestedAt: new Date("2026-08-12T17:00:00Z"),
    });
    await put(exerciseId, { favorite: true });

    expect(await readOne(userId, exerciseId)).toMatchObject({
      exerciseId,
      favorite: true,
      disliked: false,
      interestScore: 0.75,
      timesPerformed: 1,
    });
  });
});
