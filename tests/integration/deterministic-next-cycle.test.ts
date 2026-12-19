import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, gte, inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { WEEK_DAY_COUNT } from "@/lib/cycles/plan-input";
import { resetAiGateway } from "@/server/ai/gateway";
import { db, pool } from "@/server/db/client";
import {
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
import { activateCycle } from "@/server/services/cycle-activation";
import { computeCycleReview } from "@/server/services/cycle-review";
import {
  createDeterministicNextCycle,
  nextCycleStart,
} from "@/server/services/deterministic-plan";
import { generateFirstCycle } from "@/server/services/first-cycle-generation";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import { sidesFor } from "@/lib/workouts/modality";
import type { ExerciseTargetSnapshot } from "@/domain/workouts/exercise-target-snapshot";
import { seedOwnedTreadmill } from "../fixtures/cardio-catalog";
import { seedShoulderAndTricepsLifts, splitWeekDays } from "../fixtures/group-lifts";
import {
  EQUIPMENT_ITEMS,
  resetCatalog,
  seedCatalog,
} from "../fixtures/exercise-catalog";
import {
  addDays,
  resetWorkouts,
  seedEarlierCompletedCycle,
} from "../fixtures/workout-plan";

/**
 * The loop that keeps training going: a fortnight ends, its review chooses one
 * move per exercise, and the next fortnight is built from those moves and
 * approved by hand.
 *
 * The previous cycle is generated rather than hand-seeded because the draft it
 * produces has to pass the same gates a generated plan does — it repeats the
 * old cycle's exercises, so those exercises must still be ones the user's
 * equipment, restrictions and schedule allow. Its window is then moved back a
 * whole fortnight, which closes it without shifting a single weekday.
 */

const signedInUser = { id: "", displayName: "Planner", isAdmin: false };
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () => Promise.resolve({ ok: true, user: signedInUser }),
}));

const planRoute =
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
  progressionStrategy: string;
};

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
      progressionStrategy: plannedExercises.progressionStrategy,
    })
    .from(plannedExercises)
    .innerJoin(workoutDays, eq(workoutDays.id, plannedExercises.workoutDayId))
    .innerJoin(exercises, eq(exercises.id, plannedExercises.exerciseId))
    .where(eq(workoutDays.cycleId, cycleId))
    .orderBy(asc(workoutDays.dayOffset), asc(plannedExercises.position));
}

async function daysOf(cycleId: string) {
  return db
    .select({
      dayOffset: workoutDays.dayOffset,
      isRest: workoutDays.isRest,
      name: workoutDays.name,
    })
    .from(workoutDays)
    .where(eq(workoutDays.cycleId, cycleId))
    .orderBy(asc(workoutDays.dayOffset));
}

