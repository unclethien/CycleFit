import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { resetAiGateway, setAiGatewayForTests } from "@/server/ai/gateway";
import { FakeGateway } from "@/server/ai/gateway/fake-gateway";
import type { PlanGenerationInput } from "@/domain/planning/contract";
import { dayCountOf, firstCycleDayCount } from "@/lib/cycles/cycle-length";
import {
  MAX_PLAN_DRAFT_WARNINGS,
  storedPlanDraftSchema,
} from "@/server/ai/schemas/plan-draft";
import { db, pool } from "@/server/db/client";
import {
  cycleRevisions,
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
import {
  aiRunWriter,
  type AiRunWriter,
  type FinishRunInput,
} from "@/server/repositories/ai-runs";
import { recordPlanChangeRequest } from "@/server/repositories/coach";
import { findGeneratedDraftCycle } from "@/server/repositories/plan-drafts";
import { activateCycle } from "@/server/services/cycle-activation";
import { generateFirstCycle } from "@/server/services/first-cycle-generation";
import { applyPlanChange, previewPlanControl } from "@/server/services/plan-controls";
import {
  cancelPlanChange,
  generateReplacementCycle,
} from "@/server/services/plan-replacement";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import { sidesFor } from "@/lib/workouts/modality";
import { workoutOperationSchema } from "@/lib/workouts/operations";
import {
  EQUIPMENT_ITEMS,
  resetCatalog,
  seedCatalog,
} from "../fixtures/exercise-catalog";

/**
 * Resetting a plan: record the intent, plan a replacement while the current
 * cycle stays live, then approve. The claims that matter are that nothing but
 * approval touches the live plan, that approval is one commit — archive and
 * activate together or not at all — that a plan anyone trained on is refused,
 * and that the same lock a session start takes decides a race between the two.
 */

const signedInUser = { id: "", displayName: "Replacement fixture", isAdmin: false };
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () => Promise.resolve({ ok: true, user: signedInUser }),
}));

