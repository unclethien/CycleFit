import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { resetAiGateway } from "@/server/ai/gateway";
import { db, pool } from "@/server/db/client";
import {
  coachThreads,
  exerciseLogs,
  exercises,
  planChangeRequests,
  planDrafts,
  plannedExercises,
  setLogs,
  trainingCycles,
  userEquipment,
  userProfiles,
  users,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import { resetRateLimits } from "@/server/http/rate-limit";
import { recordPlanChangeRequest } from "@/server/repositories/coach";
import { findActiveCycleRevisions } from "@/server/repositories/cycle-revisions";
import { activateCycle } from "@/server/services/cycle-activation";
import { reviewEligibility } from "@/server/services/cycle-review";
import { generateFirstCycle } from "@/server/services/first-cycle-generation";
import { deleteCycle, endActiveCycle } from "@/server/services/plan-ending";
import { previewPlanControl } from "@/server/services/plan-controls";
import { generateReplacementCycle } from "@/server/services/plan-replacement";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import { sidesFor } from "@/lib/workouts/modality";
import { workoutOperationSchema } from "@/lib/workouts/operations";
import {
  EQUIPMENT_ITEMS,
  resetCatalog,
  seedCatalog,
} from "../fixtures/exercise-catalog";

/**
 * Ending and deleting a plan outside the review flow. Ending archives an active
 * plan whether or not it was trained on, but never while a workout is running;
 * deleting removes only a plan nobody trained on. Both withdraw the plan's
 * pending changes, including a reset's generated replacement.
 */

const signedInUser = { id: "", displayName: "Plan ending fixture", isAdmin: false };
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () => Promise.resolve({ ok: true, user: signedInUser }),
}));

const routes = {
  end: (await import("@/app/api/cycles/[cycleId]/end/route")).POST,
  delete: (await import("@/app/api/cycles/[cycleId]/route")).DELETE,
};

/** The cycle starts today, so the schedule is pinned to today's UTC weekday. */
const startsOnWeekday = new Date().getUTCDay();
const AVAILABLE_DAYS = [
  startsOnWeekday,
  (startsOnWeekday + 2) % 7,
  (startsOnWeekday + 4) % 7,
];

let userId: string;
let cycleId: string;

async function cycleRow(id = cycleId) {
  const [row] = await db.select().from(trainingCycles).where(eq(trainingCycles.id, id));
  return row;
}

async function startedSession() {
  const [day] = await db
    .select({ id: workoutDays.id })
    .from(workoutDays)
    .where(and(eq(workoutDays.cycleId, cycleId), eq(workoutDays.isRest, false)))
    .orderBy(asc(workoutDays.dayOffset));
  const planned = await db
    .select({
      id: plannedExercises.id,
      exerciseId: plannedExercises.exerciseId,
      sets: plannedExercises.sets,
      laterality: exercises.laterality,
    })
    .from(plannedExercises)
    .innerJoin(exercises, eq(exercises.id, plannedExercises.exerciseId))
    .where(eq(plannedExercises.workoutDayId, day!.id))
    .orderBy(asc(plannedExercises.position));
  const operation = workoutOperationSchema.options[0].parse({
    operationId: uuidv7(),
    kind: "start_session",
    entityId: uuidv7(),
    payload: {
      cycleId,
      workoutDayId: day!.id,
      startedAt: new Date().toISOString(),
      timezone: "UTC",
      exerciseLogs: planned.map((exercise, position) => ({
        id: uuidv7(),
        plannedExerciseId: exercise.id,
        exerciseId: exercise.exerciseId,
        position,
        // A one-sided exercise logs each set once per side, as the phone mints it.
        setLogs: Array.from({ length: exercise.sets ?? 1 }, (_, index) =>
          sidesFor(exercise.laterality).map((side) => ({
            id: uuidv7(),
            setNumber: index + 1,
            ...(side === "both" ? {} : { side }),
          })),
        ).flat(),
      })),
    },
  });
  const started = await applyWorkoutOperation({ userId, operation });
  if (started.status !== "applied")
    throw new Error(`Expected the session to start, got ${started.status}`);
  return operation.entityId;
}

async function closeSession(
  sessionId: string,
  kind: "finish_session" | "abandon_session",
) {
  const operation = workoutOperationSchema.parse({
    operationId: uuidv7(),
    kind,
    entityId: sessionId,
    payload: { completedAt: new Date().toISOString() },
  });
  const closed = await applyWorkoutOperation({ userId, operation });
  if (closed.status !== "applied")
    throw new Error(`Expected the session to close, got ${closed.status}`);
}

