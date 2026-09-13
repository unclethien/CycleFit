import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, isNotNull } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { planDiffSchema } from "@/lib/cycles/plan-diff";
import {
  inspirationProposalSchema,
  refreshProposalSchema,
} from "@/lib/reviews/contract";
import { FakeGateway } from "@/server/ai/gateway/fake-gateway";
import { storedPlanDraftSchema } from "@/server/ai/schemas/plan-draft";
import {
  resetAiGateway,
  setAiGatewayForTests,
  type AiResult,
  type PlanDraftPayload,
  type PlanGenerationInput,
} from "@/server/ai/gateway";
import { db, pool } from "@/server/db/client";
import {
  aiRuns,
  allowedActions,
  equipment,
  exercises,
  planDrafts,
  plannedExercises,
  trainingCycles,
  userEquipment,
  userProfiles,
  users,
  workoutDays,
} from "@/server/db/schema";
import { resetRateLimits } from "@/server/http/rate-limit";
import {
  createInspiration,
  decideCandidate,
  insertCandidates,
  rollUpInspirationStatus,
} from "@/server/repositories/inspirations";
import { readDraftDigest } from "@/server/repositories/plan-drafts";
import { setFlags } from "@/server/repositories/user-exercise-preferences";
import { aiRunWriter } from "@/server/repositories/ai-runs";
import { activateCycle } from "@/server/services/cycle-activation";
import { generateNextCycle } from "@/server/services/ai-next-cycle";
import { computeCycleReview } from "@/server/services/cycle-review";
import { createDeterministicNextCycle } from "@/server/services/deterministic-plan";
import { generateFirstCycle } from "@/server/services/first-cycle-generation";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import { sidesFor } from "@/lib/workouts/modality";
import {
  CATALOG,
  EQUIPMENT_ITEMS,
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import { addDays, resetWorkouts } from "../fixtures/workout-plan";

/**
 * The model-written next cycle, against real Postgres.
 *
 * What matters here is the safety chain rather than the prose: a plan the
 * gates accept lands as a draft nobody has agreed to yet and says a model
 * wrote it; a plan that names a decision the review never made is recorded and
 * then replaced by the engine's own fortnight; a model that cannot be reached
 * costs the user nothing but a sentence saying so. And approval asks the review
 * questions again, because a draft can sit while the review that authorised it
 * moves.
 *
 * The previous fortnight is generated and trained rather than hand-seeded: the
 * plan built from it has to pass the same gates any generated plan does, so its
 * exercises must be ones this user's equipment and schedule still allow.
 */

const signedInUser = { id: "", displayName: "Planner", isAdmin: false };
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () => Promise.resolve({ ok: true, user: signedInUser }),
}));

const aiRoute = await import("@/app/api/cycles/[cycleId]/review/ai-plan/route");
const deterministicRoute =
  await import("@/app/api/cycles/[cycleId]/review/deterministic-plan/route");

/** The generated cycle starts today, so the schedule is pinned to its weekday. */
const startsOnWeekday = new Date().getUTCDay();
const AVAILABLE_DAYS = [
  startsOnWeekday,
  (startsOnWeekday + 2) % 7,
  (startsOnWeekday + 4) % 7,
];

const TODAY = new Date().toISOString().slice(0, 10);
/** Moved back two whole weeks: the window closed yesterday, weekdays unchanged. */
const SHIFT_DAYS = 14;

let catalog: SeededCatalog;
let userId: string;
let previousCycleId: string;
let previousStartsOn: string;
let previousEndsOn: string;

type PlannedRow = {
  id: string;
  workoutDayId: string;
  dayOffset: number;
  exerciseId: string;
  position: number;
  sets: number | null;
  repMax: number | null;
  targetLoadKg: string | null;
  targetDurationSeconds: number | null;
  laterality: string | null;
  modality: string;
  sourceType: string;
};

/**
 * A model that answers with a plan citing a decision nobody offered.
 *
 * The fake's own faults cover a phantom exercise and an over-cap set, but not a
 * forged action id, and only the allowed-action gate can catch that one. The
 * honest call is left intact — including its `ai_runs` row — and the answer is
 * rewritten afterwards, which is exactly what a model naming a stale id looks
 * like from here.
 */
class ForgingGateway extends FakeGateway {
  override async generateWorkoutPlan(
    input: PlanGenerationInput,
  ): Promise<AiResult<PlanDraftPayload>> {
    const result = await super.generateWorkoutPlan(input);
    if (result.outcome !== "ok") return result;

    let forged = false;
    const days = result.data.days.map((day) => ({
      ...day,
      exercises: day.exercises.map((exercise) => {
        if (forged || exercise.allowedActionId === null) return exercise;
        forged = true;
        return { ...exercise, allowedActionId: uuidv7() };
      }),
    }));

    if (!forged) throw new Error("fake plan cited no action to forge");
    return { ...result, data: { ...result.data, days } };
  }
}