async function cycleRow(cycleId: string) {
  const [row] = await db
    .select()
    .from(trainingCycles)
    .where(eq(trainingCycles.id, cycleId));
  return row!;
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
async function startDay(
  dayOffset: number,
  capture?: (
    row: PlannedRow,
    setLogs: readonly { setNumber: number; side?: "left" | "right" }[],
  ) => ExerciseTargetSnapshot | undefined,
): Promise<StartedDay> {
  const rows = (await planOf(previousCycleId)).filter(
    (row) => row.dayOffset === dayOffset,
  );
  if (rows.length === 0) throw new Error(`day ${dayOffset} plans no work`);

  const dayDate = addDays(previousStartsOn, dayOffset);
  const sessionId = uuidv7();
  const logs = rows.map((row) => {
    const setLogs = Array.from({ length: row.sets ?? 0 }, (_unused, index) =>
      sidesFor(row.laterality).map((side) => ({
        id: uuidv7(),
        setNumber: index + 1,
        ...(side === "both" ? {} : { side }),
      })),
    ).flat();
    const targetSnapshot = capture?.(row, setLogs);
    return {
      id: uuidv7(),
      plannedExerciseId: row.id,
      exerciseId: row.exerciseId,
      position: row.position,
      setLogs,
      ...(targetSnapshot === undefined ? {} : { targetSnapshot }),
    };
  });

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

/**
 * Ticks every set at the top of what the plan asked for, in the measurement
 * the exercise is logged in: a load and reps for weights, reps alone for
 * bodyweight work, seconds for a hold.
 */
async function tickEverySet(
  day: StartedDay,
  measure?: (row: PlannedRow) => Record<string, number> | undefined,
): Promise<void> {
  for (const [logIndex, log] of day.logs.entries()) {
    const row = day.rows[logIndex]!;
    const measured =
      measure?.(row) ??
      (row.modality === "isometric" || row.modality === "timed"
        ? { durationSeconds: row.targetDurationSeconds ?? 60 }
        : row.modality === "bodyweight"
          ? { reps: row.repMax ?? 12 }
          : { reps: row.repMax ?? 12, loadKg: Number(row.targetLoadKg ?? 60) });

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
}

async function finishDay(day: StartedDay): Promise<void> {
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

/** One finished workout of a day, every set at the top of its target. */
async function trainDay(dayOffset: number): Promise<void> {
  const day = await startDay(dayOffset);
  await tickEverySet(day);
  await finishDay(day);
}

/**
 * Leaves the cycle holding an assisted exercise on a rule that reads a maximum
 * in kilograms, the pairing a plan stored before the editor refused it can hold.
 */
async function storeAssistedOnTrainingMax(
  cycleId: string,
): Promise<{ exerciseId: string }> {
  const rows = await planOf(cycleId);
  const target = rows.find((row) => row.modality === "strength");
  if (!target) throw new Error("the plan has no strength exercise to make assisted");

  await db
    .update(exercises)
    .set({ assisted: true })
    .where(eq(exercises.id, target.exerciseId));
  await db
    .update(plannedExercises)
    .set({ progressionStrategy: "training_max" })
    .where(
      inArray(
        plannedExercises.id,
        rows.filter((row) => row.exerciseId === target.exerciseId).map((row) => row.id),
      ),
    );
  return { exerciseId: target.exerciseId };
}

/** The offsets the cycle plans work on, in order. */
async function workoutOffsets(): Promise<number[]> {
  return (await daysOf(previousCycleId))
    .filter((day) => !day.isRest)
    .map((day) => day.dayOffset);
}

/** Trains the cycle's first two workout days, then reviews the fortnight. */
async function trainAndReview(): Promise<string> {
  for (const dayOffset of (await workoutOffsets()).slice(0, 2)) {
    await trainDay(dayOffset);
  }

  const computed = await computeCycleReview(userId, previousCycleId);
  if (!computed.ok) throw new Error(`review refused: ${computed.reason}`);
  return computed.review.id;
}

beforeEach(async () => {
  resetRateLimits();
  resetAiGateway();
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await seedCatalog();

  userId = uuidv7();
  signedInUser.id = userId;
  await db.insert(users).values({
    id: userId,
    username: "deterministic-next-cycle-1",
    displayName: "Planner",
  });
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

  // A whole fortnight back, so the window is closed and every day still falls
  // on the weekday the plan was written for.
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

describe("the next cycle's start date", () => {
  it("follows the old cycle, and keeps its weekday when the review is late", () => {
    expect(nextCycleStart("2026-09-06", "2026-09-05")).toBe("2026-09-07");
    expect(nextCycleStart("2026-09-06", "2026-09-07")).toBe("2026-09-07");
    // Read late: training resumes today; the draft keeps the weekdays.
    expect(nextCycleStart("2026-09-06", "2026-09-11")).toBe("2026-09-11");
    expect(nextCycleStart("2026-09-06", "2026-09-14")).toBe("2026-09-14");
  });
});

describe("planning the next cycle from a review", () => {
  it("repeats the old fortnight with the targets the engine moved", async () => {
    /*
     * The workouts this suite logs carry no captured targets, so the review
     * judges each against the exercise's first-day plan, and a day filled to
     * fewer sets than that reads as a miss. A session wide enough to fill every
     * day alike keeps this test about which targets the engine moved.
     */
    await db.delete(trainingCycles).where(eq(trainingCycles.id, previousCycleId));
    await db
      .update(userProfiles)
      .set({ maxWorkoutMinutes: 120 })
      .where(eq(userProfiles.userId, userId));
    await seedReviewedCycle();

    const reviewId = await trainAndReview();

    const created = await createDeterministicNextCycle(userId, previousCycleId);
    if (!created.ok)
      throw new Error(`planning refused: ${created.reason} ${created.message ?? ""}`);
    expect(created.existing).toBe(false);

    const next = await cycleRow(created.cycleId);
    expect(next.status).toBe("draft");
    expect(next.source).toBe("deterministic");
    expect(next.previousCycleId).toBe(previousCycleId);
    expect(next.startsOn).toBe(addDays(previousEndsOn, 1));
    expect(next.endsOn).toBe(addDays(next.startsOn, 13));

    // The draft records which review chose its targets, and no model was asked.
    const [draft] = await db
      .select({
        id: planDrafts.id,
        status: planDrafts.status,
        aiRunId: planDrafts.aiRunId,
        cycleReviewId: planDrafts.cycleReviewId,
      })
      .from(planDrafts)
      .where(eq(planDrafts.id, next.planDraftId!));
    expect(draft?.status).toBe("draft");
    expect(draft?.aiRunId).toBeNull();
    expect(draft?.cycleReviewId).toBe(reviewId);

    // The shape carries over: same days, same rests, same exercises in order.
    const [oldDays, newDays] = await Promise.all([
      daysOf(previousCycleId),
      daysOf(created.cycleId),
    ]);
    expect(newDays.map((day) => [day.dayOffset, day.isRest])).toEqual(
      oldDays.map((day) => [day.dayOffset, day.isRest]),
    );

    const [oldPlan, newPlan] = await Promise.all([
      planOf(previousCycleId),
      planOf(created.cycleId),
    ]);
    expect(newPlan.map((row) => [row.dayOffset, row.position, row.exerciseId])).toEqual(
      oldPlan.map((row) => [row.dayOffset, row.position, row.exerciseId]),
    );
    // New rows, not the old ones re-parented: history stays attached to the
    // cycle it was logged against.
    expect(newPlan.filter((row) => oldPlan.some((old) => old.id === row.id))).toEqual(
      [],
    );

    /*
     * The first cycle named no weights — it had no history to read one off —
     * and every set of the two days trained was taken to the top of its range
     * at 60 kg. So the next cycle is the first plan in this user's history to
     * state a load, and it states one above what was lifted. An exercise
     * nobody trained still has nothing to read, a movement the body is the
     * load for never acquires a weight at all, and a main lift the user loads
     * set by set — manual progression — is held as it was written wherever
     * it appears.
     *
     * Trained is a property of the exercise, not of the day: the second week
     * repeats the first, and one exercise has one progression decision however
     * many days ask for it.
     */
    const trainedOffsets = new Set((await workoutOffsets()).slice(0, 2));
    const trained = new Set(
      oldPlan
        .filter((row) => trainedOffsets.has(row.dayOffset))
        .map((row) => row.exerciseId),
    );
    // One decision per exercise: an exercise that is a manual main lift on
    // any day is held on every day it appears.
    const heldByHand = new Set(
      oldPlan
        .filter((row) => row.progressionStrategy === "manual")
        .map((row) => row.exerciseId),
    );
    const oldAt = (row: PlannedRow) =>
      oldPlan.find(
        (candidate) =>
          candidate.dayOffset === row.dayOffset && candidate.position === row.position,
      );

    const heavier = newPlan.filter(
      (row) =>
        trained.has(row.exerciseId) &&
        row.modality === "strength" &&
        row.targetLoadKg !== null &&
        Number(row.targetLoadKg) > 60,
    );
    expect(heavier.length).toBeGreaterThan(0);

    for (const row of newPlan) {
      const old = oldAt(row);
      expect(old?.targetLoadKg).toBeNull();

      if (
        row.modality !== "strength" ||
        !trained.has(row.exerciseId) ||
        heldByHand.has(row.exerciseId)
      ) {
        expect(row.targetLoadKg).toBeNull();
        continue;
      }
      expect(Number(row.targetLoadKg)).toBeGreaterThan(60);
    }

    // Reps come back to the floor of the range when the weight goes up.
    for (const row of heavier) {
      const old = oldAt(row);
      expect(row.repMax).toBe(old?.repMax ?? null);
    }
  });

  it("keeps the two weeks identical when the fortnight it follows was one week", async () => {
    await trainAndReview();

    const created = await createDeterministicNextCycle(userId, previousCycleId);
    if (!created.ok)
      throw new Error(`planning refused: ${created.reason} ${created.message ?? ""}`);

    /*
     * A cycle is a week the app repeats, and the engine's rotation is the one
     * path that could quietly stop repeating it: it resolves a target per row,
     * and a row appears twice. So the fortnight it follows is checked to be one
     * week repeated, and then the fortnight it wrote is held to the same thing.
     */
    const weekShape = (rows: PlannedRow[], week: number) =>
      rows
        .filter(
          (row) =>
            row.dayOffset >= week * WEEK_DAY_COUNT &&
            row.dayOffset < (week + 1) * WEEK_DAY_COUNT,
        )
        .map((row) => [
          row.dayOffset - week * WEEK_DAY_COUNT,
          row.position,
          row.exerciseId,
          row.sets,
          row.repMax,
          row.targetLoadKg,
          row.targetDurationSeconds,
        ]);

    const previousPlan = await planOf(previousCycleId);
    expect(weekShape(previousPlan, 1)).toEqual(weekShape(previousPlan, 0));
    expect(weekShape(previousPlan, 0).length).toBeGreaterThan(0);

    const plan = await planOf(created.cycleId);
    expect(weekShape(plan, 1)).toEqual(weekShape(plan, 0));

    const days = await daysOf(created.cycleId);
    expect(
      days
        .filter((day) => day.dayOffset >= WEEK_DAY_COUNT)
        .map((day) => [day.dayOffset - WEEK_DAY_COUNT, day.isRest, day.name]),
    ).toEqual(
      days
        .filter((day) => day.dayOffset < WEEK_DAY_COUNT)
        .map((day) => [day.dayOffset, day.isRest, day.name]),
    );
  });

  it("hands back the draft it already planned instead of a second one", async () => {
    await trainAndReview();

    const first = await createDeterministicNextCycle(userId, previousCycleId);
    const second = await createDeterministicNextCycle(userId, previousCycleId);
    if (!first.ok || !second.ok) throw new Error("planning refused");

    expect(second).toEqual({ ok: true, cycleId: first.cycleId, existing: true });
    const drafts = await db
      .select({ id: trainingCycles.id })
      .from(trainingCycles)
      .where(eq(trainingCycles.status, "draft"));
    expect(drafts).toEqual([{ id: first.cycleId }]);
  });

  it("ends a day sooner rather than refusing it when the carried-over day now runs past the session", async () => {
    await trainAndReview();

    // The fortnight was planned for a longer session than the one the user now
    // has, which is what a plan written under a more generous estimate looks
    // like to the gates: every training day carries more than it can hold.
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

    const created = await createDeterministicNextCycle(userId, previousCycleId);
    if (!created.ok)
      throw new Error(`planning refused: ${created.reason} ${created.message ?? ""}`);

    const next = await db
      .select({ minutes: workoutDays.estimatedMinutes, isRest: workoutDays.isRest })
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, created.cycleId));
    for (const day of next.filter((entry) => !entry.isRest)) {
      expect(day.minutes).toBeLessThanOrEqual(SESSION);
    }

    const [oldPlan, newPlan] = await Promise.all([
      planOf(previousCycleId),
      planOf(created.cycleId),
    ]);
    expect(newPlan.length).toBeLessThan(oldPlan.length);

    const [cycle, draft] = await Promise.all([
      cycleRow(created.cycleId),
      db
        .select({ payload: planDrafts.payload })
        .from(trainingCycles)
        .innerJoin(planDrafts, eq(planDrafts.id, trainingCycles.planDraftId))
        .where(eq(trainingCycles.id, created.cycleId)),
    ]);
    expect(cycle.status).toBe("draft");
    expect(JSON.stringify(draft[0]?.payload)).toContain(
      `to fit your ${String(SESSION)} minutes`,
    );

    // The draft is one a person can approve: the gates run again there.
    const activated = await activateCycle(userId, created.cycleId);
    expect(activated.ok).toBe(true);
  });

  it("carries an assisted exercise stored on a maximum-based rule forward as manual, and approval accepts it", async () => {
    await trainAndReview();
    const stale = await storeAssistedOnTrainingMax(previousCycleId);

    const created = await createDeterministicNextCycle(userId, previousCycleId);
    if (!created.ok)
      throw new Error(`planning refused: ${created.reason} ${created.message ?? ""}`);

    const carried = (await planOf(created.cycleId)).filter(
      (row) => row.exerciseId === stale.exerciseId,
    );
    expect(carried.length).toBeGreaterThan(0);
    expect(carried.every((row) => row.progressionStrategy === "manual")).toBe(true);

    const activated = await activateCycle(userId, created.cycleId);
    expect(activated.ok).toBe(true);
  });

  it("approves a draft stored before the pairing was refused, and reads its row as manual", async () => {
    await trainAndReview();
    const created = await createDeterministicNextCycle(userId, previousCycleId);
    if (!created.ok)
      throw new Error(`planning refused: ${created.reason} ${created.message ?? ""}`);

    // The draft as an older build stored it: an assisted exercise on a rule
    // that reads a maximum in kilograms.
    const stale = await storeAssistedOnTrainingMax(created.cycleId);

    const activated = await activateCycle(userId, created.cycleId);
    expect(activated.ok).toBe(true);

    const stored = (await planOf(created.cycleId)).filter(
      (row) => row.exerciseId === stale.exerciseId,
    );
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.every((row) => row.progressionStrategy === "manual")).toBe(true);
  });

  it("refuses without a review, and while one is stale", async () => {
    expect(await createDeterministicNextCycle(userId, previousCycleId)).toEqual({
      ok: false,
      reason: "no_review",
    });

    const offsets = await workoutOffsets();
    await trainDay(offsets[0]!);

    // A workout still open when the review was computed, drained afterwards.
    const late = await startDay(offsets[1]!);
    await tickEverySet(late);

    // An hour ago, but never before today's UTC midnight: the window closed at
    // the end of yesterday, and a review computed inside it is refused as open.
    const computed = await computeCycleReview(
      userId,
      previousCycleId,
      new Date(Math.max(Date.now() - 3_600_000, Date.parse(`${TODAY}T00:00:00.000Z`))),
    );
    if (!computed.ok) throw new Error(`review refused: ${computed.reason}`);

    const finished = await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "finish_session",
        entityId: late.sessionId,
        payload: { completedAt: new Date().toISOString() },
      },
    });
    if (finished.status === "rejected")
      throw new Error(`finish refused: ${finished.message}`);

    expect(await createDeterministicNextCycle(userId, previousCycleId)).toEqual({
      ok: false,
      reason: "stale_review",
    });

    // Recomputed, and the plan can be built from numbers that read the whole log.
    const refreshed = await computeCycleReview(userId, previousCycleId);
    if (!refreshed.ok) throw new Error(`recompute refused: ${refreshed.reason}`);
    const created = await createDeterministicNextCycle(userId, previousCycleId);
    expect(created.ok).toBe(true);
  });

  it("refuses while another plan is waiting or another cycle is live", async () => {
    await trainAndReview();

    const other = uuidv7();
    await db.insert(trainingCycles).values({
      id: other,
      userId,
      status: "draft",
      startsOn: TODAY,
      endsOn: addDays(TODAY, 13),
      goal: "A plan of their own",
      source: "manual",
    });
    expect(await createDeterministicNextCycle(userId, previousCycleId)).toEqual({
      ok: false,
      reason: "draft_exists",
    });

    await db
      .update(trainingCycles)
      .set({ status: "active" })
      .where(eq(trainingCycles.id, other));
    expect(await createDeterministicNextCycle(userId, previousCycleId)).toEqual({
      ok: false,
      reason: "already_active",
    });
  });
});