const routes = {
  record: (await import("@/app/api/cycles/[cycleId]/changes/route")).POST,
  replacement: (await import("@/app/api/cycles/[cycleId]/changes/replacement/route"))
    .POST,
  readReplacement: (
    await import("@/app/api/cycles/[cycleId]/changes/replacement/route")
  ).GET,
  apply: (await import("@/app/api/cycles/[cycleId]/changes/apply/route")).POST,
  cancel: (await import("@/app/api/cycles/[cycleId]/changes/cancel/route")).POST,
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
/** Activation snapshots the draft and advances the cycle, so the live plan starts past zero. */
let baseRevision: number;

async function equip(...slugs: string[]): Promise<void> {
  const { equipment } = await import("@/server/db/schema");
  const rows = await db
    .select({ id: equipment.id, slug: equipment.slug })
    .from(equipment);
  for (const slug of slugs) {
    const row = rows.find((candidate) => candidate.slug === slug);
    if (!row) throw new Error(`fixture has no equipment ${slug}`);
    await db.insert(userEquipment).values({ userId, equipmentId: row.id });
  }
}

async function cycleRow(id = cycleId) {
  const [row] = await db.select().from(trainingCycles).where(eq(trainingCycles.id, id));
  return row;
}
async function storedRequest(requestId: string) {
  const [row] = await db
    .select()
    .from(planChangeRequests)
    .where(
      and(
        eq(planChangeRequests.userId, userId),
        eq(planChangeRequests.requestId, requestId),
      ),
    );
  return row!;
}
async function draftStatus(draftId: string) {
  const [row] = await db
    .select({ status: planDrafts.status })
    .from(planDrafts)
    .where(eq(planDrafts.id, draftId));
  return row?.status;
}

/** Preview the reset and record it as intent, as the client would. */
async function recordedReset(now = new Date(), wish?: string, startWith?: string) {
  const preview = await previewPlanControl(
    userId,
    cycleId,
    { kind: "reset", expectedRevision: baseRevision },
    now,
  );
  if (!preview.ok) throw new Error(`Expected a preview, got ${preview.reason}`);
  const requestId = uuidv7();
  await recordPlanChangeRequest(userId, {
    schemaVersion: 1,
    requestId,
    cycleId,
    kind: "reset",
    expectedRevision: preview.preview.expectedRevision,
    contextHash: preview.preview.contextHash,
    ...(wish === undefined ? {} : { wish }),
    ...(startWith === undefined ? {} : { startWith }),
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

async function generatedReplacement(requestId: string, regenerate = false) {
  const outcome = await generateReplacementCycle(userId, cycleId, {
    requestId,
    regenerate,
  });
  if (!outcome.ok) throw new Error(`Expected a replacement, got ${outcome.reason}`);
  return outcome.cycleId;
}

/** A start_session for the first training day of the live cycle. */
async function startSessionOperation() {
  const [day] = await db
    .select({ id: workoutDays.id, dayOffset: workoutDays.dayOffset })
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
  return workoutOperationSchema.options[0].parse({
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
}

async function startedSession() {
  const operation = await startSessionOperation();
  const started = await applyWorkoutOperation({ userId, operation });
  if (started.status !== "applied")
    throw new Error(`Expected the session to start, got ${started.status}`);
  return operation.entityId;
}

function httpContext(id = cycleId) {
  return { params: Promise.resolve({ cycleId: id }) };
}
function httpRequest(path: string, body: unknown, id = cycleId) {
  return new Request(`http://localhost/api/cycles/${id}/changes${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(async () => {
  resetAiGateway();
  resetRateLimits();
  await resetCatalog();
  await seedCatalog();
  userId = uuidv7();
  signedInUser.id = userId;
  await db.insert(users).values({
    id: userId,
    username: "plan-replacement-1",
    displayName: "Replacement owner",
  });
  await db.insert(userProfiles).values({
    userId,
    timezone: "UTC",
    primaryGoal: "Get stronger",
    trainingExperience: "advanced",
    availableDays: AVAILABLE_DAYS,
    maxWorkoutMinutes: 60,
    onboardedAt: new Date(),
  });
  await equip(
    EQUIPMENT_ITEMS[0].slug,
    EQUIPMENT_ITEMS[1].slug,
    EQUIPMENT_ITEMS[2].slug,
  );

  const generated = await generateFirstCycle(userId);
  if (!generated.ok) throw new Error(`fixture generation refused: ${generated.reason}`);
  cycleId = generated.cycleId;
  const activated = await activateCycle(userId, cycleId);
  if (!activated.ok) throw new Error(`fixture activation refused: ${activated.reason}`);
  baseRevision = (await cycleRow())!.revision;
});

afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
});
afterAll(async () => {
  await resetCatalog();
  await pool.end();
});

describe("planning the replacement", () => {
  it("drafts a new cycle bound to the request while the current plan stays live", async () => {
    const { requestId } = await recordedReset();
    const outcome = await generateReplacementCycle(userId, cycleId, {
      requestId,
      regenerate: false,
    });
    if (!outcome.ok) throw new Error(`Expected a replacement, got ${outcome.reason}`);

    expect(outcome.existing).toBe(false);
    expect((await cycleRow())?.status).toBe("active");
    const replacement = await cycleRow(outcome.cycleId);
    expect(replacement?.status).toBe("draft");
    expect((await storedRequest(requestId)).draftId).toBe(replacement?.planDraftId);
    expect((await storedRequest(requestId)).status).toBe("pending");
    // Nothing was finished before the reset, so the replacement is still a
    // first cycle and ends on the first Sunday 13 days or more out.
    expect(
      dayCountOf(replacement?.startsOn as string, replacement?.endsOn as string),
    ).toBe(firstCycleDayCount(replacement?.startsOn as string));
    expect(new Date(`${replacement?.endsOn as string}T00:00:00Z`).getUTCDay()).toBe(0);
  });

  it("hands back the waiting replacement unless asked to plan again", async () => {
    const { requestId } = await recordedReset();
    const first = await generatedReplacement(requestId);

    const again = await generateReplacementCycle(userId, cycleId, {
      requestId,
      regenerate: false,
    });
    expect(again).toMatchObject({ ok: true, cycleId: first, existing: true });

    const second = await generatedReplacement(requestId, true);
    expect(second).not.toBe(first);
    expect(await cycleRow(first)).toBeUndefined();
    expect((await storedRequest(requestId)).draftId).toBe(
      (await cycleRow(second))?.planDraftId,
    );
  });

  it("throws its draft away when the request was cancelled while it was being planned", async () => {
    const { requestId } = await recordedReset();
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let opened!: () => void;
    const open = new Promise<void>((resolve) => {
      opened = resolve;
    });
    const writer: AiRunWriter = {
      async startRun(input) {
        const id = await aiRunWriter.startRun(input);
        opened();
        return id;
      },
      async finishRun(runId: string, input: FinishRunInput) {
        await released;
        await aiRunWriter.finishRun(runId, input);
      },
    };
    setAiGatewayForTests(new FakeGateway({ runs: writer }));

    const planning = generateReplacementCycle(userId, cycleId, {
      requestId,
      regenerate: false,
    });
    await open;
    expect(await cancelPlanChange(userId, cycleId, requestId)).toMatchObject({
      ok: true,
      status: "cancelled",
    });
    release();

    expect(await planning).toEqual({ ok: false, reason: "not_pending" });
    expect(await findGeneratedDraftCycle(userId)).toBeUndefined();
    expect((await cycleRow())?.status).toBe("active");
  });

  it("hands back a draft only to the request it was planned for", async () => {
    const { requestId } = await recordedReset();
    const own = await generatedReplacement(requestId);

    // Drafting the same request again, twice, never produces a second plan.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(
        await generateReplacementCycle(userId, cycleId, {
          requestId,
          regenerate: false,
        }),
      ).toMatchObject({ ok: true, cycleId: own, existing: true });
    }
    expect((await cycleRow(own))?.status).toBe("draft");
    expect((await storedRequest(requestId)).draftId).toBe(
      (await cycleRow(own))?.planDraftId,
    );
  });

  it("answers a read of the request's replacement with nothing until one is bound, then with what the planning request returned", async () => {
    const { requestId } = await recordedReset();
    const read = (id = requestId) =>
      routes.readReplacement(
        new Request(
          `http://localhost/api/cycles/${cycleId}/changes/replacement?requestId=${id}`,
        ),
        httpContext(),
      );

    const waiting = await read();
    expect(waiting.status).toBe(200);
    expect(waiting.headers.get("Cache-Control")).toBe("no-store");
    expect(await waiting.json()).toEqual({ replacement: null });

    const planned = await routes.replacement(
      httpRequest("/replacement", { requestId, regenerate: false }),
      httpContext(),
    );
    expect(planned.status).toBe(200);
    const { replacement: posted } = (await planned.json()) as {
      replacement: { existing: boolean; cycleId: string };
    };
    expect(posted.existing).toBe(false);

    const ready = await read();
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({ replacement: posted });
    // Reading never plans: the same draft is still the one bound.
    expect((await storedRequest(requestId)).draftId).toBe(
      (await cycleRow(posted.cycleId))?.planDraftId,
    );
  });

  it("reads back the session a plan could not open with, as the planning request told it", async () => {
    const { requestId } = await recordedReset(new Date(), undefined, "Zumba");
    const planned = await routes.replacement(
      httpRequest("/replacement", { requestId, regenerate: false }),
      httpContext(),
    );
    const { replacement: posted } = (await planned.json()) as {
      replacement: { startWithUnmet?: { requested: string } };
    };
    expect(posted.startWithUnmet?.requested).toBe("Zumba");

    const ready = await routes.readReplacement(
      new Request(
        `http://localhost/api/cycles/${cycleId}/changes/replacement?requestId=${requestId}`,
      ),
      httpContext(),
    );
    expect(await ready.json()).toEqual({ replacement: posted });
  });

  it("refuses to read a replacement for a request that is closed, unknown or someone else's", async () => {
    const { requestId } = await recordedReset();
    await generatedReplacement(requestId);
    const read = (id: string) =>
      routes.readReplacement(
        new Request(
          `http://localhost/api/cycles/${cycleId}/changes/replacement?requestId=${id}`,
        ),
        httpContext(),
      );

    expect((await read(uuidv7())).status).toBe(404);
    const missing = await routes.readReplacement(
      new Request(`http://localhost/api/cycles/${cycleId}/changes/replacement`),
      httpContext(),
    );
    expect(missing.status).toBe(400);

    const owner = signedInUser.id;
    signedInUser.id = uuidv7();
    try {
      expect((await read(requestId)).status).toBe(404);
    } finally {
      signedInUser.id = owner;
    }

    await cancelPlanChange(userId, cycleId, requestId);
    const closed = await read(requestId);
    expect(closed.status).toBe(409);
    expect(await closed.json()).toMatchObject({
      error: { details: { reason: "not_pending" } },
    });
  });

  it("refuses while a workout on the plan is in progress", async () => {
    const { requestId } = await recordedReset();
    await startedSession();

    expect(
      await generateReplacementCycle(userId, cycleId, { requestId, regenerate: false }),
    ).toEqual({ ok: false, reason: "workout_in_progress" });
    expect((await storedRequest(requestId)).draftId).toBeNull();
  });

  it("refuses a request that is not a pending reset", async () => {
    const { requestId, approval } = await recordedReset();
    await cancelPlanChange(userId, cycleId, requestId);

    expect(
      await generateReplacementCycle(userId, cycleId, { requestId, regenerate: false }),
    ).toEqual({ ok: false, reason: "not_pending" });
    expect(await applyPlanChange(userId, cycleId, approval)).toMatchObject({
      ok: false,
      reason: "not_pending",
    });
    expect(
      await generateReplacementCycle(userId, cycleId, {
        requestId: uuidv7(),
        regenerate: false,
      }),
    ).toEqual({ ok: false, reason: "not_found" });
  });
});

/**
 * A planner that honours "start with <focus>" the way a model is asked to:
 * the first training day of its week takes that name.
 */
class WishHonouringGateway extends FakeGateway {
  readonly inputs: PlanGenerationInput[] = [];

  constructor() {
    super({ runs: aiRunWriter });
  }

  override async generateWorkoutPlan(input: PlanGenerationInput) {
    this.inputs.push(input);
    const result = await super.generateWorkoutPlan(input);
    const focus = /start with (\w+)/i.exec(input.scheduleWish ?? "")?.[1];
    if (focus === undefined || result.data === null) return result;
    const first = Math.min(
      ...result.data.days.filter((day) => !day.isRest).map((day) => day.dayOffset),
    );
    return {
      ...result,
      data: {
        ...result.data,
        days: result.data.days.map((day) =>
          day.dayOffset === first ? { ...day, name: focus } : day,
        ),
      },
    };
  }
}

async function firstTrainingDayName(id: string) {
  const [day] = await db
    .select({ name: workoutDays.name })
    .from(workoutDays)
    .where(and(eq(workoutDays.cycleId, id), eq(workoutDays.isRest, false)))
    .orderBy(asc(workoutDays.dayOffset))
    .limit(1);
  return day?.name;
}

describe("a schedule wish on the reset", () => {
  it("is planned with the wish the request recorded, again after planning again", async () => {
    const gateway = new WishHonouringGateway();
    setAiGatewayForTests(gateway);
    const { requestId } = await recordedReset(new Date(), "start with Pull");
    expect((await storedRequest(requestId)).payload.wish).toBe("start with Pull");

    const first = await generatedReplacement(requestId);
    const second = await generatedReplacement(requestId, true);

    expect(gateway.inputs.map((input) => input.scheduleWish)).toEqual([
      "start with Pull",
      "start with Pull",
    ]);
    // The model's plan honoured it, and it is the replacement the request is bound to.
    expect(await firstTrainingDayName(second)).toBe("Pull");
    expect(first).not.toBe(second);
    expect((await cycleRow(second))?.status).toBe("draft");
    expect((await cycleRow())?.status).toBe("active");
  });

  it("is not answered with an earlier reset's draft that never saw it", async () => {
    const gateway = new WishHonouringGateway();
    setAiGatewayForTests(gateway);
    const { requestId: plainId } = await recordedReset();
    const plain = await generatedReplacement(plainId);
    expect(await firstTrainingDayName(plain)).not.toBe("Pull");

    const { requestId: wishedId } = await recordedReset(new Date(), "start with Pull");
    const wished = await generatedReplacement(wishedId);

    expect(wished).not.toBe(plain);
    expect(gateway.inputs).toHaveLength(2);
    expect(gateway.inputs[0]).not.toHaveProperty("scheduleWish");
    expect(gateway.inputs[1]?.scheduleWish).toBe("start with Pull");
    expect(await firstTrainingDayName(wished)).toBe("Pull");
    // The earlier draft was superseded, and the new request is bound to its own.
    expect(await cycleRow(plain)).toBeUndefined();
    expect((await storedRequest(wishedId)).draftId).toBe(
      (await cycleRow(wished))?.planDraftId,
    );
  });

  it("asks the model nothing extra when the reset carried no wish", async () => {
    const gateway = new WishHonouringGateway();
    setAiGatewayForTests(gateway);
    const { requestId } = await recordedReset();

    const replacement = await generatedReplacement(requestId);

    expect(gateway.inputs).toHaveLength(1);
    expect(gateway.inputs[0]).not.toHaveProperty("scheduleWish");
    expect(await firstTrainingDayName(replacement)).not.toBe("Pull");
  });

  it("is ignored by the standard plan when no model answers, and the reset still works", async () => {
    // No gateway is bound (the suite runs with AI off), so the template plans it.
    const { requestId, approval } = await recordedReset(new Date(), "start with Pull");

    const outcome = await generateReplacementCycle(userId, cycleId, {
      requestId,
      regenerate: false,
    });
    if (!outcome.ok || outcome.existing) throw new Error("expected a replacement");

    expect(outcome.source).toBe("deterministic");
    expect(await firstTrainingDayName(outcome.cycleId)).not.toBe("Pull");
    // The wish changes nothing about what approval does.
    expect(await applyPlanChange(userId, cycleId, approval)).toMatchObject({
      ok: true,
    });
  });

  it("does not let the wish change the plan's length", async () => {
    setAiGatewayForTests(new WishHonouringGateway());
    const { requestId } = await recordedReset(
      new Date(),
      "start with Pull and make it a 30 day cycle",
    );

    const replacement = await cycleRow(await generatedReplacement(requestId));

    expect(
      dayCountOf(replacement?.startsOn as string, replacement?.endsOn as string),
    ).toBe(firstCycleDayCount(replacement?.startsOn as string));
  });
});

describe("approving the reset", () => {
  it("archives the current cycle and activates the replacement in one step", async () => {
    const { requestId, approval } = await recordedReset();
    const replacementId = await generatedReplacement(requestId);

    const applied = await applyPlanChange(userId, cycleId, approval);
    if (!applied.ok) throw new Error(`Expected an apply, got ${applied.reason}`);

    expect(applied.replayed).toBe(false);
    expect(applied.result).toMatchObject({
      kind: "reset",
      archivedCycleId: cycleId,
      replacementCycleId: replacementId,
    });
    const archived = await cycleRow();
    expect(archived?.status).toBe("archived");
    expect(archived?.revision).toBe(baseRevision + 1);
    const live = await cycleRow(replacementId);
    expect(live?.status).toBe("active");
    expect(live?.previousCycleId).toBe(cycleId);
    expect(await draftStatus(live!.planDraftId!)).toBe("approved");
    // Both the schedule the user trained against and the archived state are kept.
    const snapshots = await db
      .select({ revision: cycleRevisions.revision })
      .from(cycleRevisions)
      .where(eq(cycleRevisions.cycleId, cycleId))
      .orderBy(asc(cycleRevisions.revision));
    expect(snapshots.map((row) => row.revision)).toEqual([
      ...Array.from({ length: baseRevision + 1 }, (_, revision) => revision),
      baseRevision + 1,
    ]);
    const stored = await storedRequest(requestId);
    expect(stored.status).toBe("applied");
    expect(stored.result).toEqual(applied.result);
  });

  it("replays an applied reset instead of archiving twice", async () => {
    const { approval } = await recordedReset();
    await generatedReplacement(approval.requestId);
    const first = await applyPlanChange(userId, cycleId, approval);
    const replay = await applyPlanChange(userId, cycleId, approval);

    expect(replay).toEqual({ ...first, replayed: true });
    const cycles = await db
      .select({ status: trainingCycles.status })
      .from(trainingCycles)
      .where(eq(trainingCycles.userId, userId));
    expect(cycles.map((cycle) => cycle.status).sort()).toEqual(["active", "archived"]);
  });

  it("needs a replacement before it will archive anything", async () => {
    const { requestId, approval } = await recordedReset();

    expect(await applyPlanChange(userId, cycleId, approval)).toMatchObject({
      ok: false,
      reason: "no_replacement",
    });
    expect((await cycleRow())?.status).toBe("active");
    expect((await storedRequest(requestId)).status).toBe("pending");
  });

  it("refuses a replacement other than the one reviewed and keeps the request open for the new one", async () => {
    const { requestId, approval } = await recordedReset();
    const reviewed = await generatedReplacement(requestId);
    // Planned again while the screen still showed the first draft.
    const bound = await generatedReplacement(requestId, true);

    expect(
      await applyPlanChange(userId, cycleId, {
        ...approval,
        replacementCycleId: reviewed,
      }),
    ).toMatchObject({ ok: false, reason: "replacement_changed" });
    expect((await cycleRow())?.status).toBe("active");
    expect((await cycleRow(bound))?.status).toBe("draft");
    expect((await storedRequest(requestId)).status).toBe("pending");

    const applied = await applyPlanChange(userId, cycleId, {
      ...approval,
      replacementCycleId: bound,
    });
    expect(applied).toMatchObject({
      ok: true,
      result: { kind: "reset", replacementCycleId: bound },
    });
  });

  it("refuses when a workout was started after the intent was recorded", async () => {
    const { requestId, approval } = await recordedReset();
    const replacementId = await generatedReplacement(requestId);
    await startedSession();

    expect(await applyPlanChange(userId, cycleId, approval)).toMatchObject({
      ok: false,
      reason: "workout_in_progress",
    });
    expect((await cycleRow())?.status).toBe("active");
    // A reset nobody can approve any more takes its draft with it, so it cannot
    // block planning the next cycle.
    expect(await cycleRow(replacementId)).toBeUndefined();
    expect(await findGeneratedDraftCycle(userId)).toBeUndefined();
    expect((await storedRequest(requestId)).status).toBe("stale");
  });

  async function abandonedSession(options: { loggedSets: number }) {
    const sessionId = await startedSession();
    if (options.loggedSets > 0) {
      // The start materialized every planned set unticked; tick some of them.
      const logs = db
        .select({ id: exerciseLogs.id })
        .from(exerciseLogs)
        .where(eq(exerciseLogs.sessionId, sessionId));
      const rows = await db
        .select({ id: setLogs.id })
        .from(setLogs)
        .where(inArray(setLogs.exerciseLogId, logs))
        .limit(options.loggedSets);
      expect(rows).toHaveLength(options.loggedSets);
      await db
        .update(setLogs)
        .set({ completed: true, reps: 8, completedAt: new Date() })
        .where(
          inArray(
            setLogs.id,
            rows.map((row) => row.id),
          ),
        );
    }
    const abandon = workoutOperationSchema.parse({
      operationId: uuidv7(),
      kind: "abandon_session",
      entityId: sessionId,
      payload: { completedAt: new Date().toISOString() },
    });
    expect(await applyWorkoutOperation({ userId, operation: abandon })).toMatchObject({
      status: "applied",
    });
    const [session] = await db
      .select({ status: workoutSessions.status })
      .from(workoutSessions)
      .where(eq(workoutSessions.id, sessionId));
    expect(session?.status).toBe("abandoned");
    return sessionId;
  }

  it("counts an abandoned session with a logged set as training done today", async () => {
    const { requestId, approval } = await recordedReset();
    await generatedReplacement(requestId);
    await abandonedSession({ loggedSets: 1 });

    expect(await applyPlanChange(userId, cycleId, approval)).toMatchObject({
      ok: false,
      reason: "trained_today",
    });
  });

  it("resets a plan whose only workout was discarded with nothing logged, keeping the session row", async () => {
    // Discarded before the reset is recorded: a session appearing afterwards
    // would change the fingerprint the user approved.
    const sessionId = await abandonedSession({ loggedSets: 0 });
    const { requestId, approval } = await recordedReset();
    const replacementId = await generatedReplacement(requestId);

    const applied = await applyPlanChange(userId, cycleId, approval);
    if (!applied.ok) throw new Error(`Expected an apply, got ${applied.reason}`);
    expect((await cycleRow())?.status).toBe("archived");
    expect((await cycleRow(replacementId))?.status).toBe("active");
    const rows = await db
      .select({ id: workoutSessions.id })
      .from(workoutSessions)
      .where(eq(workoutSessions.id, sessionId));
    expect(rows).toHaveLength(1);
  });

  it("refuses when the profile changed after the intent was recorded", async () => {
    const { requestId, approval } = await recordedReset();
    await generatedReplacement(requestId);
    await db
      .update(userProfiles)
      .set({ maxWorkoutMinutes: 45 })
      .where(eq(userProfiles.userId, userId));

    expect(await applyPlanChange(userId, cycleId, approval)).toMatchObject({
      ok: false,
      reason: "context_changed",
    });
    expect((await cycleRow())?.status).toBe("active");
    expect((await storedRequest(requestId)).status).toBe("stale");
  });

  it("refuses when the plan was revised after the intent was recorded", async () => {
    const { requestId, approval } = await recordedReset();
    await generatedReplacement(requestId);
    await db
      .update(trainingCycles)
      .set({ revision: baseRevision + 1 })
      .where(eq(trainingCycles.id, cycleId));

    expect(await applyPlanChange(userId, cycleId, approval)).toMatchObject({
      ok: false,
      reason: "stale_revision",
    });
    expect((await storedRequest(requestId)).status).toBe("stale");
  });

  it("restores the current plan when the replacement no longer activates", async () => {
    const { requestId, approval } = await recordedReset();
    const replacementId = await generatedReplacement(requestId);
    // Only the replacement's own plan is damaged, so the reviewed context still
    // matches and the refusal has to come from activation, after the archive.
    const [replacementDay] = await db
      .select({ id: workoutDays.id })
      .from(workoutDays)
      .where(and(eq(workoutDays.cycleId, replacementId), eq(workoutDays.isRest, false)))
      .orderBy(asc(workoutDays.dayOffset));
    await db
      .update(plannedExercises)
      .set({ repMin: 60, repMax: 1 })
      .where(eq(plannedExercises.workoutDayId, replacementDay!.id));

    expect(await applyPlanChange(userId, cycleId, approval)).toMatchObject({
      ok: false,
      reason: "replacement_invalid",
    });
    const current = await cycleRow();
    expect(current?.status).toBe("active");
    expect(current?.revision).toBe(baseRevision);
    expect((await cycleRow(replacementId))?.status).toBe("draft");
    expect((await storedRequest(requestId)).status).toBe("pending");
    const snapshots = await db
      .select({ revision: cycleRevisions.revision })
      .from(cycleRevisions)
      .where(eq(cycleRevisions.cycleId, cycleId));
    expect(snapshots.map((row) => row.revision)).not.toContain(baseRevision + 1);
  });

  it("lets exactly one of a concurrent approval and session start win", async () => {
    const { requestId, approval } = await recordedReset();
    const replacementId = await generatedReplacement(requestId);
    const operation = await startSessionOperation();

    const [applied, started] = await Promise.all([
      applyPlanChange(userId, cycleId, approval),
      applyWorkoutOperation({ userId, operation }),
    ]);

    const sessionStarted = started.status === "applied";
    expect(applied.ok).not.toBe(sessionStarted);
    const current = await cycleRow();
    if (applied.ok) {
      expect(current?.status).toBe("archived");
      expect((await cycleRow(replacementId))?.status).toBe("active");
    } else {
      expect(applied.reason).toBe("workout_in_progress");
      expect(current?.status).toBe("active");
      expect((await storedRequest(requestId)).status).toBe("stale");
    }
    const sessions = await db
      .select({ id: workoutSessions.id })
      .from(workoutSessions)
      .where(eq(workoutSessions.cycleId, cycleId));
    expect(sessions).toHaveLength(sessionStarted ? 1 : 0);
  });

  it("answers two approvals sent together with one archive and one activation", async () => {
    const { requestId, approval } = await recordedReset();
    const replacementId = await generatedReplacement(requestId);

    const [first, second] = await Promise.all([
      applyPlanChange(userId, cycleId, approval),
      applyPlanChange(userId, cycleId, approval),
    ]);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(await cycleRow()).toMatchObject({ status: "archived" });
    expect(await cycleRow(replacementId)).toMatchObject({ status: "active" });
    expect((await storedRequest(requestId)).status).toBe("applied");
    const live = await db
      .select({ id: trainingCycles.id })
      .from(trainingCycles)
      .where(
        and(eq(trainingCycles.userId, userId), eq(trainingCycles.status, "active")),
      );
    expect(live).toHaveLength(1);
  });

  it("never ends applied after it was cancelled when approval and cancel race", async () => {
    const { requestId, approval } = await recordedReset();
    const replacementId = await generatedReplacement(requestId);

    const [applied, cancelled] = await Promise.all([
      applyPlanChange(userId, cycleId, approval),
      cancelPlanChange(userId, cycleId, requestId),
    ]);

    const stored = await storedRequest(requestId);
    if (stored.status === "applied") {
      expect(applied.ok).toBe(true);
      expect(cancelled).toEqual({ ok: false, reason: "not_pending" });
      expect(await cycleRow()).toMatchObject({ status: "archived" });
      expect(await cycleRow(replacementId)).toMatchObject({ status: "active" });
    } else {
      expect(stored.status).toBe("cancelled");
      expect(applied).toMatchObject({ ok: false, reason: "not_pending" });
      expect(cancelled).toMatchObject({ ok: true, status: "cancelled" });
      expect(await cycleRow()).toMatchObject({ status: "active" });
      expect(await cycleRow(replacementId)).toBeUndefined();
    }
  });

  it("refuses an approval that names a different fingerprint", async () => {
    const { requestId, approval } = await recordedReset();
    await generatedReplacement(requestId);

    expect(
      await applyPlanChange(userId, cycleId, {
        ...approval,
        contextHash: "0".repeat(64),
      }),
    ).toMatchObject({ ok: false, reason: "approval_mismatch" });
    expect((await storedRequest(requestId)).status).toBe("pending");
  });
});

describe("cancelling", () => {
  it("discards the drafted replacement and closes the request", async () => {
    const { requestId, approval } = await recordedReset();
    const replacementId = await generatedReplacement(requestId);
    const draftId = (await cycleRow(replacementId))!.planDraftId!;

    expect(await cancelPlanChange(userId, cycleId, requestId)).toEqual({
      ok: true,
      status: "cancelled",
      discardedCycleId: replacementId,
    });
    expect(await cycleRow(replacementId)).toBeUndefined();
    expect(await draftStatus(draftId)).toBe("rejected");
    expect((await cycleRow())?.status).toBe("active");
    expect((await storedRequest(requestId)).status).toBe("cancelled");

    expect(await cancelPlanChange(userId, cycleId, requestId)).toEqual({
      ok: true,
      status: "cancelled",
      discardedCycleId: null,
    });
    expect(await applyPlanChange(userId, cycleId, approval)).toMatchObject({
      ok: false,
      reason: "not_pending",
    });
  });

  it("will not cancel an applied reset", async () => {
    const { requestId, approval } = await recordedReset();
    await generatedReplacement(requestId);
    await applyPlanChange(userId, cycleId, approval);

    expect(await cancelPlanChange(userId, cycleId, requestId)).toEqual({
      ok: false,
      reason: "not_pending",
    });
    expect(await cancelPlanChange(userId, uuidv7(), requestId)).toEqual({
      ok: false,
      reason: "not_found",
    });
  });
});

describe("routes", () => {
  it("records, plans, approves and reports the reset", async () => {
    const preview = await previewPlanControl(userId, cycleId, {
      kind: "reset",
      expectedRevision: baseRevision,
    });
    if (!preview.ok) throw new Error(`Expected a preview, got ${preview.reason}`);
    const requestId = uuidv7();
    const intent = {
      schemaVersion: 1,
      requestId,
      cycleId,
      kind: "reset",
      expectedRevision: baseRevision,
      contextHash: preview.preview.contextHash,
    };

    const misaddressed = await routes.record(
      httpRequest("", intent, uuidv7()),
      httpContext(uuidv7()),
    );
    expect(misaddressed.status).toBe(400);

    const recorded = await routes.record(httpRequest("", intent), httpContext());
    expect(recorded.status).toBe(200);
    expect(await recorded.json()).toMatchObject({
      replayed: false,
      request: { requestId, kind: "reset", status: "pending", draftId: null },
    });
    const replayed = await routes.record(httpRequest("", intent), httpContext());
    expect(await replayed.json()).toMatchObject({ replayed: true });
    const conflicting = await routes.record(
      httpRequest("", { ...intent, expectedRevision: baseRevision + 3 }),
      httpContext(),
    );
    expect(conflicting.status).toBe(409);

    const planned = await routes.replacement(
      httpRequest("/replacement", { requestId }),
      httpContext(),
    );
    expect(planned.status).toBe(200);
    const { replacement } = await planned.json();
    expect(replacement).toMatchObject({ ok: true, existing: false });

    const elsewhere = await routes.apply(
      httpRequest("/apply", {
        requestId,
        expectedRevision: baseRevision,
        contextHash: preview.preview.contextHash,
        replacementCycleId: uuidv7(),
      }),
      httpContext(),
    );
    expect(elsewhere.status).toBe(409);
    expect(await elsewhere.json()).toMatchObject({
      error: { code: "conflict", details: { reason: "replacement_changed" } },
    });

    const applied = await routes.apply(
      httpRequest("/apply", {
        requestId,
        expectedRevision: baseRevision,
        contextHash: preview.preview.contextHash,
        replacementCycleId: replacement.cycleId,
      }),
      httpContext(),
    );
    expect(applied.status).toBe(200);
    expect(await applied.json()).toMatchObject({
      replayed: false,
      result: {
        kind: "reset",
        archivedCycleId: cycleId,
        replacementCycleId: replacement.cycleId,
      },
    });

    const cancelled = await routes.cancel(
      httpRequest("/cancel", { requestId }),
      httpContext(),
    );
    expect(cancelled.status).toBe(409);
    expect(await cancelled.json()).toMatchObject({
      error: { code: "conflict", details: { reason: "not_pending" } },
    });
  });

  it("reports a plan that cannot be replaced", async () => {
    const { requestId } = await recordedReset();
    await startedSession();

    const planned = await routes.replacement(
      httpRequest("/replacement", { requestId }),
      httpContext(),
    );
    expect(planned.status).toBe(409);
    expect(await planned.json()).toMatchObject({
      error: { code: "conflict", details: { reason: "workout_in_progress" } },
    });
    const unknown = await routes.cancel(
      httpRequest("/cancel", { requestId: uuidv7() }),
      httpContext(),
    );
    expect(unknown.status).toBe(404);
  });
});

/** As many general warnings as a stored draft may hold. */
const FULL_WARNINGS = Array.from(
  { length: MAX_PLAN_DRAFT_WARNINGS },
  (_unused, index) => `General planning note ${String(index + 1)}.`,
);

/** A planner whose plan arrives with a full list of general warnings. */
class FullWarningsGateway extends FakeGateway {
  constructor() {
    super({ runs: aiRunWriter });
  }

  override async generateWorkoutPlan(input: PlanGenerationInput) {
    const result = await super.generateWorkoutPlan(input);
    if (result.data === null) return result;
    return { ...result, data: { ...result.data, warnings: FULL_WARNINGS } };
  }
}

describe("a replacement that includes an exercise pain was flagged on", () => {
  /** One finished session, `daysAgo` days back, that logged the exercise with or without pain. */
  async function loggedPain(exerciseId: string, daysAgo: number, painFlag: boolean) {
    const startedAt = new Date(Date.now() - daysAgo * 86_400_000);
    const [session] = await db
      .insert(workoutSessions)
      .values({
        userId,
        status: "completed",
        startedAt,
        completedAt: startedAt,
        timezone: "UTC",
      })
      .returning({ id: workoutSessions.id });
    await db.insert(exerciseLogs).values({
      id: uuidv7(),
      sessionId: session!.id,
      exerciseId,
      position: 0,
      painFlag,
      exerciseNameSnapshot: "Pain fixture lift",
      exerciseSlugSnapshot: "pain-fixture-lift",
      exerciseModalitySnapshot: "strength",
      exerciseLateralitySnapshot: "bilateral",
    });
  }

  async function storedPayload(id: string) {
    const [row] = await db
      .select({ payload: planDrafts.payload })
      .from(trainingCycles)
      .innerJoin(planDrafts, eq(planDrafts.id, trainingCycles.planDraftId))
      .where(eq(trainingCycles.id, id));
    return storedPlanDraftSchema.parse(row?.payload);
  }

  async function nameOf(exerciseId: string) {
    const [row] = await db
      .select({ name: exercises.name })
      .from(exercises)
      .where(eq(exercises.id, exerciseId));
    return row!.name;
  }

  async function replaced(requestId: string, regenerate: boolean) {
    const outcome = await generateReplacementCycle(userId, cycleId, {
      requestId,
      regenerate,
    });
    if (!outcome.ok || outcome.existing || outcome.warnings === undefined)
      throw new Error("expected a new replacement with its warnings");
    return { cycleId: outcome.cycleId, warnings: outcome.warnings };
  }

  it("says so first, names the exercise and keeps it, and says nothing when nothing was flagged", async () => {
    const { requestId } = await recordedReset();
    const clean = await replaced(requestId, false);
    expect(
      clean.warnings.some((warning) => warning.startsWith("Pain was flagged")),
    ).toBe(false);
    const cleanPayload = await storedPayload(clean.cycleId);
    expect(
      cleanPayload.warnings.some((warning) => warning.startsWith("Pain was flagged")),
    ).toBe(false);

    const exerciseId = cleanPayload.days.flatMap((day) => day.exercises)[0]!.exerciseId;
    await loggedPain(exerciseId, 3, true);
    const warned = await replaced(requestId, true);

    const expected = `Pain was flagged on ${await nameOf(exerciseId)} last time you trained it, and this plan still includes it. Check it before you approve.`;
    expect(warned.warnings[0]).toBe(expected);
    const payload = await storedPayload(warned.cycleId);
    expect(payload.warnings[0]).toBe(expected);
    expect(
      payload.warnings.filter((warning) => warning.startsWith("Pain was flagged")),
    ).toHaveLength(1);
    expect(
      payload.days.flatMap((day) => day.exercises).map((row) => row.exerciseId),
    ).toContain(exerciseId);

    // The review screen reads it back from the stored draft.
    const read = await routes.readReplacement(
      new Request(
        `http://localhost/api/cycles/${cycleId}/changes/replacement?requestId=${requestId}`,
      ),
      httpContext(),
    );
    expect(read.status).toBe(200);
    expect(
      ((await read.json()) as { replacement: { warnings: string[] } }).replacement
        .warnings[0],
    ).toBe(expected);
  });

  it("says nothing once a later session of the exercise went without the flag", async () => {
    const { requestId } = await recordedReset();
    const clean = await replaced(requestId, false);
    const exerciseId = (await storedPayload(clean.cycleId)).days.flatMap(
      (day) => day.exercises,
    )[0]!.exerciseId;
    await loggedPain(exerciseId, 9, true);
    await loggedPain(exerciseId, 2, false);

    const again = await replaced(requestId, true);

    expect(
      again.warnings.some((warning) => warning.startsWith("Pain was flagged")),
    ).toBe(false);
  });

  it("keeps it first in a full list of warnings, within the cap, and the replacement still goes live", async () => {
    setAiGatewayForTests(new FullWarningsGateway());
    const { requestId, approval } = await recordedReset();
    const clean = await replaced(requestId, false);
    const cleanPayload = await storedPayload(clean.cycleId);
    expect(cleanPayload.warnings).toHaveLength(MAX_PLAN_DRAFT_WARNINGS);

    const exerciseId = cleanPayload.days.flatMap((day) => day.exercises)[0]!.exerciseId;
    await loggedPain(exerciseId, 3, true);
    const warned = await replaced(requestId, true);

    const payload = await storedPayload(warned.cycleId);
    expect(payload.warnings).toHaveLength(MAX_PLAN_DRAFT_WARNINGS);
    expect(payload.warnings[0]).toBe(
      `Pain was flagged on ${await nameOf(exerciseId)} last time you trained it, and this plan still includes it. Check it before you approve.`,
    );
    expect(payload.warnings.slice(1)).toEqual(
      FULL_WARNINGS.slice(0, MAX_PLAN_DRAFT_WARNINGS - 1),
    );

    const applied = await applyPlanChange(userId, cycleId, {
      ...approval,
      replacementCycleId: warned.cycleId,
    });
    if (!applied.ok) throw new Error(`Expected an apply, got ${applied.reason}`);
    expect((await cycleRow(warned.cycleId))?.status).toBe("active");
  });
});