async function equip(...slugs: string[]): Promise<void> {
  const rows = await db
    .select({ id: equipment.id, slug: equipment.slug })
    .from(equipment);
  for (const slug of slugs) {
    const row = rows.find((candidate) => candidate.slug === slug);
    if (!row) throw new Error(`fixture has no equipment ${slug}`);
    await db.insert(userEquipment).values({ userId, equipmentId: row.id });
  }
}

/** The cycle's plan as the rows hold it, in the order it is trained. */
async function planOf(cycleId: string): Promise<PlannedRow[]> {
  return db
    .select({
      id: plannedExercises.id,
      workoutDayId: plannedExercises.workoutDayId,
      dayOffset: workoutDays.dayOffset,
      exerciseId: plannedExercises.exerciseId,
      position: plannedExercises.position,
      sets: plannedExercises.sets,
      repMax: plannedExercises.repMax,
      targetLoadKg: plannedExercises.targetLoadKg,
      targetDurationSeconds: plannedExercises.targetDurationSeconds,
      laterality: exercises.laterality,
      modality: exercises.modality,
      sourceType: plannedExercises.sourceType,
    })
    .from(plannedExercises)
    .innerJoin(workoutDays, eq(workoutDays.id, plannedExercises.workoutDayId))
    .innerJoin(exercises, eq(exercises.id, plannedExercises.exerciseId))
    .where(eq(workoutDays.cycleId, cycleId))
    .orderBy(asc(workoutDays.dayOffset), asc(plannedExercises.position));
}

/**
 * The drafts planned from a review, oldest first.
 *
 * Only those: the fixture generates and approves a first cycle to have a
 * fortnight to review, and its draft is not part of any claim made here.
 */
async function draftsOf() {
  return db
    .select({
      id: planDrafts.id,
      status: planDrafts.status,
      aiRunId: planDrafts.aiRunId,
      cycleReviewId: planDrafts.cycleReviewId,
      diff: planDrafts.diff,
      payload: planDrafts.payload,
      validationErrors: planDrafts.validationErrors,
    })
    .from(planDrafts)
    .where(and(eq(planDrafts.userId, userId), isNotNull(planDrafts.cycleReviewId)))
    .orderBy(asc(planDrafts.createdAt), asc(planDrafts.id));
}

async function runsOf() {
  return db
    .select({ id: aiRuns.id, status: aiRuns.status, task: aiRuns.task })
    .from(aiRuns)
    .where(eq(aiRuns.userId, userId))
    .orderBy(asc(aiRuns.startedAt), asc(aiRuns.id));
}

async function cycleRow(cycleId: string) {
  const [row] = await db
    .select()
    .from(trainingCycles)
    .where(eq(trainingCycles.id, cycleId));
  return row!;
}

async function draftCycles() {
  return db
    .select({ id: trainingCycles.id })
    .from(trainingCycles)
    .where(eq(trainingCycles.status, "draft"));
}

type StartedDay = {
  sessionId: string;
  dayDate: string;
  rows: PlannedRow[];
  logs: { plannedExerciseId: string; setLogs: { id: string }[] }[];
};

/**
 * Starts the day's workout with a row for every planned set, which is what the
 * phone mints from the snapshot and what the applier insists on.
 */
async function startDay(dayOffset: number): Promise<StartedDay> {
  const rows = (await planOf(previousCycleId)).filter(
    (row) => row.dayOffset === dayOffset,
  );
  if (rows.length === 0) throw new Error(`day ${dayOffset} plans no work`);

  const dayDate = addDays(previousStartsOn, dayOffset);
  const sessionId = uuidv7();
  const logs = rows.map((row) => ({
    id: uuidv7(),
    plannedExerciseId: row.id,
    exerciseId: row.exerciseId,
    position: row.position,
    setLogs: Array.from({ length: row.sets ?? 0 }, (_unused, index) =>
      sidesFor(row.laterality).map((side) => ({
        id: uuidv7(),
        setNumber: index + 1,
        ...(side === "both" ? {} : { side }),
      })),
    ).flat(),
  }));

  const started = await applyWorkoutOperation({
    userId,
    operation: {
      operationId: uuidv7(),
      kind: "start_session",
      entityId: sessionId,
      payload: {
        cycleId: previousCycleId,
        workoutDayId: rows[0]!.workoutDayId,
        startedAt: `${dayDate}T17:00:00.000Z`,
        timezone: "UTC",
        exerciseLogs: logs,
      },
    },
  });
  if (started.status === "rejected")
    throw new Error(`start refused: ${started.message}`);

  return { sessionId, dayDate, rows, logs };
}