/** The exercises the plan carries on more than one day, with each day's set count. */
function setsByDay(plan: readonly PlannedRow[]): Map<string, number[]> {
  const byExercise = new Map<string, number[]>();
  for (const row of plan) {
    byExercise.set(row.exerciseId, [
      ...(byExercise.get(row.exerciseId) ?? []),
      row.sets ?? 0,
    ]);
  }
  return new Map([...byExercise].filter(([, counts]) => counts.length > 1));
}

describe("an exercise filled to different set counts on different days", () => {
  it("keeps each day's own count when the review holds it, and approval accepts that", async () => {
    // A session length whose fill leaves some days room for a fifth set and
    // others not, so one exercise carries two counts. The suite's own length
    // fills every day to the same four sets, which proves nothing about a count
    // held day by day.
    await db.delete(trainingCycles).where(eq(trainingCycles.id, previousCycleId));
    await db
      .update(userProfiles)
      .set({ maxWorkoutMinutes: 70 })
      .where(eq(userProfiles.userId, userId));
    await seedReviewedCycle();

    // The fixture is only worth anything while the fill really does give one
    // exercise two different counts.
    const before = setsByDay(await planOf(previousCycleId));
    const uneven = [...before].filter(([, counts]) => new Set(counts).size > 1);
    expect(uneven.length).toBeGreaterThan(0);

    await trainAndReview();
    const created = await createDeterministicNextCycle(userId, previousCycleId);
    if (!created.ok) throw new Error(`planning refused: ${created.reason}`);

    // The exercises the review held keep every day's own count: a count is
    // never one number per exercise handed to each of its days.
    const after = setsByDay(await planOf(created.cycleId));
    const kept = uneven.filter(
      ([exerciseId, counts]) => after.get(exerciseId)?.join() === counts.join(),
    );
    expect(kept.length).toBeGreaterThan(0);

    const activated = await activateCycle(userId, created.cycleId);
    expect(activated.ok ? "ok" : activated.reason).toBe("ok");
  });
});

