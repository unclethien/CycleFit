import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, gte, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import type { ReviewPromptData } from "@/domain/planning/contract";
import { planDiffSchema } from "@/lib/cycles/plan-diff";
import {
  inspirationProposalSchema,
  refreshProposalSchema,
} from "@/lib/reviews/contract";
import { CYCLE_DAY_COUNT, WEEK_DAY_COUNT } from "@/lib/cycles/plan-input";
import { FakeGateway } from "@/server/ai/gateway/fake-gateway";
import { OmniRouterGateway } from "@/server/ai/gateway/omnirouter-gateway";
import type { FetchLike } from "@/server/ai/gateway/structured-output";
import {
  MAX_PLAN_DRAFT_WARNINGS,
  storedPlanDraftSchema,
} from "@/server/ai/schemas/plan-draft";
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
  exerciseLogs,
  exercises,
  planDrafts,
  plannedExercises,
  trainingCycles,
  userEquipment,
  userProfiles,
  users,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import { resetRateLimits } from "@/server/http/rate-limit";
import {
  createInspiration,
  decideCandidate,
  insertCandidates,
  rollUpInspirationStatus,
} from "@/server/repositories/inspirations";
import { lockDraftCycle, readDraftDigest } from "@/server/repositories/plan-drafts";
import { setFlags } from "@/server/repositories/user-exercise-preferences";
import { aiRunWriter } from "@/server/repositories/ai-runs";
import { activateCycle } from "@/server/services/cycle-activation";
import { generateNextCycle } from "@/server/services/ai-next-cycle";
import { computeCycleReview } from "@/server/services/cycle-review";
import { createDeterministicNextCycle } from "@/server/services/deterministic-plan";
import { generateFirstCycle } from "@/server/services/first-cycle-generation";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import { sidesFor } from "@/lib/workouts/modality";
import { seedOwnedTreadmill } from "../fixtures/cardio-catalog";
import { seedShoulderAndTricepsLifts, splitWeekDays } from "../fixtures/group-lifts";
import {
  CATALOG,
  EQUIPMENT_ITEMS,
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import {
  addDays,
  resetWorkouts,
  seedEarlierCompletedCycle,
} from "../fixtures/workout-plan";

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
  progressionStrategy: string;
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

/**
 * The same fake, with the review block it was handed kept for inspection.
 *
 * What the planner is shown is otherwise only visible in the prompt the real
 * gateway writes, and the fold that puts a second-week session back on its
 * weekday happens before either gateway is called.
 */
class CapturingGateway extends FakeGateway {
  readonly reviews: ReviewPromptData[] = [];

  override async generateWorkoutPlan(
    input: PlanGenerationInput,
  ): Promise<AiResult<PlanDraftPayload>> {
    if (input.review !== undefined) this.reviews.push(input.review);
    return super.generateWorkoutPlan(input);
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
      progressionStrategy: plannedExercises.progressionStrategy,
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
    // A session length a person actually sets. The case that needs one exercise
    // filled to different counts on different days plans its own fortnight at a
    // length that does, and asserts that it still does before it relies on it.
    maxWorkoutMinutes: 80,
    onboardedAt: new Date(),
  });
  await equip(
    EQUIPMENT_ITEMS[0].slug,
    EQUIPMENT_ITEMS[1].slug,
    EQUIPMENT_ITEMS[2].slug,
  );

  // A later cycle, so it is fourteen days on any weekday this suite runs.
  await seedEarlierCompletedCycle(userId, TODAY);
  await seedReviewedCycle();
});

