import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import {
  refreshProposalSchema,
  reviewMetricsSchema,
  REVIEW_METRICS_SCHEMA_VERSION,
} from "@/lib/reviews/contract";
import {
  selectTimeBudgetVariant,
  type TimeBudgetSelection,
} from "@/domain/workouts/time-budget-variant";
import {
  materializeFreestyleSession,
  materializeSession,
} from "@/lib/workouts/materialize-session";
import { workoutOperationSchema } from "@/lib/workouts/operations";
import { workoutSnapshotSchema } from "@/lib/workouts/snapshot";
import { readPreparationFacts } from "@/lib/workouts/workout-preparation";
import { db, pool } from "@/server/db/client";
import {
  allowedActions,
  cycleReviews,
  equipment,
  exerciseMovementPatterns,
  exercises,
  movementPatterns,
  personalRecords,
  plannedExercises,
  trainingCycles,
  userEquipment,
  userExercisePreferences,
  userProfiles,
  users,
} from "@/server/db/schema";
import { resetRateLimits } from "@/server/http/rate-limit";
import {
  computeCycleReview,
  readCycleReview,
  readCycleReviewState,
  reviewEligibility,
} from "@/server/services/cycle-review";
import { findReviewEvidence } from "@/server/repositories/reviews";
import { setFlags } from "@/server/repositories/user-exercise-preferences";
import { loadPlanningContext } from "@/server/services/planning-context";
import { getWorkoutSnapshot } from "@/server/services/workout-snapshot";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import {
  EQUIPMENT_ITEMS,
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
 * Reviewing a finished fortnight against real Postgres.
 *
 * What no unit test can reach is the crossing: that the rows a cycle actually
 * has produce the numbers the pure functions computed, that asking for the
 * review is what closes the cycle, and that the stored review and the view the
 * client reads say the same thing. The engine's own arithmetic is pinned in the
 * unit suites; here the claims are about the IO around it.
 *
 * Dates are relative to today because a review is only computable once the
 * window has closed, and the timezone is UTC so a local date is a UTC date.
 */

const signedInUser = { id: "", displayName: "Reviewer", isAdmin: false };
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () => Promise.resolve({ ok: true, user: signedInUser }),
}));

const reviewRoute = await import("@/app/api/cycles/[cycleId]/review/route");

const TODAY = new Date().toISOString().slice(0, 10);
/** A window that closed a week ago: reviewable, with room for a later log. */
const STARTS_ON = addDays(TODAY, -20);
const ENDS_ON = addDays(STARTS_ON, 13);

let catalog: SeededCatalog;
let userId: string;
let plan: SeededPlan;
/** The exercise every assertion about progression is about. */
let target: SeededPlannedExercise;

beforeEach(async () => {
  resetRateLimits();
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  userId = uuidv7();
  signedInUser.id = userId;
  await db
    .insert(users)
    .values({ id: userId, username: "cycle-review-1", displayName: "Reviewer" });
  await db.insert(userProfiles).values({
    userId,
    timezone: "UTC",
    unitSystem: "metric",
  });

  plan = await seedPlan({ userId, catalog, startsOn: STARTS_ON });
  target = strengthOn(plan, 0);
  await makeBilateral([target, strengthOn(plan, 2), strengthOn(plan, 4)]);
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

/** The strength exercise of a training day: the fixture puts it first. */
function strengthOn(seeded: SeededPlan, dayOffset: number): SeededPlannedExercise {
  const planned = plannedForDay(seeded, dayOffset)[0];
  if (!planned || planned.modality !== "strength") {
    throw new Error(`fixture day ${dayOffset} does not open with a strength exercise`);
  }
  return planned;
}

/** One set row per set, so the rep lists below read per set. */
async function makeBilateral(targets: SeededPlannedExercise[]): Promise<void> {
  await db
    .update(exercises)
    .set({ laterality: "bilateral" })
    .where(
      inArray(
        exercises.id,
        targets.map((row) => row.exerciseId),
      ),
    );
  for (const row of targets) row.laterality = "bilateral";
}

type LoggedSession = { sessionId: string; setIds: string[] };

/**
 * Starts the day's workout and ticks `reps` on `logged` at `loadKg`. The day's
 * other exercises are left alone, which is what makes set completion partial.
 */
async function startSession(input: {
  dayOffset: number;
  logged: SeededPlannedExercise;
  loadKg: number;
  reps: number[];
}): Promise<LoggedSession> {
  const dayDate = addDays(STARTS_ON, input.dayOffset);
  const startedAt = `${dayDate}T17:00:00.000Z`;
  const start = buildStartSession({
    plan,
    dayOffset: input.dayOffset,
    startedAt,
  });
  const applied = await applyWorkoutOperation({ userId, operation: start });
  if (applied.status === "rejected")
    throw new Error(`start refused: ${applied.message}`);

  const log = start.payload.exerciseLogs.find(
    (candidate) => candidate.plannedExerciseId === input.logged.id,
  );
  if (!log) throw new Error("fixture produced no log for the target exercise");

  const setIds: string[] = [];
  for (const [index, set] of log.setLogs.entries()) {
    const reps = input.reps[index];
    if (reps === undefined) continue;
    const completed = await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "complete_set",
        entityId: set.id,
        payload: {
          completedAt: `${dayDate}T17:${String(10 + index).padStart(2, "0")}:00.000Z`,
          reps,
          loadKg: input.loadKg,
        },
      },
    });
    if (completed.status === "rejected")
      throw new Error(`set refused: ${completed.message}`);
    setIds.push(set.id);
  }

  return { sessionId: start.entityId, setIds };
}

