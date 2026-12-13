import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asc, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  exercises,
  plannedExercises,
  trainingCycles,
  userProfiles,
  users,
  workoutDays,
} from "@/server/db/schema";
import { apiError } from "@/server/http/request";
import { emptyCyclePlan, type CyclePlanInput } from "@/lib/cycles/plan-input";
import {
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import { resetWorkouts } from "../fixtures/workout-plan";

/**
 * What a refused start says, at the HTTP boundary against real Postgres.
 *
 * A plan that cannot start answers with every failing item as data: the day,
 * the planned row, the exercise's name as this lifter may see it, and a plain
 * reason. The plan screen points at the row from these; the message alone
 * already names the first one.
 */

const signedInUser = { id: "", displayName: "Lifter", isAdmin: false };

vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () =>
    Promise.resolve(
      signedInUser.id === ""
        ? { ok: false, response: apiError("unauthorized", "Sign in required.") }
        : { ok: true, user: signedInUser },
    ),
}));

const { POST: createCycleRoute } = await import("@/app/api/cycles/route");
const { PUT: updateCycleRoute } = await import("@/app/api/cycles/[cycleId]/route");
const { POST: activateRoute } =
  await import("@/app/api/cycles/[cycleId]/activate/route");

let catalog: SeededCatalog;
let otherUserId: string;

const STARTS_ON = "2026-09-07";

type Problem = {
  dayIndex: number | null;
  dayName: string | null;
  plannedExerciseId: string | null;
  exerciseName: string | null;
  reason: string;
};

function request(method: string, body?: unknown): Request {
  return new Request("http://localhost/api/cycles", {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const context = (cycleId: string) => ({ params: Promise.resolve({ cycleId }) });

/** Day 1 lifts by reps, day 3 holds by time: a plan that starts as written. */
function plan(): CyclePlanInput {
  const draft = emptyCyclePlan(STARTS_ON) as CyclePlanInput;
  draft.days[0] = {
    dayOffset: 0,
    name: "Upper A",
    isRest: false,
    groups: [],
    exercises: [
      {
        id: uuidv7(),
        exerciseId: catalog.idByIndex[0] as string,
        groupId: null,
        sets: 3,
        repMin: 8,
        repMax: 12,
      },
      {
        id: uuidv7(),
        // Bodyweight: planned by reps.
        exerciseId: catalog.idByIndex[1] as string,
        groupId: null,
        sets: 3,
        repMin: 8,
        repMax: 12,
      },
    ],
  };
  draft.days[2] = {
    dayOffset: 2,
    name: "Core",
    isRest: false,
    groups: [],
    exercises: [
      {
        id: uuidv7(),
        // Isometric: planned by time.
        exerciseId: catalog.idByIndex[2] as string,
        groupId: null,
        sets: 3,
        targetDurationSeconds: 45,
      },
    ],
  };
  return draft;
}

async function createPlan(): Promise<string> {
  const response = await createCycleRoute(request("POST", plan()));
  expect(response.status).toBe(201);
  return ((await response.json()) as { cycleId: string }).cycleId;
}

async function plannedRow(exerciseId: string): Promise<string> {
  const [row] = await db
    .select({ id: plannedExercises.id })
    .from(plannedExercises)
    .where(eq(plannedExercises.exerciseId, exerciseId))
    .limit(1);
  if (!row) throw new Error("fixture produced no planned row");
  return row.id;
}

async function activate(cycleId: string): Promise<{
  status: number;
  body: { error: { message: string; details?: { problems: Problem[] } } };
}> {
  const response = await activateRoute(request("POST"), context(cycleId));
  return { status: response.status, body: await response.json() };
}

const nameOf = (index: number) => catalog.specByIndex[index]?.name as string;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-09-08T12:00:00Z"));
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  signedInUser.id = uuidv7();
  otherUserId = uuidv7();
  await db.insert(users).values([
    { id: signedInUser.id, username: "plan-activation-1", displayName: "Lifter" },
    { id: otherUserId, username: "plan-activation-2", displayName: "Someone else" },
  ]);
  await db
    .insert(userProfiles)
    .values([{ userId: signedInUser.id }, { userId: otherUserId }]);
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  await pool.end();
});

describe("a refused start", () => {
  it("names the day and the exercise of a bodyweight hold planned by time", async () => {
    const cycleId = await createPlan();
    const rowId = await plannedRow(catalog.idByIndex[1] as string);
    await db
      .update(plannedExercises)
      .set({ repMin: null, repMax: null, targetDurationSeconds: 45 })
      .where(eq(plannedExercises.id, rowId));

    const { status, body } = await activate(cycleId);

    expect(status).toBe(400);
    expect(body.error.details?.problems).toEqual([
      {
        dayIndex: 0,
        dayName: "Upper A",
        plannedExerciseId: rowId,
        exerciseName: nameOf(1),
        reason: "this exercise is planned by reps, not time.",
      },
    ]);
    expect(body.error.message).toBe(
      `Day 1, ${nameOf(1)}: this exercise is planned by reps, not time.`,
    );
    const [cycle] = await db
      .select({ status: trainingCycles.status })
      .from(trainingCycles)
      .where(eq(trainingCycles.id, cycleId));
    expect(cycle?.status).toBe("draft");
  });

  it("lists every failing row at once, in plan order", async () => {
    const cycleId = await createPlan();
    const repped = await plannedRow(catalog.idByIndex[1] as string);
    const held = await plannedRow(catalog.idByIndex[2] as string);
    await db
      .update(plannedExercises)
      .set({ targetLoadKg: "20.00" })
      .where(eq(plannedExercises.id, repped));
    await db
      .update(plannedExercises)
      .set({ repMin: 8, repMax: 12, targetDurationSeconds: null })
      .where(eq(plannedExercises.id, held));

    const { body } = await activate(cycleId);

    expect(
      body.error.details?.problems.map((problem) => problem.plannedExerciseId),
    ).toEqual([repped, held]);
    expect(body.error.details?.problems[1]).toMatchObject({
      dayIndex: 2,
      dayName: "Core",
      reason: "this exercise is planned by time, not reps.",
    });
    expect(body.error.message).toContain("1 more thing needs fixing.");
  });

  it("never names an exercise the lifter cannot see", async () => {
    const cycleId = await createPlan();
    const hidden = catalog.idByIndex[0] as string;
    const rowId = await plannedRow(hidden);
    await db
      .update(exercises)
      .set({ createdBy: otherUserId })
      .where(eq(exercises.id, hidden));

    const { body } = await activate(cycleId);

    expect(body.error.details?.problems).toEqual([
      {
        dayIndex: 0,
        dayName: "Upper A",
        plannedExerciseId: rowId,
        exerciseName: "Unavailable exercise",
        reason: "this exercise is no longer available to you. Replace it or remove it.",
      },
    ]);
    expect(JSON.stringify(body)).not.toContain(nameOf(0));
  });

  it("gives a retired exercise its own reason", async () => {
    const cycleId = await createPlan();
    await db
      .update(exercises)
      .set({ active: false })
      .where(eq(exercises.id, catalog.idByIndex[2] as string));

    const { body } = await activate(cycleId);

    expect(body.error.details?.problems).toEqual([
      expect.objectContaining({
        dayIndex: 2,
        exerciseName: nameOf(2),
        reason:
          "this exercise has been retired from the library. Replace it or remove it.",
      }),
    ]);
  });

  it("says what to do about a missing day, which no row can show", async () => {
    const cycleId = await createPlan();
    await db.delete(workoutDays).where(eq(workoutDays.dayOffset, CYCLE_LAST_OFFSET));

    const { body } = await activate(cycleId);

    expect(body.error.details?.problems).toEqual([
      expect.objectContaining({
        dayIndex: null,
        plannedExerciseId: null,
        reason: expect.stringMatching(
          /Check the start date and save the plan again\.$/,
        ),
      }),
    ]);
  });

  it("points at the day whose stored order is damaged", async () => {
    const cycleId = await createPlan();
    const [day] = await db
      .select({ id: workoutDays.id })
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, cycleId))
      .orderBy(asc(workoutDays.dayOffset))
      .limit(1);
    await db
      .update(plannedExercises)
      .set({ position: 0 })
      .where(eq(plannedExercises.id, await plannedRow(catalog.idByIndex[1] as string)));

    const { body } = await activate(cycleId);

    expect(day).toBeDefined();
    expect(body.error.details?.problems).toEqual([
      expect.objectContaining({
        dayIndex: 0,
        dayName: "Upper A",
        reason:
          "the order of this day's exercises is damaged. Save the plan again to repair it.",
      }),
    ]);
  });
});