/** Ticks one of the set rows the start materialized, as a logged set would. */
async function logOneSet(sessionId: string) {
  const [row] = await db
    .select({ id: setLogs.id })
    .from(setLogs)
    .where(
      inArray(
        setLogs.exerciseLogId,
        db
          .select({ id: exerciseLogs.id })
          .from(exerciseLogs)
          .where(eq(exerciseLogs.sessionId, sessionId)),
      ),
    )
    .limit(1);
  if (!row) throw new Error("Expected the start to materialize a set");
  await db
    .update(setLogs)
    .set({ completed: true, reps: 8, completedAt: new Date() })
    .where(eq(setLogs.id, row.id));
}

/** A recorded reset with its replacement drafted: the pending change to withdraw. */
async function pendingReset() {
  const { revision } = (await cycleRow())!;
  const preview = await previewPlanControl(userId, cycleId, {
    kind: "reset",
    expectedRevision: revision,
  });
  if (!preview.ok) throw new Error(`Expected a preview, got ${preview.reason}`);
  const requestId = uuidv7();
  await recordPlanChangeRequest(userId, {
    schemaVersion: 1,
    requestId,
    cycleId,
    kind: "reset",
    expectedRevision: preview.preview.expectedRevision,
    contextHash: preview.preview.contextHash,
  });
  const replacement = await generateReplacementCycle(userId, cycleId, {
    requestId,
    regenerate: false,
  });
  if (!replacement.ok)
    throw new Error(`Expected a replacement, got ${replacement.reason}`);
  const draftId = (await cycleRow(replacement.cycleId))!.planDraftId!;
  return { requestId, replacementCycleId: replacement.cycleId, draftId };
}

/** The next plan already drafted from this one, waiting for its approval. */
async function waitingNextDraft(): Promise<string> {
  const current = (await cycleRow())!;
  const [next] = await db
    .insert(trainingCycles)
    .values({
      userId,
      status: "draft",
      startsOn: current.endsOn,
      endsOn: current.endsOn,
      previousCycleId: cycleId,
    })
    .returning({ id: trainingCycles.id });
  return next!.id;
}

async function requestStatus(requestId: string) {
  const [row] = await db
    .select({ status: planChangeRequests.status })
    .from(planChangeRequests)
    .where(eq(planChangeRequests.requestId, requestId));
  return row?.status;
}

async function draftStatus(draftId: string) {
  const [row] = await db
    .select({ status: planDrafts.status })
    .from(planDrafts)
    .where(eq(planDrafts.id, draftId));
  return row?.status;
}

function httpContext(id = cycleId) {
  return { params: Promise.resolve({ cycleId: id }) };
}
function httpRequest(method: "POST" | "DELETE", id = cycleId) {
  const path = method === "POST" ? `/api/cycles/${id}/end` : `/api/cycles/${id}`;
  return new Request(`http://localhost${path}`, { method });
}

async function newUser(username: string): Promise<string> {
  const id = uuidv7();
  await db.insert(users).values({ id, username, displayName: "Plan owner" });
  await db.insert(userProfiles).values({
    userId: id,
    timezone: "UTC",
    primaryGoal: "Get stronger",
    trainingExperience: "advanced",
    availableDays: AVAILABLE_DAYS,
    maxWorkoutMinutes: 60,
    onboardedAt: new Date(),
  });
  const { equipment } = await import("@/server/db/schema");
  const rows = await db
    .select({ id: equipment.id, slug: equipment.slug })
    .from(equipment);
  for (const item of EQUIPMENT_ITEMS.slice(0, 3)) {
    const row = rows.find((candidate) => candidate.slug === item.slug)!;
    await db.insert(userEquipment).values({ userId: id, equipmentId: row.id });
  }
  return id;
}

beforeEach(async () => {
  resetAiGateway();
  resetRateLimits();
  await resetCatalog();
  await seedCatalog();
  userId = await newUser("plan-ending-1");
  signedInUser.id = userId;

  const generated = await generateFirstCycle(userId);
  if (!generated.ok) throw new Error(`fixture generation refused: ${generated.reason}`);
  cycleId = generated.cycleId;
  const activated = await activateCycle(userId, cycleId);
  if (!activated.ok) throw new Error(`fixture activation refused: ${activated.reason}`);
});

afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
});
afterAll(async () => {
  await resetCatalog();
  await pool.end();
});

describe("ending a plan", () => {
  it("archives a plan that was trained on and keeps its workouts", async () => {
    const sessionId = await startedSession();
    await closeSession(sessionId, "finish_session");

    expect(await endActiveCycle(userId, cycleId)).toEqual({
      ok: true,
      cycleId,
      alreadyEnded: false,
    });
    expect((await cycleRow())?.status).toBe("archived");
    const [session] = await db
      .select({ cycleId: workoutSessions.cycleId, status: workoutSessions.status })
      .from(workoutSessions)
      .where(eq(workoutSessions.id, sessionId));
    expect(session).toEqual({ cycleId, status: "completed" });
  });

  it("keeps the last live schedule for a workout recovered later", async () => {
    const before = (await cycleRow())!.revision;
    await endActiveCycle(userId, cycleId);

    // Recovery reads only snapshots taken while the plan was live; the one
    // captured on the way out must be the schedule the plan ended with.
    const snapshots = await findActiveCycleRevisions(db, userId, cycleId);
    expect(snapshots.map((snapshot) => snapshot.cycle.revision)).toContain(before);
    expect((await cycleRow())!.revision).toBe(before + 1);
  });

  it("refuses while a workout on the plan is in progress", async () => {
    await startedSession();
    expect(await endActiveCycle(userId, cycleId)).toEqual({
      ok: false,
      reason: "workout_in_progress",
    });
    expect((await cycleRow())?.status).toBe("active");
  });

  it("answers a repeated end as already done", async () => {
    await endActiveCycle(userId, cycleId);
    const revision = (await cycleRow())!.revision;
    expect(await endActiveCycle(userId, cycleId)).toEqual({
      ok: true,
      cycleId,
      alreadyEnded: true,
    });
    expect((await cycleRow())!.revision).toBe(revision);
  });

  it("refuses a draft", async () => {
    await db
      .update(trainingCycles)
      .set({ status: "draft" })
      .where(eq(trainingCycles.id, cycleId));
    expect(await endActiveCycle(userId, cycleId)).toEqual({
      ok: false,
      reason: "not_active",
    });
  });

  it("withdraws a pending reset and throws its replacement away", async () => {
    const reset = await pendingReset();
    await endActiveCycle(userId, cycleId);

    expect(await cycleRow(reset.replacementCycleId)).toBeUndefined();
    expect(await draftStatus(reset.draftId)).toBe("rejected");
    expect(await requestStatus(reset.requestId)).toBe("cancelled");
  });

  it("throws away a next plan already drafted from it", async () => {
    const nextId = await waitingNextDraft();
    await endActiveCycle(userId, cycleId);
    expect(await cycleRow(nextId)).toBeUndefined();
  });

  it("leaves no review for the ended plan", async () => {
    await endActiveCycle(userId, cycleId);
    expect(await reviewEligibility(userId, cycleId)).toEqual({ status: "archived" });
  });

  it("frees the user to start another plan", async () => {
    await endActiveCycle(userId, cycleId);
    const next = await generateFirstCycle(userId);
    if (!next.ok) throw new Error(`generation refused: ${next.reason}`);
    expect(await activateCycle(userId, next.cycleId)).toMatchObject({ ok: true });
  });

  it("does not end another user's plan", async () => {
    const otherId = await newUser("plan-ending-2");
    try {
      expect(await endActiveCycle(otherId, cycleId)).toEqual({
        ok: false,
        reason: "not_found",
      });
      expect((await cycleRow())?.status).toBe("active");
    } finally {
      await db.delete(users).where(eq(users.id, otherId));
    }
  });
});

