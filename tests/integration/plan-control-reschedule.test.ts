import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { db, pool } from "@/server/db/client";
import {
  cycleRevisions,
  exerciseGroups,
  exercises,
  planChangeRequests,
  plannedExercises,
  trainingCycles,
  userProfiles,
  users,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import { resetRateLimits } from "@/server/http/rate-limit";
import { recordPlanChangeRequest } from "@/server/repositories/coach";
import { applyPlanChange, previewPlanControl } from "@/server/services/plan-controls";
import { addDays, localDateIn, weekdayOf } from "../fixtures/local-dates";
import { seedSessionWithSets } from "../fixtures/session-with-sets";

/**
 * Rearranging the days still ahead, against a real database.
 *
 * The domain unit tests prove the permutation rules. What only Postgres shows
 * is that a many-day shift survives the unique offset constraint, that days
 * keep their identities and what is planned under them, and that the lock, the
 * revision and the recorded intent behave like every other plan control.
 */

const signedInUser = { id: "", displayName: "Plan reschedule fixture", isAdmin: false };
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () => Promise.resolve({ ok: true, user: signedInUser }),
}));

const TIMEZONE = "America/Chicago";
const NOW = new Date();
const TODAY = localDateIn(TIMEZONE, NOW);
/** Two days in, so offset 2 is today and offsets 0-1 are real past dates. */
const START = addDays(TODAY, -2);
/** Offset 2, today, is a rest day. */
const WORKOUT_OFFSETS = [0, 1, 3, 4, 7, 8, 10];
const dateAt = (offset: number) => addDays(START, offset);
const AVAILABLE_DAYS = [...new Set(WORKOUT_OFFSETS.map((o) => weekdayOf(dateAt(o))))];

let ownerId: string;
let cycleId: string;
let dayIds: string[];
let exerciseId: string;
let prescriptionId: string;
let groupId: string;