beforeEach(async () => {
  resetRateLimits();
  resetAiGateway();
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  userId = uuidv7();
  signedInUser.id = userId;
  await db
    .insert(users)
    .values({ id: userId, username: "ai-next-cycle-1", displayName: "Planner" });
  await db.insert(userProfiles).values({
    userId,
    timezone: "UTC",
    unitSystem: "metric",
    primaryGoal: "Get stronger",
    trainingExperience: "advanced",
    availableDays: AVAILABLE_DAYS,
    maxWorkoutMinutes: 90,
    onboardedAt: new Date(),
  });
  await equip(
    EQUIPMENT_ITEMS[0].slug,
    EQUIPMENT_ITEMS[1].slug,
    EQUIPMENT_ITEMS[2].slug,
  );

  const generated = await generateFirstCycle(userId);
  if (!generated.ok) throw new Error(`generation refused: ${generated.reason}`);
  previousCycleId = generated.cycleId;
  const activated = await activateCycle(userId, previousCycleId);
  if (!activated.ok) throw new Error(`activation refused: ${activated.reason}`);

  previousStartsOn = addDays(TODAY, -SHIFT_DAYS);
  previousEndsOn = addDays(previousStartsOn, 13);
  await db
    .update(trainingCycles)
    .set({ startsOn: previousStartsOn, endsOn: previousEndsOn })
    .where(eq(trainingCycles.id, previousCycleId));
});

afterAll(async () => {
  resetAiGateway();
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

/** Ticks every set at the top of what the plan asked for, then finishes. */
async function trainDay(dayOffset: number): Promise<void> {
  const day = await startDay(dayOffset);

  for (const [logIndex, log] of day.logs.entries()) {
    const row = day.rows[logIndex]!;
    // In the measurement the exercise is logged in: a load and reps for
    // weights, reps alone for bodyweight work, seconds for a hold.
    const measured =
      row.modality === "isometric" || row.modality === "timed"
        ? { durationSeconds: row.targetDurationSeconds ?? 60 }
        : row.modality === "bodyweight"
          ? { reps: row.repMax ?? 12 }
          : { reps: row.repMax ?? 12, loadKg: Number(row.targetLoadKg ?? 60) };

    for (const [index, set] of log.setLogs.entries()) {
      const completed = await applyWorkoutOperation({
        userId,
        operation: {
          operationId: uuidv7(),
          kind: "complete_set",
          entityId: set.id,
          payload: {
            completedAt: `${day.dayDate}T17:${String(10 + index).padStart(2, "0")}:00.000Z`,
            ...measured,
          },
        },
      });
      if (completed.status === "rejected")
        throw new Error(`set refused: ${completed.message}`);
    }
  }

  const finished = await applyWorkoutOperation({
    userId,
    operation: {
      operationId: uuidv7(),
      kind: "finish_session",
      entityId: day.sessionId,
      payload: { completedAt: `${day.dayDate}T18:00:00.000Z` },
    },
  });
  if (finished.status === "rejected")
    throw new Error(`finish refused: ${finished.message}`);
}

/** Trains the cycle's first two workout days, then reviews the fortnight. */
async function trainAndReview(): Promise<string> {
  const offsets = (
    await db
      .select({ dayOffset: workoutDays.dayOffset, isRest: workoutDays.isRest })
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, previousCycleId))
      .orderBy(asc(workoutDays.dayOffset))
  )
    .filter((day) => !day.isRest)
    .map((day) => day.dayOffset)
    .slice(0, 2);

  for (const dayOffset of offsets) await trainDay(dayOffset);

  const computed = await computeCycleReview(userId, previousCycleId);
  if (!computed.ok) throw new Error(`review refused: ${computed.reason}`);
  return computed.review.id;
}

function bindGateway(
  failWith?:
    | "zod"
    | "timeout"
    | "error"
    | "over_cap"
    | "forged_inspiration"
    | "forged_refresh"
    | "refresh_declined",
): void {
  setAiGatewayForTests(
    new FakeGateway({ runs: aiRunWriter, ...(failWith ? { failWith } : {}) }),
  );
}

