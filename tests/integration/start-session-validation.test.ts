import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { db, pool } from "@/server/db/client";
import {
  exercises,
  trainingCycles,
  users,
  userProfiles,
  workoutSessions,
} from "@/server/db/schema";
import { getWorkoutSnapshot } from "@/server/services/workout-snapshot";
import { startSession } from "@/server/repositories/session-start";
import { materializeSession } from "@/lib/workouts/materialize-session";
import {
  REPEAT_NOT_CONFIRMED_CODE,
  workoutOperationSchema,
  type OperationOf,
} from "@/lib/workouts/operations";
import { resetCatalog, seedCatalog } from "../fixtures/exercise-catalog";
import {
  resetWorkouts,
  seedPlan,
  valueLessTargetFor,
  type SeededPlan,
} from "../fixtures/workout-plan";

/**
 * Every refusal `startSession` can give, pinned by reason and message.
 *
 * The validator is long and its checks are ordered: an earlier check shadows a
 * later one, so a mutation that wants to reach check N has to leave checks
 * 1..N-1 satisfied. The cases below therefore drop the frozen context or the
 * captured targets when the check under test sits behind them.
 */

let userId: string;
let plan: SeededPlan;
const NOW = new Date("2026-08-25T18:00:00Z");

type Start = OperationOf<"start_session">;