async function finishSession(sessionId: string, completedAt: string): Promise<void> {
  const applied = await applyWorkoutOperation({
    userId,
    operation: {
      operationId: uuidv7(),
      kind: "finish_session",
      entityId: sessionId,
      payload: { completedAt },
    },
  });
  if (applied.status === "rejected")
    throw new Error(`finish refused: ${applied.message}`);
}

/** Two finished workouts: the target at the top of its range in both. */
async function logTwoWorkouts(): Promise<void> {
  for (const dayOffset of [0, 2]) {
    const logged = strengthOn(plan, dayOffset);
    const session = await startSession({
      dayOffset,
      logged,
      loadKg: 60,
      reps: [12, 12, 12],
    });
    await finishSession(
      session.sessionId,
      `${addDays(STARTS_ON, dayOffset)}T18:00:00.000Z`,
    );
  }
}

async function cycleRow(cycleId = plan.cycleId) {
  const [row] = await db
    .select()
    .from(trainingCycles)
    .where(eq(trainingCycles.id, cycleId));
  return row!;
}

async function storedReview() {
  const [row] = await db
    .select()
    .from(cycleReviews)
    .where(eq(cycleReviews.cycleId, plan.cycleId));
  return row;
}

async function storedActions(reviewId: string) {
  return db
    .select()
    .from(allowedActions)
    .where(eq(allowedActions.cycleReviewId, reviewId))
    .orderBy(asc(allowedActions.position));
}

/** Records the log actually set, counted independently of the review. */
async function recordsInWindow(): Promise<number> {
  const rows = await db
    .select({ achievedAt: personalRecords.achievedAt })
    .from(personalRecords)
    .where(eq(personalRecords.userId, userId));
  return rows.filter((row) => {
    const day = row.achievedAt.toISOString().slice(0, 10);
    return day >= STARTS_ON && day <= ENDS_ON;
  }).length;
}

describe("review eligibility", () => {
  it("is open until the window closes and ended the day after", async () => {
    const lastDay = await reviewEligibility(
      userId,
      plan.cycleId,
      new Date(`${ENDS_ON}T23:00:00.000Z`),
    );
    expect(lastDay).toEqual({ status: "open", endsOn: ENDS_ON, today: ENDS_ON });

    const dayAfter = await reviewEligibility(
      userId,
      plan.cycleId,
      new Date(`${addDays(ENDS_ON, 1)}T01:00:00.000Z`),
    );
    expect(dayAfter).toEqual({ status: "ended" });
  });

  it("reports a stored review, and none for another user's cycle", async () => {
    await logTwoWorkouts();
    const computed = await computeCycleReview(userId, plan.cycleId);
    if (!computed.ok) throw new Error(`review refused: ${computed.reason}`);

    expect(await reviewEligibility(userId, plan.cycleId)).toEqual({
      status: "reviewed",
      reviewId: computed.review.id,
      stale: false,
    });

    const stranger = uuidv7();
    await db
      .insert(users)
      .values({ id: stranger, username: "cycle-review-2", displayName: "Stranger" });
    expect(await reviewEligibility(stranger, plan.cycleId)).toBeNull();
    expect(await reviewEligibility(userId, uuidv7())).toBeNull();
  });

  it("never offers a review of a cycle the user reset", async () => {
    await db
      .update(trainingCycles)
      .set({ status: "archived" })
      .where(eq(trainingCycles.id, plan.cycleId));

    expect(await reviewEligibility(userId, plan.cycleId)).toEqual({
      status: "archived",
    });
    expect(await computeCycleReview(userId, plan.cycleId)).toEqual({
      ok: false,
      reason: "archived",
    });
    expect(await storedReview()).toBeUndefined();
  });

  it("refuses to review a cycle that is still running", async () => {
    const outcome = await computeCycleReview(
      userId,
      plan.cycleId,
      new Date(`${ENDS_ON}T12:00:00.000Z`),
    );

    expect(outcome).toEqual({ ok: false, reason: "open" });
    expect((await cycleRow()).status).toBe("active");
  });
});

