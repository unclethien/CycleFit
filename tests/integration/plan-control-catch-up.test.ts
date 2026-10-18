import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { db, pool } from "@/server/db/client";
import {
  exercises,
  planChangeRequests,
  trainingCycles,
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
  readCatchUpOffer,
} from "@/server/services/plan-controls";
import { addDays, localDateIn, weekdayOf } from "../fixtures/local-dates";
import { seedSessionWithSets } from "../fixtures/session-with-sets";

/**
 * Bringing a skipped day to today, against a real database.
 *
 * The domain tests prove the arrangement. What only Postgres shows is that the
 * slide survives the unique offset constraint, that days keep their identities,
 * and that the request, the lock and the recomputation at approval behave like
 * every other plan control: a stale preview can never move different days.
 */

const signedInUser = { id: "", displayName: "Catch-up fixture", isAdmin: false };
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () => Promise.resolve({ ok: true, user: signedInUser }),
}));

const TIMEZONE = "America/Chicago";
/**
 * Midday in the zone on the real date, so no assertion depends on how close the
 * suite happens to run to local midnight.
 */
const TODAY = localDateIn(TIMEZONE);
const NOW = new Date(`${TODAY}T18:00:00Z`);
/** Two days in, so offset 2 is today and offsets 0 and 1 are real past dates. */
const START = addDays(TODAY, -2);
/** Workouts at 0, 1, 2 (today), 4, 5, 8, 9, 11; rest at 3, 6, 7, 10, 12, 13. */
const WORKOUT_OFFSETS = [0, 1, 2, 4, 5, 8, 9, 11];
const dateAt = (offset: number) => addDays(START, offset);
const ALL_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];

let ownerId: string;
let otherId: string;
let cycleId: string;
let otherCycleId: string;
let dayIds: string[];
let exerciseId: string;

async function seedCycle(userId: string, workoutOffsets: readonly number[]) {
  const [cycle] = await db
    .insert(trainingCycles)
    .values({
      userId,
      startsOn: START,
      endsOn: addDays(START, 13),
      status: "active",
      goal: "Catch up a missed day",
      source: "manual",
    })
    .returning();
  const days = await db
    .insert(workoutDays)
    .values(
      Array.from({ length: 14 }, (_, dayOffset) => ({
        cycleId: cycle!.id,
        dayOffset,
        name: workoutOffsets.includes(dayOffset) ? `Day ${dayOffset}` : null,
        isRest: !workoutOffsets.includes(dayOffset),
      })),
    )
    .returning();
  return {
    cycleId: cycle!.id,
    dayIds: days.sort((a, b) => a.dayOffset - b.dayOffset).map((day) => day.id),
  };
}

async function seedUser(id: string, availableDays: number[]) {
  await db.insert(users).values({
    id,
    username: `catch-up-${id.slice(-8)}`,
    displayName: "Catch-up owner",
  });
  await db.insert(userProfiles).values({
    userId: id,
    timezone: TIMEZONE,
    availableDays,
    primaryGoal: "Strength",
    trainingExperience: "intermediate" as const,
    maxWorkoutMinutes: 60,
    onboardedAt: NOW,
  });
}

