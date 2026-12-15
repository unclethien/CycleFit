import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asc, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  exerciseGroups,
  exercises,
  plannedExercises,
  trainingCycles,
  userProfiles,
  users,
  workoutDays,
} from "@/server/db/schema";
import { apiError } from "@/server/http/request";
import {
  CYCLE_DAY_COUNT,
  emptyCyclePlan,
  type CyclePlanInput,
} from "@/lib/cycles/plan-input";
import {
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import { resetWorkouts } from "../fixtures/workout-plan";
import { getWorkoutSnapshot } from "@/server/services/workout-snapshot";
import { workoutSnapshotSchema } from "@/lib/workouts/snapshot";
import type { PlannedSets } from "@/domain/workouts/planned-set-prescription";

/**
 * The manual cycle builder at the HTTP boundary, against real Postgres.
 *
 * What is worth proving here is mostly about the tree becoming three tables
 * correctly and staying that way: that position comes from array order, that a
 * superset numbers its own members, that replacing a plan does not leave the
 * previous one behind, and that the one-active-cycle rule is enforced by the
 * index rather than by a racy read. Only the auth guard is mocked.
 */

const signedInUser = { id: "", displayName: "Lifter", isAdmin: false };
let authenticated = true;

vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () =>
    Promise.resolve(
      authenticated
        ? { ok: true, user: signedInUser }
        : { ok: false, response: apiError("unauthorized", "Sign in required.") },
    ),
}));

const { GET: listCyclesRoute, POST: createCycleRoute } =
  await import("@/app/api/cycles/route");
const {
  GET: readCycleRoute,
  PUT: updateCycleRoute,
  DELETE: deleteCycleRoute,
} = await import("@/app/api/cycles/[cycleId]/route");
const { POST: activateRoute } =
  await import("@/app/api/cycles/[cycleId]/activate/route");

let catalog: SeededCatalog;
let otherUserId: string;

const STARTS_ON = "2026-09-07";