describe("the model-written next cycle", () => {
  it("keeps the model's plan and attributes it to the run that wrote it", async () => {
    const reviewId = await trainAndReview();
    bindGateway();

    const outcome = await generateNextCycle(userId, previousCycleId);
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);

    expect(outcome.existing).toBe(false);
    expect(outcome.source).toBe("ai");
    expect(outcome.fallbackReason).toBeNull();
    expect(outcome.summary).not.toBe("");

    const [run] = await runsOf();
    expect(run).toMatchObject({ task: "plan_generation", status: "succeeded" });

    const drafts = await draftsOf();
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      status: "draft",
      aiRunId: run?.id,
      cycleReviewId: reviewId,
    });

    // The comparison the plan screen reads is written with the plan, for the
    // model's fortnight exactly as for the engine's.
    const diff = planDiffSchema.safeParse(drafts[0]?.diff);
    expect(diff.success).toBe(true);
    expect(diff.success && diff.data.days).toHaveLength(14);

    const next = await cycleRow(outcome.cycleId);
    expect(next.status).toBe("draft");
    expect(next.source).toBe("ai");
    expect(next.previousCycleId).toBe(previousCycleId);
    expect(next.planDraftId).toBe(drafts[0]?.id);
    expect(next.startsOn).toBe(addDays(previousEndsOn, 1));

    // The model enacts the engine's decision, not the "no change" it is also
    // offered: the prompt lists the decision first and the fake takes the first.
    const kindsById = new Map(
      (
        await db
          .select({ id: allowedActions.id, action: allowedActions.action })
          .from(allowedActions)
          .where(eq(allowedActions.cycleReviewId, reviewId))
      ).map((action) => [action.id, action.action]),
    );
    const enacted = storedPlanDraftSchema
      .parse(drafts[0]?.payload)
      .days.flatMap((day) => day.exercises)
      .map((exercise) => kindsById.get(exercise.allowedActionId ?? ""));
    expect(enacted.length).toBeGreaterThan(0);
    for (const kind of enacted) {
      expect([
        "keep",
        "increase_repetitions",
        "increase_weight",
        "decrease_weight",
        "increase_sets",
        "decrease_sets",
      ]).toContain(kind);
    }

    // The fortnight is reproduced, not reinvented: the model was shown the old
    // cycle and told to keep it.
    const [oldPlan, newPlan] = await Promise.all([
      planOf(previousCycleId),
      planOf(outcome.cycleId),
    ]);
    expect(newPlan.map((row) => [row.dayOffset, row.exerciseId])).toEqual(
      oldPlan.map((row) => [row.dayOffset, row.exerciseId]),
    );
  });

  it("records a plan that named a decision nobody offered, then plans without the model", async () => {
    await trainAndReview();
    setAiGatewayForTests(new ForgingGateway({ runs: aiRunWriter }));

    const outcome = await generateNextCycle(userId, previousCycleId);
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);

    expect(outcome.source).toBe("deterministic");
    expect(outcome.fallbackReason).toBe("failed_gates");

    // The call itself succeeded — the model answered, and the answer was
    // refused afterwards. Collapsing the two would hide which happened.
    expect((await runsOf())[0]).toMatchObject({ status: "succeeded" });

    const drafts = await draftsOf();
    expect(drafts).toHaveLength(2);
    const [refused, planned] = drafts;
    expect(refused?.status).toBe("invalid");
    expect(refused?.aiRunId).not.toBeNull();
    expect(Array.isArray(refused?.validationErrors)).toBe(true);
    // Nothing invalid becomes a cycle.
    expect(planned?.status).toBe("draft");
    expect(planned?.aiRunId).toBeNull();
    expect((await cycleRow(outcome.cycleId)).source).toBe("deterministic");
  });

  it("refuses a plan that asks for more than the review allowed", async () => {
    await trainAndReview();
    bindGateway("over_cap");

    const outcome = await generateNextCycle(userId, previousCycleId);
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);

    expect(outcome.source).toBe("deterministic");
    expect(outcome.fallbackReason).toBe("failed_gates");
    expect((await draftsOf()).map((draft) => draft.status)).toEqual([
      "invalid",
      "draft",
    ]);
  });

  it("says the model was unreachable rather than claiming it wrote the plan", async () => {
    await trainAndReview();
    bindGateway("timeout");

    const outcome = await generateNextCycle(userId, previousCycleId);
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);

    expect(outcome.source).toBe("deterministic");
    expect(outcome.fallbackReason).toBe("model_unavailable");
    expect((await runsOf())[0]).toMatchObject({ status: "timeout" });
    // Nothing to record as refused: there was no plan to refuse.
    const drafts = await draftsOf();
    expect(drafts.map((draft) => draft.status)).toEqual(["draft"]);
    // The reason outlives the request: the plan screen reads it off the draft.
    expect(readDraftDigest(drafts[0]?.payload)?.fallbackReason).toBe(
      "model_unavailable",
    );
  });

  it("separates an answer that was not a plan from a model that never answered", async () => {
    await trainAndReview();
    bindGateway("zod");

    const outcome = await generateNextCycle(userId, previousCycleId);
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);

    expect(outcome.fallbackReason).toBe("invalid_output");
    expect((await runsOf())[0]).toMatchObject({ status: "failed_validation" });
  });

  it("hands back the plan already waiting instead of planning a second one", async () => {
    await trainAndReview();
    bindGateway();

    const first = await generateNextCycle(userId, previousCycleId);
    const again = await generateNextCycle(userId, previousCycleId);
    if (!first.ok || !again.ok) throw new Error("planning refused");

    expect(again).toEqual({
      ok: true,
      cycleId: first.cycleId,
      existing: true,
      source: "ai",
      summary: first.summary,
      warnings: first.warnings,
      fallbackReason: null,
    });
    expect(await draftCycles()).toEqual([{ id: first.cycleId }]);
  });

  it("throws the waiting plan away when the user asks for another one", async () => {
    await trainAndReview();
    bindGateway();

    const first = await generateNextCycle(userId, previousCycleId);
    const second = await generateNextCycle(userId, previousCycleId, {
      regenerate: true,
    });
    if (!first.ok || !second.ok) throw new Error("planning refused");

    expect(second.cycleId).not.toBe(first.cycleId);
    expect(second.existing).toBe(false);
    // One plan, not two: the cycle it replaced is gone and its draft says so.
    expect(await draftCycles()).toEqual([{ id: second.cycleId }]);
    expect((await draftsOf()).map((draft) => draft.status)).toEqual([
      "superseded",
      "draft",
    ]);
  });

  it("says so plainly when this deployment has no model", async () => {
    await trainAndReview();
    resetAiGateway();

    expect(await generateNextCycle(userId, previousCycleId)).toEqual({
      ok: false,
      reason: "ai_disabled",
    });
    expect(await draftCycles()).toEqual([]);
  });

  it("refuses without a review and for a cycle that is not this user's", async () => {
    bindGateway();

    expect(await generateNextCycle(userId, previousCycleId)).toEqual({
      ok: false,
      reason: "no_review",
    });
    expect(await generateNextCycle(userId, uuidv7())).toEqual({
      ok: false,
      reason: "not_found",
    });
  });
});