describe("computing a review", () => {
  it("completes the cycle and stores the numbers the log supports", async () => {
    await logTwoWorkouts();
    const before = await cycleRow();

    const computed = await computeCycleReview(userId, plan.cycleId);
    if (!computed.ok) throw new Error(`review refused: ${computed.reason}`);
    const { review } = computed;

    // The fortnight is over, so asking for the review is what closes it.
    const after = await cycleRow();
    expect(after.status).toBe("completed");
    expect(after.revision).toBe(before.revision + 1);

    // Six workout days scheduled, two of them trained; three of the nine sets
    // each of those days planned were ticked.
    expect(review.metrics.scheduledWorkouts).toBe(6);
    expect(review.metrics.completedWorkouts).toBe(2);
    expect(review.metrics.abandonedWorkouts).toBe(0);
    expect(review.metrics.plannedSets).toBe(18);
    expect(review.metrics.completedSets).toBe(6);
    expect(review.adherencePct).toBeCloseTo(33.33, 2);
    expect(review.setCompletionPct).toBeCloseTo(33.33, 2);
    expect(review.metrics.window).toEqual({
      startsOn: STARTS_ON,
      endsOn: ENDS_ON,
      timeZone: "UTC",
    });
    expect(review.metrics.records).toBe(await recordsInWindow());

    // The stored row is what the view reported, not a rounding of it.
    const stored = await storedReview();
    expect(stored?.id).toBe(review.id);
    expect(Number(stored?.adherencePct)).toBeCloseTo(review.adherencePct, 2);
    expect(Number(stored?.setCompletionPct)).toBeCloseTo(review.setCompletionPct, 2);
    expect(reviewMetricsSchema.parse(stored?.metrics)).toEqual(review.metrics);

    const actions = await storedActions(review.id);
    expect(actions.map((action) => action.position)).toEqual(
      review.actions.map((_action, index) => index),
    );
    expect(actions.map((action) => action.id)).toEqual(
      review.actions.map((action) => action.id),
    );

    expect(await readCycleReview(userId, plan.cycleId)).toEqual(review);
  });

  it("offers the move the engine chose and blocks the rest", async () => {
    await logTwoWorkouts();
    const computed = await computeCycleReview(userId, plan.cycleId);
    if (!computed.ok) throw new Error(`review refused: ${computed.reason}`);

    const metrics = computed.review.metrics.exercises.find(
      (exercise) => exercise.exerciseId === target.exerciseId,
    );
    // Every set at the top of the range, twice: the engine moves the weight.
    expect(metrics?.status).toBe("up");
    expect(metrics?.sessions).toBe(1);
    expect(metrics?.completedSets).toBe(3);

    const forTarget = computed.review.actions.filter(
      (action) => action.exerciseId === target.exerciseId,
    );
    const unblocked = forTarget.filter((action) => !action.blocked);
    expect(unblocked.map((action) => action.action)).toContain("increase_weight");

    const heavier = unblocked.find((action) => action.action === "increase_weight");
    const current = heavier?.current as { targetLoad: number | null } | undefined;
    const proposed = heavier?.proposed as { targetLoad: number | null } | undefined;
    expect(current?.targetLoad).toBe(60);
    expect(proposed?.targetLoad).toBeGreaterThan(60);

    // Every offered action carries a reason, and a blocked one says why.
    for (const action of computed.review.actions) {
      expect(action.explanation.length).toBeGreaterThan(0);
      if (action.blocked) expect(action.blockingReasons.length).toBeGreaterThan(0);
      else expect(action.blockingReasons).toEqual([]);
    }
  });

  it("states no weight for an assisted exercise stored on a maximum-based rule", async () => {
    await logTwoWorkouts();
    await db
      .update(exercises)
      .set({ assisted: true })
      .where(eq(exercises.id, target.exerciseId));
    await db
      .update(plannedExercises)
      .set({
        progressionStrategy: "training_max",
        trainingMaxKg: "100.00",
        progressionConfig: { percentOfMax: 80 },
      })
      .where(eq(plannedExercises.exerciseId, target.exerciseId));

    const computed = await computeCycleReview(userId, plan.cycleId);
    if (!computed.ok) throw new Error(`review refused: ${computed.reason}`);

    // The set row of an assisted exercise has no weight box to read a share of
    // a maximum from, so the review reads the row as one the engine does not
    // progress, whatever the stored rule says.
    const metrics = computed.review.metrics.exercises.find(
      (exercise) => exercise.exerciseId === target.exerciseId,
    );
    expect(metrics?.status).toBe("off");
    const loadMoves = computed.review.actions.filter(
      (action) =>
        action.exerciseId === target.exerciseId && action.action === "increase_weight",
    );
    expect(loadMoves.every((action) => action.blocked)).toBe(true);
  });

  it("offers the inbox action blocked while nothing has been approved", async () => {
    await logTwoWorkouts();
    const computed = await computeCycleReview(userId, plan.cycleId);
    if (!computed.ok) throw new Error(`review refused: ${computed.reason}`);

    const inbox = computed.review.actions.find(
      (action) => action.action === "introduce_inspiration_exercise",
    );

    // Offered even with an empty inbox: "why can I not add an exercise I saw?"
    // is a question the review answers rather than one it omits.
    expect(inbox?.blocked).toBe(true);
    expect(inbox?.proposed).toBeNull();
    expect(inbox?.blockingReasons.map((reason) => reason.reasonCode)).toEqual([
      "no_inspiration_approved",
    ]);
  });

  it("goes stale when a workout is finished late, and recompute takes it in", async () => {
    await logTwoWorkouts();

    // Left open when the review was computed — a workout the phone had not
    // drained yet — and finished afterwards.
    const late = await startSession({
      dayOffset: 4,
      logged: strengthOn(plan, 4),
      loadKg: 60,
      reps: [12, 12, 12],
    });

    const computedAt = new Date(Date.now() - 3_600_000);
    const first = await computeCycleReview(userId, plan.cycleId, computedAt);
    if (!first.ok) throw new Error(`review refused: ${first.reason}`);
    expect(first.review.metrics.completedWorkouts).toBe(2);
    expect(first.review.stale).toBe(false);

    await finishSession(late.sessionId, new Date().toISOString());

    const stale = await readCycleReview(userId, plan.cycleId);
    expect(stale?.stale).toBe(true);
    expect(await reviewEligibility(userId, plan.cycleId)).toEqual({
      status: "reviewed",
      reviewId: first.review.id,
      stale: true,
    });

    const second = await computeCycleReview(userId, plan.cycleId);
    if (!second.ok) throw new Error(`recompute refused: ${second.reason}`);

    // Replaced, not added to: the id the next cycle's draft points at survives.
    expect(second.review.id).toBe(first.review.id);
    expect(second.review.metrics.completedWorkouts).toBe(3);
    expect(second.review.metrics.completedSets).toBe(9);
    expect(second.review.stale).toBe(false);

    const reviews = await db
      .select({ id: cycleReviews.id })
      .from(cycleReviews)
      .where(eq(cycleReviews.userId, userId));
    expect(reviews).toHaveLength(1);

    const actions = await storedActions(second.review.id);
    expect(actions).toHaveLength(second.review.actions.length);
    expect(actions.map((action) => action.id).sort()).toEqual(
      second.review.actions.map((action) => action.id).sort(),
    );
  });

  it("recomputing an unchanged log stores the same numbers again", async () => {
    await logTwoWorkouts();
    const first = await computeCycleReview(userId, plan.cycleId);
    const second = await computeCycleReview(userId, plan.cycleId);
    if (!first.ok || !second.ok) throw new Error("review refused");

    expect(second.review.id).toBe(first.review.id);
    expect(second.review.metrics).toEqual(first.review.metrics);
    expect(second.review.adherencePct).toBe(first.review.adherencePct);

    // Completing a cycle that is already completed is a no-op, not a second
    // revision: only the first computation transitions it.
    const [afterFirst] = await db
      .select({ revision: trainingCycles.revision })
      .from(trainingCycles)
      .where(eq(trainingCycles.id, plan.cycleId));
    expect(afterFirst?.revision).toBe(1);
  });

  it("counts an abandoned workout without scoring its sets", async () => {
    await logTwoWorkouts();
    const abandoned = await startSession({
      dayOffset: 4,
      logged: strengthOn(plan, 4),
      loadKg: 60,
      reps: [12],
    });
    const applied = await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "abandon_session",
        entityId: abandoned.sessionId,
        payload: { completedAt: `${addDays(STARTS_ON, 4)}T18:00:00.000Z` },
      },
    });
    if (applied.status === "rejected")
      throw new Error(`abandon refused: ${applied.message}`);

    const computed = await computeCycleReview(userId, plan.cycleId);
    if (!computed.ok) throw new Error(`review refused: ${computed.reason}`);

    expect(computed.review.metrics.abandonedWorkouts).toBe(1);
    expect(computed.review.metrics.completedWorkouts).toBe(2);
    expect(computed.review.metrics.plannedSets).toBe(18);
  });
});

