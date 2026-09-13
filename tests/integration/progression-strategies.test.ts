import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  estimated1rms,
  exercises,
  plannedExercises,
  userProfiles,
  users,
} from "@/server/db/schema";
import { modalityCarriesLoadedReps } from "@/domain/progression/strategy-map";
import { findEditableCycle } from "@/server/repositories/cycle-editor";
import { computeCycleReview } from "@/server/services/cycle-review";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import {
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import {
  addDays,
  buildStartSession,
  plannedForDay,
  resetWorkouts,
  seedPlan,
  type SeededPlan,
  type SeededPlannedExercise,
} from "../fixtures/workout-plan";

/**
 * A percentage rule against real Postgres.
 *
 * The engine's arithmetic is pinned in the unit suites. What only a database
 * can show is the crossing: that `planned_exercises.training_max_kg` and the
 * best row in `estimated_1rms` reach a pure function that cannot read either,
 * and that the review's own action is derived from them rather than from the
 * weight the plan happened to state.
 */

const signedInUser = { id: "", displayName: "Percentages", isAdmin: false };
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () => Promise.resolve({ ok: true, user: signedInUser }),
}));

const TODAY = new Date().toISOString().slice(0, 10);
/** A fortnight that closed a week ago, so the review is computable. */
const STARTS_ON = addDays(TODAY, -20);

/** The plan's stated weight, which a percentage rule must not read. */
const PLANNED_LOAD_KG = 60;
/** What the two logged sessions were actually taken at. */
const LOGGED_LOAD_KG = 90;
const TRAINING_MAX_KG = 100;
/** 90 % of the training max: what the rule works at before it moves. */
const WORK_LOAD_KG = 90;

let catalog: SeededCatalog;
let userId: string;
let plan: SeededPlan;
/** The one exercise both logged days train, on a training-max rule. */
let target: SeededPlannedExercise;

beforeEach(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  userId = uuidv7();
  signedInUser.id = userId;
  await db.insert(users).values({
    id: userId,
    username: "progression-strategies-1",
    displayName: "Percentages",
  });
  await db
    .insert(userProfiles)
    .values({ userId, timezone: "UTC", unitSystem: "metric" });

  plan = await seedPlan({ userId, catalog, startsOn: STARTS_ON });
  target = await onTrainingMax();
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

/** The strength exercise a training day opens with; the fixture puts it first. */
function strengthOn(seeded: SeededPlan, dayOffset: number): SeededPlannedExercise {
  const planned = plannedForDay(seeded, dayOffset)[0];
  if (!planned || planned.modality !== "strength") {
    throw new Error(`fixture day ${dayOffset} does not open with a strength exercise`);
  }
  return planned;
}

/**
 * Puts the same barbell exercise on both logged days, on a training-max rule
 * asking for five reps.
 *
 * The fixture walks the catalog so no two slots share an exercise; a
 * percentage rule needs two sessions of ONE exercise, so the second day is
 * pointed at the first day's.
 */
async function onTrainingMax(): Promise<SeededPlannedExercise> {
  const first = strengthOn(plan, 0);
  const second = strengthOn(plan, 2);

  for (const row of [first, second]) {
    row.exerciseId = first.exerciseId;
    row.repMin = 5;
    row.repMax = 5;
    row.laterality = "bilateral";
    await db
      .update(plannedExercises)
      .set({
        exerciseId: first.exerciseId,
        repMin: 5,
        repMax: 5,
        progressionStrategy: "training_max",
        trainingMaxKg: TRAINING_MAX_KG.toFixed(2),
      })
      .where(eq(plannedExercises.id, row.id));
  }

  // One set row per set, so the rep lists below read per set.
  await db
    .update(exercises)
    .set({ laterality: "bilateral" })
    .where(inArray(exercises.id, [first.exerciseId]));

  return first;
}

/** Starts the day's workout, ticks the target's sets, and finishes it. */
async function logSession(dayOffset: number, loadKg: number): Promise<void> {
  const dayDate = addDays(STARTS_ON, dayOffset);
  const start = buildStartSession({
    plan,
    dayOffset,
    startedAt: `${dayDate}T17:00:00.000Z`,
  });
  const started = await applyWorkoutOperation({ userId, operation: start });
  if (started.status === "rejected")
    throw new Error(`start refused: ${started.message}`);

  const log = start.payload.exerciseLogs.find(
    (candidate) =>
      candidate.plannedExerciseId === plannedForDay(plan, dayOffset)[0]?.id,
  );
  if (!log) throw new Error("fixture produced no log for the target exercise");

  for (const [index, set] of log.setLogs.entries()) {
    const completed = await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "complete_set",
        entityId: set.id,
        payload: {
          completedAt: `${dayDate}T17:${String(10 + index).padStart(2, "0")}:00.000Z`,
          reps: 5,
          loadKg,
        },
      },
    });
    if (completed.status === "rejected")
      throw new Error(`set refused: ${completed.message}`);
  }

  const finished = await applyWorkoutOperation({
    userId,
    operation: {
      operationId: uuidv7(),
      kind: "finish_session",
      entityId: start.entityId,
      payload: { completedAt: `${dayDate}T18:00:00.000Z` },
    },
  });
  if (finished.status === "rejected")
    throw new Error(`finish refused: ${finished.message}`);
}

