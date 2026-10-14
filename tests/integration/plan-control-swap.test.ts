import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { db, pool } from "@/server/db/client";
import {
  cycleRevisions,
  equipment,
  exerciseGroups,
  exerciseLogs,
  exercises,
  planChangeRequests,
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
import { recordPlanChangeRequest } from "@/server/repositories/coach";
import {
  applyPlanChange,
  previewPlanControl,
  readSwapDayOptions,
} from "@/server/services/plan-controls";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import { workoutOperationSchema } from "@/lib/workouts/operations";
import { addDays, localDateIn, weekdayOf } from "../fixtures/local-dates";
import { seedSessionWithSets } from "../fixtures/session-with-sets";

/**
 * Exchanging two exact dates, against a real database.
 *
 * The domain unit tests already prove the arithmetic. What only Postgres can
 * show is that the exchange survives the unique offset constraint, that the
 * days keep their identities and everything planned under them, that the other
 * twelve dates are untouched, and that the lock, the revision and the recorded
 * intent behave the way the rest of the plan controls do.
 */

const signedInUser = { id: "", displayName: "Plan swap fixture", isAdmin: false };
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () => Promise.resolve({ ok: true, user: signedInUser }),
}));

const { POST } = await import("@/app/api/cycles/[cycleId]/changes/apply/route");

const TIMEZONE = "America/Chicago";
/**
 * The plan is five days old, so the fixture has real past dates.
 *
 * A swap is allowed to name a date that has already passed, and a preview has
 * to say when that sends a future workout backwards. A cycle starting today
 * could not exercise either, and pinning a literal start date would make the
 * relationship "day 5 is today" false the next morning.
 */
const NOW = new Date();
const TODAY = localDateIn(TIMEZONE, NOW);
const START = addDays(TODAY, -5);
/** Offset 5 — today — is a rest day, so today itself is never a blocked pick. */
const WORKOUT_OFFSETS = [0, 1, 3, 7, 8, 10];
const dateAt = (offset: number) => addDays(START, offset);
/**
 * Every workout weekday is available, so an exchange between two workout dates
 * raises no exception by itself. Moving a workout onto offset 2 — a rest day
 * whose weekday no workout uses — is then the one thing that does.
 */
const AVAILABLE_DAYS = [...new Set(WORKOUT_OFFSETS.map((o) => weekdayOf(dateAt(o))))];

let ownerId: string;
let otherId: string;
let cycleId: string;
let dayIds: string[];
let exerciseId: string;
let equipmentId: string;
let groupId: string;
let prescriptionId: string;