async function seedCycle(userId: string) {
  const [cycle] = await db
    .insert(trainingCycles)
    .values({
      userId,
      startsOn: START,
      endsOn: addDays(START, 13),
      status: "active",
      goal: "Reschedule the remaining days",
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

/** `[to, from]` offset pairs as the assignments a user would have reviewed. */
const assignmentsOf = (entries: readonly (readonly [number, number])[]) =>
  entries.map(([to, from]) => ({ date: dateAt(to), from: dateAt(from) }));

/** The whole approved path: preview, record the intent, hand back the approval. */
async function recordedReschedule(entries: readonly (readonly [number, number])[]) {
  const assignments = assignmentsOf(entries);
  const preview = await previewPlanControl(
    ownerId,
    cycleId,
    { kind: "reschedule", expectedRevision: 0, assignments },
    NOW,
  );
  if (!preview.ok) throw new Error(`Expected a preview, got ${preview.reason}`);
  if (preview.preview.kind !== "reschedule")
    throw new Error("Expected a reschedule preview");
  const requestId = uuidv7();
  await recordPlanChangeRequest(ownerId, {
    schemaVersion: 1,
    requestId,
    cycleId,
    kind: "reschedule",
    expectedRevision: preview.preview.expectedRevision,
    contextHash: preview.preview.contextHash,
    assignments,
  });
  return {
    preview: preview.preview,
    approval: {
      requestId,
      expectedRevision: preview.preview.expectedRevision,
      contextHash: preview.preview.contextHash,
      acknowledgeAvailabilityException: true,
    },
  };
}

/** Day 8 to offset 7, Day 10 to offset 8, Day 7 to offset 10; every landing is a training weekday. */
const ROTATE_LATE_WEEK = [
  [7, 8],
  [8, 10],
  [10, 7],
] as const;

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
async function revisionOf() {
  const [cycle] = await db
    .select({ revision: trainingCycles.revision })
    .from(trainingCycles)
    .where(eq(trainingCycles.id, cycleId));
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
  exerciseId = uuidv7();
  signedInUser.id = ownerId;
  resetRateLimits();
  await db.insert(users).values({
    id: ownerId,
    username: `plan-reschedule-${ownerId.slice(-8)}`,
    displayName: "Plan reschedule owner",
  });
  await db.insert(userProfiles).values({
    userId: ownerId,
    timezone: TIMEZONE,
    availableDays: AVAILABLE_DAYS,
    primaryGoal: "Strength",
    trainingExperience: "intermediate" as const,
    maxWorkoutMinutes: 60,
    onboardedAt: NOW,
  });
  const own = await seedCycle(ownerId);
  cycleId = own.cycleId;
  dayIds = own.dayIds;

  await db.insert(exercises).values({
    id: exerciseId,
    slug: `reschedule-exercise-${exerciseId}`,
    name: "Reschedule exercise fixture",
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
  await db.delete(users).where(inArray(users.id, [ownerId]));
  await db.delete(exercises).where(eq(exercises.id, exerciseId));
});
afterAll(async () => {
  await pool.end();
});

describe("reschedule apply", () => {
  it("moves the named days through the unique offset constraint and nothing else", async () => {
    const { preview, approval } = await recordedReschedule(ROTATE_LATE_WEEK);
    expect(preview.moves.map((move) => move.workoutDayId)).toEqual([
      dayIds[8],
      dayIds[10],
      dayIds[7],
    ]);

    const applied = await applyPlanChange(ownerId, cycleId, approval, NOW);
    if (!applied.ok) throw new Error(`Expected an apply, got ${applied.reason}`);
    if (applied.result.kind !== "reschedule")
      throw new Error("Expected a reschedule result");

    expect(applied.replayed).toBe(false);
    expect(applied.result).toMatchObject({
      kind: "reschedule",
      cycleId,
      revision: 1,
      today: TODAY,
      unavailableDates: [],
    });
    expect(
      applied.result.moves.map((move) => [move.workoutDayId, move.toDate]),
    ).toEqual([
      [dayIds[8], dateAt(7)],
      [dayIds[10], dateAt(8)],
      [dayIds[7], dateAt(10)],
    ]);

    const expected = [...dayIds];
    expected[7] = dayIds[8]!;
    expected[8] = dayIds[10]!;
    expected[10] = dayIds[7]!;
    const after = await offsets();
    expect(after.map((day) => day.id)).toEqual(expected);
    expect(after.map((day) => day.dayOffset)).toEqual([...Array(14).keys()]);
  });

  it("carries each day's name and planned contents to its new date", async () => {
    const { approval } = await recordedReschedule(ROTATE_LATE_WEEK);
    expect((await applyPlanChange(ownerId, cycleId, approval, NOW)).ok).toBe(true);

    const after = await offsets();
    expect(after[10]).toMatchObject({ id: dayIds[7], name: "Day 7", isRest: false });
    expect(after[7]).toMatchObject({ id: dayIds[8], name: "Day 8" });

    // Nothing was re-parented: the prescription and its group still hang off
    // the same day row, which is what makes this a move of dates, not contents.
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
  });

  it("moves a rest day as readily as a workout", async () => {
    // Today is the rest day at offset 2; Day 3 comes onto it and the rest day goes to offset 3.
    const { approval } = await recordedReschedule([
      [2, 3],
      [3, 2],
    ]);
    const applied = await applyPlanChange(ownerId, cycleId, approval, NOW);
    expect(applied.ok).toBe(true);
    const after = await offsets();
    expect(after[2]).toMatchObject({ id: dayIds[3], isRest: false });
    expect(after[3]).toMatchObject({ id: dayIds[2], isRest: true });
  });

  it("advances the revision and keeps a snapshot of the schedule it replaced", async () => {
    const { approval } = await recordedReschedule(ROTATE_LATE_WEEK);
    await applyPlanChange(ownerId, cycleId, approval, NOW);

    expect(await revisionOf()).toBe(1);
    const snapshots = await db
      .select({ revision: cycleRevisions.revision, snapshot: cycleRevisions.snapshot })
      .from(cycleRevisions)
      .where(eq(cycleRevisions.cycleId, cycleId))
      .orderBy(asc(cycleRevisions.revision));
    expect(snapshots.map((row) => row.revision)).toEqual([0, 1]);
    expect(
      snapshots[0]!.snapshot.days.find((day) => day.id === dayIds[7]),
    ).toMatchObject({ dayOffset: 7, plannedFor: dateAt(7) });
    expect(
      snapshots[1]!.snapshot.days.find((day) => day.id === dayIds[7]),
    ).toMatchObject({ dayOffset: 10, plannedFor: dateAt(10) });
  });

  it("answers a replay with the first result instead of rearranging again", async () => {
    const { approval } = await recordedReschedule(ROTATE_LATE_WEEK);
    const first = await applyPlanChange(ownerId, cycleId, approval, NOW);
    if (!first.ok) throw new Error("Expected an apply");
    const moved = await offsets();

    const replay = await applyPlanChange(ownerId, cycleId, approval, new Date());
    if (!replay.ok) throw new Error(`Expected a replay, got ${replay.reason}`);
    expect(replay.replayed).toBe(true);
    expect(replay.result).toEqual(first.result);
    expect(await offsets()).toEqual(moved);
    expect(await revisionOf()).toBe(1);
    expect((await storedRequest(approval.requestId)).status).toBe("applied");
  });

  it("applies the arrangement that was recorded", async () => {
    const { approval } = await recordedReschedule(ROTATE_LATE_WEEK);
    expect((await storedRequest(approval.requestId)).payload).toMatchObject({
      kind: "reschedule",
      assignments: assignmentsOf(ROTATE_LATE_WEEK),
    });
  });

  it("leaves a day already trained exactly where it was while others move", async () => {
    await seedSessionWithSets({
      userId: ownerId,
      cycleId,
      workoutDayId: dayIds[0]!,
      exerciseId,
      status: "completed",
      completedSets: 3,
    });
    const { approval } = await recordedReschedule(ROTATE_LATE_WEEK);
    expect((await applyPlanChange(ownerId, cycleId, approval, NOW)).ok).toBe(true);
    expect((await offsets())[0]!.id).toBe(dayIds[0]);
  });

  it("refuses an approval whose context no longer matches and marks it stale", async () => {
    const { approval } = await recordedReschedule(ROTATE_LATE_WEEK);
    await db
      .update(workoutDays)
      .set({ name: "Renamed by another device" })
      .where(eq(workoutDays.id, dayIds[12]!));

    expect(await applyPlanChange(ownerId, cycleId, approval, NOW)).toMatchObject({
      ok: false,
      reason: "context_changed",
    });
    expect((await offsets()).map((day) => day.id)).toEqual(dayIds);
    expect(await revisionOf()).toBe(0);
    expect((await storedRequest(approval.requestId)).status).toBe("stale");
  });

  it("refuses once a session exists on a day the arrangement moves", async () => {
    const { approval } = await recordedReschedule(ROTATE_LATE_WEEK);
    await db.insert(workoutSessions).values({
      userId: ownerId,
      cycleId,
      workoutDayId: dayIds[8]!,
      status: "active",
      startedAt: NOW,
      timezone: TIMEZONE,
    });

    const outcome = await applyPlanChange(ownerId, cycleId, approval, NOW);
    if (outcome.ok) throw new Error("Expected a refusal");
    expect(["context_changed", "started_workout"]).toContain(outcome.reason);
    expect((await offsets()).map((day) => day.id)).toEqual(dayIds);
    expect(await revisionOf()).toBe(0);
  });

  it("requires the availability exception to be acknowledged", async () => {
    // Offset 2 is a weekday no workout uses, so Day 3 landing there needs the exception.
    const { preview, approval } = await recordedReschedule([
      [2, 3],
      [3, 2],
    ]);
    expect(preview.requiresAvailabilityConfirmation).toBe(true);
    expect(preview.unavailableDates).toEqual([dateAt(2)]);

    expect(
      await applyPlanChange(
        ownerId,
        cycleId,
        { ...approval, acknowledgeAvailabilityException: false },
        NOW,
      ),
    ).toMatchObject({ ok: false, reason: "availability_unconfirmed" });
    expect((await offsets()).map((day) => day.id)).toEqual(dayIds);
    expect((await storedRequest(approval.requestId)).status).toBe("pending");

    expect((await applyPlanChange(ownerId, cycleId, approval, NOW)).ok).toBe(true);
  });

  it("refuses a recorded request whose arrangement is no longer a permutation", async () => {
    // A request row written outside the preview path: the applier recomputes
    // from the recorded assignments and refuses rather than losing a day.
    const preview = await previewPlanControl(
      ownerId,
      cycleId,
      {
        kind: "reschedule",
        expectedRevision: 0,
        assignments: assignmentsOf([
          [7, 8],
          [8, 7],
        ]),
      },
      NOW,
    );
    if (!preview.ok) throw new Error("Expected a preview");
    const requestId = uuidv7();
    await recordPlanChangeRequest(ownerId, {
      schemaVersion: 1,
      requestId,
      cycleId,
      kind: "reschedule",
      expectedRevision: 0,
      contextHash: preview.preview.contextHash,
      assignments: assignmentsOf([
        [7, 8],
        [8, 10],
      ]),
    });

    expect(
      await applyPlanChange(
        ownerId,
        cycleId,
        {
          requestId,
          expectedRevision: 0,
          contextHash: preview.preview.contextHash,
          acknowledgeAvailabilityException: true,
        },
        NOW,
      ),
    ).toMatchObject({ ok: false, reason: "not_a_permutation" });
    expect((await offsets()).map((day) => day.id)).toEqual(dayIds);
    expect((await storedRequest(requestId)).status).toBe("stale");
  });
});

describe("reschedule preview", () => {
  it("refuses arrangements the contract excludes without touching the plan", async () => {
    const cases: [string, readonly (readonly [number, number])[]][] = [
      // Today is offset 2: earlier dates have passed.
      [
        "in_past",
        [
          [0, 1],
          [1, 0],
        ],
      ],
      // Day 8 to offset 7 with no place for the day that was there.
      [
        "not_a_permutation",
        [
          [7, 8],
          [8, 10],
        ],
      ],
      [
        "no_change",
        [
          [7, 7],
          [8, 8],
        ],
      ],
      [
        "outside_cycle",
        [
          [7, 14],
          [14, 7],
        ],
      ],
    ];
    for (const [reason, entries] of cases) {
      expect(
        await previewPlanControl(
          ownerId,
          cycleId,
          {
            kind: "reschedule",
            expectedRevision: 0,
            assignments: assignmentsOf(entries),
          },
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

  it("refuses to move a day that has already been started", async () => {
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
        {
          kind: "reschedule",
          expectedRevision: 0,
          assignments: assignmentsOf(ROTATE_LATE_WEEK),
        },
        NOW,
      ),
    ).toMatchObject({ ok: false, reason: "started_workout" });
  });

  it("refuses a stale revision and a preview that names no assignments", async () => {
    expect(
      await previewPlanControl(
        ownerId,
        cycleId,
        {
          kind: "reschedule",
          expectedRevision: 3,
          assignments: assignmentsOf(ROTATE_LATE_WEEK),
        },
        NOW,
      ),
    ).toMatchObject({ ok: false, reason: "stale_revision" });
    expect(
      await previewPlanControl(
        ownerId,
        cycleId,
        { kind: "reschedule", expectedRevision: 0 },
        NOW,
      ),
    ).toMatchObject({ ok: false, reason: "invalid_request" });
  });
});