/**
 * A finished workout logged outside the plan, on a day inside the window: the
 * strength exercise at a load above anything the planned workouts set.
 */
async function logWorkoutOutsideThePlan(
  dayOffset: number,
  loadKg: number,
): Promise<{ sessionId: string; setId: string }> {
  const day = addDays(STARTS_ON, dayOffset);
  const session = materializeFreestyleSession(
    [{ id: target.exerciseId, modality: "strength", laterality: "bilateral" }],
    { now: new Date(`${day}T19:00:00.000Z`), timezone: "UTC" },
  );
  const start = workoutOperationSchema.parse({
    operationId: uuidv7(),
    kind: "start_session",
    entityId: session.sessionId,
    payload: session.payload,
  });
  const started = await applyWorkoutOperation({ userId, operation: start });
  if (started.status === "rejected")
    throw new Error(`start refused: ${started.message}`);

  const set = session.payload.exerciseLogs[0]!.setLogs[0]!;
  const completed = await applyWorkoutOperation({
    userId,
    operation: workoutOperationSchema.parse({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: set.id,
      payload: { completedAt: `${day}T19:10:00.000Z`, reps: 5, loadKg },
    }),
  });
  if (completed.status === "rejected")
    throw new Error(`set refused: ${completed.message}`);

  await finishSession(session.sessionId, `${day}T19:30:00.000Z`);
  return { sessionId: session.sessionId, setId: set.id };
}

describe("a workout logged outside the plan", () => {
  it("leaves adherence, completion and the planned set counts as they were", async () => {
    await logTwoWorkouts();
    await logWorkoutOutsideThePlan(3, 100);

    const computed = await computeCycleReview(userId, plan.cycleId);
    if (!computed.ok) throw new Error(`review refused: ${computed.reason}`);
    const { review } = computed;

    // The numbers the same two planned workouts give with nothing else logged.
    expect(review.metrics.scheduledWorkouts).toBe(6);
    expect(review.metrics.completedWorkouts).toBe(2);
    expect(review.metrics.abandonedWorkouts).toBe(0);
    expect(review.metrics.plannedSets).toBe(18);
    expect(review.metrics.completedSets).toBe(6);
    expect(review.adherencePct).toBeCloseTo(33.33, 2);
    expect(review.setCompletionPct).toBeCloseTo(33.33, 2);

    const stored = await storedReview();
    expect(Number(stored?.adherencePct)).toBeCloseTo(33.33, 2);
  });

  it("is no unscheduled session of the cycle, because it belongs to none", async () => {
    await logTwoWorkouts();
    const freestyle = await logWorkoutOutsideThePlan(3, 100);

    const evidence = await findReviewEvidence(userId, plan.cycleId);
    const ids = evidence?.metrics.sessions.map((session) => session.id) ?? [];

    expect(ids).toHaveLength(2);
    expect(ids).not.toContain(freestyle.sessionId);
  });

  it("still counts a record it set", async () => {
    await logTwoWorkouts();
    const freestyle = await logWorkoutOutsideThePlan(3, 100);

    const [record] = await db
      .select()
      .from(personalRecords)
      .where(eq(personalRecords.setLogId, freestyle.setId));
    expect(record).toBeDefined();

    const computed = await computeCycleReview(userId, plan.cycleId);
    if (!computed.ok) throw new Error(`review refused: ${computed.reason}`);

    expect(computed.review.metrics.records).toBe(await recordsInWindow());
    expect(computed.review.metrics.records).toBeGreaterThan(0);
  });
});