describe("a hold done with more weight", () => {
  /** What the workout froze for a hold: one time for every set and side it logs. */
  const holdTarget =
    (seconds: number) =>
    (
      row: PlannedRow,
      setLogs: readonly { setNumber: number; side?: "left" | "right" }[],
    ): ExerciseTargetSnapshot => ({
      version: 1,
      exerciseId: row.exerciseId,
      plannedExerciseId: row.id,
      modality: "isometric",
      manual: false,
      reason: null,
      previousSessionId: null,
      sets: setLogs.map((set) => ({
        setNumber: set.setNumber,
        side: set.side ?? "both",
        isWarmup: false,
        values: {
          loadKg: null,
          addedLoadKg: null,
          assistedLoadKg: null,
          reps: null,
          durationSeconds: seconds,
          distanceM: null,
          speedKmh: null,
          inclinePct: null,
          rir: null,
          rpe: null,
        },
        sources: {
          loadKg: "unknown",
          addedLoadKg: "unknown",
          assistedLoadKg: "unknown",
          reps: "unknown",
          durationSeconds: "plan",
          distanceM: "unknown",
          speedKmh: "unknown",
          inclinePct: "unknown",
          rir: "unknown",
          rpe: "unknown",
        },
      })),
    });

  /**
   * The exercise the hold is: an isometric one the plan already trains on its
   * first workout day, else that day's first exercise made into one. Every row
   * of it asks for 60 s, which is the ceiling a hold grows to.
   */
  async function holdOnFirstDay(): Promise<{ exerciseId: string; dayOffset: number }> {
    const dayOffset = (await workoutOffsets())[0]!;
    const plan = await planOf(previousCycleId);
    const onDay = plan.filter((row) => row.dayOffset === dayOffset);
    const chosen =
      onDay.find((row) => row.modality === "isometric") ??
      onDay.find((row) => row.progressionStrategy !== "manual");
    if (!chosen)
      throw new Error("the first workout day plans nothing to make a hold of");

    await db
      .update(exercises)
      .set({ modality: "isometric" })
      .where(eq(exercises.id, chosen.exerciseId));
    await db
      .update(plannedExercises)
      .set({
        repMin: null,
        repMax: null,
        targetLoadKg: null,
        targetRir: null,
        targetRpe: null,
        plannedSets: null,
        targetDurationSeconds: 60,
        progressionStrategy: "time_progression",
      })
      .where(
        inArray(
          plannedExercises.id,
          plan
            .filter((row) => row.exerciseId === chosen.exerciseId)
            .map((row) => row.id),
        ),
      );
    return { exerciseId: chosen.exerciseId, dayOffset };
  }

  it("rebuilds the time through the review, the next cycle's plan and its approval", async () => {
    const hold = await holdOnFirstDay();
    const isHold = (row: PlannedRow) => row.exerciseId === hold.exerciseId;
    const capture = (
      row: PlannedRow,
      setLogs: Parameters<ReturnType<typeof holdTarget>>[1],
    ) => (isHold(row) ? holdTarget(60)(row, setLogs) : undefined);

    // A minute unweighted, then the same day a week on at +10 kg for 42 s.
    const first = await startDay(hold.dayOffset, capture);
    await tickEverySet(first);
    await finishDay(first);
    const heavier = await startDay(hold.dayOffset + WEEK_DAY_COUNT, capture);
    await tickEverySet(heavier, (row) =>
      isHold(row) ? { durationSeconds: 42, addedLoadKg: 10 } : undefined,
    );
    await finishDay(heavier);

    const computed = await computeCycleReview(userId, previousCycleId);
    if (!computed.ok) throw new Error(`review refused: ${computed.reason}`);
    const keep = computed.review.actions.find(
      (action) => action.exerciseId === hold.exerciseId && action.action === "keep",
    );
    expect(keep).toMatchObject({
      blocked: false,
      reasonCode: "no_change_needed",
      proposed: { targetDurationSeconds: 40 },
    });
    expect(keep?.explanation).not.toMatch(/short|deload|backing off|lighter/i);
    const moves = computed.review.actions.filter(
      (action) =>
        action.exerciseId === hold.exerciseId &&
        !action.blocked &&
        ["decrease_weight", "increase_repetitions", "decrease_sets"].includes(
          action.action,
        ),
    );
    expect(moves).toEqual([]);

    const created = await createDeterministicNextCycle(userId, previousCycleId);
    if (!created.ok)
      throw new Error(`planning refused: ${created.reason} ${created.message ?? ""}`);
    const planned = (await planOf(created.cycleId)).filter(isHold);
    expect(planned.length).toBeGreaterThan(0);
    expect(planned.map((row) => row.targetDurationSeconds)).toEqual(
      planned.map(() => 40),
    );

    const activated = await activateCycle(userId, created.cycleId);
    expect(activated.ok ? "ok" : activated.reason).toBe("ok");
    expect(
      (await planOf(created.cycleId))
        .filter(isHold)
        .map((row) => row.targetDurationSeconds),
    ).toEqual(planned.map(() => 40));
  });
});