describe("deleting a plan", () => {
  it("deletes an active plan nobody trained on", async () => {
    expect(await deleteCycle(userId, cycleId)).toEqual({ ok: true, cycleId });
    expect(await cycleRow()).toBeUndefined();
  });

  it("deletes an ended plan nobody trained on", async () => {
    await endActiveCycle(userId, cycleId);
    expect(await deleteCycle(userId, cycleId)).toEqual({ ok: true, cycleId });
    expect(await cycleRow()).toBeUndefined();
  });

  it("refuses a plan with a workout abandoned after a set was logged", async () => {
    const sessionId = await startedSession();
    await logOneSet(sessionId);
    await closeSession(sessionId, "abandon_session");
    await endActiveCycle(userId, cycleId);

    expect(await deleteCycle(userId, cycleId)).toEqual({
      ok: false,
      reason: "has_workouts",
    });
    expect((await cycleRow())?.status).toBe("archived");
  });

  it("refuses a plan with a finished workout", async () => {
    const sessionId = await startedSession();
    await closeSession(sessionId, "finish_session");
    await endActiveCycle(userId, cycleId);

    expect(await deleteCycle(userId, cycleId)).toEqual({
      ok: false,
      reason: "has_workouts",
    });
  });

  it("deletes a plan whose only workout was discarded with nothing logged, keeping the session row", async () => {
    const sessionId = await startedSession();
    await closeSession(sessionId, "abandon_session");
    await endActiveCycle(userId, cycleId);

    expect(await deleteCycle(userId, cycleId)).toEqual({ ok: true, cycleId });
    expect(await cycleRow()).toBeUndefined();
    const rows = await db
      .select({ id: workoutSessions.id, cycleId: workoutSessions.cycleId })
      .from(workoutSessions)
      .where(eq(workoutSessions.id, sessionId));
    expect(rows).toEqual([{ id: sessionId, cycleId: null }]);
  });

  it("refuses a finished plan", async () => {
    await db
      .update(trainingCycles)
      .set({ status: "completed" })
      .where(eq(trainingCycles.id, cycleId));
    expect(await deleteCycle(userId, cycleId)).toEqual({
      ok: false,
      reason: "finished",
    });
  });

  it("still deletes a draft and declines its generated plan", async () => {
    await db
      .update(trainingCycles)
      .set({ status: "draft" })
      .where(eq(trainingCycles.id, cycleId));
    const draftId = (await cycleRow())!.planDraftId!;
    expect(await deleteCycle(userId, cycleId)).toEqual({ ok: true, cycleId });
    expect(await draftStatus(draftId)).toBe("rejected");
  });

  it("throws a pending reset's replacement away with the plan", async () => {
    const reset = await pendingReset();
    await deleteCycle(userId, cycleId);
    expect(await cycleRow(reset.replacementCycleId)).toBeUndefined();
    expect(await draftStatus(reset.draftId)).toBe("rejected");
  });

  it("throws away a next plan already drafted from it", async () => {
    const nextId = await waitingNextDraft();
    await deleteCycle(userId, cycleId);
    expect(await cycleRow(nextId)).toBeUndefined();
  });

  it("keeps a coach conversation about the deleted plan", async () => {
    const [thread] = await db
      .insert(coachThreads)
      .values({ userId, cycleId })
      .returning({ id: coachThreads.id });
    await deleteCycle(userId, cycleId);
    const [kept] = await db
      .select({ cycleId: coachThreads.cycleId })
      .from(coachThreads)
      .where(eq(coachThreads.id, thread!.id));
    expect(kept).toEqual({ cycleId: null });
  });

  it("does not delete another user's plan", async () => {
    const otherId = await newUser("plan-ending-3");
    try {
      expect(await deleteCycle(otherId, cycleId)).toEqual({
        ok: false,
        reason: "not_found",
      });
      expect(await cycleRow()).toBeDefined();
    } finally {
      await db.delete(users).where(eq(users.id, otherId));
    }
  });
});

describe("the endpoints", () => {
  it("ends the plan and reports it archived", async () => {
    const response = await routes.end(httpRequest("POST"), httpContext());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ cycleId, status: "archived" });
  });

  it("names why an end was refused", async () => {
    await startedSession();
    const response = await routes.end(httpRequest("POST"), httpContext());
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: { code: "conflict", details: { reason: "workout_in_progress" } },
    });
  });

  it("names why a delete was refused", async () => {
    const sessionId = await startedSession();
    await closeSession(sessionId, "finish_session");
    const response = await routes.delete(httpRequest("DELETE"), httpContext());
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: { code: "conflict", details: { reason: "has_workouts" } },
    });
  });

  it("answers a malformed or unknown id as not found", async () => {
    for (const id of ["not-a-uuid", uuidv7()]) {
      const ended = await routes.end(httpRequest("POST", id), httpContext(id));
      expect(ended.status).toBe(404);
      const deleted = await routes.delete(httpRequest("DELETE", id), httpContext(id));
      expect(deleted.status).toBe(404);
    }
  });
});