describe("the review endpoint", () => {
  const params = (cycleId: string) => ({ params: Promise.resolve({ cycleId }) });
  const url = (cycleId: string) => `http://localhost/api/cycles/${cycleId}/review`;

  it("reports the state, computes on request, and refuses the impossible", async () => {
    await logTwoWorkouts();

    const before = await reviewRoute.GET(new Request(url(plan.cycleId)), {
      ...params(plan.cycleId),
    });
    expect(before.status).toBe(200);
    expect(await before.json()).toMatchObject({
      eligibility: { status: "ended" },
      review: null,
    });

    const computed = await reviewRoute.POST(
      new Request(url(plan.cycleId), { method: "POST" }),
      params(plan.cycleId),
    );
    expect(computed.status).toBe(200);
    const body = (await computed.json()) as { review: { id: string } };
    expect(body.review.id).toEqual((await storedReview())?.id);

    const after = await reviewRoute.GET(new Request(url(plan.cycleId)), {
      ...params(plan.cycleId),
    });
    expect(after.status).toBe(200);
    expect(await after.json()).toMatchObject({
      eligibility: { status: "reviewed", stale: false },
      review: { id: body.review.id },
    });

    const unknown = uuidv7();
    const missing = await reviewRoute.GET(new Request(url(unknown)), params(unknown));
    expect(missing.status).toBe(404);
    const missingPost = await reviewRoute.POST(
      new Request(url(unknown), { method: "POST" }),
      params(unknown),
    );
    expect(missingPost.status).toBe(404);
  });

  it("answers 409 while the cycle is still running", async () => {
    const open = await seedPlan({
      userId,
      catalog,
      status: "draft",
      startsOn: addDays(TODAY, -3),
    });

    const eligibility = await reviewRoute.GET(
      new Request(url(open.cycleId)),
      params(open.cycleId),
    );
    expect(eligibility.status).toBe(200);
    expect(await eligibility.json()).toMatchObject({
      eligibility: { status: "open" },
      review: null,
    });

    const refused = await reviewRoute.POST(
      new Request(url(open.cycleId), { method: "POST" }),
      params(open.cycleId),
    );
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: "conflict" } });
  });

  it("answers 409 for a cycle the user reset", async () => {
    await db
      .update(trainingCycles)
      .set({ status: "archived" })
      .where(eq(trainingCycles.id, plan.cycleId));

    const refused = await reviewRoute.POST(
      new Request(url(plan.cycleId), { method: "POST" }),
      params(plan.cycleId),
    );
    expect(refused.status).toBe(409);
    expect(await storedReview()).toBeUndefined();
  });
});

/**
 * The staleness half of a review, against the rows a real cycle has.
 *
 * The classifier and the ranking are pinned in the unit suites; what only
 * Postgres can answer is where their inputs come from. Three of them cross the
 * boundary: how long an exercise has been in the plan (earlier cycles), what
 * the user has said about it (their preference row), and what could replace it
 * (the same equipment- and restriction-filtered pool the planner reads). A
 * candidate from outside that pool would be an exercise the gates refuse, so
 * the pool claim is asserted from the pool itself rather than by name.
 */