describe("a fortnight whose push days missed shoulders and triceps", () => {
  it("is repeated with a note about it rather than refused, and approval accepts it", async () => {
    // Planned with the two lifts in the pool, then trained as written down
    // without them: a fortnight a user may have edited, or a plan from before
    // a push day was held to its muscle groups.
    await db.delete(trainingCycles).where(eq(trainingCycles.id, previousCycleId));
    const { pressId, extensionId } = await seedShoulderAndTricepsLifts();
    // Five days a week, a push, pull and legs week: the only kind the gate checks.
    await db
      .update(userProfiles)
      .set({ availableDays: splitWeekDays(startsOnWeekday) })
      .where(eq(userProfiles.userId, userId));
    await seedReviewedCycle();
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
    const created = await createDeterministicNextCycle(userId, previousCycleId);
    if (!created.ok)
      throw new Error(`planning refused: ${created.reason} ${created.message ?? ""}`);

    const next = await cycleRow(created.cycleId);
    const [draft] = await db
      .select({ payload: planDrafts.payload })
      .from(planDrafts)
      .where(eq(planDrafts.id, next.planDraftId!));
    const warnings = (draft?.payload as { warnings: string[] }).warnings;
    expect(warnings.some((text) => text.includes("is a push day with no"))).toBe(true);

    const activated = await activateCycle(userId, created.cycleId);
    expect(activated.ok ? "ok" : activated.reason).toBe("ok");
  });
});