function json(url: string, method: string, body?: unknown): Request {
  return new Request(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function context(cycleId: string) {
  return { params: Promise.resolve({ cycleId }) };
}

/** A plan with one training day carrying two exercises in a superset. */
function planWithSuperset(): CyclePlanInput {
  const plan = emptyCyclePlan(STARTS_ON) as CyclePlanInput;
  const groupId = uuidv7();

  plan.days[0] = {
    dayOffset: 0,
    name: "Upper A",
    isRest: false,
    estimatedMinutes: 55,
    groups: [
      { id: groupId, kind: "superset", label: "A", rounds: 3, restSecondsAfter: 120 },
    ],
    // The ungrouped exercise comes FIRST on purpose. With the superset at the
    // top, a group position taken from the day's running order would agree with
    // the correct answer by accident and prove nothing.
    exercises: [
      {
        id: uuidv7(),
        exerciseId: catalog.idByIndex[2] as string,
        groupId: null,
        sets: 4,
        targetDurationSeconds: 45,
      },
      {
        id: uuidv7(),
        exerciseId: catalog.idByIndex[0] as string,
        groupId,
        sets: 3,
        repMin: 6,
        repMax: 10,
        targetLoadKg: 102.35,
        targetRir: 2,
        progressionStrategy: "double_progression",
      },
      {
        id: uuidv7(),
        exerciseId: catalog.idByIndex[1] as string,
        groupId,
        sets: 3,
        repMin: 8,
        repMax: 12,
      },
    ],
  };

  plan.days[1] = {
    dayOffset: 1,
    isRest: true,
    name: "Rest",
    groups: [],
    exercises: [],
  };

  return plan;
}

async function createPlan(plan: CyclePlanInput): Promise<string> {
  const response = await createCycleRoute(json("/api/cycles", "POST", plan));
  expect(response.status).toBe(201);
  return (await response.json()).cycleId as string;
}

it("rejects calculated durations that cannot round-trip without leaving partial writes", async () => {
  const valid = planWithSuperset();
  const cycleId = await createPlan(valid);
  const before = await (
    await readCycleRoute(json("/", "GET"), context(cycleId))
  ).json();
  const oversized = planWithSuperset();
  oversized.days[0]!.groups = [];
  oversized.days[0]!.exercises = [
    {
      id: uuidv7(),
      exerciseId: catalog.idByIndex[2]!,
      sets: 1,
      progressionStrategy: "manual",
      plannedSets: {
        version: 1,
        items: [
          {
            setNumber: 1,
            role: "working",
            reps: null,
            durationSeconds: 36_000,
            tempo: null,
          },
        ],
      },
    },
  ];
  expect((await createCycleRoute(json("/api/cycles", "POST", oversized))).status).toBe(
    400,
  );
  expect(await db.select().from(trainingCycles)).toHaveLength(1);
  expect(
    (await updateCycleRoute(json("/", "PUT", oversized), context(cycleId))).status,
  ).toBe(400);
  const after = await (await readCycleRoute(json("/", "GET"), context(cycleId))).json();
  expect(after).toEqual(before);
});

it("recalculates scalar duration after clearing the final individual sequence", async () => {
  const plan = planWithSuperset();
  plan.days[0]!.groups = [];
  plan.days[0]!.exercises = [
    {
      id: uuidv7(),
      exerciseId: catalog.idByIndex[0]!,
      sets: 3,
      repMin: 8,
      repMax: 12,
      restSeconds: 0,
      progressionStrategy: "manual",
      plannedSets: {
        version: 1,
        items: [1, 2, 3].map((setNumber) => ({
          setNumber,
          role: "working" as const,
          reps: 12,
          durationSeconds: null,
          tempo: "5050",
        })),
      },
    },
  ];
  const cycleId = await createPlan(plan);
  const before = await (
    await readCycleRoute(json("/", "GET"), context(cycleId))
  ).json();
  // 5-second phases make a rep ten seconds: 3 min warm-up + 3 × 120 s of work
  // + 90 s setup, and no warm-up sets because the plan wrote none.
  expect(before.cycle.days[0].estimatedMinutes).toBe(11);
  plan.days[0]!.estimatedMinutes = 11;
  plan.days[0]!.exercises[0]!.plannedSets = null;
  expect(
    (await updateCycleRoute(json("/", "PUT", plan), context(cycleId))).status,
  ).toBe(200);
  const after = await (await readCycleRoute(json("/", "GET"), context(cycleId))).json();
  // Scalar again: 3 sets of 12 reps at 3 s, no rest, plus the general warm-up and setup.
  expect(after.cycle.days[0].estimatedMinutes).toBe(6);
});

beforeEach(async () => {
  // The plans here are dated in early September, and a plan whose last day has
  // passed cannot be started. Only the Date is faked: the pool's driver needs
  // real timers.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-09-08T12:00:00Z"));
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  authenticated = true;
  signedInUser.id = uuidv7();
  otherUserId = uuidv7();

  await db.insert(users).values([
    { id: signedInUser.id, username: "cycle-builder-route-1", displayName: "Lifter" },
    { id: otherUserId, username: "cycle-builder-route-2", displayName: "Someone else" },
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

describe("POST /api/cycles", () => {
  it("writes fourteen days and the plan tree beneath them", async () => {
    const cycleId = await createPlan(planWithSuperset());

    const [cycle] = await db
      .select()
      .from(trainingCycles)
      .where(eq(trainingCycles.id, cycleId));

    expect(cycle?.status).toBe("draft");
    expect(cycle?.source).toBe("manual");
    expect(cycle?.startsOn).toBe(STARTS_ON);
    // starts_on + 13, inclusive of both ends.
    expect(cycle?.endsOn).toBe("2026-09-20");

    const days = await db
      .select()
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, cycleId))
      .orderBy(asc(workoutDays.dayOffset));

    expect(days).toHaveLength(CYCLE_DAY_COUNT);
    expect(days.map((day) => day.dayOffset)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13,
    ]);
    expect(days[1]?.isRest).toBe(true);
  });

  it("assigns position from array order and numbers a group's own members", async () => {
    const cycleId = await createPlan(planWithSuperset());

    const [day] = await db
      .select({ id: workoutDays.id })
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, cycleId))
      .orderBy(asc(workoutDays.dayOffset))
      .limit(1);

    const planned = await db
      .select({
        position: plannedExercises.position,
        groupId: plannedExercises.groupId,
        groupPosition: plannedExercises.groupPosition,
      })
      .from(plannedExercises)
      .where(eq(plannedExercises.workoutDayId, day?.id as string))
      .orderBy(asc(plannedExercises.position));

    expect(planned.map((row) => row.position)).toEqual([0, 1, 2]);
    // Ungrouped work carries no group position at all.
    expect(planned[0]?.groupId).toBeNull();
    expect(planned[0]?.groupPosition).toBeNull();
    // A superset numbers itself A1, A2 — the day's running order would make
    // these 1 and 2, which is what the user would then read on the screen.
    expect(planned[1]?.groupPosition).toBe(0);
    expect(planned[2]?.groupPosition).toBe(1);
  });

  it("keeps a numeric target exact rather than round-tripping it through a float", async () => {
    const cycleId = await createPlan(planWithSuperset());
    const body = await (
      await readCycleRoute(json("/", "GET"), context(cycleId))
    ).json();

    expect(body.cycle.days[0].exercises[1].targetLoadKg).toBe(102.35);
  });

  it("refuses a plan shorter than any cycle", async () => {
    const plan = emptyCyclePlan(STARTS_ON) as CyclePlanInput;
    plan.days = plan.days.slice(0, 10);

    const response = await createCycleRoute(json("/api/cycles", "POST", plan));
    expect(response.status).toBe(400);
  });

  it("refuses a duplicate day offset rather than letting the unique key 500", async () => {
    const plan = emptyCyclePlan(STARTS_ON) as CyclePlanInput;
    plan.days[5] = { ...plan.days[5], dayOffset: 4 } as CyclePlanInput["days"][number];

    const response = await createCycleRoute(json("/api/cycles", "POST", plan));
    expect(response.status).toBe(400);
  });

  it("refuses a rest day that carries exercises", async () => {
    const plan = planWithSuperset();
    plan.days[0] = { ...plan.days[0], isRest: true } as CyclePlanInput["days"][number];

    const response = await createCycleRoute(json("/api/cycles", "POST", plan));
    expect(response.status).toBe(400);
  });

  it("refuses an exercise pointing at a group that is not on its day", async () => {
    const plan = planWithSuperset();
    const day = plan.days[0] as { exercises: { groupId: string | null }[] };
    day.exercises[1] = { ...day.exercises[1], groupId: uuidv7() } as never;

    // The FK is ON DELETE SET NULL, so this would insert cleanly and silently
    // un-group the exercise rather than failing.
    const response = await createCycleRoute(json("/api/cycles", "POST", plan));
    expect(response.status).toBe(400);
  });

  it("refuses a rep range that runs backwards", async () => {
    const plan = planWithSuperset();
    const day = plan.days[0] as { exercises: Record<string, unknown>[] };
    day.exercises[1] = { ...day.exercises[1], repMin: 12, repMax: 6 };

    const response = await createCycleRoute(json("/api/cycles", "POST", plan));
    expect(response.status).toBe(400);
  });

  it("refuses an exercise the catalog has retired, and writes nothing", async () => {
    await db
      .update(exercises)
      .set({ active: false })
      .where(eq(exercises.id, catalog.idByIndex[0] as string));

    const response = await createCycleRoute(
      json("/api/cycles", "POST", planWithSuperset()),
    );

    // The FK cannot see `active`, so without the pre-check this would insert
    // cleanly and the day would simply refuse to open later.
    expect(response.status).toBe(400);
    expect(await db.select().from(trainingCycles)).toEqual([]);
  });

  it("refuses a rule that takes a share of a maximum on an assisted exercise", async () => {
    const assistedId = catalog.idByIndex[0] as string;
    await db
      .update(exercises)
      .set({ assisted: true })
      .where(eq(exercises.id, assistedId));
    const plan = planWithSuperset();
    const day = plan.days[0] as { exercises: Record<string, unknown>[] };
    day.exercises[1] = {
      ...day.exercises[1],
      progressionStrategy: "training_max",
      trainingMaxKg: 100,
    };

    const created = await createCycleRoute(json("/api/cycles", "POST", plan));
    expect(created.status).toBe(400);
    expect((await created.json()).error.message).toContain("records assistance");
    expect(await db.select().from(trainingCycles)).toEqual([]);

    // An assisted exercise still takes a rule it can carry.
    day.exercises[1] = {
      ...day.exercises[1],
      progressionStrategy: "double_progression",
      trainingMaxKg: null,
    };
    const cycleId = await createPlan(plan);

    // The same refusal on the editor's own save.
    day.exercises[1] = { ...day.exercises[1], progressionStrategy: "percentage_based" };
    const saved = await updateCycleRoute(
      json(`/api/cycles/${cycleId}`, "PUT", plan),
      context(cycleId),
    );
    expect(saved.status).toBe(400);
  });

  it("refuses an anonymous caller", async () => {
    authenticated = false;
    const response = await createCycleRoute(
      json("/api/cycles", "POST", planWithSuperset()),
    );
    expect(response.status).toBe(401);
  });
});

describe("a cycle's length at the write boundary", () => {
  /** A Wednesday: a first cycle from here is nineteen days, to Sunday the 27th. */
  const WEDNESDAY = "2026-09-09";

  async function finishACycle(): Promise<void> {
    await db.insert(trainingCycles).values({
      id: uuidv7(),
      userId: signedInUser.id,
      status: "completed",
      startsOn: "2026-08-24",
      endsOn: "2026-09-06",
      source: "manual",
    });
  }

  /** A draft written when a first cycle ended on the nearest Sunday: twelve days. */
  async function legacyDraft(): Promise<string> {
    const cycleId = uuidv7();
    await db.insert(trainingCycles).values({
      id: cycleId,
      userId: signedInUser.id,
      status: "draft",
      startsOn: WEDNESDAY,
      endsOn: "2026-09-20",
      source: "manual",
    });
    await db.insert(workoutDays).values(
      Array.from({ length: 12 }, (_unused, dayOffset) => ({
        id: uuidv7(),
        cycleId,
        dayOffset,
        isRest: true,
      })),
    );
    return cycleId;
  }

  it("stores a hand-built first plan through the first Sunday 13 days out", async () => {
    const cycleId = await createPlan(emptyCyclePlan(WEDNESDAY, 19) as CyclePlanInput);

    const [cycle] = await db
      .select({ startsOn: trainingCycles.startsOn, endsOn: trainingCycles.endsOn })
      .from(trainingCycles)
      .where(eq(trainingCycles.id, cycleId));
    expect(cycle).toEqual({ startsOn: WEDNESDAY, endsOn: "2026-09-27" });

    const body = await (
      await readCycleRoute(json("/", "GET"), context(cycleId))
    ).json();
    expect(body.cycle.firstCycle).toBe(true);
    expect(body.cycle.days).toHaveLength(19);

    expect((await activateRoute(json("/", "POST"), context(cycleId))).status).toBe(200);

    // The offline snapshot carries the nineteen-day length and still parses.
    const snapshot = workoutSnapshotSchema.parse(
      await getWorkoutSnapshot(signedInUser.id, new Date("2026-09-27T15:00:00Z")),
    );
    expect(snapshot.todayPlan?.cycleDayCount).toBe(19);
    expect(snapshot.todayPlan?.dayOffset).toBe(18);
  });

  it("stores an eighteen-day first plan that starts on a Thursday", async () => {
    const cycleId = await createPlan(
      emptyCyclePlan("2026-09-10", 18) as CyclePlanInput,
    );

    const [cycle] = await db
      .select({ endsOn: trainingCycles.endsOn })
      .from(trainingCycles)
      .where(eq(trainingCycles.id, cycleId));
    expect(cycle?.endsOn).toBe("2026-09-27");
  });

  it("refuses a first plan of fourteen days that starts mid-week", async () => {
    const response = await createCycleRoute(
      json("/api/cycles", "POST", emptyCyclePlan(WEDNESDAY)),
    );

    expect(response.status).toBe(400);
    expect((await response.json()).error.details).toEqual({
      reason: "wrong_cycle_length",
      expectedDays: 19,
    });
    expect(await db.select().from(trainingCycles)).toHaveLength(0);
  });

  it("refuses a new first plan of the earlier twelve days", async () => {
    const response = await createCycleRoute(
      json("/api/cycles", "POST", emptyCyclePlan(WEDNESDAY, 12)),
    );

    expect(response.status).toBe(400);
    expect((await response.json()).error.details).toEqual({
      reason: "wrong_cycle_length",
      expectedDays: 19,
    });
  });

  it("refuses a plan longer than any first cycle even though a stored cycle may run 28 days", async () => {
    for (const dayCount of [20, 28]) {
      const response = await createCycleRoute(
        json("/api/cycles", "POST", emptyCyclePlan(WEDNESDAY, dayCount)),
      );

      expect(response.status).toBe(400);
      expect((await response.json()).error.details).toEqual({
        reason: "wrong_cycle_length",
        expectedDays: 19,
      });
    }
    expect(await db.select().from(trainingCycles)).toHaveLength(0);
  });

  it("refuses a later plan that is not fourteen days", async () => {
    await finishACycle();

    const response = await createCycleRoute(
      json("/api/cycles", "POST", emptyCyclePlan(WEDNESDAY, 19)),
    );
    expect(response.status).toBe(400);
    expect((await response.json()).error.details).toEqual({
      reason: "wrong_cycle_length",
      expectedDays: 14,
    });

    const cycleId = await createPlan(emptyCyclePlan(WEDNESDAY) as CyclePlanInput);
    const body = await (
      await readCycleRoute(json("/", "GET"), context(cycleId))
    ).json();
    expect(body.cycle.firstCycle).toBe(false);
    expect(body.cycle.endsOn).toBe("2026-09-22");
  });

  it("refuses an edit that moves a first plan's start without resizing it", async () => {
    const cycleId = await createPlan(emptyCyclePlan(STARTS_ON) as CyclePlanInput);

    const moved = emptyCyclePlan(WEDNESDAY);
    const response = await updateCycleRoute(json("/", "PUT", moved), context(cycleId));
    expect(response.status).toBe(400);
    expect((await response.json()).error.details).toMatchObject({ expectedDays: 19 });

    const resized = await updateCycleRoute(
      json("/", "PUT", emptyCyclePlan(WEDNESDAY, 19)),
      context(cycleId),
    );
    expect(resized.status).toBe(200);
    const [cycle] = await db
      .select({ endsOn: trainingCycles.endsOn })
      .from(trainingCycles)
      .where(eq(trainingCycles.id, cycleId));
    expect(cycle?.endsOn).toBe("2026-09-27");
  });

  it("keeps saving a draft written under the earlier rule while its start is unchanged", async () => {
    const cycleId = await legacyDraft();

    const same = await updateCycleRoute(
      json("/", "PUT", emptyCyclePlan(WEDNESDAY, 12)),
      context(cycleId),
    );
    expect(same.status).toBe(200);
    const [cycle] = await db
      .select({ endsOn: trainingCycles.endsOn })
      .from(trainingCycles)
      .where(eq(trainingCycles.id, cycleId));
    expect(cycle?.endsOn).toBe("2026-09-20");

    // Moving the start asks for the current rule: Thursday is eighteen days.
    const moved = await updateCycleRoute(
      json("/", "PUT", emptyCyclePlan("2026-09-10", 12)),
      context(cycleId),
    );
    expect(moved.status).toBe(400);
    expect((await moved.json()).error.details).toMatchObject({ expectedDays: 18 });
  });
});

describe("GET /api/cycles", () => {
  it("lists only this user's cycles, with their counts", async () => {
    const mine = signedInUser.id;
    const cycleId = await createPlan(planWithSuperset());

    signedInUser.id = otherUserId;
    await createPlan(planWithSuperset());
    signedInUser.id = mine;

    const body = await (await listCyclesRoute()).json();

    expect(body.cycles).toHaveLength(1);
    expect(body.cycles[0].id).toBe(cycleId);
    expect(body.cycles[0].workoutDayCount).toBe(CYCLE_DAY_COUNT);
    expect(body.cycles[0].plannedExerciseCount).toBe(3);
    // A cycle a person wrote has no draft behind it, so nothing to review.
    expect(body.cycles[0].draft).toBeNull();
  });
});

describe("GET /api/cycles/[cycleId]", () => {
  it("returns the tree the editor renders from", async () => {
    const cycleId = await createPlan(planWithSuperset());
    const body = await (
      await readCycleRoute(json("/", "GET"), context(cycleId))
    ).json();

    expect(body.cycle.days).toHaveLength(CYCLE_DAY_COUNT);
    expect(body.cycle.days[0].groups).toHaveLength(1);
    expect(body.cycle.days[0].groups[0].kind).toBe("superset");
    expect(body.cycle.days[0].exercises).toHaveLength(3);
    // Joined so the editor can label a row without a second round-trip.
    expect(body.cycle.days[0].exercises[0].exerciseName).toBeTruthy();
    expect(body.cycle.days[0].exercises[1].progressionStrategy).toBe(
      "double_progression",
    );
    expect(body.cycle.source).toBe("manual");
    expect(body.cycle.draft).toBeNull();
  });

  it("answers not-found for another user's cycle", async () => {
    const cycleId = await createPlan(planWithSuperset());
    signedInUser.id = otherUserId;

    const response = await readCycleRoute(json("/", "GET"), context(cycleId));
    // Not 403: answering differently would confirm the id exists.
    expect(response.status).toBe(404);
  });
});

describe("PUT /api/cycles/[cycleId]", () => {
  it("preserves omitted individual targets, rejects incompatible legacy edits, and permits explicit clearing", async () => {
    const plan = planWithSuperset();
    const exercise = plan.days[0]!.exercises![1]!;
    const sequence: PlannedSets = {
      version: 1,
      items: [12, 10, 8].map((reps, index) => ({
        setNumber: index + 1,
        role: index === 0 ? "warmup" : "working",
        reps,
        durationSeconds: null,
        tempo: "3010",
      })),
    };
    exercise.plannedSets = sequence;
    exercise.progressionStrategy = "manual";
    const cycleId = await createPlan(plan);
    delete exercise.plannedSets;
    plan.goal = "Legacy editor changes only the title";
    expect(
      (await updateCycleRoute(json("/", "PUT", plan), context(cycleId))).status,
    ).toBe(200);
    let body = await (await readCycleRoute(json("/", "GET"), context(cycleId))).json();
    expect(body.cycle.days[0].exercises[1].plannedSets).toEqual(sequence);
    exercise.sets = 4;
    plan.goal = "Must not be written";
    expect(
      (await updateCycleRoute(json("/", "PUT", plan), context(cycleId))).status,
    ).toBe(409);
    body = await (await readCycleRoute(json("/", "GET"), context(cycleId))).json();
    expect(body.cycle.goal).toBe("Legacy editor changes only the title");
    expect(body.cycle.days[0].exercises[1].sets).toBe(3);
    expect(body.cycle.days[0].exercises[1].plannedSets).toEqual(sequence);
    exercise.plannedSets = null;
    expect(
      (await updateCycleRoute(json("/", "PUT", plan), context(cycleId))).status,
    ).toBe(200);
    body = await (await readCycleRoute(json("/", "GET"), context(cycleId))).json();
    expect(body.cycle.days[0].exercises[1].plannedSets).toBeNull();
  });

  it("round-trips prescriptions to the offline snapshot and never edits an active plan", async () => {
    const plan = planWithSuperset();
    const exercise = plan.days[0]!.exercises![1]!;
    exercise.progressionStrategy = "manual";
    exercise.plannedSets = {
      version: 1,
      items: [12, 10, 8].map((reps, index) => ({
        setNumber: index + 1,
        role: "working",
        reps,
        durationSeconds: null,
        tempo: "30X0",
      })),
    };
    const cycleId = await createPlan(plan);
    expect((await activateRoute(json("/", "POST"), context(cycleId))).status).toBe(200);
    const snapshot = workoutSnapshotSchema.parse(
      await getWorkoutSnapshot(signedInUser.id, new Date("2026-09-07T15:00:00Z")),
    );
    const row = snapshot.todayPlan?.plannedExercises.find(
      (row) => row.id === exercise.id,
    );
    expect(row?.plannedSets).toEqual(exercise.plannedSets);
    expect(row?.prescription?.kind).toBe("off");
    expect(row?.prescription?.why?.[0]).toMatch(/You set each one yourself/);
    exercise.plannedSets = null;
    expect(
      (await updateCycleRoute(json("/", "PUT", plan), context(cycleId))).status,
    ).toBe(409);
    const again = await getWorkoutSnapshot(
      signedInUser.id,
      new Date("2026-09-07T15:00:00Z"),
    );
    expect(
      again.todayPlan?.plannedExercises.find((row) => row.id === exercise.id)
        ?.plannedSets,
    ).toEqual(row?.plannedSets);
  });
  it("replaces the plan rather than accumulating a second copy", async () => {
    const cycleId = await createPlan(planWithSuperset());

    const replacement = emptyCyclePlan("2026-10-05") as CyclePlanInput;
    replacement.days[3] = {
      dayOffset: 3,
      name: "Only day",
      isRest: false,
      groups: [],
      exercises: [
        {
          id: uuidv7(),
          exerciseId: catalog.idByIndex[4] as string,
          groupId: null,
          sets: 5,
        },
      ],
    } as CyclePlanInput["days"][number];

    const response = await updateCycleRoute(
      json(`/api/cycles/${cycleId}`, "PUT", replacement),
      context(cycleId),
    );
    expect(response.status).toBe(200);

    const days = await db
      .select()
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, cycleId));
    expect(days).toHaveLength(CYCLE_DAY_COUNT);

    const allPlanned = await db.select().from(plannedExercises);
    expect(allPlanned).toHaveLength(1);

    // The old superset's group went with its day.
    expect(await db.select().from(exerciseGroups)).toEqual([]);

    const [cycle] = await db
      .select()
      .from(trainingCycles)
      .where(eq(trainingCycles.id, cycleId));
    expect(cycle?.startsOn).toBe("2026-10-05");
    expect(cycle?.endsOn).toBe("2026-10-18");
  });

  it("refuses to edit a cycle that is already live", async () => {
    const cycleId = await createPlan(planWithSuperset());
    await activateRoute(json("/", "POST"), context(cycleId));

    const response = await updateCycleRoute(
      json(`/api/cycles/${cycleId}`, "PUT", planWithSuperset()),
      context(cycleId),
    );

    // Sessions are logged against these planned_exercises rows; replacing them
    // would orphan real training history.
    expect(response.status).toBe(409);

    const planned = await db.select().from(plannedExercises);
    expect(planned).toHaveLength(3);
  });

  it("answers not-found for another user's cycle", async () => {
    const cycleId = await createPlan(planWithSuperset());
    signedInUser.id = otherUserId;

    const response = await updateCycleRoute(
      json(`/api/cycles/${cycleId}`, "PUT", planWithSuperset()),
      context(cycleId),
    );
    expect(response.status).toBe(404);
  });

  it("changes only the cycle it was asked about", async () => {
    const mine = signedInUser.id;
    const mineId = await createPlan(planWithSuperset());

    signedInUser.id = otherUserId;
    const theirsId = await createPlan(planWithSuperset());
    signedInUser.id = mine;

    const moved = emptyCyclePlan("2026-11-02") as CyclePlanInput;
    await updateCycleRoute(
      json(`/api/cycles/${mineId}`, "PUT", moved),
      context(mineId),
    );

    // A second cycle exists on purpose. With only one row in the table, a write
    // that had lost its WHERE clause entirely would still look correct.
    const [theirs] = await db
      .select({ startsOn: trainingCycles.startsOn, goal: trainingCycles.goal })
      .from(trainingCycles)
      .where(eq(trainingCycles.id, theirsId));

    expect(theirs?.startsOn).toBe(STARTS_ON);

    const theirDays = await db
      .select()
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, theirsId));
    expect(theirDays).toHaveLength(CYCLE_DAY_COUNT);

    const theirPlanned = await db
      .select({ id: plannedExercises.id })
      .from(plannedExercises)
      .innerJoin(workoutDays, eq(workoutDays.id, plannedExercises.workoutDayId))
      .where(eq(workoutDays.cycleId, theirsId));
    expect(theirPlanned).toHaveLength(3);
  });
});