/** Both logged days taken cleanly at the rule's working weight. */
async function logTwoCleanSessions(): Promise<void> {
  await logSession(0, LOGGED_LOAD_KG);
  await logSession(2, LOGGED_LOAD_KG);
}

type Bundle = { targetLoad: number | null; repMin: number | null };

async function reviewOfTheCycle() {
  const computed = await computeCycleReview(userId, plan.cycleId);
  if (!computed.ok) throw new Error(`review refused: ${computed.reason}`);
  return computed.review;
}

describe("a training-max rule through a review", () => {
  it("prescribes off the stated training max, not off the planned weight", async () => {
    await logTwoCleanSessions();
    const review = await reviewOfTheCycle();

    const metrics = review.metrics.exercises.find(
      (exercise) => exercise.exerciseId === target.exerciseId,
    );
    // Two clean sessions at the working weight: the rule moves the weight, and
    // the envelope and the action have to agree about that.
    expect(metrics?.sessions).toBe(2);
    expect(metrics?.status).toBe("up");

    const heavier = review.actions.find(
      (action) =>
        action.exerciseId === target.exerciseId && action.action === "increase_weight",
    );
    expect(heavier?.blocked).toBe(false);
    expect(heavier?.reasonCode).toBe("every_set_hit");

    const current = heavier?.current as Bundle | undefined;
    const proposed = heavier?.proposed as Bundle | undefined;
    // The plan still says 60 kg. The offer is a step past 90 % of the training
    // max, which is the only place a number that size can have come from.
    expect(current?.targetLoad).toBe(PLANNED_LOAD_KG);
    expect(proposed?.targetLoad).toBeGreaterThan(WORK_LOAD_KG);
    expect(proposed?.targetLoad).toBeLessThanOrEqual(WORK_LOAD_KG + 5);
    expect(proposed?.repMin).toBe(5);
  });

  it("falls back to the best stored estimate when the plan states no max", async () => {
    await logTwoCleanSessions();
    await db
      .update(plannedExercises)
      .set({ trainingMaxKg: null })
      .where(eq(plannedExercises.id, target.id));

    // The log wrote the estimate the fallback reads: five reps at 90 kg is
    // worth more than 90 kg, so the offer stays well above the planned weight.
    const estimates = await db
      .select({ valueKg: estimated1rms.valueKg })
      .from(estimated1rms)
      .where(eq(estimated1rms.exerciseId, target.exerciseId));
    expect(estimates.length).toBeGreaterThan(0);

    const review = await reviewOfTheCycle();
    const heavier = review.actions.find(
      (action) =>
        action.exerciseId === target.exerciseId && action.action === "increase_weight",
    );
    const proposed = heavier?.proposed as Bundle | undefined;

    expect(heavier?.blocked).toBe(false);
    expect(proposed?.targetLoad).toBeGreaterThan(PLANNED_LOAD_KG);
  });

  it("hands the builder each row's modality beside its training max", async () => {
    const cycle = await findEditableCycle(userId, plan.cycleId);
    const rows = (cycle?.days ?? []).flatMap((day) => day.exercises);

    const loaded = rows.find((exercise) => exercise.id === target.id);
    expect(loaded?.modality).toBe("strength");
    expect(loaded?.trainingMaxKg).toBe(TRAINING_MAX_KG);

    // And a row the logger shows no weight box for arrives as itself, which is
    // what lets the builder withhold the rules it could never carry — a plan
    // that reaches activation with one is refused there instead.
    const unloaded = rows.find(
      (exercise) => exercise.modality != null && exercise.modality !== "strength",
    );
    expect(unloaded).toBeDefined();
    expect(modalityCarriesLoadedReps(unloaded?.modality ?? "strength")).toBe(false);
  });

  it("offers no percentage of a maximum nobody has recorded", async () => {
    await logTwoCleanSessions();
    await db
      .update(plannedExercises)
      .set({ progressionStrategy: "percentage_based", trainingMaxKg: null })
      .where(eq(plannedExercises.id, target.id));
    await db.delete(estimated1rms).where(eq(estimated1rms.userId, userId));

    const review = await reviewOfTheCycle();
    const forTarget = review.actions.filter(
      (action) => action.exerciseId === target.exerciseId,
    );
    const heavier = forTarget.find((action) => action.action === "increase_weight");

    // No reference, so the engine names no weight and the review says so
    // rather than offering a number it made up.
    expect(heavier?.blocked).toBe(true);
    expect(forTarget.every((action) => action.explanation.length > 0)).toBe(true);
  });
});
