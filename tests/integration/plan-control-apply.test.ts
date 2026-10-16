import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { db, pool } from "@/server/db/client";
import {
  cycleRevisions,
  planChangeRequests,
  trainingCycles,
  userProfiles,
  users,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import { resetRateLimits } from "@/server/http/rate-limit";
import { recordPlanChangeRequest } from "@/server/repositories/coach";
import type * as cycleRevisionRepository from "@/server/repositories/cycle-revisions";
import { applyPlanChange, previewPlanControl } from "@/server/services/plan-controls";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import { workoutOperationSchema } from "@/lib/workouts/operations";
import { addDays, localDateIn, weekdayOf } from "../fixtures/local-dates";

const signedInUser = { id: "", displayName: "Plan apply fixture", isAdmin: false };
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () => Promise.resolve({ ok: true, user: signedInUser }),
}));

/** Lets one test fail the apply after the offsets have already been rewritten. */
const failAdvance = { next: false };
vi.mock("@/server/repositories/cycle-revisions", async (importOriginal) => {
  const actual = await importOriginal<typeof cycleRevisionRepository>();
  return {
    ...actual,
    advanceCycleRevision: async (
      ...args: Parameters<typeof actual.advanceCycleRevision>
    ) => {
      if (failAdvance.next) {
        failAdvance.next = false;
        throw new Error("Injected failure after the day offsets were rewritten");
      }
      return actual.advanceCycleRevision(...args);
    },
  };
});

const { POST } = await import("@/app/api/cycles/[cycleId]/changes/apply/route");

/** Offset 0 is a workout, offset 2 the nearest rest in the same week block. */
const WORKOUT_OFFSETS = [0, 1, 3, 7, 8, 10];
const TIMEZONE = "America/Chicago";
/**
 * The plan starts today, wherever today falls.
 *
 * The route under test takes no clock, so it resolves the owner's local date
 * from the process one. The service calls pass `NOW` and the route calls do
 * not, and both have to agree that day 0 is today — which they only do if the
 * fixture reads the same clock rather than pinning a date.
 */
const NOW = new Date();
const START = localDateIn(TIMEZONE, NOW);
const TOMORROW = addDays(START, 1);
/** Rotating 0→1 lands a workout two days out, the one day the profile excludes. */
const UNAVAILABLE = addDays(START, 2);
const AVAILABLE_DAYS = [
  weekdayOf(START),
  weekdayOf(TOMORROW),
  weekdayOf(addDays(START, 3)),
];

let ownerId: string;
let otherId: string;
let cycleId: string;
let dayIds: string[];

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
      goal: "Move today's workout",
      source: "manual",
    })
    .returning();
  const days = await db
    .insert(workoutDays)
    .values(
      Array.from({ length: 14 }, (_, dayOffset) => ({
        cycleId: cycle!.id,
        dayOffset,
        name: `Day ${dayOffset}`,
        isRest: !WORKOUT_OFFSETS.includes(dayOffset),
      })),
    )
    .returning();
  return {
    cycleId: cycle!.id,
    dayIds: days.sort((a, b) => a.dayOffset - b.dayOffset).map((day) => day.id),
  };
}