describe("POST /api/cycles/[cycleId]/activate", () => {
  it("makes a draft live", async () => {
    const cycleId = await createPlan(planWithSuperset());

    const response = await activateRoute(json("/", "POST"), context(cycleId));
    expect(response.status).toBe(200);

    const [cycle] = await db
      .select()
      .from(trainingCycles)
      .where(eq(trainingCycles.id, cycleId));
    expect(cycle?.status).toBe("active");
    expect(cycle?.approvedAt).toBeInstanceOf(Date);
  });

  it("refuses a second active cycle with a conflict, not a fault", async () => {
    const first = await createPlan(planWithSuperset());
    const second = await createPlan(planWithSuperset());

    expect((await activateRoute(json("/", "POST"), context(first))).status).toBe(200);

    // The partial unique index is the arbiter — an application pre-read would
    // race under READ COMMITTED.
    const response = await activateRoute(json("/", "POST"), context(second));
    expect(response.status).toBe(409);

    const [stillDraft] = await db
      .select({ status: trainingCycles.status })
      .from(trainingCycles)
      .where(eq(trainingCycles.id, second));
    expect(stillDraft?.status).toBe("draft");
  });

  it("refuses to re-activate a cycle that is not a draft", async () => {
    const cycleId = await createPlan(planWithSuperset());
    await activateRoute(json("/", "POST"), context(cycleId));

    const response = await activateRoute(json("/", "POST"), context(cycleId));
    expect(response.status).toBe(409);
  });

  it("refuses a cycle missing days", async () => {
    const cycleId = await createPlan(planWithSuperset());
    await db.delete(workoutDays).where(eq(workoutDays.dayOffset, 13));

    const response = await activateRoute(json("/", "POST"), context(cycleId));
    // A short cycle would activate and leave /today with nothing to schedule.
    expect(response.status).toBe(400);
  });

  it("revalidates retired exercises before activation", async () => {
    const cycleId = await createPlan(planWithSuperset());
    await db
      .update(exercises)
      .set({ active: false })
      .where(eq(exercises.id, catalog.idByIndex[0] as string));

    const response = await activateRoute(json("/", "POST"), context(cycleId));

    expect(response.status).toBe(400);
    const [cycle] = await db
      .select({ status: trainingCycles.status })
      .from(trainingCycles)
      .where(eq(trainingCycles.id, cycleId));
    expect(cycle?.status).toBe("draft");
  });

  it("revalidates the rest-day invariant", async () => {
    const cycleId = await createPlan(planWithSuperset());
    const [firstDay] = await db
      .select({ id: workoutDays.id })
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, cycleId))
      .orderBy(asc(workoutDays.dayOffset))
      .limit(1);
    if (!firstDay) throw new Error("fixture produced no days");

    await db
      .update(workoutDays)
      .set({ isRest: true })
      .where(eq(workoutDays.id, firstDay.id));

    const response = await activateRoute(json("/", "POST"), context(cycleId));

    expect(response.status).toBe(400);
  });

  it("revalidates that exercise groups belong to the same day", async () => {
    const cycleId = await createPlan(planWithSuperset());
    const days = await db
      .select({ id: workoutDays.id })
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, cycleId))
      .orderBy(asc(workoutDays.dayOffset))
      .limit(2);
    const firstDay = days[0];
    const secondDay = days[1];
    if (!firstDay || !secondDay) throw new Error("fixture produced no days");

    const wrongDayGroup = uuidv7();
    await db.insert(exerciseGroups).values({
      id: wrongDayGroup,
      workoutDayId: secondDay.id,
      kind: "superset",
      position: 0,
    });
    const [planned] = await db
      .select({ id: plannedExercises.id })
      .from(plannedExercises)
      .where(eq(plannedExercises.workoutDayId, firstDay.id))
      .limit(1);
    await db
      .update(plannedExercises)
      .set({ groupId: wrongDayGroup })
      .where(eq(plannedExercises.id, planned?.id as string));

    const response = await activateRoute(json("/", "POST"), context(cycleId));

    expect(response.status).toBe(400);
  });

  it("revalidates stored exercise positions before activation", async () => {
    const cycleId = await createPlan(planWithSuperset());
    const [firstDay] = await db
      .select({ id: workoutDays.id })
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, cycleId))
      .orderBy(asc(workoutDays.dayOffset))
      .limit(1);
    if (!firstDay) throw new Error("fixture produced no days");

    const exercisesOnDay = await db
      .select({ id: plannedExercises.id })
      .from(plannedExercises)
      .where(eq(plannedExercises.workoutDayId, firstDay.id))
      .orderBy(asc(plannedExercises.position));
    const second = exercisesOnDay[1];
    if (!second) throw new Error("fixture produced too few exercises");
    await db
      .update(plannedExercises)
      .set({ position: 0 })
      .where(eq(plannedExercises.id, second.id));

    expect((await activateRoute(json("/", "POST"), context(cycleId))).status).toBe(400);
  });

  it("revalidates stored group positions before activation", async () => {
    const cycleId = await createPlan(planWithSuperset());
    const [firstDay] = await db
      .select({ id: workoutDays.id })
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, cycleId))
      .orderBy(asc(workoutDays.dayOffset))
      .limit(1);
    if (!firstDay) throw new Error("fixture produced no days");

    await db.insert(exerciseGroups).values({
      id: uuidv7(),
      workoutDayId: firstDay.id,
      kind: "circuit",
      position: 0,
    });

    expect((await activateRoute(json("/", "POST"), context(cycleId))).status).toBe(400);
  });

  it("revalidates stored positions within a group before activation", async () => {
    const cycleId = await createPlan(planWithSuperset());
    const [grouped] = await db
      .select({ id: plannedExercises.id })
      .from(plannedExercises)
      .where(eq(plannedExercises.exerciseId, catalog.idByIndex[0] as string))
      .limit(1);
    if (!grouped) throw new Error("fixture produced no grouped exercise");
    await db
      .update(plannedExercises)
      .set({ groupPosition: null })
      .where(eq(plannedExercises.id, grouped.id));

    expect((await activateRoute(json("/", "POST"), context(cycleId))).status).toBe(400);
  });

  it("revalidates modality-appropriate targets before activation", async () => {
    const cycleId = await createPlan(planWithSuperset());
    const bodyweightExerciseId = catalog.idByIndex[1] as string;
    const [planned] = await db
      .select({ id: plannedExercises.id })
      .from(plannedExercises)
      .where(eq(plannedExercises.exerciseId, bodyweightExerciseId))
      .limit(1);
    await db
      .update(plannedExercises)
      .set({ targetLoadKg: "20.00" })
      .where(eq(plannedExercises.id, planned?.id as string));

    const response = await activateRoute(json("/", "POST"), context(cycleId));

    expect(response.status).toBe(400);
  });

  it("waits for a concurrent exercise retirement before activation", async () => {
    const cycleId = await createPlan(planWithSuperset());
    const exerciseId = catalog.idByIndex[0];
    if (!exerciseId) throw new Error("fixture catalog is empty");

    const holder = await pool.connect();
    try {
      await holder.query("begin");
      await holder.query("update exercises set active = false where id = $1", [
        exerciseId,
      ]);

      let settled = false;
      const activation = activateRoute(json("/", "POST"), context(cycleId)).then(
        (response) => {
          settled = true;
          return response;
        },
      );

      await new Promise((resolve) => setTimeout(resolve, 300));
      // Activation takes a shared lock on every canonical exercise before it
      // validates. It cannot approve the stale pre-retirement catalog state.
      expect(settled).toBe(false);

      await holder.query("commit");
      const response = await activation;
      expect(response.status).toBe(400);

      const [cycle] = await db
        .select({ status: trainingCycles.status })
        .from(trainingCycles)
        .where(eq(trainingCycles.id, cycleId));
      expect(cycle?.status).toBe("draft");
    } finally {
      await holder.query("rollback");
      holder.release();
    }
  });

  it("answers not-found for another user's cycle", async () => {
    const cycleId = await createPlan(planWithSuperset());
    signedInUser.id = otherUserId;

    const response = await activateRoute(json("/", "POST"), context(cycleId));
    expect(response.status).toBe(404);
  });
});

describe("DELETE /api/cycles/[cycleId]", () => {
  it("throws a draft away", async () => {
    const cycleId = await createPlan(planWithSuperset());

    const response = await deleteCycleRoute(json("/", "DELETE"), context(cycleId));
    expect(response.status).toBe(200);
    expect(await db.select().from(trainingCycles)).toEqual([]);
  });

  it("deletes a live cycle nobody trained on", async () => {
    const cycleId = await createPlan(planWithSuperset());
    await activateRoute(json("/", "POST"), context(cycleId));

    const response = await deleteCycleRoute(json("/", "DELETE"), context(cycleId));
    expect(response.status).toBe(200);
    expect(await db.select().from(trainingCycles)).toEqual([]);
  });

  it("refuses to delete another user's draft", async () => {
    const cycleId = await createPlan(planWithSuperset());
    signedInUser.id = otherUserId;

    const response = await deleteCycleRoute(json("/", "DELETE"), context(cycleId));
    expect(response.status).toBe(404);
    expect(await db.select().from(trainingCycles)).toHaveLength(1);
  });
});