describe("activating the cycle that follows another", () => {
  it("ends the fortnight it succeeds and goes live in its place", async () => {
    await trainAndReview();
    const created = await createDeterministicNextCycle(userId, previousCycleId);
    if (!created.ok) throw new Error(`planning refused: ${created.reason}`);

    // The review already completed the old cycle; put it back to live to prove
    // activation closes it rather than relying on that having happened.
    await db
      .update(trainingCycles)
      .set({ status: "active" })
      .where(eq(trainingCycles.id, previousCycleId));
    const before = await cycleRow(previousCycleId);

    const activated = await activateCycle(userId, created.cycleId);
    if (!activated.ok) throw new Error(`activation refused: ${activated.reason}`);

    const previous = await cycleRow(previousCycleId);
    const next = await cycleRow(created.cycleId);
    expect(previous.status).toBe("completed");
    expect(previous.revision).toBe(before.revision + 1);
    expect(next.status).toBe("active");
    expect(next.approvedAt).not.toBeNull();

    const [draft] = await db
      .select({ status: planDrafts.status, decidedAt: planDrafts.decidedAt })
      .from(planDrafts)
      .where(eq(planDrafts.id, next.planDraftId!));
    expect(draft?.status).toBe("approved");
    expect(draft?.decidedAt).not.toBeNull();
  });

  it("adds the cardio block once the user turns it on, and approval accepts it", async () => {
    const { exerciseId: treadmillId } = await seedOwnedTreadmill(userId);
    await db
      .update(userProfiles)
      .set({ includeCardio: true })
      .where(eq(userProfiles.userId, userId));
    await trainAndReview();

    const created = await createDeterministicNextCycle(userId, previousCycleId);
    if (!created.ok) throw new Error(`planning refused: ${created.reason}`);

    // The fixture catalog trains no squat or hinge, so no day is a leg day.
    const plan = await planOf(created.cycleId);
    const trainingDays = new Set(plan.map((row) => row.dayOffset));
    const cardio = plan.filter((row) => row.exerciseId === treadmillId);
    expect(cardio.map((row) => row.dayOffset).sort((a, b) => a - b)).toEqual(
      [...trainingDays].sort((a, b) => a - b),
    );
    for (const row of cardio) {
      expect(row).toMatchObject({ sets: 1, targetDurationSeconds: 1800 });
    }

    await db
      .update(trainingCycles)
      .set({ status: "active" })
      .where(eq(trainingCycles.id, previousCycleId));
    const activated = await activateCycle(userId, created.cycleId);
    if (!activated.ok) throw new Error(`activation refused: ${activated.reason}`);
  });

  it("refuses while the fortnight it succeeds is still running", async () => {
    await trainAndReview();
    const created = await createDeterministicNextCycle(userId, previousCycleId);
    if (!created.ok) throw new Error(`planning refused: ${created.reason}`);

    // Live again and not yet over: starting the next cycle now would leave the
    // user with two live plans, and the honest answer is that one is running.
    await db
      .update(trainingCycles)
      .set({ status: "active", endsOn: addDays(TODAY, 3) })
      .where(eq(trainingCycles.id, previousCycleId));

    expect(await activateCycle(userId, created.cycleId)).toEqual({
      ok: false,
      reason: "already_active",
    });
    expect((await cycleRow(previousCycleId)).status).toBe("active");
    expect((await cycleRow(created.cycleId)).status).toBe("draft");
  });
});