function httpContext(id = cycleId) {
  return { params: Promise.resolve({ cycleId: id }) };
}
function httpRequest(body: unknown, id = cycleId) {
  return new Request(`http://localhost/api/cycles/${id}/changes/apply`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function seedCycle(userId: string) {
  const [cycle] = await db
    .insert(trainingCycles)
    .values({
      userId,
      startsOn: START,
      endsOn: addDays(START, 13),
      status: "active",
      goal: "Swap two exact dates",
      source: "manual",
    })
    .returning();
  const days = await db
    .insert(workoutDays)
    .values(
      Array.from({ length: 14 }, (_, dayOffset) => ({
        cycleId: cycle!.id,
        dayOffset,
        name: WORKOUT_OFFSETS.includes(dayOffset) ? `Day ${dayOffset}` : null,
        isRest: !WORKOUT_OFFSETS.includes(dayOffset),
      })),
    )
    .returning();
  return {
    cycleId: cycle!.id,
    dayIds: days.sort((a, b) => a.dayOffset - b.dayOffset).map((day) => day.id),
  };
}

/** The whole approved path for one pair: preview, record the intent, approve it. */
async function recordedSwap(
  dates: [string, string],
  overrides: { contextHash?: string } = {},
) {
  const preview = await previewPlanControl(
    ownerId,
    cycleId,
    { kind: "swap", expectedRevision: 0, requestedDates: dates },
    NOW,
  );
  if (!preview.ok) throw new Error(`Expected a preview, got ${preview.reason}`);
  if (preview.preview.kind !== "swap") throw new Error("Expected a swap preview");
  const requestId = uuidv7();
  await recordPlanChangeRequest(ownerId, {
    schemaVersion: 1,
    requestId,
    cycleId,
    kind: "swap",
    expectedRevision: preview.preview.expectedRevision,
    contextHash: overrides.contextHash ?? preview.preview.contextHash,
    // The pair the user reviewed, in the order the server returned it.
    requestedDates: preview.preview.dates,
  });
  return {
    preview: preview.preview,
    approval: {
      requestId,
      expectedRevision: preview.preview.expectedRevision,
      contextHash: overrides.contextHash ?? preview.preview.contextHash,
      acknowledgeAvailabilityException: true,
    },
  };
}

async function offsets(id = cycleId) {
  return db
    .select({
      id: workoutDays.id,
      dayOffset: workoutDays.dayOffset,
      name: workoutDays.name,
      isRest: workoutDays.isRest,
    })
    .from(workoutDays)
    .where(eq(workoutDays.cycleId, id))
    .orderBy(asc(workoutDays.dayOffset));
}
async function revisionOf(id = cycleId) {
  const [cycle] = await db
    .select({ revision: trainingCycles.revision })
    .from(trainingCycles)
    .where(eq(trainingCycles.id, id));
  return cycle!.revision;
}
async function storedRequest(requestId: string) {
  const [row] = await db
    .select()
    .from(planChangeRequests)
    .where(
      and(
        eq(planChangeRequests.userId, ownerId),
        eq(planChangeRequests.requestId, requestId),
      ),
    );
  return row!;
}

beforeEach(async () => {
  ownerId = uuidv7();
  otherId = uuidv7();
  exerciseId = uuidv7();
  equipmentId = uuidv7();
  signedInUser.id = ownerId;
  resetRateLimits();
  await db.insert(users).values([
    { id: ownerId, username: "plan-swap-1", displayName: "Plan swap owner" },
    { id: otherId, username: "plan-swap-2", displayName: "Plan swap other" },
  ]);
  await db.insert(userProfiles).values(
    [ownerId, otherId].map((userId) => ({
      userId,
      timezone: TIMEZONE,
      availableDays: AVAILABLE_DAYS,
      primaryGoal: "Strength",
      trainingExperience: "intermediate" as const,
      maxWorkoutMinutes: 60,
      onboardedAt: NOW,
    })),
  );
  const own = await seedCycle(ownerId);
  cycleId = own.cycleId;
  dayIds = own.dayIds;

  // Content on one of the swapped days, so "identities and contents survive"
  // is a claim about real rows rather than about empty days.
  await db.insert(equipment).values({
    id: equipmentId,
    slug: `swap-equipment-${equipmentId}`,
    name: "Swap equipment fixture",
  });
  await db.insert(userEquipment).values({ userId: ownerId, equipmentId });
  await db.insert(exercises).values({
    id: exerciseId,
    slug: `swap-exercise-${exerciseId}`,
    name: "Swap exercise fixture",
    modality: "strength",
    createdBy: ownerId,
  });
  const [group] = await db
    .insert(exerciseGroups)
    .values({
      workoutDayId: dayIds[7]!,
      position: 0,
      kind: "superset",
      label: "A",
      rounds: 3,
      restSecondsAfter: 60,
    })
    .returning();
  groupId = group!.id;
  const [prescription] = await db
    .insert(plannedExercises)
    .values({
      workoutDayId: dayIds[7]!,
      exerciseId,
      groupId,
      groupPosition: 0,
      position: 0,
      sets: 3,
      repMin: 8,
      repMax: 12,
      targetLoadKg: "50.00",
      restSeconds: 90,
    })
    .returning();
  prescriptionId = prescription!.id;
});

afterEach(async () => {
  resetRateLimits();
  await db.delete(users).where(inArray(users.id, [ownerId, otherId]));
  await db.delete(exercises).where(eq(exercises.id, exerciseId));
  await db.delete(equipment).where(eq(equipment.id, equipmentId));
});
afterAll(async () => {
  await pool.end();
});

describe("exact-date swap apply", () => {
  it("exchanges exactly the two named dates and leaves the other twelve alone", async () => {
    const { approval } = await recordedSwap([dateAt(7), dateAt(8)]);
    const applied = await applyPlanChange(ownerId, cycleId, approval, NOW);
    if (!applied.ok) throw new Error(`Expected an apply, got ${applied.reason}`);
    if (applied.result.kind !== "swap") throw new Error("Expected a swap result");

    expect(applied.replayed).toBe(false);
    expect(applied.result).toMatchObject({
      kind: "swap",
      cycleId,
      revision: 1,
      today: TODAY,
      dates: [dateAt(7), dateAt(8)],
      unavailableDates: [],
    });
    expect(applied.result.moves).toEqual([
      {
        workoutDayId: dayIds[7],
        fromDate: dateAt(7),
        toDate: dateAt(8),
        landsInPast: false,
      },
      {
        workoutDayId: dayIds[8],
        fromDate: dateAt(8),
        toDate: dateAt(7),
        landsInPast: false,
      },
    ]);

    const after = await offsets();
    // The pair traded places; every other date kept the day it had.
    const expected = [...dayIds];
    [expected[7], expected[8]] = [dayIds[8]!, dayIds[7]!];
    expect(after.map((day) => day.id)).toEqual(expected);
    expect(after.map((day) => day.dayOffset)).toEqual([...Array(14).keys()]);
    expect(new Set(after.map((day) => day.id)).size).toBe(14);
  });

  it("carries each day's name, rest flag and planned contents to its new date", async () => {
    const { approval } = await recordedSwap([dateAt(7), dateAt(8)]);
    expect((await applyPlanChange(ownerId, cycleId, approval, NOW)).ok).toBe(true);

    const after = await offsets();
    // Day 7's workout is now on offset 8, whole and unrenamed.
    expect(after[8]).toMatchObject({ id: dayIds[7], name: "Day 7", isRest: false });
    expect(after[7]).toMatchObject({ id: dayIds[8], name: "Day 8", isRest: false });

    // Nothing was re-parented: the prescription and its group still hang off
    // the same day row, which is what makes this a move of dates not contents.
    const [prescription] = await db
      .select()
      .from(plannedExercises)
      .where(eq(plannedExercises.id, prescriptionId));
    expect(prescription).toMatchObject({
      workoutDayId: dayIds[7],
      exerciseId,
      groupId,
      sets: 3,
      repMin: 8,
      repMax: 12,
      targetLoadKg: "50.00",
      restSeconds: 90,
    });
    const [group] = await db
      .select()
      .from(exerciseGroups)
      .where(eq(exerciseGroups.id, groupId));
    expect(group).toMatchObject({ workoutDayId: dayIds[7], rounds: 3, label: "A" });
  });

  it("swaps a workout with a rest day across the two plan weeks", async () => {
    // Offset 3 is a workout in week one, offset 9 a rest day in week two.
    const { preview, approval } = await recordedSwap([dateAt(3), dateAt(9)]);
    expect(preview.moves.map((move) => move.workoutDayId)).toEqual([
      dayIds[3],
      dayIds[9],
    ]);

    const applied = await applyPlanChange(ownerId, cycleId, approval, NOW);
    if (!applied.ok) throw new Error(`Expected an apply, got ${applied.reason}`);
    const after = await offsets();
    expect(after[9]).toMatchObject({ id: dayIds[3], isRest: false });
    expect(after[3]).toMatchObject({ id: dayIds[9], isRest: true });
    // The eleven dates outside the pair are still exactly where they were.
    expect(
      after.filter((day) => ![3, 9].includes(day.dayOffset)).map((day) => day.id),
    ).toEqual(dayIds.filter((_, index) => ![3, 9].includes(index)));
  });

  it("moves an unstarted past workout forward and says the other one lands in the past", async () => {
    // Offset 1 has already passed and was never started; offset 8 is ahead.
    const { preview, approval } = await recordedSwap([dateAt(1), dateAt(8)]);
    expect(preview.moves).toMatchObject([
      { workoutDayId: dayIds[1], toDate: dateAt(8), landsInPast: false },
      { workoutDayId: dayIds[8], toDate: dateAt(1), landsInPast: true },
    ]);

    const applied = await applyPlanChange(ownerId, cycleId, approval, NOW);
    if (!applied.ok) throw new Error(`Expected an apply, got ${applied.reason}`);
    if (applied.result.kind !== "swap") throw new Error("Expected a swap result");
    // The result repeats the consequence, so a replay reads the same warning.
    expect(applied.result.moves.map((move) => move.landsInPast)).toEqual([false, true]);
    const after = await offsets();
    expect(after[1]!.id).toBe(dayIds[8]);
    expect(after[8]!.id).toBe(dayIds[1]);
  });

  it("advances the revision and keeps a snapshot of the schedule it replaced", async () => {
    const { approval } = await recordedSwap([dateAt(7), dateAt(8)]);
    await applyPlanChange(ownerId, cycleId, approval, NOW);

    expect(await revisionOf()).toBe(1);
    const snapshots = await db
      .select({ revision: cycleRevisions.revision, snapshot: cycleRevisions.snapshot })
      .from(cycleRevisions)
      .where(eq(cycleRevisions.cycleId, cycleId))
      .orderBy(asc(cycleRevisions.revision));
    expect(snapshots.map((row) => row.revision)).toEqual([0, 1]);

    const before = snapshots[0]!.snapshot.days;
    expect(before.find((day) => day.id === dayIds[7])).toMatchObject({
      dayOffset: 7,
      plannedFor: dateAt(7),
    });
    const after = snapshots[1]!.snapshot.days;
    expect(after.find((day) => day.id === dayIds[7])).toMatchObject({
      dayOffset: 8,
      plannedFor: dateAt(8),
    });
  });

  it("answers a replay with the first result instead of swapping back", async () => {
    const { approval } = await recordedSwap([dateAt(7), dateAt(8)]);
    const first = await applyPlanChange(ownerId, cycleId, approval, NOW);
    if (!first.ok) throw new Error("Expected an apply");
    const swapped = await offsets();

    const replay = await applyPlanChange(ownerId, cycleId, approval, new Date());
    if (!replay.ok) throw new Error(`Expected a replay, got ${replay.reason}`);

    expect(replay.replayed).toBe(true);
    expect(replay.result).toEqual(first.result);
    // The decisive check: approving twice must not return the days to where
    // they started, which an un-recorded re-derivation would do.
    expect(await offsets()).toEqual(swapped);
    expect(await revisionOf()).toBe(1);
    expect((await storedRequest(approval.requestId)).status).toBe("applied");
  });

  it("exchanges the pair that was recorded, not one re-derived at approval", async () => {
    const { approval } = await recordedSwap([dateAt(7), dateAt(8)]);
    // The request row is the only place the pair lives after review.
    expect((await storedRequest(approval.requestId)).payload).toMatchObject({
      kind: "swap",
      requestedDates: [dateAt(7), dateAt(8)],
    });

    const applied = await applyPlanChange(ownerId, cycleId, approval, NOW);
    if (!applied.ok) throw new Error("Expected an apply");
    if (applied.result.kind !== "swap") throw new Error("Expected a swap result");
    expect(applied.result.dates).toEqual([dateAt(7), dateAt(8)]);
  });

  it("refuses an approval whose context no longer matches and marks it stale", async () => {
    const { approval } = await recordedSwap([dateAt(7), dateAt(8)]);
    // Another device renames an unrelated day between review and approval.
    await db
      .update(workoutDays)
      .set({ name: "Renamed by another device" })
      .where(eq(workoutDays.id, dayIds[12]!));

    const outcome = await applyPlanChange(ownerId, cycleId, approval, NOW);
    expect(outcome).toMatchObject({ ok: false, reason: "context_changed" });
    expect((await offsets()).map((day) => day.id)).toEqual(dayIds);
    expect(await revisionOf()).toBe(0);
    expect((await storedRequest(approval.requestId)).status).toBe("stale");
  });

  it("refuses when the plan revision moved on and never swaps a stale plan", async () => {
    const { approval } = await recordedSwap([dateAt(7), dateAt(8)]);
    await db
      .update(trainingCycles)
      .set({ revision: 1 })
      .where(eq(trainingCycles.id, cycleId));

    const outcome = await applyPlanChange(ownerId, cycleId, approval, NOW);
    expect(outcome).toMatchObject({ ok: false, reason: "stale_revision" });
    expect((await offsets()).map((day) => day.id)).toEqual(dayIds);
    expect((await storedRequest(approval.requestId)).status).toBe("stale");
  });

  it("refuses once a session exists on either named day", async () => {
    const { approval } = await recordedSwap([dateAt(7), dateAt(8)]);
    await db.insert(workoutSessions).values({
      userId: ownerId,
      cycleId,
      workoutDayId: dayIds[8]!,
      status: "active",
      startedAt: NOW,
      timezone: TIMEZONE,
    });

    const outcome = await applyPlanChange(ownerId, cycleId, approval, NOW);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("Expected a refusal");
    // A started workout changes the fingerprint as well as the eligibility.
    expect(["context_changed", "started_workout"]).toContain(outcome.reason);
    expect((await offsets()).map((day) => day.id)).toEqual(dayIds);
    expect(await revisionOf()).toBe(0);
  });

  it("lets exactly one of a concurrent swap and session start win", async () => {
    const { approval } = await recordedSwap([dateAt(7), dateAt(8)]);
    // Starting the very day the swap would move: both take the cycle's row
    // lock, so they serialize rather than both succeeding.
    const start = workoutOperationSchema.options[0].parse({
      operationId: uuidv7(),
      kind: "start_session",
      entityId: uuidv7(),
      payload: {
        cycleId,
        workoutDayId: dayIds[7],
        startedAt: NOW.toISOString(),
        timezone: TIMEZONE,
        planRevision: 0,
        plannedFor: dateAt(7),
        exerciseLogs: [],
      },
    });

    const [swapped, started] = await Promise.all([
      applyPlanChange(ownerId, cycleId, approval, NOW),
      applyWorkoutOperation({ userId: ownerId, operation: start }),
    ]);

    const sessionStarted = started.status === "applied";
    expect(swapped.ok).not.toBe(sessionStarted);
    if (swapped.ok) {
      expect(await revisionOf()).toBe(1);
      expect((await offsets()).map((day) => day.id)).not.toEqual(dayIds);
    } else {
      expect(["context_changed", "started_workout"]).toContain(swapped.reason);
      expect(await revisionOf()).toBe(0);
      expect((await offsets()).map((day) => day.id)).toEqual(dayIds);
      expect((await storedRequest(approval.requestId)).status).toBe("stale");
    }
    const sessions = await db
      .select({ id: workoutSessions.id })
      .from(workoutSessions)
      .where(eq(workoutSessions.cycleId, cycleId));
    expect(sessions).toHaveLength(sessionStarted ? 1 : 0);
  });

  it("closes the cycle's other open requests once one swap applies", async () => {
    const first = await recordedSwap([dateAt(7), dateAt(8)]);
    const second = await recordedSwap([dateAt(3), dateAt(9)]);

    expect((await applyPlanChange(ownerId, cycleId, first.approval, NOW)).ok).toBe(
      true,
    );

    expect((await storedRequest(second.approval.requestId)).status).toBe("stale");
    expect(await applyPlanChange(ownerId, cycleId, second.approval, NOW)).toMatchObject(
      { ok: false, reason: "not_pending" },
    );
  });

  it("requires the availability exception to be acknowledged", async () => {
    // Offset 2 is a rest day whose weekday the profile does not train on, so
    // the workout arriving there needs the exception confirmed.
    const { preview, approval } = await recordedSwap([dateAt(2), dateAt(3)]);
    expect(preview.requiresAvailabilityConfirmation).toBe(true);
    expect(preview.unavailableDates).toEqual([dateAt(2)]);

    const outcome = await applyPlanChange(
      ownerId,
      cycleId,
      { ...approval, acknowledgeAvailabilityException: false },
      NOW,
    );
    expect(outcome).toMatchObject({ ok: false, reason: "availability_unconfirmed" });
    expect((await offsets()).map((day) => day.id)).toEqual(dayIds);
    // An unconfirmed approval is answerable later, so the request stays pending.
    expect((await storedRequest(approval.requestId)).status).toBe("pending");

    expect((await applyPlanChange(ownerId, cycleId, approval, NOW)).ok).toBe(true);
  });

  it("refuses an approval that does not match the recorded request", async () => {
    const { approval } = await recordedSwap([dateAt(7), dateAt(8)]);
    expect(
      await applyPlanChange(
        ownerId,
        cycleId,
        { ...approval, contextHash: "f".repeat(64) },
        NOW,
      ),
    ).toMatchObject({ ok: false, reason: "approval_mismatch" });
    expect(
      await applyPlanChange(
        ownerId,
        cycleId,
        { ...approval, expectedRevision: 7 },
        NOW,
      ),
    ).toMatchObject({ ok: false, reason: "approval_mismatch" });
    expect((await offsets()).map((day) => day.id)).toEqual(dayIds);
  });

  it("refuses another owner's request and a mis-addressed cycle", async () => {
    const { approval } = await recordedSwap([dateAt(7), dateAt(8)]);
    const otherCycle = await seedCycle(otherId);

    expect(await applyPlanChange(otherId, cycleId, approval, NOW)).toMatchObject({
      ok: false,
      reason: "not_found",
    });
    expect(
      await applyPlanChange(ownerId, otherCycle.cycleId, approval, NOW),
    ).toMatchObject({ ok: false, reason: "not_found" });
    expect(await applyPlanChange(ownerId, "not-a-uuid", approval, NOW)).toMatchObject({
      ok: false,
      reason: "not_found",
    });
    expect((await offsets()).map((day) => day.id)).toEqual(dayIds);
    expect((await offsets(otherCycle.cycleId)).map((day) => day.id)).toEqual(
      otherCycle.dayIds,
    );
  });

  it("applies through the route and reports a replay without changing the plan", async () => {
    const { approval } = await recordedSwap([dateAt(7), dateAt(8)]);
    const response = await POST(httpRequest(approval), httpContext());
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      result: { kind: string; revision: number };
      replayed: boolean;
    };
    expect(body.replayed).toBe(false);
    expect(body.result.kind).toBe("swap");
    expect(body.result.revision).toBe(1);

    const replay = await POST(httpRequest(approval), httpContext());
    expect(replay.status).toBe(200);
    expect(((await replay.json()) as { replayed: boolean }).replayed).toBe(true);
    expect(await revisionOf()).toBe(1);
  });

  it("swaps through offsets the unique constraint would otherwise reject", async () => {
    // Writing one day onto the other's offset fails outright, so the two-pass
    // rewrite is load-bearing for a swap and not merely defensive.
    const collision = await db
      .update(workoutDays)
      .set({ dayOffset: 8 })
      .where(eq(workoutDays.id, dayIds[7]!))
      .then(
        () => undefined,
        (error: unknown) => error as { cause?: { constraint?: string } },
      );
    expect(collision?.cause?.constraint).toBe("workout_days_cycle_day_offset_key");

    const { approval } = await recordedSwap([dateAt(7), dateAt(8)]);
    expect((await applyPlanChange(ownerId, cycleId, approval, NOW)).ok).toBe(true);
    expect((await offsets()).map((day) => day.dayOffset)).toEqual([
      ...Array(14).keys(),
    ]);
  });

  it("reports a refused apply as a conflict with its reason", async () => {
    const { approval } = await recordedSwap([dateAt(2), dateAt(3)]);
    const response = await POST(
      httpRequest({ ...approval, acknowledgeAvailabilityException: false }),
      httpContext(),
    );
    expect(response.status).toBe(409);
    expect(
      (await response.json()) as { error?: { details?: { reason?: string } } },
    ).toMatchObject({
      error: { code: "conflict", details: { reason: "availability_unconfirmed" } },
    });
  });
});

describe("exact-date swap preview", () => {
  it("refuses a pair the contract excludes without touching the plan", async () => {
    const cases: [string, [string, string]][] = [
      // Two rest days exchange nothing.
      ["rest_to_rest", [dateAt(4), dateAt(5)]],
      ["same_date", [dateAt(7), dateAt(7)]],
      // One date before the cycle, one after it.
      ["outside_cycle", [addDays(START, -1), dateAt(7)]],
      ["outside_cycle", [dateAt(7), addDays(START, 14)]],
    ];
    for (const [reason, dates] of cases) {
      expect(
        await previewPlanControl(
          ownerId,
          cycleId,
          { kind: "swap", expectedRevision: 0, requestedDates: dates },
          NOW,
        ),
      ).toMatchObject({ ok: false, reason });
    }
    expect((await offsets()).map((day) => day.id)).toEqual(dayIds);
    expect(
      await db
        .select()
        .from(planChangeRequests)
        .where(eq(planChangeRequests.userId, ownerId)),
    ).toEqual([]);
  });

  it("refuses a pair naming a day that has already been started", async () => {
    await db.insert(workoutSessions).values({
      userId: ownerId,
      cycleId,
      workoutDayId: dayIds[8]!,
      status: "completed",
      startedAt: NOW,
      completedAt: NOW,
      timezone: TIMEZONE,
    });

    expect(
      await previewPlanControl(
        ownerId,
        cycleId,
        { kind: "swap", expectedRevision: 0, requestedDates: [dateAt(7), dateAt(8)] },
        NOW,
      ),
    ).toMatchObject({ ok: false, reason: "started_workout" });
  });

  it("offers and swaps a day whose only session was discarded with nothing logged", async () => {
    await seedSessionWithSets({
      userId: ownerId,
      cycleId,
      workoutDayId: dayIds[8]!,
      exerciseId,
      status: "abandoned",
      completedSets: 0,
      startedAt: NOW,
    });

    const options = await readSwapDayOptions(ownerId, cycleId, 0, NOW);
    if (!options.ok) throw new Error(`Expected options, got ${options.reason}`);
    expect(options.options.filter((option) => option.trained)).toEqual([]);

    const { approval } = await recordedSwap([dateAt(7), dateAt(8)]);
    const outcome = await applyPlanChange(ownerId, cycleId, approval, NOW);
    expect(outcome.ok).toBe(true);
    // Swapped, and the discarded session row is still there.
    expect((await offsets())[7]!.id).toBe(dayIds[8]);
    const sessions = await db
      .select({ id: workoutSessions.id })
      .from(workoutSessions)
      .where(eq(workoutSessions.cycleId, cycleId));
    expect(sessions).toHaveLength(1);
  });

  it("still refuses a day where one set was logged before the workout was abandoned", async () => {
    await seedSessionWithSets({
      userId: ownerId,
      cycleId,
      workoutDayId: dayIds[8]!,
      exerciseId,
      status: "abandoned",
      completedSets: 1,
      startedAt: NOW,
    });

    const options = await readSwapDayOptions(ownerId, cycleId, 0, NOW);
    if (!options.ok) throw new Error(`Expected options, got ${options.reason}`);
    expect(options.options.filter((option) => option.trained)).toMatchObject([
      { dayOffset: 8, workoutDayId: dayIds[8] },
    ]);
    expect(
      await previewPlanControl(
        ownerId,
        cycleId,
        { kind: "swap", expectedRevision: 0, requestedDates: [dateAt(7), dateAt(8)] },
        NOW,
      ),
    ).toMatchObject({ ok: false, reason: "started_workout" });
  });

  it("goes stale when a set is logged on a discarded day after the preview", async () => {
    const sessionId = await seedSessionWithSets({
      userId: ownerId,
      cycleId,
      workoutDayId: dayIds[10]!,
      exerciseId,
      status: "abandoned",
      completedSets: 0,
      startedAt: NOW,
    });
    // The pair being swapped does not involve the discarded day, so only the
    // fingerprint can notice that the day has since been trained on.
    const { approval } = await recordedSwap([dateAt(7), dateAt(8)]);
    await db
      .update(setLogs)
      .set({ completed: true, reps: 8, completedAt: NOW })
      .where(
        inArray(
          setLogs.exerciseLogId,
          db
            .select({ id: exerciseLogs.id })
            .from(exerciseLogs)
            .where(eq(exerciseLogs.sessionId, sessionId)),
        ),
      );

    const outcome = await applyPlanChange(ownerId, cycleId, approval, NOW);
    expect(outcome).toMatchObject({ ok: false, reason: "context_changed" });
    expect((await offsets()).map((day) => day.id)).toEqual(dayIds);
  });

  it("offers every date in the fortnight and marks the ones that cannot be picked", async () => {
    await db.insert(workoutSessions).values({
      userId: ownerId,
      cycleId,
      workoutDayId: dayIds[0]!,
      status: "completed",
      startedAt: NOW,
      completedAt: NOW,
      timezone: TIMEZONE,
    });

    const options = await readSwapDayOptions(ownerId, cycleId, 0, NOW);
    if (!options.ok) throw new Error(`Expected options, got ${options.reason}`);
    expect(options.today).toBe(TODAY);
    expect(options.expectedRevision).toBe(0);
    // All fourteen, so a date is never silently missing from the picker.
    expect(options.options).toHaveLength(14);
    expect(options.options.map((option) => option.date)).toEqual(
      Array.from({ length: 14 }, (_, offset) => dateAt(offset)),
    );
    expect(options.options.filter((option) => option.trained)).toMatchObject([
      { dayOffset: 0, workoutDayId: dayIds[0] },
    ]);
    // Offsets 0-4 have passed; today, offset 5, has not.
    expect(
      options.options.filter((option) => option.inPast).map((o) => o.dayOffset),
    ).toEqual([0, 1, 2, 3, 4]);

    // The hash the picker hands back is the one the preview computes.
    const preview = await previewPlanControl(
      ownerId,
      cycleId,
      { kind: "swap", expectedRevision: 0, requestedDates: [dateAt(7), dateAt(9)] },
      NOW,
    );
    if (!preview.ok) throw new Error("Expected a preview");
    expect(preview.preview.contextHash).toBe(options.contextHash);
  });

  it("refuses to offer dates for a plan that is not the active one", async () => {
    await db
      .update(trainingCycles)
      .set({ status: "completed" })
      .where(eq(trainingCycles.id, cycleId));
    expect(await readSwapDayOptions(ownerId, cycleId, 0, NOW)).toMatchObject({
      ok: false,
      reason: "not_active",
    });
    expect(await readSwapDayOptions(otherId, cycleId, 0, NOW)).toMatchObject({
      ok: false,
      reason: "not_found",
    });
  });
});