describe("the review's refresh offers", () => {
  /** The profile a plan can be generated from, plus every fixture kit. */
  async function onboard(
    noveltyPreference: "consistent" | "balanced" | "fresh" | "experimental",
  ): Promise<void> {
    await db
      .update(userProfiles)
      .set({
        primaryGoal: "Get stronger",
        trainingExperience: "advanced",
        availableDays: [1, 3, 5],
        maxWorkoutMinutes: 90,
        noveltyPreference,
        onboardedAt: new Date(),
      })
      .where(eq(userProfiles.userId, userId));

    const kits = await db
      .select({ id: equipment.id, slug: equipment.slug })
      .from(equipment);
    for (const item of EQUIPMENT_ITEMS) {
      const kit = kits.find((row) => row.slug === item.slug);
      if (!kit) throw new Error(`fixture has no equipment ${item.slug}`);
      await db.insert(userEquipment).values({ userId, equipmentId: kit.id });
    }
  }

  /** The signals the stored envelope carries for one exercise. */
  async function signalsOf(exerciseId: string) {
    const stored = await storedReview();
    const metrics = reviewMetricsSchema.parse(stored?.metrics);
    const exercise = metrics.exercises.find((row) => row.exerciseId === exerciseId);
    if (!exercise) throw new Error("the envelope carries no such exercise");
    return exercise;
  }

  async function refreshActionsOf(reviewId: string) {
    return (await storedActions(reviewId)).filter(
      (action) => action.action === "refresh_exercise",
    );
  }

  /** Day 0's rows: a loaded compound first, then two accessories. */
  function dayZero() {
    const [compound, accessory] = plannedForDay(plan, 0);
    if (!compound || !accessory) throw new Error("the fixture lost day 0");
    return { compound, accessory };
  }

  it("carries the signals the classifier reads on the envelope itself", async () => {
    await onboard("balanced");
    await logTwoWorkouts();
    const { compound, accessory } = dayZero();
    await setFlags(db, {
      userId,
      exerciseId: accessory.exerciseId,
      favorite: false,
      disliked: true,
    });

    const computed = await computeCycleReview(userId, plan.cycleId);
    if (!computed.ok) throw new Error(`review refused: ${computed.reason}`);

    expect(computed.review.schemaVersion).toBe(REVIEW_METRICS_SCHEMA_VERSION);
    // A loaded bilateral pattern is the plan's spine; the day's other rows are
    // not, and the difference is what decides who may be rotated at all.
    expect(await signalsOf(compound.exerciseId)).toMatchObject({
      role: "compound",
      tenureCycles: 1,
      disliked: false,
      favorite: false,
      interestScore: null,
    });
    expect(await signalsOf(accessory.exerciseId)).toMatchObject({
      role: "accessory",
      disliked: true,
      // One completed session of day 0 planned it and ticked none of its sets.
      skippedSessions: 1,
    });
  });

  it("counts the fortnights an exercise has been in the plan", async () => {
    await onboard("balanced");
    // The same catalog walk, so the earlier cycle plans the same exercises.
    await seedPlan({
      userId,
      catalog,
      status: "completed",
      startsOn: addDays(STARTS_ON, -14),
    });
    await logTwoWorkouts();

    const computed = await computeCycleReview(userId, plan.cycleId);
    if (!computed.ok) throw new Error(`review refused: ${computed.reason}`);

    const { compound } = dayZero();
    expect(await signalsOf(compound.exerciseId)).toMatchObject({ tenureCycles: 2 });
  });

  it("offers to rotate a disliked accessory, and says what would replace it", async () => {
    await onboard("fresh");
    await logTwoWorkouts();
    const { accessory } = dayZero();
    await setFlags(db, {
      userId,
      exerciseId: accessory.exerciseId,
      favorite: false,
      disliked: true,
    });

    const computed = await computeCycleReview(userId, plan.cycleId);
    if (!computed.ok) throw new Error(`review refused: ${computed.reason}`);

    const offered = computed.review.actions.find(
      (action) =>
        action.action === "refresh_exercise" &&
        action.exerciseId === accessory.exerciseId,
    );
    expect(offered).toMatchObject({
      blocked: false,
      reasonCode: "refresh_due_disliked",
      scope: "exercise",
    });

    const proposal = refreshProposalSchema.parse(offered?.proposed);
    expect(proposal.candidates.length).toBeGreaterThan(0);
    for (const candidate of proposal.candidates) {
      expect(candidate.why).toBe("refresh_due_disliked");
      expect(candidate.sets).toBeGreaterThan(0);
    }
    // The sentence on the card names both exercises, so the reader knows what
    // is leaving as well as what is arriving.
    const [top] = proposal.candidates;
    expect(offered?.explanation).toContain(top?.name);

    // And the offer survives the round trip through jsonb.
    const stored = await refreshActionsOf(computed.review.id);
    const storedOffer = stored.find(
      (action) => action.exerciseId === accessory.exerciseId,
    );
    expect(refreshProposalSchema.parse(storedOffer?.proposed).candidates).toEqual(
      proposal.candidates,
    );
  });

  it("offers only exercises this user could have been planned", async () => {
    await onboard("experimental");
    await logTwoWorkouts();
    const { accessory } = dayZero();
    await setFlags(db, {
      userId,
      exerciseId: accessory.exerciseId,
      favorite: false,
      disliked: true,
    });

    const computed = await computeCycleReview(userId, plan.cycleId);
    if (!computed.ok) throw new Error(`review refused: ${computed.reason}`);

    const planning = await loadPlanningContext(userId);
    const poolIds = new Set(
      (planning?.pool.candidates ?? []).map((candidate) => candidate.exerciseId),
    );
    const plannedIds = new Set(plan.planned.map((row) => row.exerciseId));
    expect(poolIds.size).toBeGreaterThan(0);

    const offered = computed.review.actions.filter(
      (action) => action.action === "refresh_exercise" && !action.blocked,
    );
    expect(offered.length).toBeGreaterThan(0);
    for (const action of offered) {
      for (const candidate of refreshProposalSchema.parse(action.proposed).candidates) {
        expect(poolIds.has(candidate.exerciseId)).toBe(true);
        // A swap has to change something, and it may not offer the veto back.
        expect(plannedIds.has(candidate.exerciseId)).toBe(false);
        expect(candidate.exerciseId).not.toBe(accessory.exerciseId);
      }
    }
  });

  it("stamps what it offered, and nothing it merely ranked", async () => {
    await onboard("fresh");
    await logTwoWorkouts();
    const { accessory } = dayZero();
    await setFlags(db, {
      userId,
      exerciseId: accessory.exerciseId,
      favorite: false,
      disliked: true,
    });

    const computed = await computeCycleReview(userId, plan.cycleId);
    if (!computed.ok) throw new Error(`review refused: ${computed.reason}`);

    const offeredIds = new Set(
      computed.review.actions
        .filter((action) => action.action === "refresh_exercise" && !action.blocked)
        .flatMap((action) =>
          refreshProposalSchema
            .parse(action.proposed)
            .candidates.map((candidate) => candidate.exerciseId),
        ),
    );
    expect(offeredIds.size).toBeGreaterThan(0);

    const stamped = await db
      .select({ exerciseId: userExercisePreferences.exerciseId })
      .from(userExercisePreferences)
      .where(
        and(
          eq(userExercisePreferences.userId, userId),
          isNotNull(userExercisePreferences.lastSuggestedAt),
        ),
      );
    expect(new Set(stamped.map((row) => row.exerciseId))).toEqual(offeredIds);
  });

  it("withholds every rotation from a user who asked for the same lifts", async () => {
    await onboard("consistent");
    await logTwoWorkouts();
    const { accessory } = dayZero();
    await setFlags(db, {
      userId,
      exerciseId: accessory.exerciseId,
      favorite: false,
      disliked: true,
    });

    const computed = await computeCycleReview(userId, plan.cycleId);
    if (!computed.ok) throw new Error(`review refused: ${computed.reason}`);

    const refresh = computed.review.actions.filter(
      (action) => action.action === "refresh_exercise",
    );
    expect(refresh.length).toBeGreaterThan(0);
    for (const action of refresh) {
      // Listed rather than hidden: "why is my plan the same as last time?" is
      // a question the review answers.
      expect(action.blocked).toBe(true);
      expect(action.reasonCode).toBe("novelty_consistent");
      expect(action.proposed).toBeNull();
    }
  });

  it("never offers to rotate a compound, at any novelty level", async () => {
    await onboard("balanced");
    await logTwoWorkouts();
    const { compound } = dayZero();
    await setFlags(db, {
      userId,
      exerciseId: compound.exerciseId,
      favorite: false,
      disliked: true,
    });

    for (const noveltyPreference of ["balanced", "fresh", "experimental"] as const) {
      await db
        .update(userProfiles)
        .set({ noveltyPreference })
        .where(eq(userProfiles.userId, userId));

      const computed = await computeCycleReview(userId, plan.cycleId);
      if (!computed.ok) throw new Error(`review refused: ${computed.reason}`);

      // Not even a blocked row: the palette is what a planner may choose from,
      // and "you could swap your bench, but not yet" is not a decision this
      // app wants to be one blocker away from making.
      expect(
        computed.review.actions.filter(
          (action) =>
            action.action === "refresh_exercise" &&
            action.exerciseId === compound.exerciseId,
        ),
      ).toEqual([]);
    }
  });

  it("offers a recompute rather than half a review it cannot read", async () => {
    await logTwoWorkouts();
    const computed = await computeCycleReview(userId, plan.cycleId);
    if (!computed.ok) throw new Error(`review refused: ${computed.reason}`);

    // A review stored by an older build: the envelope is versioned, and a
    // version this one does not understand is not numbers to put on screen.
    // In SQL rather than through the typed column, which only accepts the
    // version this build writes — the row being forged is one an older build
    // left behind, and no current writer could produce it.
    await db.execute(
      sql`update cycle_reviews
             set schema_version = 1,
                 metrics = jsonb_set(metrics, '{schemaVersion}', '1')
           where id = ${computed.review.id}`,
    );

    expect(await readCycleReview(userId, plan.cycleId)).toBeNull();
    const state = await readCycleReviewState(userId, plan.cycleId);
    expect(state).toMatchObject({ eligibility: { status: "ended" }, review: null });

    // And recomputing replaces it with one this build wrote.
    const again = await computeCycleReview(userId, plan.cycleId);
    if (!again.ok) throw new Error(`review refused: ${again.reason}`);
    expect(again.review.schemaVersion).toBe(REVIEW_METRICS_SCHEMA_VERSION);
    expect(await readCycleReview(userId, plan.cycleId)).not.toBeNull();
  });
});