/** Generates, activates and closes the fortnight the review will be about. */
async function seedReviewedCycle(): Promise<void> {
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
}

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
      row.modality === "isometric" ||
      row.modality === "timed" ||
      row.modality === "cardio"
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

  it("shows the model an assisted exercise's stored maximum-based rule as manual, and keeps the plan it writes", async () => {
    await trainAndReview();

    // The reviewed cycle holds the pairing an older build could store.
    const rows = await planOf(previousCycleId);
    const stale = rows.find((row) => row.modality === "strength");
    if (!stale) throw new Error("the plan has no strength exercise to make assisted");
    await db
      .update(exercises)
      .set({ assisted: true })
      .where(eq(exercises.id, stale.exerciseId));
    await db
      .update(plannedExercises)
      .set({ progressionStrategy: "training_max" })
      .where(
        inArray(
          plannedExercises.id,
          rows
            .filter((row) => row.exerciseId === stale.exerciseId)
            .map((row) => row.id),
        ),
      );

    const gateway = new CapturingGateway({ runs: aiRunWriter });
    setAiGatewayForTests(gateway);

    const outcome = await generateNextCycle(userId, previousCycleId);
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);

    // The model's own plan stands: it was not shown a rule the gates refuse and
    // asked to copy it.
    expect(outcome.source).toBe("ai");
    expect(outcome.fallbackReason).toBeNull();

    const shown = gateway.reviews
      .flatMap((review) => review.previousCycle.days)
      .flatMap((day) => day.exercises)
      .filter((exercise) => exercise.exerciseId === stale.exerciseId);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.every((exercise) => exercise.progressionStrategy === "manual")).toBe(
      true,
    );

    const carried = (await planOf(outcome.cycleId)).filter(
      (row) => row.exerciseId === stale.exerciseId,
    );
    expect(carried.length).toBeGreaterThan(0);
    expect(carried.every((row) => row.progressionStrategy === "manual")).toBe(true);

    expect((await activateCycle(userId, outcome.cycleId)).ok).toBe(true);
  });

  it("keeps the model's plan, with each day ended sooner, when the days it copied now run past the session", async () => {
    await trainAndReview();
    bindGateway();

    // The fortnight was planned for a longer session than the one the user now
    // has, so the days the model copies each estimate over it.
    const SESSION = 60;
    await db
      .update(userProfiles)
      .set({ maxWorkoutMinutes: SESSION })
      .where(eq(userProfiles.userId, userId));
    const oldDays = await db
      .select({ minutes: workoutDays.estimatedMinutes })
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, previousCycleId));
    expect(Math.max(...oldDays.map((day) => day.minutes ?? 0))).toBeGreaterThan(
      SESSION,
    );

    const outcome = await generateNextCycle(userId, previousCycleId);
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);

    expect(outcome.source).toBe("ai");
    expect(outcome.fallbackReason).toBeNull();

    const next = await db
      .select({ minutes: workoutDays.estimatedMinutes, isRest: workoutDays.isRest })
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, outcome.cycleId));
    for (const day of next.filter((entry) => !entry.isRest)) {
      expect(day.minutes).toBeLessThanOrEqual(SESSION);
    }

    const [oldPlan, newPlan, drafts] = await Promise.all([
      planOf(previousCycleId),
      planOf(outcome.cycleId),
      draftsOf(),
    ]);
    expect(newPlan.length).toBeLessThan(oldPlan.length);
    expect(drafts.map((draft) => draft.status)).toEqual(["draft"]);
    expect(JSON.stringify(drafts[0]?.payload)).toContain(
      `to fit your ${String(SESSION)} minutes`,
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

  it("plans without the model when the gateway throws instead of answering", async () => {
    class ThrowingGateway extends FakeGateway {
      override generateWorkoutPlan(): Promise<AiResult<PlanDraftPayload>> {
        return Promise.reject(new Error("connection reset"));
      }
    }
    await trainAndReview();
    setAiGatewayForTests(new ThrowingGateway({ runs: aiRunWriter }));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const outcome = await generateNextCycle(userId, previousCycleId);
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);

    expect(outcome.source).toBe("deterministic");
    expect(outcome.fallbackReason).toBe("model_unavailable");
    expect(await draftCycles()).toEqual([{ id: outcome.cycleId }]);
    expect(logged).toHaveBeenCalledWith(
      expect.stringContaining("[planner-fallback]"),
      expect.any(Error),
    );
  });

  it("does not hide a defect in the planner call behind the engine's own plan", async () => {
    class BrokenGateway extends FakeGateway {
      override generateWorkoutPlan(): Promise<AiResult<PlanDraftPayload>> {
        return Promise.reject(new TypeError("cannot read properties of undefined"));
      }
    }
    await trainAndReview();
    setAiGatewayForTests(new BrokenGateway({ runs: aiRunWriter }));

    await expect(generateNextCycle(userId, previousCycleId)).rejects.toBeInstanceOf(
      TypeError,
    );
    expect(await draftCycles()).toEqual([]);
  });

  it("turns a second request away while the first is planning, and never writes two plans", async () => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let opened!: () => void;
    const open = new Promise<void>((resolve) => {
      opened = resolve;
    });
    await trainAndReview();
    setAiGatewayForTests(
      new FakeGateway({
        runs: {
          async startRun(input) {
            const id = await aiRunWriter.startRun(input);
            opened();
            return id;
          },
          async finishRun(runId, input) {
            await released;
            await aiRunWriter.finishRun(runId, input);
          },
        },
      }),
    );

    const first = generateNextCycle(userId, previousCycleId, {
      requestId: "request-1",
    });
    await open;
    expect(
      await generateNextCycle(userId, previousCycleId, { requestId: "request-2" }),
    ).toEqual({ ok: false, reason: "planning_in_progress" });
    release();

    const written = await first;
    if (!written.ok) throw new Error(`planning refused: ${written.reason}`);
    expect(await draftCycles()).toEqual([{ id: written.cycleId }]);
    expect(await runsOf()).toHaveLength(1);
  });

  it("does not plan again for a request id that already ran", async () => {
    await trainAndReview();
    bindGateway();

    const first = await generateNextCycle(userId, previousCycleId, {
      requestId: "request-1",
    });
    const replay = await generateNextCycle(userId, previousCycleId, {
      requestId: "request-1",
      regenerate: true,
    });
    if (!first.ok || !replay.ok) throw new Error("planning refused");

    expect(replay.cycleId).toBe(first.cycleId);
    expect(replay.existing).toBe(true);
    expect(await runsOf()).toHaveLength(1);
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

  it("takes the draft's cycle before its plan draft, so a decision made meanwhile waits instead of deadlocking", async () => {
    await trainAndReview();
    bindGateway();
    const first = await generateNextCycle(userId, previousCycleId);
    if (!first.ok) throw new Error("planning refused");

    let regenerating!: ReturnType<typeof generateNextCycle>;
    await db.transaction(async (tx) => {
      // The deciding side's order: the draft's cycle first.
      expect(await lockDraftCycle(tx, userId, first.cycleId)).toBe(true);
      regenerating = generateNextCycle(userId, previousCycleId, { regenerate: true });
      // The commit is queued once a backend is blocked on a lock.
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const blocked = await db.execute<{ blocked: string }>(
          sql`select count(*)::text as blocked from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'`,
        );
        if (Number(blocked.rows[0]?.blocked ?? 0) > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      // Then the draft behind it; a commit already holding the draft would
      // deadlock with this.
      await tx
        .update(planDrafts)
        .set({ status: "rejected" })
        .where(eq(planDrafts.userId, userId));
    });

    expect(await regenerating).toEqual({ ok: false, reason: "draft_changed" });
    expect(await draftCycles()).toEqual([{ id: first.cycleId }]);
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

/**
 * A session length whose fill leaves some days room for a fifth set and others
 * not, so one exercise carries two counts. A session wide enough to fill every
 * day to the same four sets, which the suite's own length does, proves nothing
 * about a count held day by day.
 */
const UNEVEN_FILL_MINUTES = 70;

/** Plans the fortnight again for a session of `minutes`, in place of the one the suite began with. */
async function planForSession(minutes: number): Promise<void> {
  await db.delete(trainingCycles).where(eq(trainingCycles.id, previousCycleId));
  await db
    .update(userProfiles)
    .set({ maxWorkoutMinutes: minutes })
    .where(eq(userProfiles.userId, userId));
  await seedReviewedCycle();
}

describe("an exercise filled to different set counts on different days", () => {
  it("keeps the model's plan at each day's own count, and approval accepts it", async () => {
    await planForSession(UNEVEN_FILL_MINUTES);

    // The fixture is only worth anything while the fill really does give one
    // exercise two different counts.
    const before = await planOf(previousCycleId);
    const countsOf = (plan: typeof before) => {
      const byExercise = new Map<string, number[]>();
      for (const row of plan) {
        byExercise.set(row.exerciseId, [
          ...(byExercise.get(row.exerciseId) ?? []),
          row.sets ?? 0,
        ]);
      }
      return byExercise;
    };
    const uneven = [...countsOf(before)].filter(
      ([, counts]) => new Set(counts).size > 1,
    );
    expect(uneven.length).toBeGreaterThan(0);

    await trainAndReview();
    bindGateway();

    const outcome = await generateNextCycle(userId, previousCycleId);
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);

    // The model's fortnight passed the gates rather than being replaced by the
    // engine's: a held count is the day's own, not one number for the exercise.
    expect(outcome.source).toBe("ai");
    expect(outcome.fallbackReason).toBeNull();

    const after = countsOf(await planOf(outcome.cycleId));
    const kept = uneven.filter(
      ([exerciseId, counts]) => after.get(exerciseId)?.join() === counts.join(),
    );
    expect(kept.length).toBeGreaterThan(0);

    const activated = await activateCycle(userId, outcome.cycleId);
    expect(activated.ok ? "ok" : activated.reason).toBe("ok");
  });
});

describe("a fortnight whose push days missed shoulders and triceps", () => {
  it("keeps the model's plan with a note about it, asks for no repair, and approval accepts it", async () => {
    // Planned with the two lifts in the pool, then trained as written down
    // without them: the review is about a fortnight the user may have edited.
    const { pressId, extensionId } = await seedShoulderAndTricepsLifts();
    // Five days a week, a push, pull and legs week: the only kind the gate checks.
    await db
      .update(userProfiles)
      .set({ availableDays: splitWeekDays(startsOnWeekday) })
      .where(eq(userProfiles.userId, userId));
    await planForSession(80);
    const dayIds = (
      await db
        .select({ id: workoutDays.id })
        .from(workoutDays)
        .where(eq(workoutDays.cycleId, previousCycleId))
    ).map((day) => day.id);
    const removed = await db
      .delete(plannedExercises)
      .where(
        and(
          inArray(plannedExercises.workoutDayId, dayIds),
          inArray(plannedExercises.exerciseId, [pressId, extensionId]),
        ),
      )
      .returning({ id: plannedExercises.id });
    expect(removed.length).toBeGreaterThan(0);

    await trainAndReview();
    bindGateway();

    const outcome = await generateNextCycle(userId, previousCycleId);
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);

    expect(outcome.source).toBe("ai");
    expect(outcome.fallbackReason).toBeNull();

    const [cycle] = await db
      .select({ planDraftId: trainingCycles.planDraftId })
      .from(trainingCycles)
      .where(eq(trainingCycles.id, outcome.cycleId));
    const [draft] = await db
      .select({ payload: planDrafts.payload, aiRunId: planDrafts.aiRunId })
      .from(planDrafts)
      .where(eq(planDrafts.id, cycle!.planDraftId!));
    const warnings = (draft?.payload as { warnings: string[] }).warnings;
    expect(warnings.some((text) => text.includes("is a push day with no"))).toBe(true);

    const [run] = await db.select().from(aiRuns).where(eq(aiRuns.id, draft!.aiRunId!));
    expect(run?.repairAttempted).toBe(false);

    const activated = await activateCycle(userId, outcome.cycleId);
    expect(activated.ok ? "ok" : activated.reason).toBe("ok");
  });
});

describe("the week the model is asked for", () => {
  /** What a provider sends back, as OmniRouter frames it. */
  const HEADERS = {
    "x-omniroute-model": "anthropic/claude-fable-5",
    "x-omniroute-provider": "anthropic",
    "x-omniroute-latency-ms": "1200",
    "x-omniroute-response-cost": "0.0074",
    "x-omniroute-request-id": "req_next_cycle",
  };

  /** A stub socket answering every request with the same body, and a call count. */
  function answerWith(content: string): { fetch: FetchLike; calls: () => number } {
    let calls = 0;
    return {
      fetch: () => {
        calls += 1;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              choices: [{ message: { content } }],
              usage: { prompt_tokens: 900, completion_tokens: 600 },
            }),
            { status: 200, headers: HEADERS },
          ),
        );
      },
      calls: () => calls,
    };
  }

  function bindRealGateway(fetchImpl: FetchLike): void {
    setAiGatewayForTests(
      new OmniRouterGateway({
        config: {
          baseUrl: "https://router.invalid.test/v1",
          apiKey: "sk-test-key",
          plannerModel: "planner-role",
          videoModel: "video-role",
          fastModel: "fast-role",
        },
        runs: aiRunWriter,
        fetch: fetchImpl,
        sleep: () => Promise.resolve(),
      }),
    );
  }

  /**
   * The seven days a model would have answered with, taken from a fortnight the
   * gates have already accepted.
   *
   * Deriving the week rather than writing one by hand is the only way to keep
   * this about the mirror: a hand-written week would have to name catalog ids,
   * the review's own action ids and targets the progression engine authorised,
   * and the first of those to drift would fail a gate for a reason that has
   * nothing to do with the second week. The load and the fallback note are
   * stripped because they are the app's own writing and the wire schema refuses
   * them.
   */
  function weekAnswerFrom(payload: unknown): string {
    const { fallbackReason: _reason, ...stored } = storedPlanDraftSchema.parse(payload);

    return JSON.stringify({
      ...stored,
      days: stored.days
        .filter((day) => day.dayOffset < WEEK_DAY_COUNT)
        .map((day) => ({
          ...day,
          exercises: day.exercises.map(({ targetLoadKg: _load, ...row }) => row),
        })),
    });
  }

  /** One stored day, with the two things the mirror is allowed to change removed. */
  function comparable(day: {
    dayOffset: number;
    groups: { id: string }[];
    exercises: { groupId: string | null }[];
  }) {
    return {
      ...day,
      dayOffset: day.dayOffset % WEEK_DAY_COUNT,
      groups: day.groups.map(({ id: _id, ...group }) => group),
      exercises: day.exercises.map(({ groupId: _groupId, ...row }) => row),
    };
  }

  /**
   * Moves the previous cycle further into the past, before anything is logged
   * against it.
   *
   * The fixture's fortnight ends the day before today, so the next one starts
   * where it ended and the two are in phase. A cycle that ended earlier cannot
   * start in the past, so the next one starts today instead and the fortnight
   * it adapts is rotated onto a new set of offsets.
   */
  async function ageThePreviousCycle(days: number): Promise<void> {
    previousStartsOn = addDays(TODAY, -days);
    previousEndsOn = addDays(previousStartsOn, 13);
    await db
      .update(trainingCycles)
      .set({ startsOn: previousStartsOn, endsOn: previousEndsOn })
      .where(eq(trainingCycles.id, previousCycleId));
  }

  /**
   * Every weekday offered, as the browser journey's user offers them.
   *
   * A cycle planned out of phase keeps each session on the weekday it was
   * trained on, and the fixture's three-day schedule does not include that one:
   * without this the plan would be refused for a schedule the user has since
   * changed, which is a different story from the one this case tells.
   */
  async function offerEveryWeekday(): Promise<void> {
    await db
      .update(userProfiles)
      .set({ availableDays: [0, 1, 2, 3, 4, 5, 6] })
      .where(eq(userProfiles.userId, userId));
  }

  /** Leaves the previous cycle one workout on day 0 and thirteen rest days. */
  async function keepOnlyTheOpeningWorkout(): Promise<void> {
    const days = await db
      .select({ id: workoutDays.id, dayOffset: workoutDays.dayOffset })
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, previousCycleId));

    const emptied = days.filter((day) => day.dayOffset !== 0).map((day) => day.id);
    await db
      .delete(plannedExercises)
      .where(inArray(plannedExercises.workoutDayId, emptied));
    await db
      .update(workoutDays)
      .set({ isRest: true })
      .where(inArray(workoutDays.id, emptied));
  }

  /** Edits one second-week row so the fortnight is no longer a week repeated. */
  async function partTheTwoWeeks(): Promise<void> {
    const [row] = await db
      .select({ id: plannedExercises.id, sets: plannedExercises.sets })
      .from(plannedExercises)
      .innerJoin(workoutDays, eq(workoutDays.id, plannedExercises.workoutDayId))
      .where(
        and(
          eq(workoutDays.cycleId, previousCycleId),
          gte(workoutDays.dayOffset, WEEK_DAY_COUNT),
          // A row with a planned sequence numbers each set; dropping one from
          // `sets` alone would leave a row no planner could carry.
          isNull(plannedExercises.plannedSets),
        ),
      )
      .orderBy(asc(workoutDays.dayOffset), asc(plannedExercises.position));

    if (row === undefined) throw new Error("the previous cycle has no second week");
    // Downward, so the day cannot overrun the session budget and fail a gate
    // for a reason this case is not about.
    const parted = (row.sets ?? 2) - 1;
    if (parted < 1) throw new Error("the row has no set to drop");
    await db
      .update(plannedExercises)
      .set({ sets: parted })
      .where(eq(plannedExercises.id, row.id));
  }

  it("stores a fortnight when the model answers with one week", async () => {
    await trainAndReview();
    bindGateway();

    // A plan the gates took, turned back into the week it would have been
    // written as.
    const written = await generateNextCycle(userId, previousCycleId);
    if (!written.ok) throw new Error(`planning refused: ${written.reason}`);
    const week = weekAnswerFrom((await draftsOf()).at(-1)?.payload);

    const stub = answerWith(week);
    bindRealGateway(stub.fetch);

    const outcome = await generateNextCycle(userId, previousCycleId, {
      regenerate: true,
    });
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);

    expect(outcome.source).toBe("ai");
    expect(outcome.fallbackReason).toBeNull();
    expect(stub.calls()).toBe(1);

    const stored = storedPlanDraftSchema.parse((await draftsOf()).at(-1)?.payload);
    expect(stored.days).toHaveLength(CYCLE_DAY_COUNT);
    for (let dayOffset = 0; dayOffset < WEEK_DAY_COUNT; dayOffset += 1) {
      expect(comparable(stored.days[dayOffset + WEEK_DAY_COUNT]!)).toEqual(
        comparable(stored.days[dayOffset]!),
      );
    }

    // And the cycle itself, which is what the user opens, repeats the week too.
    const planned = await planOf(outcome.cycleId);
    const trained = planned.filter((row) => row.dayOffset < WEEK_DAY_COUNT);
    expect(
      planned
        .filter((row) => row.dayOffset >= WEEK_DAY_COUNT)
        .map((row) => [row.dayOffset - WEEK_DAY_COUNT, row.exerciseId, row.sets]),
    ).toEqual(trained.map((row) => [row.dayOffset, row.exerciseId, row.sets]));
  });

  it("shows a session that trained a week out of phase on its own weekday", async () => {
    // Fifteen days back, so the next cycle cannot start where this one left
    // off and is planned one day out of phase: the session on the cycle's
    // first day rotates onto the second week of the fortnight the planner
    // adapts, which is exactly where a one-week ask would lose it.
    await ageThePreviousCycle(15);
    await keepOnlyTheOpeningWorkout();
    await offerEveryWeekday();
    await trainAndReview();

    const gateway = new CapturingGateway({ runs: aiRunWriter });
    setAiGatewayForTests(gateway);

    const written = await generateNextCycle(userId, previousCycleId);
    if (!written.ok) throw new Error(`planning refused: ${written.reason}`);
    expect(written.source).toBe("ai");

    const [shown] = gateway.reviews;
    const folded = shown?.previousCycle.days ?? [];
    const session = folded.at(-1);
    const previousPlan = await planOf(previousCycleId);

    expect(folded.map((day) => day.dayOffset)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(session?.isRest).toBe(false);
    expect(session?.exercises.map((row) => row.exerciseId)).toEqual(
      previousPlan.map((row) => row.exerciseId),
    );
    // With the moves the review offered on them: a week shown without those is
    // a week no plan can be built from.
    expect(
      session?.exercises.flatMap((row) => row.offeredActions).length,
    ).toBeGreaterThan(0);
    // And the app says so, because the fortnight it merged was not a repeat.
    expect(shown?.previousWeeksDiffer).toBe(true);

    // A model that copies the week it is shown is taken, and the session it
    // copied is planned on both weeks of the fortnight for the same weight.
    const stub = answerWith(weekAnswerFrom((await draftsOf()).at(-1)?.payload));
    bindRealGateway(stub.fetch);

    const outcome = await generateNextCycle(userId, previousCycleId, {
      regenerate: true,
    });
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);

    expect(outcome.source).toBe("ai");
    expect(outcome.fallbackReason).toBeNull();

    const stored = storedPlanDraftSchema.parse((await draftsOf()).at(-1)?.payload);
    const planned = [6, 6 + WEEK_DAY_COUNT].map((dayOffset) =>
      (stored.days.find((day) => day.dayOffset === dayOffset)?.exercises ?? []).map(
        (row) => [row.exerciseId, row.targetLoadKg],
      ),
    );

    expect(planned[0]).toHaveLength(previousPlan.length);
    expect(planned[1]).toEqual(planned[0]);
  });

  it("still asks the model when the last fortnight was two different weeks", async () => {
    await trainAndReview();
    await partTheTwoWeeks();
    setAiGatewayForTests(new ForgingGateway({ runs: aiRunWriter }));

    const outcome = await generateNextCycle(userId, previousCycleId);
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);

    // Asked once, refused on its merits, and only then named for what the user
    // can act on: a fortnight the app can no longer write as one week.
    expect(await runsOf()).toHaveLength(1);
    expect(outcome.source).toBe("deterministic");
    expect(outcome.fallbackReason).toBe("asymmetric_previous");

    const drafts = await draftsOf();
    expect(drafts.map((draft) => draft.status)).toEqual(["invalid", "draft"]);
    expect(readDraftDigest(drafts.at(-1)?.payload)?.fallbackReason).toBe(
      "asymmetric_previous",
    );
    expect(storedPlanDraftSchema.parse(drafts.at(-1)?.payload).days).toHaveLength(
      CYCLE_DAY_COUNT,
    );
  });

  it("says nothing about the two weeks when the model's answer is kept", async () => {
    // One workout and thirteen rest days is a fortnight nobody wrote as a week,
    // and it is what a hand-built cycle usually looks like. The reason belongs
    // to a plan that was refused, so a plan that was kept must not carry it.
    await keepOnlyTheOpeningWorkout();
    await trainAndReview();
    bindGateway();

    // The fortnight really is two different weeks, or this proves nothing.
    const previousPlan = await planOf(previousCycleId);
    expect(previousPlan.map((row) => row.dayOffset)).toEqual(previousPlan.map(() => 0));
    expect(previousPlan.length).toBeGreaterThan(0);

    const outcome = await generateNextCycle(userId, previousCycleId);
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);

    expect(outcome.source).toBe("ai");
    expect(outcome.fallbackReason).toBeNull();

    const drafts = await draftsOf();
    expect(drafts.map((draft) => draft.status)).toEqual(["draft"]);
    expect(readDraftDigest(drafts[0]?.payload)?.fallbackReason ?? null).toBeNull();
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

  it("keeps the model's plan with the cardio block the user turned on, and approves it", async () => {
    const { exerciseId: treadmillId } = await seedOwnedTreadmill(userId);
    await db
      .update(userProfiles)
      .set({ includeCardio: true })
      .where(eq(userProfiles.userId, userId));
    await trainAndReview();
    bindGateway();

    const outcome = await generateNextCycle(userId, previousCycleId);
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);
    expect(outcome.source).toBe("ai");
    expect(outcome.fallbackReason).toBeNull();

    // The fixture catalog trains no squat or hinge, so no day is a leg day.
    const plan = await planOf(outcome.cycleId);
    const trainingDays = [...new Set(plan.map((row) => row.dayOffset))];
    const cardio = plan.filter((row) => row.exerciseId === treadmillId);
    expect(cardio).toHaveLength(trainingDays.length);
    for (const row of cardio) {
      expect(row).toMatchObject({ sets: 1, targetDurationSeconds: 1800 });
    }

    await db
      .update(trainingCycles)
      .set({ status: "active" })
      .where(eq(trainingCycles.id, previousCycleId));
    const activated = await activateCycle(userId, outcome.cycleId);
    if (!activated.ok) throw new Error(`activation refused: ${activated.reason}`);
  });

  it("keeps the cardio the user swapped into the block, though the model never saw it", async () => {
    const { exerciseId: treadmillId, inclineWalkId } = await seedOwnedTreadmill(userId);
    await db
      .update(userProfiles)
      .set({ includeCardio: true })
      .where(eq(userProfiles.userId, userId));
    // The block on every training day of the last cycle, swapped by the user
    // from the treadmill walk to the incline walk.
    const previousPlan = await planOf(previousCycleId);
    for (const workoutDayId of new Set(previousPlan.map((row) => row.workoutDayId))) {
      const last = Math.max(
        ...previousPlan
          .filter((row) => row.workoutDayId === workoutDayId)
          .map((row) => row.position),
      );
      await db.insert(plannedExercises).values({
        workoutDayId,
        exerciseId: inclineWalkId,
        position: last + 1,
        sets: 1,
        targetDurationSeconds: 1800,
        restSeconds: 0,
        progressionStrategy: "manual",
      });
    }
    await trainAndReview();
    bindGateway();

    const outcome = await generateNextCycle(userId, previousCycleId);
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);
    expect(outcome.source).toBe("ai");
    expect(outcome.fallbackReason).toBeNull();

    const plan = await planOf(outcome.cycleId);
    const trainingDays = [...new Set(plan.map((row) => row.dayOffset))];
    expect(plan.filter((row) => row.exerciseId === inclineWalkId)).toHaveLength(
      trainingDays.length,
    );
    expect(plan.some((row) => row.exerciseId === treadmillId)).toBe(false);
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
      problems: [
        expect.objectContaining({
          dayIndex: null,
          plannedExerciseId: null,
          reason: expect.stringContaining(
            "review this plan was drafted from has changed",
          ),
        }),
      ],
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

    // Added to one day of the week the planner wrote, so the fortnight that
    // week repeats into trains it once in each of its two weeks.
    const added = (await planOf(outcome.cycleId)).filter(
      (row) => row.exerciseId === offered.id,
    );
    expect(added).toHaveLength(2);
    expect(added[1]?.dayOffset).toBe((added[0]?.dayOffset ?? -1) + WEEK_DAY_COUNT);
    expect(added.map((row) => row.sourceType)).toEqual(["inspiration", "inspiration"]);

    // Approval asks the gates again with the same offer, so the provenance has
    // to survive the second pass as well as the first.
    const activated = await activateCycle(userId, outcome.cycleId);
    if (!activated.ok) throw new Error(`activation refused: ${activated.reason}`);

    const live = await planOf(outcome.cycleId);
    expect(
      live
        .filter((row) => row.sourceType === "inspiration")
        .map((row) => row.exerciseId),
    ).toEqual([offered.id, offered.id]);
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

describe("the model's fortnight after a first cycle of another length", () => {
  /*
   * The same window the engine plans from (deterministic-next-cycle has the
   * engine's side): a first cycle ending on Sunday 2026-09-06, read on the
   * Monday after, with the clock pinned to dates before the real today.
   */
  const REVIEW_DAY = "2026-09-07";

  afterEach(() => {
    vi.useRealTimers();
  });

  async function firstCycleFrom(startsOn: string): Promise<void> {
    await resetWorkouts();
    await equip(
      EQUIPMENT_ITEMS[0].slug,
      EQUIPMENT_ITEMS[1].slug,
      EQUIPMENT_ITEMS[2].slug,
    );
    await db
      .update(userProfiles)
      .set({ availableDays: [1, 3, 5] })
      .where(eq(userProfiles.userId, userId));

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(`${startsOn}T12:00:00.000Z`));
    const generated = await generateFirstCycle(userId);
    if (!generated.ok) throw new Error(`generation refused: ${generated.reason}`);
    const activated = await activateCycle(userId, generated.cycleId);
    if (!activated.ok) throw new Error(`activation refused: ${activated.reason}`);

    const cycle = await cycleRow(generated.cycleId);
    previousCycleId = cycle.id;
    previousStartsOn = cycle.startsOn;
    previousEndsOn = cycle.endsOn;
    vi.setSystemTime(new Date(`${REVIEW_DAY}T12:00:00.000Z`));
  }

  it.each([
    { startsOn: "2026-08-19", length: 19 },
    { startsOn: "2026-08-20", length: 18 },
    { startsOn: "2026-08-21", length: 17 },
  ])(
    "shows the planner the window's week and writes fourteen days ($length-day cycle)",
    async ({ startsOn }) => {
      await firstCycleFrom(startsOn);
      expect(previousEndsOn).toBe("2026-09-06");
      await trainAndReview();

      const gateway = new CapturingGateway({ runs: aiRunWriter });
      setAiGatewayForTests(gateway);
      const outcome = await generateNextCycle(userId, previousCycleId);
      if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);
      expect(outcome.source).toBe("ai");

      // One week, Monday first, trained Monday, Wednesday and Friday, and the
      // same both weeks: the window repeats a week the first cycle planned.
      const [shown] = gateway.reviews;
      expect(shown?.previousCycle.days.map((day) => day.dayOffset)).toEqual([
        0, 1, 2, 3, 4, 5, 6,
      ]);
      expect(
        shown?.previousCycle.days
          .filter((day) => !day.isRest)
          .map((day) => day.dayOffset),
      ).toEqual([0, 2, 4]);
      expect(shown?.previousWeeksDiffer).toBe(false);

      const next = await cycleRow(outcome.cycleId);
      expect(next.startsOn).toBe(REVIEW_DAY);
      expect(next.endsOn).toBe(addDays(REVIEW_DAY, 13));

      const [draft] = await draftsOf();
      const stored = storedPlanDraftSchema.parse(draft?.payload);
      expect(
        stored.days.filter((day) => !day.isRest).map((day) => day.dayOffset),
      ).toEqual([0, 2, 4, 7, 9, 11]);
      const diff = planDiffSchema.safeParse(draft?.diff);
      expect(diff.success && diff.data.days).toHaveLength(CYCLE_DAY_COUNT);
    },
  );
});