describe("the deterministic plan endpoint", () => {
  const params = (cycleId: string) => ({ params: Promise.resolve({ cycleId }) });
  const url = (cycleId: string) =>
    `http://localhost/api/cycles/${cycleId}/review/deterministic-plan`;

  it("plans once, then reports the plan already waiting", async () => {
    await trainAndReview();

    const first = await planRoute.POST(
      new Request(url(previousCycleId), { method: "POST" }),
      params(previousCycleId),
    );
    expect(first.status).toBe(200);
    const created = (await first.json()) as { cycleId: string; existing: boolean };
    expect(created.existing).toBe(false);

    const second = await planRoute.POST(
      new Request(url(previousCycleId), { method: "POST" }),
      params(previousCycleId),
    );
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ cycleId: created.cycleId, existing: true });
  });

  it("answers 409 for a cycle nobody has reviewed and 404 for an unknown one", async () => {
    const unreviewed = await planRoute.POST(
      new Request(url(previousCycleId), { method: "POST" }),
      params(previousCycleId),
    );
    expect(unreviewed.status).toBe(409);
    expect(await unreviewed.json()).toMatchObject({ error: { code: "conflict" } });

    const unknown = uuidv7();
    const missing = await planRoute.POST(
      new Request(url(unknown), { method: "POST" }),
      params(unknown),
    );
    expect(missing.status).toBe(404);

    const nonsense = await planRoute.POST(
      new Request(url("not-a-cycle"), { method: "POST" }),
      params("not-a-cycle"),
    );
    expect(nonsense.status).toBe(404);
  });
});