describe("swapping one plan for the other", () => {
  it("replaces the model's fortnight with the engine's on request", async () => {
    await trainAndReview();
    bindGateway();

    const written = await generateNextCycle(userId, previousCycleId);
    if (!written.ok) throw new Error(`planning refused: ${written.reason}`);

    // Without the ask, the waiting plan is handed back untouched.
    expect(await createDeterministicNextCycle(userId, previousCycleId)).toEqual({
      ok: true,
      cycleId: written.cycleId,
      existing: true,
    });

    const replaced = await createDeterministicNextCycle(
      userId,
      previousCycleId,
      new Date(),
      { replaceDraft: true },
    );
    if (!replaced.ok) throw new Error(`planning refused: ${replaced.reason}`);

    expect(replaced.cycleId).not.toBe(written.cycleId);
    expect(await draftCycles()).toEqual([{ id: replaced.cycleId }]);
    expect((await cycleRow(replaced.cycleId)).source).toBe("deterministic");
    expect((await draftsOf()).map((draft) => draft.status)).toEqual([
      "superseded",
      "draft",
    ]);
  });
});

describe("approving a plan drafted from a review", () => {
  it("closes the fortnight it followed and goes live in its place", async () => {
    await trainAndReview();
    bindGateway();

    const outcome = await generateNextCycle(userId, previousCycleId);
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);

    // The review already completed the old cycle; put it back to live to prove
    // activation closes it rather than relying on that having happened.
    await db
      .update(trainingCycles)
      .set({ status: "active" })
      .where(eq(trainingCycles.id, previousCycleId));

    const activated = await activateCycle(userId, outcome.cycleId);
    if (!activated.ok) throw new Error(`activation refused: ${activated.reason}`);

    expect((await cycleRow(previousCycleId)).status).toBe("completed");
    expect((await cycleRow(outcome.cycleId)).status).toBe("active");
    expect((await draftsOf())[0]?.status).toBe("approved");
  });

  it("refuses a plan the review no longer authorises", async () => {
    const reviewId = await trainAndReview();
    bindGateway();

    const outcome = await generateNextCycle(userId, previousCycleId);
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);

    /*
     * The review moved while the plan sat unapproved: every move it offered is
     * now withheld. The draft still enacts decisions that were made, and the
     * plan it holds is exactly as safe as it was — but it is no longer the plan
     * this review authorises, and approval is where that is caught.
     */
    await db
      .update(allowedActions)
      .set({
        blocked: true,
        blockingReasons: [
          {
            reasonCode: "pain_reported",
            explanation: "Pain was reported on this movement.",
          },
        ],
      })
      .where(eq(allowedActions.cycleReviewId, reviewId));

    expect(await activateCycle(userId, outcome.cycleId)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect((await cycleRow(outcome.cycleId)).status).toBe("draft");
    expect((await draftsOf())[0]?.status).toBe("draft");
  });
});