describe("a next cycle that includes an exercise pain was flagged on", () => {
  /** As many general warnings as a stored draft may hold. */
  const FULL_WARNINGS = Array.from(
    { length: MAX_PLAN_DRAFT_WARNINGS },
    (_unused, index) => `General planning note ${String(index + 1)}.`,
  );

  /** The same fake, its plan arriving with a full list of general warnings. */
  class FullWarningsGateway extends FakeGateway {
    override async generateWorkoutPlan(
      input: PlanGenerationInput,
    ): Promise<AiResult<PlanDraftPayload>> {
      const result = await super.generateWorkoutPlan(input);
      if (result.outcome !== "ok") return result;
      return { ...result, data: { ...result.data, warnings: FULL_WARNINGS } };
    }
  }

  /** The first exercise the user trained in the reviewed fortnight. */
  async function firstTrainedExercise(): Promise<string> {
    const [row] = await db
      .select({ exerciseId: exerciseLogs.exerciseId })
      .from(exerciseLogs)
      .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
      .where(eq(workoutSessions.userId, userId))
      .orderBy(asc(workoutSessions.startedAt), asc(exerciseLogs.position))
      .limit(1);
    if (!row) throw new Error("nothing was trained");
    return row.exerciseId;
  }

  /** Marks pain on every log of the exercise in this user's sessions. */
  async function flagPainOn(exerciseId: string): Promise<void> {
    await db
      .update(exerciseLogs)
      .set({ painFlag: true })
      .where(
        and(
          eq(exerciseLogs.exerciseId, exerciseId),
          inArray(
            exerciseLogs.sessionId,
            db
              .select({ id: workoutSessions.id })
              .from(workoutSessions)
              .where(eq(workoutSessions.userId, userId)),
          ),
        ),
      );
  }

  async function nameOf(exerciseId: string): Promise<string> {
    const [row] = await db
      .select({ name: exercises.name })
      .from(exercises)
      .where(eq(exercises.id, exerciseId));
    return row!.name;
  }

  async function storedPayloadOf(cycleId: string) {
    const [row] = await db
      .select({ payload: planDrafts.payload })
      .from(trainingCycles)
      .innerJoin(planDrafts, eq(planDrafts.id, trainingCycles.planDraftId))
      .where(eq(trainingCycles.id, cycleId));
    return storedPlanDraftSchema.parse(row?.payload);
  }

  const isPainWarning = (warning: string) => warning.startsWith("Pain was flagged");

  it("says so first in the model's plan, names the exercise and keeps it, and says nothing without a flag", async () => {
    await trainAndReview();
    bindGateway();

    const clean = await generateNextCycle(userId, previousCycleId);
    if (!clean.ok) throw new Error(`planning refused: ${clean.reason}`);
    expect(clean.source).toBe("ai");
    expect(clean.warnings.some(isPainWarning)).toBe(false);
    expect((await storedPayloadOf(clean.cycleId)).warnings.some(isPainWarning)).toBe(
      false,
    );

    const exerciseId = await firstTrainedExercise();
    await flagPainOn(exerciseId);
    const warned = await generateNextCycle(userId, previousCycleId, {
      regenerate: true,
    });
    if (!warned.ok) throw new Error(`planning refused: ${warned.reason}`);

    const expected = `Pain was flagged on ${await nameOf(exerciseId)} last time you trained it, and this plan still includes it. Check it before you approve.`;
    expect(warned.source).toBe("ai");
    expect(warned.warnings[0]).toBe(expected);
    const payload = await storedPayloadOf(warned.cycleId);
    expect(payload.warnings[0]).toBe(expected);
    expect(payload.warnings.filter(isPainWarning)).toHaveLength(1);
    expect((await planOf(warned.cycleId)).map((row) => row.exerciseId)).toContain(
      exerciseId,
    );

    // A plan already waiting is described from the stored draft, warning first.
    const waiting = await generateNextCycle(userId, previousCycleId);
    expect(waiting).toMatchObject({ ok: true, existing: true });
    expect(waiting.ok && waiting.warnings[0]).toBe(expected);
  });

  it("says so too when the engine's plan stands in for the model's", async () => {
    await trainAndReview();
    const exerciseId = await firstTrainedExercise();
    await flagPainOn(exerciseId);
    bindGateway("error");

    const outcome = await generateNextCycle(userId, previousCycleId);
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);

    expect(outcome.source).toBe("deterministic");
    expect(outcome.warnings[0]).toBe(
      `Pain was flagged on ${await nameOf(exerciseId)} last time you trained it, and this plan still includes it. Check it before you approve.`,
    );
    expect((await storedPayloadOf(outcome.cycleId)).warnings[0]).toBe(
      outcome.warnings[0],
    );
  });

  it("keeps it first in a full list of warnings, within the cap, and the plan still goes live", async () => {
    await trainAndReview();
    const exerciseId = await firstTrainedExercise();
    await flagPainOn(exerciseId);
    setAiGatewayForTests(new FullWarningsGateway({ runs: aiRunWriter }));

    const outcome = await generateNextCycle(userId, previousCycleId);
    if (!outcome.ok) throw new Error(`planning refused: ${outcome.reason}`);
    expect(outcome.source).toBe("ai");

    const payload = await storedPayloadOf(outcome.cycleId);
    expect(payload.warnings).toHaveLength(MAX_PLAN_DRAFT_WARNINGS);
    expect(payload.warnings[0]).toBe(
      `Pain was flagged on ${await nameOf(exerciseId)} last time you trained it, and this plan still includes it. Check it before you approve.`,
    );
    expect(payload.warnings.slice(1)).toEqual(
      FULL_WARNINGS.slice(0, MAX_PLAN_DRAFT_WARNINGS - 1),
    );

    await db
      .update(trainingCycles)
      .set({ status: "active" })
      .where(eq(trainingCycles.id, previousCycleId));
    const activated = await activateCycle(userId, outcome.cycleId);
    if (!activated.ok) throw new Error(`activation refused: ${activated.reason}`);
    expect((await cycleRow(outcome.cycleId)).status).toBe("active");
    expect((await draftsOf()).at(-1)?.status).toBe("approved");
  });
});
