import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { resetAiGateway } from "@/server/ai/gateway";
import { db, pool } from "@/server/db/client";
import {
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
import { activateCycle } from "@/server/services/cycle-activation";
import { generateFirstCycle } from "@/server/services/first-cycle-generation";
import { applyPlanChange, previewPlanControl } from "@/server/services/plan-controls";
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
 * Ending a plan through an approved plan change. Approval re-checks the plan
 * under its row lock and leaves the request that did it marked applied rather
 * than withdrawn by its own sweep of the plan's pending changes. A recorded
 * delete has no applier: deleting a plan is the Plan page's own action.
 */

const signedInUser = {
  id: "",
  displayName: "Plan end fixture",
  isAdmin: false,
};
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () => Promise.resolve({ ok: true, user: signedInUser }),
}));

/** The cycle starts today, so the schedule is pinned to today's UTC weekday. */
const startsOnWeekday = new Date().getUTCDay();
const AVAILABLE_DAYS = [
  startsOnWeekday,
  (startsOnWeekday + 2) % 7,
  (startsOnWeekday + 4) % 7,
];

let userId: string;
let strangerId: string;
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

async function requestRow(requestId: string) {
  const [row] = await db
    .select()
    .from(planChangeRequests)
    .where(eq(planChangeRequests.requestId, requestId));
  return row;
}

async function draftStatus(draftId: string) {
  const [row] = await db
    .select({ status: planDrafts.status })
    .from(planDrafts)
    .where(eq(planDrafts.id, draftId));
  return row?.status;
}

/** Previews and records an end the way a coach proposal does. */
async function recorded() {
  const { revision } = (await cycleRow())!;
  const preview = await previewPlanControl(userId, cycleId, {
    kind: "end",
    expectedRevision: revision,
  });
  if (!preview.ok) throw new Error(`Expected a preview, got ${preview.reason}`);
  const requestId = uuidv7();
  await recordPlanChangeRequest(userId, {
    schemaVersion: 1,
    requestId,
    cycleId,
    kind: "end",
    expectedRevision: preview.preview.expectedRevision,
    contextHash: preview.preview.contextHash,
  });
  return {
    requestId,
    approval: {
      requestId,
      expectedRevision: preview.preview.expectedRevision,
      contextHash: preview.preview.contextHash,
      acknowledgeAvailabilityException: false,
    },
  };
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
  userId = await newUser("plan-end-apply-1");
  strangerId = await newUser("plan-end-apply-2");
  signedInUser.id = userId;

  const generated = await generateFirstCycle(userId);
  if (!generated.ok) throw new Error(`fixture generation refused: ${generated.reason}`);
  cycleId = generated.cycleId;
  const activated = await activateCycle(userId, cycleId);
  if (!activated.ok) throw new Error(`fixture activation refused: ${activated.reason}`);
});

afterEach(async () => {
  await db.delete(users).where(inArray(users.id, [userId, strangerId]));
});
afterAll(async () => {
  await resetCatalog();
  await pool.end();
});

describe("previewing an end", () => {
  it("counts the workouts an end leaves in the history", async () => {
    const sessionId = await startedSession();
    await logOneSet(sessionId);
    await closeSession(sessionId, "finish_session");

    const preview = await previewPlanControl(userId, cycleId, {
      kind: "end",
      expectedRevision: (await cycleRow())!.revision,
    });
    expect(preview).toMatchObject({
      ok: true,
      preview: { kind: "end", loggedWorkouts: 1 },
    });
  });

  it("refuses an end while a workout is in progress", async () => {
    await startedSession();
    const preview = await previewPlanControl(userId, cycleId, {
      kind: "end",
      expectedRevision: (await cycleRow())!.revision,
    });
    expect(preview).toMatchObject({ ok: false, reason: "workout_in_progress" });
  });
});

describe("applying an approved end", () => {
  it("archives the plan and marks the request applied, not cancelled", async () => {
    const sessionId = await startedSession();
    await logOneSet(sessionId);
    await closeSession(sessionId, "finish_session");
    const { requestId, approval } = await recorded();

    const outcome = await applyPlanChange(userId, cycleId, approval);

    expect(outcome).toMatchObject({
      ok: true,
      replayed: false,
      result: { kind: "end", cycleId, loggedWorkouts: 1 },
    });
    expect((await cycleRow())?.status).toBe("archived");
    expect(await requestRow(requestId)).toMatchObject({ status: "applied" });
    const [session] = await db
      .select({ cycleId: workoutSessions.cycleId, status: workoutSessions.status })
      .from(workoutSessions)
      .where(eq(workoutSessions.id, sessionId));
    expect(session).toEqual({ cycleId, status: "completed" });
  });

  it("answers a repeated approval as the same result", async () => {
    const { approval } = await recorded();
    const first = await applyPlanChange(userId, cycleId, approval);
    const replay = await applyPlanChange(userId, cycleId, approval);

    expect(first.ok && first.replayed).toBe(false);
    expect(replay).toMatchObject({ ok: true, replayed: true, result: { kind: "end" } });
  });

  it("withdraws a pending reset and its replacement draft, and discards a follow-up draft", async () => {
    const reset = await pendingReset();
    const followUpId = await waitingNextDraft();
    const { requestId, approval } = await recorded();

    const outcome = await applyPlanChange(userId, cycleId, approval);

    expect(outcome.ok).toBe(true);
    expect(await requestRow(reset.requestId)).toMatchObject({ status: "cancelled" });
    expect(await cycleRow(reset.replacementCycleId)).toBeUndefined();
    expect(await draftStatus(reset.draftId)).toBe("rejected");
    expect(await cycleRow(followUpId)).toBeUndefined();
    // The change that ended the plan was not swept up with the others.
    expect(await requestRow(requestId)).toMatchObject({ status: "applied" });
  });

  it("refuses an approval for a plan that changed since it was proposed", async () => {
    const { requestId, approval } = await recorded();
    await db
      .update(trainingCycles)
      .set({ revision: sql`${trainingCycles.revision} + 1` })
      .where(eq(trainingCycles.id, cycleId));

    const outcome = await applyPlanChange(userId, cycleId, approval);

    expect(outcome).toMatchObject({ ok: false, reason: "stale_revision" });
    expect((await cycleRow())?.status).toBe("active");
    expect(await requestRow(requestId)).toMatchObject({ status: "stale" });
  });

  it("refuses when a workout started after the proposal", async () => {
    const { requestId, approval } = await recorded();
    await startedSession();

    const outcome = await applyPlanChange(userId, cycleId, approval);

    expect(outcome).toMatchObject({ ok: false, reason: "context_changed" });
    expect((await cycleRow())?.status).toBe("active");
    expect(await requestRow(requestId)).toMatchObject({ status: "stale" });
  });

  it("refuses an approval signed with another context hash", async () => {
    const { approval } = await recorded();

    const outcome = await applyPlanChange(userId, cycleId, {
      ...approval,
      contextHash: "0".repeat(64),
    });

    expect(outcome.ok).toBe(false);
    expect((await cycleRow())?.status).toBe("active");
  });

  it("does not let another user approve it", async () => {
    const { approval } = await recorded();

    const outcome = await applyPlanChange(strangerId, cycleId, approval);

    expect(outcome).toMatchObject({ ok: false, reason: "not_found" });
    expect((await cycleRow())?.status).toBe("active");
  });
});