beforeEach(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  const catalog = await seedCatalog();
  userId = uuidv7();
  await db
    .insert(users)
    .values({ id: userId, username: "start-validation", displayName: "Lifter" });
  await db
    .insert(userProfiles)
    .values({ userId, timezone: "America/Chicago", unitSystem: "metric" });
  plan = await seedPlan({ userId, catalog, startsOn: "2026-08-25" });
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

async function baseStart(repeat?: boolean): Promise<Start> {
  const snapshot = await getWorkoutSnapshot(userId, NOW);
  if (!snapshot.todayPlan) throw new Error("Expected today's plan");
  const session = materializeSession(snapshot.todayPlan, {
    now: NOW,
    timezone: "America/Chicago",
    exerciseNames: snapshot.exerciseNames,
    ...(repeat === undefined ? {} : { repeat }),
  });
  return workoutOperationSchema.options[0].parse({
    operationId: uuidv7(),
    kind: "start_session",
    entityId: session.sessionId,
    payload: session.payload,
  });
}

function attempt(operation: Start) {
  return db.transaction((tx) => startSession(tx, userId, operation));
}

function firstLog(operation: Start) {
  const log = operation.payload.exerciseLogs[0];
  if (!log) throw new Error("the start carries no exercise log");
  return log;
}

function firstTarget(operation: Start) {
  const target = firstLog(operation).targetSnapshot;
  if (!target) throw new Error("the first log carries no captured targets");
  return target;
}

function context(operation: Start) {
  const found = operation.payload.startContext;
  if (!found) throw new Error("the start carries no frozen context");
  return found;
}

/** Drops provenance a later check never reaches while an earlier one still would. */
function withoutFrozenState(operation: Start) {
  delete operation.payload.startContext;
  for (const log of operation.payload.exerciseLogs) delete log.targetSnapshot;
}

/** A start on no plan, with the empty targets the phone records for each exercise. */
async function asAdHoc(operation: Start) {
  withoutFrozenState(operation);
  delete operation.payload.cycleId;
  delete operation.payload.workoutDayId;
  delete operation.payload.planRevision;
  delete operation.payload.plannedFor;
  for (const log of operation.payload.exerciseLogs) {
    delete log.plannedExerciseId;
    log.targetSnapshot = await valueLessTargetFor(log);
  }
}

const conflicts = (message: string) => ({ ok: false, reason: "conflict", message });
const missing = (message: string) => ({ ok: false, reason: "not_found", message });

describe("an ordinary planned start", () => {
  it("is admitted", async () => {
    const start = await baseStart();
    const result = await attempt(start);
    expect(result.ok).toBe(true);
  });
});

describe("the frozen context", () => {
  it("must match the start's own provenance", async () => {
    const start = await baseStart();
    context(start).plannedFor = "2026-08-26";
    expect(await attempt(start)).toEqual(
      conflicts("Frozen session provenance does not match the start."),
    );
  });

  it("must retain every original slot on an ordinary start", async () => {
    const start = await baseStart();
    context(start).acceptedSlotIds.pop();
    expect(await attempt(start)).toEqual(
      conflicts("An ordinary start must retain every original slot."),
    );
  });

  it("must keep the captured targets of every accepted slot", async () => {
    const start = await baseStart();
    delete firstLog(start).targetSnapshot;
    expect(await attempt(start)).toEqual(
      conflicts("Frozen slot identities do not match the workout."),
    );
  });

  it("must describe the groups of the original day", async () => {
    const start = await baseStart();
    context(start).groups.push({
      id: uuidv7(),
      kind: "normal",
      label: null,
      rounds: 1,
      restSecondsAfter: null,
      position: 9,
    });
    expect(await attempt(start)).toEqual(
      conflicts("Frozen groups do not match the original workout."),
    );
  });

  it("must describe the structure of every slot", async () => {
    const start = await baseStart();
    const slot = context(start).baseSlots[0];
    if (!slot) throw new Error("no base slot");
    slot.sets = (slot.sets ?? 0) + 1;
    expect(await attempt(start)).toEqual(
      conflicts("Frozen slot structure does not match the original workout."),
    );
  });

  it("must name the working sets the plan prescribes", async () => {
    const start = await baseStart();
    context(start).baseSlots[0]?.workingSets.pop();
    expect(await attempt(start)).toEqual(
      conflicts("Original working-set identities do not match the plan."),
    );
  });
});

describe("the captured targets", () => {
  it("must belong to their exercise slot", async () => {
    const start = await baseStart();
    firstTarget(start).exerciseId = uuidv7();
    expect(await attempt(start)).toEqual(
      conflicts("Captured targets do not match their exercise slot."),
    );
  });

  it("must name the sets the log carries", async () => {
    const start = await baseStart();
    const set = firstTarget(start).sets[0];
    if (!set) throw new Error("no captured set");
    set.setNumber = 9;
    expect(await attempt(start)).toEqual(
      conflicts("Captured target set identities do not match the workout."),
    );
  });

  it("must point at a previous session the user owns", async () => {
    const start = await baseStart();
    firstTarget(start).previousSessionId = uuidv7();
    expect(await attempt(start)).toEqual(
      missing("The earlier workout these targets were based on no longer exists."),
    );
  });

  it("must agree with the prescription on manual progression", async () => {
    const start = await baseStart();
    const target = firstTarget(start);
    target.manual = !target.manual;
    expect(await attempt(start)).toEqual(
      conflicts("Captured target roles do not match the original prescription."),
    );
  });

  it("must agree with the exercise on modality", async () => {
    const start = await baseStart();
    const target = firstTarget(start);
    target.modality = target.modality === "cardio" ? "strength" : "cardio";
    expect(await attempt(start)).toEqual(
      conflicts("Captured target modality does not match its original exercise."),
    );
  });
});

describe("the rows of the workout", () => {
  it("refuses a repeated exercise position", async () => {
    const start = await baseStart();
    withoutFrozenState(start);
    const [first, second] = start.payload.exerciseLogs;
    if (!first || !second) throw new Error("fixture needs two logs");
    second.position = first.position;
    expect(await attempt(start)).toEqual(
      conflicts("The workout contains duplicate exercise rows."),
    );
  });

  it("refuses a repeated set id", async () => {
    const start = await baseStart();
    withoutFrozenState(start);
    const [first, second] = firstLog(start).setLogs;
    if (!first || !second) throw new Error("fixture needs two sets");
    second.id = first.id;
    expect(await attempt(start)).toEqual(
      conflicts("The workout contains duplicate set rows."),
    );
  });

  it("refuses a repeated set number on one side", async () => {
    const start = await baseStart();
    withoutFrozenState(start);
    const [first, second] = firstLog(start).setLogs;
    if (!first || !second) throw new Error("fixture needs two sets");
    second.setNumber = first.setNumber;
    expect(await attempt(start)).toEqual(
      conflicts("The workout contains duplicate set rows."),
    );
  });
});

describe("a cycle without a day, or a day without a cycle", () => {
  it("is a conflict when the cycle exists", async () => {
    const start = await baseStart();
    withoutFrozenState(start);
    delete start.payload.workoutDayId;
    expect(await attempt(start)).toEqual(
      conflicts("A planned workout must name both its cycle and day."),
    );
  });

  it("is missing when the cycle does not", async () => {
    const start = await baseStart();
    withoutFrozenState(start);
    delete start.payload.workoutDayId;
    start.payload.cycleId = uuidv7();
    expect(await attempt(start)).toEqual(
      missing("That training cycle does not exist."),
    );
  });

  it("is a conflict when the day exists", async () => {
    const start = await baseStart();
    withoutFrozenState(start);
    delete start.payload.cycleId;
    expect(await attempt(start)).toEqual(
      conflicts("A planned workout must name both its cycle and day."),
    );
  });

  it("is missing when the day does not", async () => {
    const start = await baseStart();
    withoutFrozenState(start);
    delete start.payload.cycleId;
    start.payload.workoutDayId = uuidv7();
    expect(await attempt(start)).toEqual(missing("That workout day does not exist."));
  });
});

describe("an ad-hoc workout", () => {
  it("is admitted when its exercises are visible and active", async () => {
    const start = await baseStart();
    await asAdHoc(start);
    expect((await attempt(start)).ok).toBe(true);
  });

  it("cannot claim planned provenance", async () => {
    const start = await baseStart();
    await asAdHoc(start);
    start.payload.planRevision = 0;
    expect(await attempt(start)).toEqual(
      conflicts("An ad-hoc workout cannot claim planned provenance."),
    );
  });

  it("cannot claim planned exercise rows", async () => {
    const start = await baseStart();
    await asAdHoc(start);
    firstLog(start).plannedExerciseId = plan.planned[0]!.id;
    firstTarget(start).plannedExerciseId = plan.planned[0]!.id;
    expect(await attempt(start)).toEqual(
      conflicts("An ad-hoc workout cannot claim planned exercise rows."),
    );
  });

  it("needs empty targets, so it can never be graded against the plan", async () => {
    const withoutTargets = await baseStart();
    await asAdHoc(withoutTargets);
    delete firstLog(withoutTargets).targetSnapshot;

    const withValues = await baseStart();
    await asAdHoc(withValues);
    firstTarget(withValues).sets[0]!.values.reps = 8;
    firstTarget(withValues).sets[0]!.sources.reps = "plan";

    const withManualSets = await baseStart();
    await asAdHoc(withManualSets);
    firstTarget(withManualSets).manual = true;

    const message =
      "An ad-hoc workout must record each exercise with empty targets of its own kind.";
    expect(await attempt(withoutTargets)).toEqual(conflicts(message));
    expect(await attempt(withValues)).toEqual(conflicts(message));
    expect(await attempt(withManualSets)).toEqual(conflicts(message));
  });

  it("needs targets of the exercise's own modality", async () => {
    const start = await baseStart();
    await asAdHoc(start);
    firstTarget(start).modality =
      firstTarget(start).modality === "strength" ? "timed" : "strength";
    expect(await attempt(start)).toEqual(
      conflicts(
        "An ad-hoc workout must record each exercise with empty targets of its own kind.",
      ),
    );
  });

  it("needs an exercise the user can see", async () => {
    const start = await baseStart();
    await asAdHoc(start);
    const unseen = uuidv7();
    firstLog(start).exerciseId = unseen;
    firstTarget(start).exerciseId = unseen;
    expect(await attempt(start)).toEqual(missing("That exercise does not exist."));
  });

  it("needs an exercise that is still active", async () => {
    const start = await baseStart();
    await asAdHoc(start);
    await db
      .update(exercises)
      .set({ active: false })
      .where(eq(exercises.id, firstLog(start).exerciseId));
    expect(await attempt(start)).toEqual(
      conflicts("That exercise is no longer active."),
    );
  });
});

describe("the planned day", () => {
  it("must belong to the active cycle", async () => {
    const start = await baseStart();
    await db
      .update(trainingCycles)
      .set({ status: "archived" })
      .where(eq(trainingCycles.id, plan.cycleId));
    expect(await attempt(start)).toEqual(
      conflicts("Only the active cycle can start a planned workout."),
    );
  });

  it("must exist in that cycle", async () => {
    const start = await baseStart();
    withoutFrozenState(start);
    start.payload.workoutDayId = uuidv7();
    expect(await attempt(start)).toEqual(missing("That workout day does not exist."));
  });

  it("cannot be a rest day", async () => {
    const start = await baseStart();
    withoutFrozenState(start);
    start.payload.workoutDayId = plan.dayIdByOffset[1]!;
    expect(await attempt(start)).toEqual(
      conflicts("A rest day cannot start a planned workout."),
    );
  });

  it("must still be on the plan revision the start was made under", async () => {
    const start = await baseStart();
    withoutFrozenState(start);
    start.payload.planRevision = 99;
    expect(await attempt(start)).toEqual(
      conflicts(
        "The original workout plan has changed. Keep this workout on this phone for reconciliation.",
      ),
    );
  });

  it("is refused when it was already finished on an earlier version of the plan", async () => {
    const start = await baseStart();
    await db.insert(workoutSessions).values({
      id: uuidv7(),
      userId,
      cycleId: plan.cycleId,
      workoutDayId: plan.dayIdByOffset[0]!,
      status: "completed",
      startedAt: new Date("2026-08-20T18:00:00Z"),
      completedAt: new Date("2026-08-20T19:00:00Z"),
      timezone: "America/Chicago",
      originalPlanRevision: 7,
      originalPlannedFor: "2026-08-20",
    });
    expect(await attempt(start)).toEqual(
      conflicts("This workout was already completed on its original schedule."),
    );
  });

  describe("that was already finished on the plan as it stands", () => {
    beforeEach(async () => {
      await db.insert(workoutSessions).values({
        id: uuidv7(),
        userId,
        cycleId: plan.cycleId,
        workoutDayId: plan.dayIdByOffset[0]!,
        status: "completed",
        startedAt: new Date("2026-08-25T14:00:00Z"),
        completedAt: new Date("2026-08-25T15:00:00Z"),
        timezone: "America/Chicago",
      });
    });

    it("is asked about unless the start says it is a repeat", async () => {
      const start = await baseStart();
      expect(await attempt(start)).toEqual({
        ...conflicts("This workout day was already completed."),
        code: REPEAT_NOT_CONFIRMED_CODE,
      });
    });

    it("is admitted as a repeat", async () => {
      const start = await baseStart(true);
      expect((await attempt(start)).ok).toBe(true);
    });
  });
});

describe("the exercises of a planned workout", () => {
  it("must be planned rows that exist", async () => {
    const start = await baseStart();
    withoutFrozenState(start);
    firstLog(start).plannedExerciseId = uuidv7();
    expect(await attempt(start)).toEqual(
      missing("That planned exercise does not exist."),
    );
  });

  it("must be planned rows of this day", async () => {
    const start = await baseStart();
    withoutFrozenState(start);
    const other = plan.planned.find((row) => row.dayOffset !== 0);
    if (!other) throw new Error("fixture needs a second training day");
    firstLog(start).plannedExerciseId = other.id;
    expect(await attempt(start)).toEqual(
      conflicts("A planned exercise belongs to a different day."),
    );
  });

  it("must cover the day exactly once", async () => {
    const start = await baseStart();
    withoutFrozenState(start);
    start.payload.exerciseLogs.pop();
    expect(await attempt(start)).toEqual(
      conflicts("The workout must contain every planned exercise exactly once."),
    );
  });

  it("must perform the exercise the planned row names", async () => {
    const start = await baseStart();
    withoutFrozenState(start);
    const [first, second] = start.payload.exerciseLogs;
    if (!first || !second) throw new Error("fixture needs two logs");
    first.exerciseId = second.exerciseId;
    expect(await attempt(start)).toEqual(
      conflicts("The workout exercise does not match its planned row."),
    );
  });

  it("must carry the set rows the plan prescribes", async () => {
    const start = await baseStart();
    withoutFrozenState(start);
    firstLog(start).setLogs.pop();
    expect(await attempt(start)).toEqual(
      conflicts("The workout set rows do not match the plan."),
    );
  });
});
