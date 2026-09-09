import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asc, eq, inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { reviewMetricsSchema } from "@/lib/reviews/contract";
import { db, pool } from "@/server/db/client";
import {
  allowedActions,
  cycleReviews,
  exercises,
  personalRecords,
  trainingCycles,
  userProfiles,
  users,
} from "@/server/db/schema";
import { resetRateLimits } from "@/server/http/rate-limit";
import {
  computeCycleReview,
  readCycleReview,
  reviewEligibility,
} from "@/server/services/cycle-review";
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
  await db.insert(users).values({ id: userId, displayName: "Reviewer" });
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
    await db.insert(users).values({ id: stranger, displayName: "Stranger" });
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