async function layout(id = cycleId) {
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

async function previewCatchUp(missedDate: string, expectedRevision = 0) {
  return previewPlanControl(
    ownerId,
    cycleId,
    { kind: "reschedule", expectedRevision, catchUpFrom: missedDate },
    NOW,
  );
}

/** The whole approved path, as the client does it: preview, record what came back, approve. */
async function recordedCatchUp(missedDate: string) {
  const previewed = await previewCatchUp(missedDate);
  if (!previewed.ok) throw new Error(`Expected a preview, got ${previewed.reason}`);
  const preview = previewed.preview;
  if (preview.kind !== "reschedule" || preview.catchUp === undefined)
    throw new Error("Expected a catch-up preview");
  const requestId = uuidv7();
  await recordPlanChangeRequest(ownerId, {
    schemaVersion: 1,
    requestId,
    cycleId,
    kind: "reschedule",
    expectedRevision: preview.expectedRevision,
    contextHash: preview.contextHash,
    assignments: preview.catchUp.assignments,
    catchUpFrom: preview.catchUp.missedDate,
  });
  return {
    preview,
    requestId,
    approval: {
      requestId,
      expectedRevision: preview.expectedRevision,
      contextHash: preview.contextHash,
      acknowledgeAvailabilityException: false,
    },
  };
}

/** Moves the cycle's start, which is how a test chooses which offset is today. */
async function startCycleAt(startsOn: string, id = cycleId) {
  await db
    .update(trainingCycles)
    .set({ startsOn, endsOn: addDays(startsOn, 13) })
    .where(eq(trainingCycles.id, id));
}

beforeEach(async () => {
  ownerId = uuidv7();
  otherId = uuidv7();
  exerciseId = uuidv7();
  signedInUser.id = ownerId;
  resetRateLimits();
  await seedUser(ownerId, ALL_WEEKDAYS);
  await seedUser(otherId, ALL_WEEKDAYS);
  const own = await seedCycle(ownerId, WORKOUT_OFFSETS);
  cycleId = own.cycleId;
  dayIds = own.dayIds;
  otherCycleId = (await seedCycle(otherId, WORKOUT_OFFSETS)).cycleId;
  await db.insert(exercises).values({
    id: exerciseId,
    slug: `catch-up-exercise-${exerciseId}`,
    name: "Catch-up exercise fixture",
    modality: "strength",
    createdBy: ownerId,
  });
});

afterEach(async () => {
  resetRateLimits();
  await db.delete(users).where(inArray(users.id, [ownerId, otherId]));
  await db.delete(exercises).where(eq(exercises.id, exerciseId));
});
afterAll(async () => {
  await pool.end();
});

describe("catch-up preview", () => {
  it("describes the slide and hands back the arrangement it worked out", async () => {
    const previewed = await previewCatchUp(dateAt(1));
    if (!previewed.ok) throw new Error(previewed.reason);
    if (previewed.preview.kind !== "reschedule") throw new Error("kind");

    expect(previewed.preview.catchUp).toEqual({
      missedDate: dateAt(1),
      assignments: [
        { date: dateAt(2), from: dateAt(1) },
        { date: dateAt(3), from: dateAt(2) },
        { date: dateAt(1), from: dateAt(3) },
      ],
      dropped: null,
    });
    expect(
      previewed.preview.moves.map((move) => [move.name, move.fromDate, move.toDate]),
    ).toEqual([
      [null, dateAt(3), dateAt(1)],
      ["Day 1", dateAt(1), dateAt(2)],
      ["Day 2", dateAt(2), dateAt(3)],
    ]);
    // Nothing is written by a preview.
    expect((await layout()).map((day) => day.id)).toEqual(dayIds);
    expect(await db.select().from(planChangeRequests)).toEqual([]);
  });

  it("ignores assignments sent beside the date", async () => {
    const previewed = await previewPlanControl(
      ownerId,
      cycleId,
      {
        kind: "reschedule",
        expectedRevision: 0,
        catchUpFrom: dateAt(1),
        assignments: [
          { date: dateAt(8), from: dateAt(9) },
          { date: dateAt(9), from: dateAt(8) },
        ],
      },
      NOW,
    );
    if (!previewed.ok || previewed.preview.kind !== "reschedule")
      throw new Error("Expected a preview");
    expect(previewed.preview.catchUp?.missedDate).toBe(dateAt(1));
  });

  it("does not ask for consent to train on today", async () => {
    // Only the day Day 2 slides onto is a training day; today is not.
    await db
      .update(userProfiles)
      .set({ availableDays: [weekdayOf(dateAt(3))] })
      .where(eq(userProfiles.userId, ownerId));
    const previewed = await previewCatchUp(dateAt(1));
    if (!previewed.ok || previewed.preview.kind !== "reschedule")
      throw new Error("Expected a preview");
    expect(previewed.preview.unavailableDates).toEqual([]);
    expect(previewed.preview.requiresAvailabilityConfirmation).toBe(false);
  });

  it("names the workout that will not happen when no rest day is left", async () => {
    // Everything from today to the end is a workout.
    await db
      .update(workoutDays)
      .set({ isRest: false, name: "Filled" })
      .where(and(eq(workoutDays.cycleId, cycleId), eq(workoutDays.isRest, true)));
    const previewed = await previewCatchUp(dateAt(1));
    if (!previewed.ok || previewed.preview.kind !== "reschedule")
      throw new Error("Expected a preview");

    expect(previewed.preview.catchUp?.dropped).toEqual({
      workoutDayId: dayIds[13],
      name: "Filled",
    });
    expect(previewed.preview.moves.filter((move) => move.landsInPast)).toHaveLength(1);
  });

  it("refuses dates outside the plan, and today outside it", async () => {
    expect(await previewCatchUp(dateAt(-1))).toMatchObject({
      ok: false,
      reason: "missed_outside_cycle",
    });
    expect(await previewCatchUp(dateAt(14))).toMatchObject({
      ok: false,
      reason: "missed_outside_cycle",
    });
    await startCycleAt(addDays(TODAY, -20));
    expect(await previewCatchUp(dateAt(1))).toMatchObject({
      ok: false,
      reason: "outside_cycle",
    });
  });

  it("refuses a date that has not passed and a rest day", async () => {
    expect(await previewCatchUp(dateAt(2))).toMatchObject({
      ok: false,
      reason: "not_missed",
    });
    expect(await previewCatchUp(dateAt(4))).toMatchObject({
      ok: false,
      reason: "not_missed",
    });
    // Start four days back so the day before today is offset 3, a rest day.
    await startCycleAt(addDays(TODAY, -4));
    expect(await previewCatchUp(addDays(TODAY, -1))).toMatchObject({
      ok: false,
      reason: "missed_rest_day",
    });
  });

  it("refuses a missed day that was trained", async () => {
    await seedSessionWithSets({
      userId: ownerId,
      cycleId,
      workoutDayId: dayIds[1]!,
      exerciseId,
      status: "completed",
      completedSets: 3,
    });
    expect(await previewCatchUp(dateAt(1))).toMatchObject({
      ok: false,
      reason: "started_workout",
    });
    // The other missed day is still fine.
    expect((await previewCatchUp(dateAt(0))).ok).toBe(true);
  });

  it("is blocked once today's workout was finished", async () => {
    await seedSessionWithSets({
      userId: ownerId,
      cycleId,
      workoutDayId: dayIds[2]!,
      exerciseId,
      status: "completed",
      completedSets: 3,
    });
    expect(await previewCatchUp(dateAt(1))).toMatchObject({
      ok: false,
      reason: "catch_up_trained_today",
    });
    expect(await readCatchUpOffer(ownerId, cycleId, 0, NOW)).toMatchObject({
      ok: true,
      missed: [],
    });
  });

  it("stays blocked when a plan edit followed today's finish", async () => {
    const finished = await seedSessionWithSets({
      userId: ownerId,
      cycleId,
      workoutDayId: dayIds[2]!,
      exerciseId,
      status: "completed",
      completedSets: 3,
    });
    // Trained on this very date under revision 0, then the plan was edited.
    await db
      .update(workoutSessions)
      .set({ originalPlanRevision: 0, originalPlannedFor: dateAt(2) })
      .where(eq(workoutSessions.id, finished));
    await db
      .update(trainingCycles)
      .set({ revision: 1 })
      .where(eq(trainingCycles.id, cycleId));

    expect(await previewCatchUp(dateAt(1), 1)).toMatchObject({
      ok: false,
      reason: "catch_up_trained_today",
    });
  });

  it("is blocked by an abandoned workout that logged sets today, not by one that logged none", async () => {
    await seedSessionWithSets({
      userId: ownerId,
      cycleId,
      workoutDayId: dayIds[2]!,
      exerciseId,
      status: "abandoned",
      completedSets: 0,
    });
    // Started by mistake and dropped with nothing logged: today is still open.
    expect((await previewCatchUp(dateAt(1))).ok).toBe(true);

    await db.delete(workoutSessions).where(eq(workoutSessions.userId, ownerId));
    await seedSessionWithSets({
      userId: ownerId,
      cycleId,
      workoutDayId: dayIds[2]!,
      exerciseId,
      status: "abandoned",
      completedSets: 2,
    });
    expect(await previewCatchUp(dateAt(1))).toMatchObject({
      ok: false,
      reason: "catch_up_trained_today",
    });
  });

  it("is blocked by a workout left open, however old", async () => {
    await seedSessionWithSets({
      userId: ownerId,
      cycleId,
      workoutDayId: dayIds[0]!,
      exerciseId,
      status: "active",
      completedSets: 1,
      startedAt: new Date(NOW.getTime() - 30 * 3600_000),
    });
    expect(await previewCatchUp(dateAt(1))).toMatchObject({
      ok: false,
      reason: "catch_up_workout_open",
    });
    expect(await readCatchUpOffer(ownerId, cycleId, 0, NOW)).toMatchObject({
      ok: false,
      reason: "catch_up_workout_open",
    });
  });

  it("offers nothing, and no reason, when every skipped day was trained and a workout is open", async () => {
    for (const index of [0, 1]) {
      await seedSessionWithSets({
        userId: ownerId,
        cycleId,
        workoutDayId: dayIds[index]!,
        exerciseId,
        status: "completed",
        completedSets: 2,
      });
    }
    await seedSessionWithSets({
      userId: ownerId,
      cycleId,
      workoutDayId: dayIds[2]!,
      exerciseId,
      status: "active",
      completedSets: 0,
    });
    expect(await readCatchUpOffer(ownerId, cycleId, 0, NOW)).toMatchObject({
      ok: true,
      missed: [],
    });
  });

  it("is blocked for another user's plan, with the answer a missing plan gets", async () => {
    expect(
      await previewPlanControl(
        otherId,
        cycleId,
        { kind: "reschedule", expectedRevision: 0, catchUpFrom: dateAt(1) },
        NOW,
      ),
    ).toMatchObject({ ok: false, reason: "not_found" });
    expect(await readCatchUpOffer(otherId, cycleId, 0, NOW)).toMatchObject({
      ok: false,
      reason: "not_found",
    });
    expect(otherCycleId).not.toBe(cycleId);
  });

  it("lists the missed days, most recent first", async () => {
    const offer = await readCatchUpOffer(ownerId, cycleId, 0, NOW);
    if (!offer.ok) throw new Error(offer.reason);
    expect(offer.missed.map((day) => day.date)).toEqual([dateAt(1), dateAt(0)]);
    expect(offer.today).toBe(TODAY);
  });
});

describe("catch-up apply", () => {
  it("moves the missed day to today and lets the rest day pay, keeping every identity", async () => {
    const { preview, approval } = await recordedCatchUp(dateAt(1));
    expect(preview.moves).toHaveLength(3);

    const applied = await applyPlanChange(ownerId, cycleId, approval, NOW);
    if (!applied.ok) throw new Error(`Expected an apply, got ${applied.reason}`);
    if (applied.result.kind !== "reschedule") throw new Error("kind");
    expect(applied.replayed).toBe(false);
    expect(applied.result).toMatchObject({ revision: 1, today: TODAY });

    const expected = [...dayIds];
    expected[1] = dayIds[3]!;
    expected[2] = dayIds[1]!;
    expected[3] = dayIds[2]!;
    const after = await layout();
    expect(after.map((day) => day.id)).toEqual(expected);
    expect(after.map((day) => day.dayOffset)).toEqual([...Array(14).keys()]);
    expect(after[2]).toMatchObject({ name: "Day 1", isRest: false });
    expect(after[1]).toMatchObject({ isRest: true });
    expect(await revisionOf()).toBe(1);
    expect((await storedRequest(approval.requestId)).status).toBe("applied");
  });

  it("records the date and the arrangement together", async () => {
    const { approval, preview } = await recordedCatchUp(dateAt(0));
    expect((await storedRequest(approval.requestId)).payload).toMatchObject({
      kind: "reschedule",
      catchUpFrom: dateAt(0),
      assignments: preview.catchUp?.assignments,
    });
  });

  it("trades the missed workout and today's rest when today is a rest day", async () => {
    // Offset 3 is a rest day: today is the day after Day 2.
    await startCycleAt(addDays(TODAY, -3));
    const { approval } = await recordedCatchUp(addDays(TODAY, -1));
    expect((await applyPlanChange(ownerId, cycleId, approval, NOW)).ok).toBe(true);

    const after = await layout();
    expect(after[3]).toMatchObject({ id: dayIds[2], name: "Day 2" });
    expect(after[2]).toMatchObject({ id: dayIds[3], isRest: true });
  });

  it("asks for confirmation when the slide puts a workout on a weekday the profile does not train", async () => {
    // Day 2 slides onto offset 3, a rest day until now; take that weekday away.
    const closed = weekdayOf(dateAt(3));
    await db
      .update(userProfiles)
      .set({ availableDays: ALL_WEEKDAYS.filter((day) => day !== closed) })
      .where(eq(userProfiles.userId, ownerId));
    const { approval, preview } = await recordedCatchUp(dateAt(1));
    expect(preview.unavailableDates).toEqual([dateAt(3)]);

    expect(await applyPlanChange(ownerId, cycleId, approval, NOW)).toMatchObject({
      ok: false,
      reason: "availability_unconfirmed",
    });
    // Refused before anything moved, and the request is still there to confirm.
    expect((await layout()).map((day) => day.id)).toEqual(dayIds);
    expect(await revisionOf()).toBe(0);
    expect((await storedRequest(approval.requestId)).status).toBe("pending");

    const confirmed = await applyPlanChange(
      ownerId,
      cycleId,
      { ...approval, acknowledgeAvailabilityException: true },
      NOW,
    );
    expect(confirmed.ok).toBe(true);
    expect(await revisionOf()).toBe(1);
  });

  it("sends the cycle's last day to the missed date when nothing rests, and says so", async () => {
    await db
      .update(workoutDays)
      .set({ isRest: false, name: "Filled" })
      .where(and(eq(workoutDays.cycleId, cycleId), eq(workoutDays.isRest, true)));
    const { approval } = await recordedCatchUp(dateAt(1));
    const applied = await applyPlanChange(ownerId, cycleId, approval, NOW);
    if (!applied.ok || applied.result.kind !== "reschedule") throw new Error("apply");

    expect(applied.result.moves.some((move) => move.landsInPast)).toBe(true);
    const after = await layout();
    expect(after[1]!.id).toBe(dayIds[13]);
    expect(after[2]!.id).toBe(dayIds[1]);
    expect(after[13]!.id).toBe(dayIds[12]);
  });

  it("answers a replay with the first result and rearranges nothing again", async () => {
    const { approval } = await recordedCatchUp(dateAt(1));
    const first = await applyPlanChange(ownerId, cycleId, approval, NOW);
    if (!first.ok) throw new Error(first.reason);
    const moved = await layout();

    const replay = await applyPlanChange(
      ownerId,
      cycleId,
      approval,
      new Date(NOW.getTime() + 60_000),
    );
    if (!replay.ok) throw new Error(replay.reason);
    expect(replay.replayed).toBe(true);
    expect(replay.result).toEqual(first.result);
    expect(await layout()).toEqual(moved);
    expect(await revisionOf()).toBe(1);
  });

  it("refuses once a set is logged on the plan after the preview, and marks it stale", async () => {
    const { approval } = await recordedCatchUp(dateAt(1));
    await seedSessionWithSets({
      userId: ownerId,
      cycleId,
      workoutDayId: dayIds[0]!,
      exerciseId,
      status: "completed",
      completedSets: 2,
    });

    expect(await applyPlanChange(ownerId, cycleId, approval, NOW)).toMatchObject({
      ok: false,
      reason: "context_changed",
    });
    expect((await layout()).map((day) => day.id)).toEqual(dayIds);
    expect(await revisionOf()).toBe(0);
    expect((await storedRequest(approval.requestId)).status).toBe("stale");
  });

  it("refuses once today's workout is started", async () => {
    const { approval } = await recordedCatchUp(dateAt(1));
    await db.insert(workoutSessions).values({
      userId: ownerId,
      cycleId,
      workoutDayId: dayIds[2]!,
      status: "active",
      startedAt: NOW,
      timezone: TIMEZONE,
    });
    const outcome = await applyPlanChange(ownerId, cycleId, approval, NOW);
    expect(outcome.ok).toBe(false);
    expect((await layout()).map((day) => day.id)).toEqual(dayIds);
  });

  it("does not apply a hand-written list under a catch-up date", async () => {
    // The request carries a date but an arrangement the server would not make:
    // approval works the arrangement out again and refuses the difference.
    const previewed = await previewCatchUp(dateAt(1));
    if (!previewed.ok) throw new Error(previewed.reason);
    const requestId = uuidv7();
    await recordPlanChangeRequest(ownerId, {
      schemaVersion: 1,
      requestId,
      cycleId,
      kind: "reschedule",
      expectedRevision: 0,
      contextHash: previewed.preview.contextHash,
      catchUpFrom: dateAt(1),
      assignments: [
        { date: dateAt(8), from: dateAt(9) },
        { date: dateAt(9), from: dateAt(8) },
      ],
    });

    expect(
      await applyPlanChange(
        ownerId,
        cycleId,
        {
          requestId,
          expectedRevision: 0,
          contextHash: previewed.preview.contextHash,
          acknowledgeAvailabilityException: true,
        },
        NOW,
      ),
    ).toMatchObject({ ok: false, reason: "context_changed" });
    expect((await layout()).map((day) => day.id)).toEqual(dayIds);
    expect((await storedRequest(requestId)).status).toBe("stale");
  });

  it("refuses an approval once the plan no longer reaches today", async () => {
    const { approval } = await recordedCatchUp(dateAt(1));
    await startCycleAt(addDays(TODAY, -20));
    const outcome = await applyPlanChange(ownerId, cycleId, approval, NOW);
    expect(outcome.ok).toBe(false);
    expect((await layout()).map((day) => day.id)).toEqual(dayIds);
    expect(await revisionOf()).toBe(0);
  });

  it("cannot be approved by another user", async () => {
    const { approval } = await recordedCatchUp(dateAt(1));
    expect(await applyPlanChange(otherId, cycleId, approval, NOW)).toMatchObject({
      ok: false,
      reason: "not_found",
    });
    expect((await layout()).map((day) => day.id)).toEqual(dayIds);
  });

  it("leaves a plain reschedule that names a past date refused", async () => {
    expect(
      await previewPlanControl(
        ownerId,
        cycleId,
        {
          kind: "reschedule",
          expectedRevision: 0,
          assignments: [
            { date: dateAt(2), from: dateAt(1) },
            { date: dateAt(1), from: dateAt(2) },
          ],
        },
        NOW,
      ),
    ).toMatchObject({ ok: false, reason: "in_past" });
  });
});