/** The whole approved path: preview, record the intent, then approve it. */
async function recordedRotation(overrides: { contextHash?: string } = {}) {
  const preview = await previewPlanControl(
    ownerId,
    cycleId,
    { kind: "skip", expectedRevision: 0, requestedDate: START },
    NOW,
  );
  if (!preview.ok) throw new Error(`Expected a preview, got ${preview.reason}`);
  const requestId = uuidv7();
  await recordPlanChangeRequest(ownerId, {
    schemaVersion: 1,
    requestId,
    cycleId,
    kind: "skip",
    expectedRevision: preview.preview.expectedRevision,
    contextHash: overrides.contextHash ?? preview.preview.contextHash,
    requestedDate: START,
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
  const rows = await db
    .select({
      id: workoutDays.id,
      dayOffset: workoutDays.dayOffset,
      isRest: workoutDays.isRest,
    })
    .from(workoutDays)
    .where(eq(workoutDays.cycleId, id))
    .orderBy(asc(workoutDays.dayOffset));
  return rows;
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
  signedInUser.id = ownerId;
  resetRateLimits();
  await db.insert(users).values([
    { id: ownerId, username: "plan-control-apply-1", displayName: "Plan apply owner" },
    { id: otherId, username: "plan-control-apply-2", displayName: "Plan apply other" },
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
});

afterEach(async () => {
  resetRateLimits();
  await db.delete(users).where(inArray(users.id, [ownerId, otherId]));
});
afterAll(async () => {
  await pool.end();
});

describe("rest-day rotation apply", () => {
  it("rotates the nearest rest day onto today and shifts the run forward", async () => {
    const { approval } = await recordedRotation();
    const applied = await applyPlanChange(ownerId, cycleId, approval, NOW);
    if (!applied.ok) throw new Error(`Expected an apply, got ${applied.reason}`);
    if (applied.result.kind !== "skip") throw new Error("Expected a rotation result");

    expect(applied.replayed).toBe(false);
    expect(applied.result).toMatchObject({
      kind: "skip",
      cycleId,
      revision: 1,
      today: START,
      unavailableDates: [UNAVAILABLE],
    });
    // The rest day took today; the two workouts each moved one date later.
    expect(applied.result.moves).toEqual([
      { workoutDayId: dayIds[0], fromDate: START, toDate: TOMORROW },
      { workoutDayId: dayIds[1], fromDate: TOMORROW, toDate: UNAVAILABLE },
      { workoutDayId: dayIds[2], fromDate: UNAVAILABLE, toDate: START },
    ]);

    const rotated = await offsets();
    expect(rotated.map((day) => day.id)).toEqual([
      dayIds[2],
      dayIds[0],
      dayIds[1],
      ...dayIds.slice(3),
    ]);
    // Identity, count and bounds survive: fourteen days, offsets 0-13, no parking value.
    expect(rotated.map((day) => day.dayOffset)).toEqual([...Array(14).keys()]);
    expect(rotated[0]!.isRest).toBe(true);
    expect(rotated[1]!.isRest).toBe(false);
    expect(new Set(rotated.map((day) => day.id)).size).toBe(14);
  });

  it("advances the revision and keeps an immutable snapshot of the plan it replaced", async () => {
    const { approval } = await recordedRotation();
    await applyPlanChange(ownerId, cycleId, approval, NOW);

    expect(await revisionOf()).toBe(1);
    const snapshots = await db
      .select({ revision: cycleRevisions.revision, snapshot: cycleRevisions.snapshot })
      .from(cycleRevisions)
      .where(eq(cycleRevisions.cycleId, cycleId))
      .orderBy(asc(cycleRevisions.revision));
    expect(snapshots.map((row) => row.revision)).toEqual([0, 1]);

    // The pre-rotation snapshot still describes the schedule the user started from.
    const before = snapshots[0]!.snapshot.days;
    expect(before.find((day) => day.id === dayIds[0])).toMatchObject({
      dayOffset: 0,
      plannedFor: START,
    });
    const after = snapshots[1]!.snapshot.days;
    expect(after.find((day) => day.id === dayIds[0])).toMatchObject({
      dayOffset: 1,
      plannedFor: TOMORROW,
    });
  });

  it("answers a replay with the first result instead of rotating twice", async () => {
    const { approval } = await recordedRotation();
    const first = await applyPlanChange(ownerId, cycleId, approval, NOW);
    if (!first.ok) throw new Error("Expected an apply");
    const before = await offsets();

    const replay = await applyPlanChange(ownerId, cycleId, approval, new Date());
    if (!replay.ok) throw new Error(`Expected a replay, got ${replay.reason}`);

    expect(replay.replayed).toBe(true);
    expect(replay.result).toEqual(first.result);
    expect(await offsets()).toEqual(before);
    expect(await revisionOf()).toBe(1);
    expect((await storedRequest(approval.requestId)).status).toBe("applied");
  });

  it("refuses an approval whose context no longer matches and marks it stale", async () => {
    const { approval } = await recordedRotation();
    // Another device edits the plan between review and approval.
    await db
      .update(workoutDays)
      .set({ name: "Renamed by another device" })
      .where(eq(workoutDays.id, dayIds[5]!));

    const outcome = await applyPlanChange(ownerId, cycleId, approval, NOW);
    expect(outcome).toMatchObject({ ok: false, reason: "context_changed" });
    expect((await offsets()).map((day) => day.id)).toEqual(dayIds);
    expect(await revisionOf()).toBe(0);
    expect((await storedRequest(approval.requestId)).status).toBe("stale");
  });

  it("refuses when the plan revision moved on and never rotates a stale plan", async () => {
    const { approval } = await recordedRotation();
    await db
      .update(trainingCycles)
      .set({ revision: 1 })
      .where(eq(trainingCycles.id, cycleId));

    const outcome = await applyPlanChange(ownerId, cycleId, approval, NOW);
    expect(outcome).toMatchObject({ ok: false, reason: "stale_revision" });
    expect((await offsets()).map((day) => day.id)).toEqual(dayIds);
    expect((await storedRequest(approval.requestId)).status).toBe("stale");
  });

  it("refuses once a workout in the affected run has started", async () => {
    const { approval } = await recordedRotation();
    await db.insert(workoutSessions).values({
      userId: ownerId,
      cycleId,
      workoutDayId: dayIds[1]!,
      status: "active",
      startedAt: NOW,
      timezone: "America/Chicago",
    });

    const outcome = await applyPlanChange(ownerId, cycleId, approval, NOW);
    // A started workout changes the context as well as the eligibility.
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("Expected a refusal");
    expect(["context_changed", "started_workout"]).toContain(outcome.reason);
    expect((await offsets()).map((day) => day.id)).toEqual(dayIds);
    expect(await revisionOf()).toBe(0);
  });

  it("lets exactly one of a concurrent rotation and session start win", async () => {
    const { approval } = await recordedRotation();
    // Today's workout is the one the rotation would move; starting it and
    // moving it must serialize on the cycle lock rather than both succeeding.
    const start = workoutOperationSchema.options[0].parse({
      operationId: uuidv7(),
      kind: "start_session",
      entityId: uuidv7(),
      payload: {
        cycleId,
        workoutDayId: dayIds[0],
        startedAt: NOW.toISOString(),
        timezone: "America/Chicago",
        planRevision: 0,
        plannedFor: START,
        exerciseLogs: [],
      },
    });

    const [rotated, started] = await Promise.all([
      applyPlanChange(ownerId, cycleId, approval, NOW),
      applyWorkoutOperation({ userId: ownerId, operation: start }),
    ]);

    const sessionStarted = started.status === "applied";
    expect(rotated.ok).not.toBe(sessionStarted);
    if (rotated.ok) {
      expect(await revisionOf()).toBe(1);
      expect((await offsets()).map((day) => day.id)).not.toEqual(dayIds);
    } else {
      expect(["context_changed", "started_workout"]).toContain(rotated.reason);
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

  it("closes the cycle's other open requests once one applies", async () => {
    const first = await recordedRotation();
    const second = await recordedRotation();

    const applied = await applyPlanChange(ownerId, cycleId, first.approval, NOW);
    expect(applied.ok).toBe(true);

    expect((await storedRequest(second.approval.requestId)).status).toBe("stale");
    expect(await applyPlanChange(ownerId, cycleId, second.approval, NOW)).toMatchObject(
      {
        ok: false,
        reason: "not_pending",
      },
    );
  });

  it("requires the availability exception to be acknowledged", async () => {
    const { approval } = await recordedRotation();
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

    const confirmed = await applyPlanChange(ownerId, cycleId, approval, NOW);
    expect(confirmed.ok).toBe(true);
  });

  it("refuses an approval that does not match the recorded request", async () => {
    const { approval } = await recordedRotation();
    const forged = "f".repeat(64);
    expect(
      await applyPlanChange(
        ownerId,
        cycleId,
        { ...approval, contextHash: forged },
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
    const { approval } = await recordedRotation();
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
    const { approval } = await recordedRotation();
    const response = await POST(httpRequest(approval), httpContext());
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      result: { revision: number };
      replayed: boolean;
    };
    expect(body.replayed).toBe(false);
    expect(body.result.revision).toBe(1);

    const replay = await POST(httpRequest(approval), httpContext());
    expect(replay.status).toBe(200);
    expect(((await replay.json()) as { replayed: boolean }).replayed).toBe(true);
    expect(await revisionOf()).toBe(1);
  });

  it("rotates through offsets the unique constraint would otherwise reject", async () => {
    // Proves the constraint is real, so the two-pass rewrite is load-bearing
    // rather than defensive: moving one day onto an occupied offset fails.
    const collision = await db
      .update(workoutDays)
      .set({ dayOffset: 1 })
      .where(eq(workoutDays.id, dayIds[0]!))
      .then(
        () => undefined,
        (error: unknown) => error as { cause?: { constraint?: string } },
      );
    expect(collision?.cause?.constraint).toBe("workout_days_cycle_day_offset_key");

    const { approval } = await recordedRotation();
    expect((await applyPlanChange(ownerId, cycleId, approval, NOW)).ok).toBe(true);
    const rotated = await offsets();
    expect(rotated.map((day) => day.dayOffset)).toEqual([...Array(14).keys()]);
  });

  it("rolls back the whole rotation when applying fails part-way", async () => {
    const { approval } = await recordedRotation();
    failAdvance.next = true;

    await expect(applyPlanChange(ownerId, cycleId, approval, NOW)).rejects.toThrow(
      /Injected failure/,
    );

    // No half-rotated schedule and, critically, no committed parking offset.
    const rows = await offsets();
    expect(rows.map((day) => day.id)).toEqual(dayIds);
    expect(rows.map((day) => day.dayOffset)).toEqual([...Array(14).keys()]);
    expect(await revisionOf()).toBe(0);
    expect((await storedRequest(approval.requestId)).status).toBe("pending");
    expect(
      await db
        .select({ revision: cycleRevisions.revision })
        .from(cycleRevisions)
        .where(eq(cycleRevisions.cycleId, cycleId)),
    ).toEqual([]);

    // The request is still answerable once the transient failure passes.
    expect((await applyPlanChange(ownerId, cycleId, approval, NOW)).ok).toBe(true);
  });

  it("reports a refused apply as a conflict with its reason", async () => {
    const { approval } = await recordedRotation();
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

describe("a recorded kind this build cannot run", () => {
  it.each(["end", "delete", "extend"] as const)(
    "refuses a pending %s request and leaves it pending with the plan untouched",
    async (kind) => {
      const { approval } = await recordedRotation();
      await db
        .update(planChangeRequests)
        .set({ kind })
        .where(eq(planChangeRequests.requestId, approval.requestId));

      expect(await applyPlanChange(ownerId, cycleId, approval, NOW)).toMatchObject({
        ok: false,
        reason: "unsupported_kind",
      });
      expect(await storedRequest(approval.requestId)).toMatchObject({
        kind,
        status: "pending",
      });
      expect((await offsets()).map((day) => day.id)).toEqual(dayIds);
      expect(await revisionOf()).toBe(0);

      const response = await POST(httpRequest(approval), httpContext());
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        error: { code: "conflict", details: { reason: "unsupported_kind" } },
      });
    },
  );
});