describe("the model-written plan endpoint", () => {
  const params = (cycleId: string) => ({ params: Promise.resolve({ cycleId }) });
  const url = (cycleId: string) =>
    `http://localhost/api/cycles/${cycleId}/review/ai-plan`;

  const post = (cycleId: string, body?: unknown) =>
    aiRoute.POST(
      new Request(url(cycleId), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      params(cycleId),
    );

  it("plans once, then reports the plan already waiting", async () => {
    await trainAndReview();
    bindGateway();

    const first = await post(previousCycleId);
    expect(first.status).toBe(200);
    const created = (await first.json()) as { cycleId: string; existing: boolean };
    expect(created.existing).toBe(false);

    const second = await post(previousCycleId);
    expect(second.status).toBe(200);
    await expect(second.json()).resolves.toMatchObject({
      cycleId: created.cycleId,
      existing: true,
      source: "ai",
    });
  });

  it("names the refusal for a cycle nobody has reviewed and 404s an unknown one", async () => {
    bindGateway();

    const unreviewed = await post(previousCycleId);
    expect(unreviewed.status).toBe(409);
    await expect(unreviewed.json()).resolves.toMatchObject({ reason: "no_review" });

    const missing = await post(uuidv7());
    expect(missing.status).toBe(404);
    await expect(missing.json()).resolves.toMatchObject({ reason: "not_found" });
  });

  it("swaps the waiting plan for the engine's when asked", async () => {
    await trainAndReview();
    bindGateway();

    const written = await post(previousCycleId);
    const { cycleId } = (await written.json()) as { cycleId: string };

    const swapped = await deterministicRoute.POST(
      new Request(
        `http://localhost/api/cycles/${previousCycleId}/review/deterministic-plan`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ replaceDraft: true }),
        },
      ),
      params(previousCycleId),
    );

    expect(swapped.status).toBe(200);
    const replacement = (await swapped.json()) as {
      cycleId: string;
      existing: boolean;
    };
    expect(replacement.existing).toBe(false);
    expect(replacement.cycleId).not.toBe(cycleId);
    expect(await draftCycles()).toEqual([{ id: replacement.cycleId }]);
  });
});

/**
 * An exercise the person approved in their inbox, ready for the next review.
 *
 * Written through the repository rather than through the ingestion service on
 * purpose: what these tests are about is the planner, and a clip, an analysis
 * and a matching ladder in front of it would only add ways for them to fail
 * for reasons that have nothing to do with planning.
 */
async function approveFromInbox(exerciseId: string, name: string): Promise<void> {
  const inspirationId = await createInspiration(db, {
    userId,
    title: name,
    sourceUrl: "https://example.test/clip.mp4",
    resolver: "generic",
  });

  const [candidateId] = await insertCandidates(db, [
    {
      inspirationId,
      proposedName: name,
      suggestedRepMin: 8,
      suggestedRepMax: 12,
      confidence: 0.95,
      position: 0,
    },
  ]);
  if (candidateId === undefined) throw new Error("the inbox wrote no candidate");

  await decideCandidate(db, candidateId, {
    status: "linked",
    resolvedExerciseId: exerciseId,
    decidedAt: new Date(),
  });
  await rollUpInspirationStatus(db, inspirationId);
}

/**
 * An exercise the plan does not already carry, stated in repetitions, whose
 * equipment this user owns — the three conditions that let the offer travel all
 * the way to a plan row instead of being dropped by a gate.
 */
async function unplannedRepBasedExercise(): Promise<{ id: string; name: string }> {
  const planned = new Set((await planOf(previousCycleId)).map((row) => row.exerciseId));

  for (const spec of CATALOG) {
    if (!spec.active || spec.modality === "isometric") continue;
    const id = catalog.idByIndex[spec.index];
    if (id === undefined || planned.has(id)) continue;

    return { id, name: spec.name };
  }

  throw new Error("the fixture catalog holds nothing outside the plan");
}

async function inboxActionOf(reviewId: string) {
  const [row] = await db
    .select()
    .from(allowedActions)
    .where(
      and(
        eq(allowedActions.cycleReviewId, reviewId),
        eq(allowedActions.action, "introduce_inspiration_exercise"),
      ),
    );

  return row;
}