describe("the fortnight after a first cycle of another length", () => {
  /*
   * A first cycle runs to the first Sunday at least 13 days out, so the one
   * after it starts on a Monday. The clock is pinned (dates only, so the
   * database driver's timers still run) to dates before the real today, which
   * keeps every row the database stamps itself later than what it describes.
   * Both first cycles end on Sunday 2026-09-06; the review is read the Monday
   * after.
   */
  const REVIEW_DAY = "2026-09-07";
  const MONDAY_WEDNESDAY_FRIDAY = [1, 3, 5];

  const weekdayOf = (date: string) => new Date(`${date}T00:00:00.000Z`).getUTCDay();

  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * Replaces the suite's cycle with a first cycle generated on `startsOn`.
   * `cutToDays` stores it shorter than the rule gives, the way a first cycle
   * written under the earlier nearest-Sunday rule is: the plan keeps its real
   * rows and its end date moves in.
   */
  async function firstCycleFrom(startsOn: string, cutToDays?: number): Promise<void> {
    await resetWorkouts();
    await equip(
      EQUIPMENT_ITEMS[0].slug,
      EQUIPMENT_ITEMS[1].slug,
      EQUIPMENT_ITEMS[2].slug,
    );
    await db
      .update(userProfiles)
      .set({ availableDays: MONDAY_WEDNESDAY_FRIDAY })
      .where(eq(userProfiles.userId, userId));

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(`${startsOn}T12:00:00.000Z`));
    const generated = await generateFirstCycle(userId);
    if (!generated.ok) throw new Error(`generation refused: ${generated.reason}`);
    if (cutToDays !== undefined) {
      await db
        .delete(workoutDays)
        .where(
          and(
            eq(workoutDays.cycleId, generated.cycleId),
            gte(workoutDays.dayOffset, cutToDays),
          ),
        );
      await db
        .update(trainingCycles)
        .set({ endsOn: addDays(startsOn, cutToDays - 1) })
        .where(eq(trainingCycles.id, generated.cycleId));
    }
    const activated = await activateCycle(userId, generated.cycleId);
    if (!activated.ok) throw new Error(`activation refused: ${activated.reason}`);

    const cycle = await cycleRow(generated.cycleId);
    previousCycleId = cycle.id;
    previousStartsOn = cycle.startsOn;
    previousEndsOn = cycle.endsOn;
    vi.setSystemTime(new Date(`${REVIEW_DAY}T12:00:00.000Z`));
  }

  it.each([
    { weekday: "Tuesday", startsOn: "2026-08-25", length: 13 },
    { weekday: "Wednesday", startsOn: "2026-08-19", length: 19 },
    { weekday: "Thursday", startsOn: "2026-08-20", length: 18 },
    { weekday: "Friday", startsOn: "2026-08-21", length: 17 },
  ])(
    "plans fourteen days from the Monday after a $weekday start's $length-day cycle",
    async ({ startsOn, length }) => {
      await firstCycleFrom(startsOn);
      const oldDays = await daysOf(previousCycleId);
      expect(oldDays).toHaveLength(length);
      expect(previousEndsOn).toBe("2026-09-06");

      await trainAndReview();
      const created = await createDeterministicNextCycle(userId, previousCycleId);
      if (!created.ok)
        throw new Error(`planning refused: ${created.reason} ${created.message ?? ""}`);

      const next = await cycleRow(created.cycleId);
      expect(next.startsOn).toBe(REVIEW_DAY);
      expect(next.endsOn).toBe(addDays(REVIEW_DAY, 13));

      // Each date carries the day the first cycle planned for its weekday.
      const nameByWeekday = new Map(
        oldDays.map((day) => [
          weekdayOf(addDays(previousStartsOn, day.dayOffset)),
          [day.isRest, day.name] as const,
        ]),
      );
      const newDays = await daysOf(created.cycleId);
      expect(newDays.map((day) => day.dayOffset)).toEqual([
        0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13,
      ]);
      expect(newDays.map((day) => [day.isRest, day.name])).toEqual(
        newDays.map((day) => [
          ...nameByWeekday.get(weekdayOf(addDays(REVIEW_DAY, day.dayOffset)))!,
        ]),
      );
      expect(
        newDays
          .filter((day) => !day.isRest)
          .map((day) => weekdayOf(addDays(REVIEW_DAY, day.dayOffset))),
      ).toEqual([1, 3, 5, 1, 3, 5]);

      // The gates activation re-runs read the same window the draft was built from.
      const activated = await activateCycle(userId, created.cycleId);
      expect(activated.ok ? "ok" : activated.reason).toBe("ok");
    },
  );

  it("plans fourteen days from the Monday after a stored 11-day Thursday first cycle", async () => {
    // Thursday 2026-08-27 through Sunday 2026-09-06: what the earlier rule gave.
    await firstCycleFrom("2026-08-27", 11);
    expect(await daysOf(previousCycleId)).toHaveLength(11);
    expect(previousEndsOn).toBe("2026-09-06");

    await trainAndReview();
    const created = await createDeterministicNextCycle(userId, previousCycleId);
    if (!created.ok)
      throw new Error(`planning refused: ${created.reason} ${created.message ?? ""}`);

    const next = await cycleRow(created.cycleId);
    expect(next.startsOn).toBe(REVIEW_DAY);
    expect(weekdayOf(next.startsOn)).toBe(1);
    expect(next.endsOn).toBe(addDays(REVIEW_DAY, 13));
    expect(await daysOf(created.cycleId)).toHaveLength(14);

    const activated = await activateCycle(userId, created.cycleId);
    expect(activated.ok ? "ok" : activated.reason).toBe("ok");
  });
});