/** The last day of a fourteen-day plan; removing it leaves the plan short. */
const CYCLE_LAST_OFFSET = 13;

describe("a refused save", () => {
  it("will not store a target activation would refuse, and names the row", async () => {
    const draft = plan();
    const row = draft.days[0]!.exercises![1]!;
    Object.assign(row, { repMin: null, repMax: null, targetDurationSeconds: 45 });

    const response = await createCycleRoute(request("POST", draft));
    const body = (await response.json()) as {
      error: { message: string; details: { problems: Problem[] } };
    };

    expect(response.status).toBe(400);
    expect(body.error.details.problems).toEqual([
      {
        dayIndex: 0,
        dayName: "Upper A",
        plannedExerciseId: row.id,
        exerciseName: nameOf(1),
        reason: "this exercise is planned by reps, not time.",
      },
    ]);
    expect(await db.select().from(trainingCycles)).toHaveLength(0);
  });

  it("will not replace a draft's plan with one holding such a target either", async () => {
    const cycleId = await createPlan();
    const draft = plan();
    const row = draft.days[0]!.exercises![1]!;
    Object.assign(row, { repMin: null, repMax: null, targetDurationSeconds: 45 });

    const response = await updateCycleRoute(request("PUT", draft), context(cycleId));
    const body = (await response.json()) as {
      error: { message: string; details: { problems: Problem[] } };
    };

    expect(response.status).toBe(400);
    expect(body.error.details.problems).toEqual([
      {
        dayIndex: 0,
        dayName: "Upper A",
        plannedExerciseId: row.id,
        exerciseName: nameOf(1),
        reason: "this exercise is planned by reps, not time.",
      },
    ]);
    // The stored plan is the one created, untouched: nothing holds a time but the hold.
    const stored = await db
      .select({ seconds: plannedExercises.targetDurationSeconds })
      .from(plannedExercises)
      .innerJoin(workoutDays, eq(workoutDays.id, plannedExercises.workoutDayId))
      .where(eq(workoutDays.cycleId, cycleId));
    expect(stored.filter((held) => held.seconds !== null)).toHaveLength(1);
  });
});