describe("adding an exercise from the inbox", () => {
  it("offers what was approved, at the targets the review will authorise", async () => {
    const offered = await unplannedRepBasedExercise();
    await approveFromInbox(offered.id, offered.name);

    const action = await inboxActionOf(await trainAndReview());

    expect(action?.blocked).toBe(false);
    expect(action?.blockingReasons).toEqual([]);

    const proposal = inspirationProposalSchema.parse(action?.proposed);
    expect(proposal.exercises).toHaveLength(1);
    expect(proposal.exercises[0]).toMatchObject({
      exerciseId: offered.id,
      name: offered.name,
      repMin: 8,
      repMax: 12,
    });
    // A plan row needs a set count, so the offer states one rather than
    // leaving the model to pick.
    expect(proposal.exercises[0]?.sets).toBeGreaterThan(0);
  });

  it("keeps the row the model added and says the inbox is where it came from", async () => {
    const offered = await unplannedRepBasedExercise();
    await approveFromInbox(offered.id, offered.name);
    await trainAndReview();
    bindGateway();

    const outcome = await generateNextCycle(userId, previousCycleId);
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);

    expect(outcome.source).toBe("ai");
    expect(outcome.fallbackReason).toBeNull();

    const added = (await planOf(outcome.cycleId)).filter(
      (row) => row.exerciseId === offered.id,
    );
    expect(added).toHaveLength(1);
    expect(added[0]?.sourceType).toBe("inspiration");

    // Approval asks the gates again with the same offer, so the provenance has
    // to survive the second pass as well as the first.
    const activated = await activateCycle(userId, outcome.cycleId);
    if (!activated.ok) throw new Error(`activation refused: ${activated.reason}`);

    const live = await planOf(outcome.cycleId);
    expect(
      live
        .filter((row) => row.sourceType === "inspiration")
        .map((row) => row.exerciseId),
    ).toEqual([offered.id]);
  });

  it("records a plan that credits the inbox for an exercise nobody approved", async () => {
    const offered = await unplannedRepBasedExercise();
    await approveFromInbox(offered.id, offered.name);
    await trainAndReview();
    bindGateway("forged_inspiration");

    const outcome = await generateNextCycle(userId, previousCycleId);
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);

    // The offer names which exercise the inbox unblocked; a row citing that
    // offer for a different one is a forgery, and the plan goes no further.
    expect(outcome.source).toBe("deterministic");
    expect(outcome.fallbackReason).toBe("failed_gates");
    expect((await draftsOf()).map((draft) => draft.status)).toEqual([
      "invalid",
      "draft",
    ]);
    expect((await cycleRow(outcome.cycleId)).source).toBe("deterministic");
  });

  it("stops offering an exercise once a plan carries it", async () => {
    const offered = await unplannedRepBasedExercise();
    await approveFromInbox(offered.id, offered.name);
    await trainAndReview();
    bindGateway();

    const outcome = await generateNextCycle(userId, previousCycleId);
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);
    const activated = await activateCycle(userId, outcome.cycleId);
    if (!activated.ok) throw new Error(`activation refused: ${activated.reason}`);

    // Reviewed again: the exercise is now in a fortnight that starts after it
    // was approved, so it has stopped being news and is ordinary library work.
    const again = await computeCycleReview(userId, previousCycleId);
    if (!again.ok) throw new Error(`review refused: ${again.reason}`);

    const action = await inboxActionOf(again.review.id);
    expect(action?.blocked).toBe(true);
    expect(action?.proposed).toBeNull();
    expect(action?.blockingReasons.map((reason) => reason.reasonCode)).toEqual([
      "no_inspiration_approved",
    ]);
  });
});

/**
 * The exercise every rotation case is about, and the review that offers it.
 *
 * Every planned exercise is disliked rather than one: which of the generated
 * cycle's rows are accessories depends on the template's own bucket map, and a
 * test that guessed one would pass or fail with a change to the map rather than
 * to the refresh rule. Disliking all of them makes every accessory due, leaves
 * every compound alone — the classifier keeps those whatever the user says —
 * and cannot affect the candidates, which come from outside the plan.
 */
async function reviewWithRotations(): Promise<{
  reviewId: string;
  offers: { actionId: string; exerciseId: string; candidateIds: string[] }[];
}> {
  for (const exerciseId of new Set(
    (await planOf(previousCycleId)).map((row) => row.exerciseId),
  )) {
    await setFlags(db, { userId, exerciseId, favorite: false, disliked: true });
  }

  const reviewId = await trainAndReview();
  const rows = await db
    .select()
    .from(allowedActions)
    .where(
      and(
        eq(allowedActions.cycleReviewId, reviewId),
        eq(allowedActions.action, "refresh_exercise"),
      ),
    )
    .orderBy(asc(allowedActions.position));

  const offers = rows
    .filter((row) => !row.blocked)
    .map((row) => ({
      actionId: row.id,
      exerciseId: row.exerciseId ?? "",
      candidateIds: refreshProposalSchema
        .parse(row.proposed)
        .candidates.map((candidate) => candidate.exerciseId),
    }));

  if (offers.length === 0) {
    throw new Error("the review offered no rotation to plan from");
  }

  return { reviewId, offers };
}