/**
 * A fortnight with one workout the user shortened on purpose.
 *
 * The crossing this proves is the one no unit test can: that a context written
 * by the device, stored as jsonb and read back by the review's own queries
 * still says "this was intent, not a miss" — in the set counts, in the skip
 * signal that decides whether an exercise is offered for rotation, and in the
 * day's duration, which the action that shortens a day for good is computed
 * from.
 */
describe("a workout shortened to fit the day", () => {
  /**
   * The day's trailing exercises given a pattern the protection policy does
   * not defend, so the selector has something it may set aside. The first unit
   * of a day is protected whatever its pattern.
   */
  async function makeDeferrable(): Promise<void> {
    const [pattern] = await db
      .select({ id: movementPatterns.id })
      .from(movementPatterns)
      .where(eq(movementPatterns.slug, "squat"));
    if (!pattern) throw new Error("the catalog has no unprotected pattern");

    for (const row of plannedForDay(plan, 0)) {
      await db
        .delete(exerciseMovementPatterns)
        .where(eq(exerciseMovementPatterns.exerciseId, row.exerciseId));
      await db.insert(exerciseMovementPatterns).values({
        exerciseId: row.exerciseId,
        movementPatternId: pattern.id,
        rank: 1,
      });
    }
  }

  /** What the device holds the morning of day 0: the plan and its proof. */
  async function cachedDayZero() {
    const snapshot = workoutSnapshotSchema.parse(
      await getWorkoutSnapshot(userId, new Date(`${STARTS_ON}T15:00:00.000Z`)),
    );
    const today = snapshot.todayPlan;
    if (!today?.preparation) throw new Error("day 0 carries no preparation proof");
    const facts = readPreparationFacts(today.preparation);
    if (!facts) throw new Error("the proof does not read back on the device");
    return { snapshot, today, proof: today.preparation, facts };
  }

  /** The chooser's own preview, computed from that cache alone. */
  function preview(
    cache: Awaited<ReturnType<typeof cachedDayZero>>,
    budgetMinutes: number,
  ): TimeBudgetSelection {
    const bucket = new Map(
      cache.facts.slots.map((slot) => [slot.id, slot.patternBucket]),
    );
    const laterality = new Map(
      cache.snapshot.exerciseNames.map((name) => [name.id, name.laterality ?? null]),
    );

    return selectTimeBudgetVariant({
      slots: cache.today.plannedExercises.map((row) => ({
        id: row.id,
        position: row.position,
        groupId: row.groupId,
        groupPosition: row.groupPosition,
        laterality: laterality.get(row.exerciseId) ?? null,
        sets: row.sets,
        repMin: row.repMin,
        repMax: row.repMax,
        targetDurationSeconds: row.targetDurationSeconds,
        restSeconds: row.restSeconds,
        plannedSets: row.plannedSets ?? null,
        patternBucket: bucket.get(row.id) ?? null,
      })),
      groups: cache.today.groups,
      budgetMinutes,
    });
  }

  /**
   * Starts day 0 as an accepted shorter version, ticks the first exercise and
   * finishes forty minutes later. The deferred slots are named back so the
   * assertions can ask about the exercises the user never saw.
   */
  async function shortenedDayZero(): Promise<{
    sessionId: string;
    deferredSlotIds: string[];
  }> {
    await makeDeferrable();
    const cache = await cachedDayZero();

    const whole = preview(cache, 240);
    if (whole.status !== "full-fits")
      throw new Error(`the whole day does not fit four hours: ${whole.status}`);
    const selection = preview(cache, whole.estimatedMinutes - 1);
    if (selection.status !== "variant")
      throw new Error(`expected a shorter version, got ${selection.status}`);

    const session = materializeSession(cache.today, {
      now: new Date(`${STARTS_ON}T17:00:00.000Z`),
      timezone: "UTC",
      exerciseNames: cache.snapshot.exerciseNames,
      timeBudget: {
        selection,
        budgetMinutes: whole.estimatedMinutes - 1,
        proof: cache.proof,
      },
    });

    const started = await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "start_session",
        entityId: session.sessionId,
        payload: session.payload,
      },
    });
    if (started.status === "rejected")
      throw new Error(`shorter start refused: ${started.message}`);

    // The first accepted exercise performed in full; the rest of the accepted
    // work left undone, which is a miss and has to keep reading as one.
    const [log] = session.payload.exerciseLogs;
    if (!log) throw new Error("the shorter workout accepted nothing");
    for (const [index, set] of log.setLogs.entries()) {
      const completed = await applyWorkoutOperation({
        userId,
        operation: {
          operationId: uuidv7(),
          kind: "complete_set",
          entityId: set.id,
          payload: {
            completedAt: `${STARTS_ON}T17:${String(10 + index).padStart(2, "0")}:00.000Z`,
            reps: 10,
            loadKg: 60,
          },
        },
      });
      if (completed.status === "rejected")
        throw new Error(`set refused: ${completed.message}`);
    }

    await finishSession(session.sessionId, `${STARTS_ON}T17:40:00.000Z`);

    return { sessionId: session.sessionId, deferredSlotIds: selection.deferredSlotIds };
  }

  it("leaves the day's duration to the sessions that ran their full length", async () => {
    const { deferredSlotIds } = await shortenedDayZero();
    expect(deferredSlotIds.length).toBeGreaterThan(0);

    const evidence = await findReviewEvidence(userId, plan.cycleId);
    const dayZero = evidence?.dayCompletions.find(
      (row) => row.workoutDayId === plan.dayIdByOffset[0],
    );

    // Trained once, and that once was a shorter version: forty real minutes
    // that say nothing about how long this day takes.
    expect(dayZero).toEqual({
      workoutDayId: plan.dayIdByOffset[0],
      completedSessions: 1,
      timeBudgetSessions: 1,
      averageActualMinutes: null,
    });
  });

  it("counts deferred work as deferred, never as planned or skipped", async () => {
    const { deferredSlotIds } = await shortenedDayZero();
    const deferred = plannedForDay(plan, 0).filter((row) =>
      deferredSlotIds.includes(row.id),
    );
    const accepted = plannedForDay(plan, 0).filter(
      (row) => !deferredSlotIds.includes(row.id),
    );
    if (deferred.length === 0 || accepted.length < 2)
      throw new Error("the fixture deferred nothing worth asserting about");

    const computed = await computeCycleReview(userId, plan.cycleId);
    if (!computed.ok) throw new Error(`review refused: ${computed.reason}`);
    const metrics = reviewMetricsSchema.parse((await storedReview())?.metrics);
    const rowFor = (exerciseId: string) => {
      const row = metrics.exercises.find((entry) => entry.exerciseId === exerciseId);
      if (!row) throw new Error("the envelope carries no such exercise");
      return row;
    };

    expect(computed.review.schemaVersion).toBe(REVIEW_METRICS_SCHEMA_VERSION);
    // Three sets per slot: the accepted ones are the only ask, and the day's
    // original prescription is still recorded beside them.
    expect(metrics.plannedSets).toBe(accepted.length * 3);
    expect(metrics.deferredSets).toBe(deferred.length * 3);
    expect(metrics.originalPlannedSets).toBe((accepted.length + deferred.length) * 3);

    for (const row of deferred) {
      expect(rowFor(row.exerciseId)).toMatchObject({
        sessions: 0,
        plannedSets: 0,
        completedSets: 0,
        deferredSets: 3,
        // Never asked for, so never avoided: this is what keeps the review
        // from offering to replace an exercise it deferred itself.
        skippedSessions: 0,
      });
    }

    // The accepted exercise nobody touched is still a miss, and still a skip.
    const untouched = accepted.at(-1);
    if (!untouched) throw new Error("the fixture accepted nothing to miss");
    expect(rowFor(untouched.exerciseId)).toMatchObject({
      plannedSets: 3,
      completedSets: 0,
      deferredSets: 0,
      skippedSessions: 1,
    });
  });

  it("recomputes a review stored under an older schema", async () => {
    await shortenedDayZero();
    const computed = await computeCycleReview(userId, plan.cycleId);
    if (!computed.ok) throw new Error(`review refused: ${computed.reason}`);

    // The envelope shape changed with this version, so what was stored under
    // the last one is not read at all — it is recomputed from the logs.
    await db
      .update(cycleReviews)
      .set({ schemaVersion: REVIEW_METRICS_SCHEMA_VERSION - 1 })
      .where(eq(cycleReviews.cycleId, plan.cycleId));

    expect(await readCycleReview(userId, plan.cycleId)).toBeNull();
    expect(await reviewEligibility(userId, plan.cycleId)).toEqual({ status: "ended" });

    const again = await computeCycleReview(userId, plan.cycleId);
    if (!again.ok) throw new Error(`recompute refused: ${again.reason}`);
    expect(again.review.schemaVersion).toBe(REVIEW_METRICS_SCHEMA_VERSION);
    expect((await storedReview())?.schemaVersion).toBe(REVIEW_METRICS_SCHEMA_VERSION);
  });
});