describe("rotating a stale accessory into the next cycle", () => {
  it("keeps the model's swap and records where the row came from", async () => {
    const { offers } = await reviewWithRotations();
    const offer = offers[0];
    if (!offer) throw new Error("the review offered no rotation");
    bindGateway();

    const outcome = await generateNextCycle(userId, previousCycleId);
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);

    expect(outcome.source).toBe("ai");
    expect(outcome.fallbackReason).toBeNull();

    const rotated = (await planOf(outcome.cycleId)).filter(
      (row) => row.sourceType === "refresh",
    );
    expect(rotated.length).toBeGreaterThan(0);
    for (const row of rotated) {
      expect(offer.candidateIds).toContain(row.exerciseId);
    }
    // A rotation replaces rather than adds: the old exercise is gone.
    expect(
      (await planOf(outcome.cycleId)).some(
        (row) => row.exerciseId === offer.exerciseId,
      ),
    ).toBe(false);

    // Approval asks the review the same questions again, so the provenance has
    // to survive the second pass as well as the first.
    const activated = await activateCycle(userId, outcome.cycleId);
    if (!activated.ok) throw new Error(`activation refused: ${activated.reason}`);
    expect(
      (await planOf(outcome.cycleId))
        .filter((row) => row.sourceType === "refresh")
        .map((row) => row.exerciseId),
    ).toEqual(rotated.map((row) => row.exerciseId));
  });

  it("plans the engine's fortnight when the swap names an exercise nobody ranked", async () => {
    await reviewWithRotations();
    bindGateway("forged_refresh");

    const outcome = await generateNextCycle(userId, previousCycleId);
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);

    // The offer names the exercises this review ranked for that accessory; a
    // row citing the offer for another one is a forgery, and it goes no
    // further than a recorded invalid draft.
    expect(outcome.source).toBe("deterministic");
    expect(outcome.fallbackReason).toBe("failed_gates");
    expect((await draftsOf()).map((draft) => draft.status)).toEqual([
      "invalid",
      "draft",
    ]);
    expect((await cycleRow(outcome.cycleId)).source).toBe("deterministic");
  });

  it("keeps the exercise when the model declines the offer", async () => {
    const { offers } = await reviewWithRotations();
    const offer = offers[0];
    if (!offer) throw new Error("the review offered no rotation");
    bindGateway("refresh_declined");

    const outcome = await generateNextCycle(userId, previousCycleId);
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);

    // Declining is a legal answer: an offer is not an instruction, and a plan
    // that took none of them still has to pass.
    expect(outcome.source).toBe("ai");
    expect(outcome.fallbackReason).toBeNull();
    const plan = await planOf(outcome.cycleId);
    expect(plan.every((row) => row.sourceType !== "refresh")).toBe(true);
    expect(plan.some((row) => row.exerciseId === offer.exerciseId)).toBe(true);
  });

  it("applies the top candidate when the engine plans the fortnight itself", async () => {
    const { reviewId, offers } = await reviewWithRotations();
    const offer = offers[0];
    if (!offer) throw new Error("the review offered no rotation");

    const drafted = await createDeterministicNextCycle(userId, previousCycleId);
    if (!drafted.ok) throw new Error(`draft refused: ${drafted.reason}`);

    const rotated = (await planOf(drafted.cycleId)).filter(
      (row) => row.sourceType === "refresh",
    );
    expect(rotated.length).toBeGreaterThan(0);
    // The first candidate, deterministically: the review ranked them, and the
    // engine does not get a second opinion about the order.
    expect(rotated.map((row) => row.exerciseId)).toContain(offer.candidateIds[0]);
    expect(
      (await planOf(drafted.cycleId)).some(
        (row) => row.exerciseId === offer.exerciseId,
      ),
    ).toBe(false);

    const activated = await activateCycle(userId, drafted.cycleId);
    if (!activated.ok) throw new Error(`activation refused: ${activated.reason}`);

    const live = (await planOf(drafted.cycleId)).filter(
      (row) => row.sourceType === "refresh",
    );
    expect(live.map((row) => row.exerciseId)).toEqual(
      rotated.map((row) => row.exerciseId),
    );
    expect((await cycleRow(drafted.cycleId)).status).toBe("active");
    expect(reviewId).not.toBe("");
  });
});
