import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  equipment,
  exerciseEquipment,
  exerciseLogs,
  exerciseMovementPatterns,
  exercises,
  movementPatterns,
  planChangeRequests,
  planDrafts,
  plannedExercises,
  setLogs,
  trainingCycles,
  userEquipment,
  userProfiles,
  users,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import { resetAiGateway, setAiGatewayForTests } from "@/server/ai/gateway";
import { FakeGateway } from "@/server/ai/gateway/fake-gateway";
import { apiError } from "@/server/http/request";
import { resetRateLimits } from "@/server/http/rate-limit";
import { aiRunWriter } from "@/server/repositories/ai-runs";
import {
  computeEditOffers,
  draftEditProposal,
  type PlanEditResult,
} from "@/server/services/coach-plan-proposal";
import { applyPlanChange } from "@/server/services/plan-controls";
import { findPlannedExercises } from "@/server/repositories/cycles";
import { getPrescriptions } from "@/server/services/workout-prescriptions";
import { cancelPlanChange } from "@/server/services/plan-replacement";
import { addDays, daysBefore, localDateIn, weekdayOf } from "../fixtures/local-dates";
import { seedSessionWithSets } from "../fixtures/session-with-sets";

/**
 * Edits to a live plan: offered, drafted and applied against a real database.
 *
 * The properties under test are the ones a client or a model cannot be trusted
 * with — an option id is the whole bundle, so a forged or stale one names
 * nothing; only future untouched days are editable; a prescription derived from
 * the log is applied once per evidence; ids from another account never resolve;
 * and approval runs through the same service as every other plan change.
 */

const signedInUser = { id: "", displayName: "Edit fixture", isAdmin: false };
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () =>
    Promise.resolve(
      signedInUser.id
        ? { ok: true, user: signedInUser }
        : { ok: false, response: apiError("unauthorized", "Sign in required.") },
    ),
}));

const editRoute = await import("@/app/api/cycles/[cycleId]/changes/edit/route");
const threads = await import("@/app/api/coach/threads/route");
const messages = await import("@/app/api/coach/threads/[threadId]/messages/route");

const TIMEZONE = "Pacific/Auckland";
/**
 * The plan is seeded around the real clock, not a pinned date.
 *
 * Drafting goes through a route, which takes no clock and resolves the owner's
 * local date from the process one. Starting the cycle yesterday in the owner's
 * zone keeps today on day 1, so `FUTURE_DAY` and `LATER_DAY` stay in the
 * future whatever the real date is.
 */
const NOW = new Date();
const TODAY = localDateIn(TIMEZONE, NOW);
const START = addDays(TODAY, -1);
/** Today and the day after are training days; the day after that is not. */
const AVAILABLE_DAYS = [
  weekdayOf(TODAY),
  weekdayOf(addDays(TODAY, 1)),
  weekdayOf(addDays(TODAY, 3)),
];
const FUTURE_DAY = 3;
const LATER_DAY = 7;

let ownerId: string;
let otherId: string;
let cycleId: string;
let patternId: string;
let otherPatternId: string;
let equipmentId: string;
let squatId: string;
let altSquatId: string;
let lungeId: string;
let otherOwnersExerciseId: string;
let plannedToday: string;
let plannedFuture: string;
let plannedLater: string;
let otherPlanned: string;

function post(url: string, body: unknown) {
  return new Request(`http://localhost${url}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function draftViaRoute(body: Record<string, unknown>, cycle = cycleId) {
  const response = await editRoute.POST(
    post(`/api/cycles/${cycle}/changes/edit`, body),
    {
      params: Promise.resolve({ cycleId: cycle }),
    },
  );
  return { response, json: (await response.json()) as Record<string, unknown> };
}

async function revisionOf(cycle = cycleId): Promise<number> {
  const [row] = await db
    .select()
    .from(trainingCycles)
    .where(eq(trainingCycles.id, cycle));
  return row!.revision;
}

async function plannedRow(id: string) {
  const [row] = await db
    .select()
    .from(plannedExercises)
    .where(eq(plannedExercises.id, id));
  return row!;
}

async function requestRow(requestId: string) {
  const [row] = await db
    .select()
    .from(planChangeRequests)
    .where(
      and(
        eq(planChangeRequests.userId, ownerId),
        eq(planChangeRequests.requestId, requestId),
      ),
    );
  return row;
}

async function offers(cycle = cycleId) {
  const computed = await computeEditOffers(
    ownerId,
    cycle,
    await revisionOf(cycle),
    NOW,
  );
  expect(computed).not.toBeNull();
  return computed!;
}

function prescribedOption(
  computed: Awaited<ReturnType<typeof offers>>,
  planned: string,
) {
  return [...computed.optionsById.values()].find(
    (option) => option.plannedExerciseId === planned && option.mode === "prescribed",
  );
}

async function approve(requestId: string) {
  const recorded = await requestRow(requestId);
  expect(recorded).toBeDefined();
  return applyPlanChange(
    ownerId,
    cycleId,
    {
      requestId,
      expectedRevision: recorded!.baseRevision,
      contextHash: recorded!.contextHash,
      acknowledgeAvailabilityException: false,
    },
    NOW,
  );
}

async function seedCycle(userId: string, exercise: string) {
  const [cycle] = await db
    .insert(trainingCycles)
    .values({
      userId,
      startsOn: START,
      endsOn: addDays(START, 13),
      status: "active",
      goal: "Build strength",
      source: "manual",
    })
    .returning();
  const days = await db
    .insert(workoutDays)
    .values(
      Array.from({ length: 14 }, (_unused, dayOffset) => ({
        cycleId: cycle!.id,
        dayOffset,
        name: `Day ${String(dayOffset)}`,
        isRest: ![0, 1, FUTURE_DAY, LATER_DAY, 8, 10].includes(dayOffset),
      })),
    )
    .returning();
  const dayId = (offset: number) => days.find((day) => day.dayOffset === offset)!.id;
  const rows = await db
    .insert(plannedExercises)
    .values(
      [1, FUTURE_DAY, LATER_DAY].map((offset) => ({
        workoutDayId: dayId(offset),
        exerciseId: exercise,
        position: 0,
        sets: 3,
        repMin: 5,
        repMax: 8,
        targetLoadKg: "60.00",
        restSeconds: 150,
        progressionStrategy: "linear" as const,
      })),
    )
    .returning();
  return { cycleId: cycle!.id, days, planned: rows.map((row) => row.id) };
}

async function seedCompletedSession(
  userId: string,
  exercise: string,
  startedAt: Date,
  loadKg: string,
  /** The day name the session recorded when it ran; absent for a legacy session. */
  dayName?: string,
) {
  const [session] = await db
    .insert(workoutSessions)
    .values({
      userId,
      status: "completed",
      startedAt,
      completedAt: startedAt,
      timezone: "UTC",
    })
    .returning();
  if (dayName !== undefined) {
    // The insert trigger records the joined day's name (none here), so a session
    // whose day was later deleted is stood in for by writing the snapshot after.
    await db
      .update(workoutSessions)
      .set({ dayNameSnapshot: dayName, dayNameSnapshotCaptured: true })
      .where(eq(workoutSessions.id, session!.id));
  }
  const logId = uuidv7();
  await db.insert(exerciseLogs).values({
    id: logId,
    sessionId: session!.id,
    exerciseId: exercise,
    position: 1,
    exerciseNameSnapshot: "Edit squat fixture",
    exerciseSlugSnapshot: "edit-squat-fixture",
    exerciseModalitySnapshot: "strength",
    exerciseLateralitySnapshot: "bilateral",
  });
  await db.insert(setLogs).values(
    [1, 2, 3].map((setNumber) => ({
      id: uuidv7(),
      exerciseLogId: logId,
      setNumber,
      completed: true,
      isWarmup: false,
      loadKg,
      reps: 8,
      completedAt: startedAt,
    })),
  );
}

beforeEach(async () => {
  ownerId = uuidv7();
  otherId = uuidv7();
  patternId = uuidv7();
  otherPatternId = uuidv7();
  equipmentId = uuidv7();
  squatId = uuidv7();
  altSquatId = uuidv7();
  lungeId = uuidv7();
  otherOwnersExerciseId = uuidv7();
  signedInUser.id = ownerId;
  resetRateLimits();
  resetAiGateway();
  setAiGatewayForTests(new FakeGateway({ runs: aiRunWriter }));

  await db.insert(users).values([
    { id: ownerId, username: "plan-edit-proposal-1", displayName: "Edit owner" },
    { id: otherId, username: "plan-edit-proposal-2", displayName: "Edit other" },
  ]);
  await db.insert(userProfiles).values(
    [ownerId, otherId].map((userId) => ({
      userId,
      timezone: TIMEZONE,
      availableDays: AVAILABLE_DAYS,
      primaryGoal: "Build strength",
      trainingExperience: "beginner" as const,
      maxWorkoutMinutes: 60,
      unitSystem: "metric" as const,
      onboardedAt: NOW,
    })),
  );
  await db.insert(movementPatterns).values([
    { id: patternId, slug: `edit-squat-${patternId}`, name: `Edit squat ${patternId}` },
    {
      id: otherPatternId,
      slug: `edit-lunge-${otherPatternId}`,
      name: `Edit lunge ${otherPatternId}`,
    },
  ]);
  await db.insert(equipment).values({
    id: equipmentId,
    slug: `edit-equipment-${equipmentId}`,
    name: `Edit equipment ${equipmentId}`,
  });
  await db.insert(userEquipment).values([
    { userId: ownerId, equipmentId },
    { userId: otherId, equipmentId },
  ]);
  await db.insert(exercises).values([
    {
      id: squatId,
      slug: `edit-squat-${squatId}`,
      name: "Edit squat fixture",
      modality: "strength",
      difficulty: "beginner",
      createdBy: ownerId,
    },
    {
      id: altSquatId,
      slug: `edit-alt-${altSquatId}`,
      name: "Edit goblet squat fixture",
      modality: "strength",
      difficulty: "beginner",
      createdBy: ownerId,
    },
    {
      id: lungeId,
      slug: `edit-lunge-${lungeId}`,
      name: "Edit lunge fixture",
      modality: "strength",
      difficulty: "beginner",
      createdBy: ownerId,
    },
    {
      id: otherOwnersExerciseId,
      slug: `edit-other-${otherOwnersExerciseId}`,
      name: "Other owner's movement",
      modality: "strength",
      difficulty: "beginner",
      createdBy: otherId,
    },
  ]);
  await db.insert(exerciseMovementPatterns).values([
    { exerciseId: squatId, movementPatternId: patternId, rank: 1 },
    { exerciseId: altSquatId, movementPatternId: patternId, rank: 1 },
    { exerciseId: lungeId, movementPatternId: otherPatternId, rank: 1 },
    { exerciseId: otherOwnersExerciseId, movementPatternId: patternId, rank: 1 },
  ]);
  await db.insert(exerciseEquipment).values(
    [squatId, altSquatId, lungeId, otherOwnersExerciseId].map((exerciseId) => ({
      exerciseId,
      equipmentId,
      role: "primary" as const,
    })),
  );

  const seeded = await seedCycle(ownerId, squatId);
  cycleId = seeded.cycleId;
  [plannedToday, plannedFuture, plannedLater] = seeded.planned as [
    string,
    string,
    string,
  ];
  const other = await seedCycle(otherId, otherOwnersExerciseId);
  otherPlanned = other.planned[1]!;
  await seedCompletedSession(ownerId, squatId, daysBefore(3, NOW), "60.00");
});

afterEach(async () => {
  resetAiGateway();
  await db.delete(users).where(inArray(users.id, [ownerId, otherId]));
  await db.delete(exercises).where(inArray(exercises.createdBy, [ownerId, otherId]));
  await db
    .delete(movementPatterns)
    .where(inArray(movementPatterns.id, [patternId, otherPatternId]));
  await db.delete(equipment).where(eq(equipment.id, equipmentId));
});

afterAll(async () => {
  await pool.end();
});

describe("edit offers", () => {
  it("offers keep, the engine's next bundle and same-pattern substitutes for future untouched days only", async () => {
    const computed = await offers();

    const targetOffers = computed.offers.filter(
      (offer) => offer.kind === "target_option",
    );
    expect(new Set(targetOffers.map((offer) => offer.plannedExerciseId))).toEqual(
      new Set([plannedFuture, plannedLater]),
    );
    expect(computed.explanations.get(plannedToday)?.reason).toMatch(/later than today/);

    const prescribed = prescribedOption(computed, plannedFuture);
    expect(prescribed?.prescription).toMatchObject({ policy: "linear", kind: "up" });
    expect(prescribed?.bundle.targetLoad).toBeGreaterThan(60);
    expect(prescribed?.unit).toBe("kg");

    // Substitution is by pattern and equipment across what the user can see: a
    // different pattern never qualifies, and another user's private exercise is
    // not on offer even when its pattern and equipment fit.
    const substitutes = computed.substitutesByPlanned.get(plannedFuture) ?? [];
    expect(new Set(substitutes.map((c) => c.exerciseId))).toEqual(
      new Set([altSquatId]),
    );
    expect(substitutes.map((c) => c.exerciseId)).not.toContain(lungeId);
    expect(substitutes.map((c) => c.exerciseId)).not.toContain(otherOwnersExerciseId);
  });

  it("anchors a day's next bundle on the sessions of the day with the same name", async () => {
    // Older than the any-day session seeded for every test, and far heavier.
    await seedCompletedSession(
      ownerId,
      squatId,
      daysBefore(10, NOW),
      "100.00",
      `Day ${String(FUTURE_DAY)}`,
    );

    const computed = await offers();

    // The same-named day reads only its own sessions: 100 kg, then up.
    expect(
      prescribedOption(computed, plannedFuture)?.bundle.targetLoad,
    ).toBeGreaterThan(100);
    // A day no session was named for reads every day, newest last: the 60 kg one.
    const elsewhere = prescribedOption(computed, plannedLater)?.bundle.targetLoad;
    expect(elsewhere).toBeGreaterThan(60);
    expect(elsewhere).toBeLessThan(70);
  });

  it("never offers cardio as a substitute for a lift of the same pattern", async () => {
    const cardioId = uuidv7();
    await db.insert(exercises).values({
      id: cardioId,
      slug: `edit-cardio-${cardioId}`,
      name: "Edit cardio fixture",
      modality: "cardio",
      difficulty: "beginner",
      createdBy: ownerId,
    });
    await db
      .insert(exerciseMovementPatterns)
      .values({ exerciseId: cardioId, movementPatternId: patternId, rank: 1 });
    await db
      .insert(exerciseEquipment)
      .values({ exerciseId: cardioId, equipmentId, role: "primary" });

    const substitutes = (await offers()).substitutesByPlanned.get(plannedFuture) ?? [];
    expect(substitutes.map((c) => c.exerciseId)).toContain(altSquatId);
    expect(substitutes.map((c) => c.exerciseId)).not.toContain(cardioId);
  });

  it("offers a cardio row only cardio, though its own machine has left the pool", async () => {
    const [unownedCardioId, ownedCardioId, machineId] = [uuidv7(), uuidv7(), uuidv7()];
    await db.insert(equipment).values({
      id: machineId,
      slug: `edit-machine-${machineId}`,
      name: `Edit machine ${machineId}`,
    });
    await db.insert(exercises).values(
      [unownedCardioId, ownedCardioId].map((exerciseId) => ({
        id: exerciseId,
        slug: `edit-cardio-${exerciseId}`,
        name: `Edit cardio ${exerciseId}`,
        modality: "cardio" as const,
        difficulty: "beginner" as const,
        createdBy: ownerId,
      })),
    );
    await db.insert(exerciseMovementPatterns).values(
      [unownedCardioId, ownedCardioId].map((exerciseId) => ({
        exerciseId,
        movementPatternId: patternId,
        rank: 1,
      })),
    );
    await db.insert(exerciseEquipment).values([
      { exerciseId: unownedCardioId, equipmentId: machineId, role: "primary" },
      { exerciseId: ownedCardioId, equipmentId, role: "primary" },
    ]);
    await db
      .update(plannedExercises)
      .set({
        exerciseId: unownedCardioId,
        sets: 1,
        repMin: null,
        repMax: null,
        targetLoadKg: null,
        targetDurationSeconds: 1800,
        restSeconds: 0,
        progressionStrategy: "manual",
      })
      .where(eq(plannedExercises.id, plannedFuture));

    try {
      const substitutes =
        (await offers()).substitutesByPlanned.get(plannedFuture) ?? [];
      expect(substitutes.map((c) => c.exerciseId)).toEqual([ownedCardioId]);
    } finally {
      // The machine is this test's alone; the afterEach clears only the shared kit.
      await db.delete(plannedExercises).where(eq(plannedExercises.id, plannedFuture));
      await db.delete(exercises).where(eq(exercises.id, unownedCardioId));
      await db.delete(equipment).where(eq(equipment.id, machineId));
    }
  });

  it("returns nothing for a cycle the user does not own", async () => {
    const [otherCycle] = await db
      .select()
      .from(trainingCycles)
      .where(eq(trainingCycles.userId, otherId));
    expect(
      await computeEditOffers(ownerId, otherCycle!.id, otherCycle!.revision, NOW),
    ).toBeNull();
  });
});

describe("drafting and applying a permission edit", () => {
  it("records the prescribed bundle, applies it once, and consumes its evidence", async () => {
    const option = prescribedOption(await offers(), plannedFuture)!;
    const requestId = uuidv7();
    const { response, json } = await draftViaRoute({
      requestId,
      expectedRevision: await revisionOf(),
      items: [
        {
          mode: "permission",
          plannedExerciseId: plannedFuture,
          optionId: option.optionId,
        },
      ],
    });
    expect(response.status).toBe(201);
    const preview = json["preview"] as {
      changes: { before: { targetLoad: number }; after: { targetLoad: number } }[];
    };
    expect(preview.changes).toHaveLength(1);
    expect(preview.changes[0]!.before.targetLoad).toBe(60);
    expect(preview.changes[0]!.after.targetLoad).toBe(option.bundle.targetLoad);

    const recorded = await requestRow(requestId);
    expect(recorded).toMatchObject({ kind: "edit", status: "pending" });
    expect(recorded!.draftId).not.toBeNull();
    const before = await revisionOf();

    const applied = await approve(requestId);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    const result = applied.result as PlanEditResult;
    expect(result.kind).toBe("edit");
    expect(result.consumed).toEqual([
      { exerciseId: squatId, evidenceFingerprint: option.evidenceFingerprint },
    ]);
    expect(await revisionOf()).toBe(before + 1);
    expect(Number((await plannedRow(plannedFuture)).targetLoadKg)).toBe(
      option.bundle.targetLoad,
    );
    // The other day's row is untouched.
    expect((await plannedRow(plannedLater)).targetLoadKg).toBe("60.00");
    const [draft] = await db
      .select()
      .from(planDrafts)
      .where(eq(planDrafts.id, recorded!.draftId!));
    expect(draft!.status).toBe("approved");

    // The same evidence yields no prescribed option for the other day, and the
    // spent id names nothing now that the revision has moved.
    const again = await offers();
    expect(prescribedOption(again, plannedLater)).toBeUndefined();
    expect(again.explanations.get(plannedLater)?.reason).toMatch(/already applied/);
    const repeat = await draftViaRoute({
      requestId: uuidv7(),
      expectedRevision: await revisionOf(),
      items: [
        {
          mode: "permission",
          plannedExerciseId: plannedLater,
          optionId: option.optionId,
        },
      ],
    });
    expect(repeat.response.status).toBe(400);
    expect(repeat.json).toMatchObject({
      error: { details: { reason: "invalid_edit" } },
    });
  });

  it("refuses at approval when the same evidence was consumed after the draft", async () => {
    const option = prescribedOption(await offers(), plannedFuture)!;
    const requestId = uuidv7();
    const drafted = await draftEditProposal(ownerId, cycleId, {
      requestId,
      expectedRevision: await revisionOf(),
      source: "user",
      reason: null,
      items: [
        {
          mode: "permission",
          plannedExerciseId: plannedFuture,
          optionId: option.optionId,
        },
      ],
    });
    expect(drafted.ok).toBe(true);

    // A concurrent apply elsewhere (another cycle, another device) used the key.
    const recorded = await requestRow(requestId);
    await db.insert(planChangeRequests).values({
      userId: ownerId,
      cycleId,
      requestId: uuidv7(),
      payloadHash: "seeded",
      kind: "edit",
      baseRevision: recorded!.baseRevision,
      contextHash: recorded!.contextHash,
      payload: {
        schemaVersion: 1,
        requestId: uuidv7(),
        cycleId,
        kind: "edit",
        expectedRevision: 0,
        contextHash: recorded!.contextHash,
        draftId: recorded!.draftId!,
      },
      status: "applied",
      result: {
        kind: "edit",
        consumed: [
          { exerciseId: squatId, evidenceFingerprint: option.evidenceFingerprint },
        ],
      },
    });

    const applied = await approve(requestId);
    expect(applied).toMatchObject({ ok: false, reason: "evidence_consumed" });
    expect((await requestRow(requestId))!.status).toBe("stale");
    expect((await plannedRow(plannedFuture)).targetLoadKg).toBe("60.00");

    // The envelope goes with the request it belonged to. Nothing can approve it
    // once the request is closed, so leaving it open keeps a dead proposal — and
    // the log it was computed from — alive for no one.
    const [envelope] = await db
      .select({ status: planDrafts.status })
      .from(planDrafts)
      .where(eq(planDrafts.id, recorded!.draftId!));
    expect(envelope!.status).toBe("rejected");
  });

  it("refuses at approval when new evidence arrived since the draft", async () => {
    const option = prescribedOption(await offers(), plannedFuture)!;
    const requestId = uuidv7();
    const before = await revisionOf();
    const drafted = await draftEditProposal(ownerId, cycleId, {
      requestId,
      expectedRevision: before,
      source: "user",
      reason: null,
      items: [
        {
          mode: "permission",
          plannedExerciseId: plannedFuture,
          optionId: option.optionId,
        },
      ],
    });
    expect(drafted.ok).toBe(true);

    await seedCompletedSession(ownerId, squatId, daysBefore(1, NOW), "62.50");

    const applied = await approve(requestId);
    expect(applied).toMatchObject({ ok: false, reason: "context_changed" });
    expect((await requestRow(requestId))!.status).toBe("stale");
    expect(await revisionOf()).toBe(before);
  });

  it("refuses a forged option id without recording anything", async () => {
    const { response, json } = await draftViaRoute({
      requestId: uuidv7(),
      expectedRevision: await revisionOf(),
      items: [
        {
          mode: "permission",
          plannedExerciseId: plannedFuture,
          optionId: "forged-option-0000",
        },
      ],
    });
    expect(response.status).toBe(400);
    expect(json).toMatchObject({ error: { details: { reason: "invalid_edit" } } });
    expect(
      await db
        .select()
        .from(planChangeRequests)
        .where(eq(planChangeRequests.userId, ownerId)),
    ).toHaveLength(0);
    expect(
      await db.select().from(planDrafts).where(eq(planDrafts.userId, ownerId)),
    ).toHaveLength(0);
  });

  it("refuses today's workout and a started day", async () => {
    const today = await draftViaRoute({
      requestId: uuidv7(),
      expectedRevision: await revisionOf(),
      items: [
        { mode: "permission", plannedExerciseId: plannedToday, optionId: "anything" },
      ],
    });
    expect(today.response.status).toBe(400);
    expect(today.json).toMatchObject({
      error: { details: { reason: "not_editable" } },
    });

    const futureRow = await plannedRow(plannedFuture);
    await db.insert(workoutSessions).values({
      userId: ownerId,
      cycleId,
      workoutDayId: futureRow.workoutDayId,
      status: "active",
      startedAt: NOW,
      timezone: "UTC",
    });
    const option = prescribedOption(await offers(), plannedLater)!;
    expect(prescribedOption(await offers(), plannedFuture)).toBeUndefined();
    const started = await draftViaRoute({
      requestId: uuidv7(),
      expectedRevision: await revisionOf(),
      items: [
        {
          mode: "permission",
          plannedExerciseId: plannedFuture,
          optionId: option.optionId,
        },
      ],
    });
    expect(started.response.status).toBe(400);
    expect(started.json).toMatchObject({
      error: { details: { reason: "not_editable" } },
    });
  });

  it("offers a day whose workout was abandoned with nothing logged, and refuses it once a set was completed", async () => {
    const futureRow = await plannedRow(plannedFuture);
    const abandoned = (completedSets: number) =>
      seedSessionWithSets({
        userId: ownerId,
        cycleId,
        workoutDayId: futureRow.workoutDayId,
        exerciseId: squatId,
        status: "abandoned",
        completedSets,
      });

    await abandoned(0);
    const open = prescribedOption(await offers(), plannedFuture);
    expect(open).toBeDefined();
    const drafted = await draftViaRoute({
      requestId: uuidv7(),
      expectedRevision: await revisionOf(),
      items: [
        {
          mode: "permission",
          plannedExerciseId: plannedFuture,
          optionId: open!.optionId,
        },
      ],
    });
    expect(drafted.response.status).toBe(201);

    await abandoned(1);
    const later = prescribedOption(await offers(), plannedLater)!;
    expect(prescribedOption(await offers(), plannedFuture)).toBeUndefined();
    const refused = await draftViaRoute({
      requestId: uuidv7(),
      expectedRevision: await revisionOf(),
      items: [
        {
          mode: "permission",
          plannedExerciseId: plannedFuture,
          optionId: later.optionId,
        },
      ],
    });
    expect(refused.response.status).toBe(400);
    expect(refused.json).toMatchObject({
      error: { details: { reason: "not_editable" } },
    });
  });

  it("never resolves another account's planned exercise or cycle", async () => {
    const foreign = await draftViaRoute({
      requestId: uuidv7(),
      expectedRevision: await revisionOf(),
      items: [
        { mode: "permission", plannedExerciseId: otherPlanned, optionId: "anything" },
      ],
    });
    expect(foreign.response.status).toBe(400);
    expect(foreign.json).toMatchObject({
      error: { details: { reason: "invalid_edit" } },
    });

    const [otherCycle] = await db
      .select()
      .from(trainingCycles)
      .where(eq(trainingCycles.userId, otherId));
    const wrongCycle = await draftViaRoute(
      {
        requestId: uuidv7(),
        expectedRevision: otherCycle!.revision,
        items: [
          { mode: "permission", plannedExerciseId: otherPlanned, optionId: "anything" },
        ],
      },
      otherCycle!.id,
    );
    expect(wrongCycle.response.status).toBe(404);
    expect(wrongCycle.json).toMatchObject({
      error: { message: "That plan does not exist." },
    });
  });

  it("refuses a stale revision", async () => {
    const { response, json } = await draftViaRoute({
      requestId: uuidv7(),
      expectedRevision: (await revisionOf()) + 5,
      items: [
        { mode: "permission", plannedExerciseId: plannedFuture, optionId: "anything" },
      ],
    });
    expect(response.status).toBe(409);
    expect(json).toMatchObject({ error: { details: { reason: "stale_revision" } } });
  });
});

describe("substitution", () => {
  it("swaps the exercise, clears the load and keeps the slot's sets and reps", async () => {
    const requestId = uuidv7();
    const { response, json } = await draftViaRoute({
      requestId,
      expectedRevision: await revisionOf(),
      items: [
        {
          mode: "substitute",
          plannedExerciseId: plannedFuture,
          replacementExerciseId: altSquatId,
        },
      ],
    });
    expect(response.status).toBe(201);
    expect((json["preview"] as { warnings: string[] }).warnings.join(" ")).toMatch(
      /without a target load/,
    );

    const applied = await approve(requestId);
    expect(applied.ok).toBe(true);
    const row = await plannedRow(plannedFuture);
    expect(row).toMatchObject({
      exerciseId: altSquatId,
      targetLoadKg: null,
      targetAssistedLoadKg: null,
      sets: 3,
      repMin: 5,
      repMax: 8,
      restSeconds: 150,
    });
  });

  it("moves an assisted replacement off a maximum-based rule", async () => {
    await db
      .update(exercises)
      .set({ assisted: true })
      .where(eq(exercises.id, altSquatId));
    await db
      .update(plannedExercises)
      .set({ progressionStrategy: "training_max", trainingMaxKg: "100.00" })
      .where(eq(plannedExercises.id, plannedFuture));

    const requestId = uuidv7();
    const { response } = await draftViaRoute({
      requestId,
      expectedRevision: await revisionOf(),
      items: [
        {
          mode: "substitute",
          plannedExerciseId: plannedFuture,
          replacementExerciseId: altSquatId,
        },
      ],
    });
    expect(response.status).toBe(201);

    const applied = await approve(requestId);
    expect(applied.ok).toBe(true);

    // An assisted set has no weight box to read a share of a maximum from.
    expect(await plannedRow(plannedFuture)).toMatchObject({
      exerciseId: altSquatId,
      progressionStrategy: "manual",
      trainingMaxKg: null,
    });
  });

  it("refuses a replacement outside the same-pattern pool", async () => {
    for (const replacementExerciseId of [lungeId, uuidv7()]) {
      const { response, json } = await draftViaRoute({
        requestId: uuidv7(),
        expectedRevision: await revisionOf(),
        items: [
          {
            mode: "substitute",
            plannedExerciseId: plannedFuture,
            replacementExerciseId,
          },
        ],
      });
      expect(response.status).toBe(400);
      expect(json).toMatchObject({ error: { details: { reason: "invalid_edit" } } });
    }
  });
});

describe("user-entered targets", () => {
  it("applies confirmed values within bounds and warns that they are unchecked", async () => {
    const requestId = uuidv7();
    const { response, json } = await draftViaRoute({
      requestId,
      expectedRevision: await revisionOf(),
      reason: "Deload week",
      items: [
        {
          mode: "user_explicit",
          plannedExerciseId: plannedLater,
          confirmed: true,
          targets: {
            sets: 4,
            repMin: 6,
            repMax: 10,
            targetLoad: 52.5,
            targetDurationSeconds: null,
            restSeconds: 120,
          },
        },
      ],
    });
    expect(response.status).toBe(201);
    expect((json["preview"] as { warnings: string[] }).warnings.join(" ")).toMatch(
      /user-entered target/,
    );

    const applied = await approve(requestId);
    expect(applied.ok).toBe(true);
    expect(await plannedRow(plannedLater)).toMatchObject({
      sets: 4,
      repMin: 6,
      repMax: 10,
      targetLoadKg: "52.50",
      targetLoadSource: "user",
      restSeconds: 120,
    });
    if (applied.ok) expect((applied.result as PlanEditResult).consumed).toEqual([]);

    // The typed target is what the logger prescribes, even though the exercise
    // has history that would otherwise outrank a plan row's load.
    const row = await plannedRow(plannedLater);
    const planned = await findPlannedExercises(row.workoutDayId);
    const prescriptions = await getPrescriptions(ownerId, planned, "metric", {
      dayName: null,
      now: new Date(),
    });
    expect(prescriptions.get(plannedLater)).toMatchObject({
      kind: "hold",
      weight: 52.5,
      why: ["Your own target"],
    });
  });

  it("refuses values outside the plan editor's bounds before anything is recorded", async () => {
    const { response } = await draftViaRoute({
      requestId: uuidv7(),
      expectedRevision: await revisionOf(),
      items: [
        {
          mode: "user_explicit",
          plannedExerciseId: plannedLater,
          confirmed: true,
          targets: {
            sets: 51,
            repMin: 6,
            repMax: 10,
            targetLoad: 52.5,
            targetDurationSeconds: null,
            restSeconds: 120,
          },
        },
      ],
    });
    expect(response.status).toBe(400);
    expect(
      await db.select().from(planDrafts).where(eq(planDrafts.userId, ownerId)),
    ).toHaveLength(0);
  });

  it("refuses a target the exercise cannot record, by the rule activation applies", async () => {
    const { response, json } = await draftViaRoute({
      requestId: uuidv7(),
      expectedRevision: await revisionOf(),
      items: [
        {
          mode: "user_explicit",
          plannedExerciseId: plannedLater,
          confirmed: true,
          targets: {
            sets: 3,
            repMin: null,
            repMax: null,
            targetLoad: null,
            // A squat is logged by reps, so a hold in seconds is nothing the
            // logger could record, and the next workout start would refuse it.
            targetDurationSeconds: 45,
            restSeconds: 90,
          },
        },
      ],
    });
    expect(response.status).toBe(400);
    expect((json["error"] as { message: string }).message).toBe(
      `Day ${String(LATER_DAY + 1)}, Edit squat fixture: this exercise is planned by reps, not time.`,
    );
    expect(
      await db.select().from(planDrafts).where(eq(planDrafts.userId, ownerId)),
    ).toHaveLength(0);
    expect(await plannedRow(plannedLater)).toMatchObject({
      targetDurationSeconds: null,
    });
  });
});

describe("cancelling", () => {
  it("withdraws the draft with the request", async () => {
    const option = prescribedOption(await offers(), plannedFuture)!;
    const requestId = uuidv7();
    await draftEditProposal(ownerId, cycleId, {
      requestId,
      expectedRevision: await revisionOf(),
      source: "user",
      reason: null,
      items: [
        {
          mode: "permission",
          plannedExerciseId: plannedFuture,
          optionId: option.optionId,
        },
      ],
    });
    const cancelled = await cancelPlanChange(ownerId, cycleId, requestId, NOW);
    expect(cancelled.ok).toBe(true);
    const recorded = await requestRow(requestId);
    expect(recorded!.status).toBe("cancelled");
    const [draft] = await db
      .select()
      .from(planDrafts)
      .where(eq(planDrafts.id, recorded!.draftId!));
    expect(draft!.status).toBe("rejected");
    expect(await approve(requestId)).toMatchObject({
      ok: false,
      reason: "not_pending",
    });
  });
});

describe("through the coach", () => {
  it("records a picked option as a coach-sourced edit that the shared apply path decides on", async () => {
    const option = prescribedOption(await offers(), plannedFuture)!;
    const opened = await threads.POST(post("/api/coach/threads", {}));
    const { thread } = (await opened.json()) as { thread: { id: string } };
    const response = await messages.POST(
      post(`/api/coach/threads/${thread.id}/messages`, {
        requestId: uuidv7(),
        text: `Please apply option ${option.optionId}`,
      }),
      { params: Promise.resolve({ threadId: thread.id }) },
    );
    expect(response.status).toBe(200);
    const json = (await response.json()) as {
      proposal: {
        kind: string;
        requestId: string;
        preview: { changes: unknown[] } | null;
      } | null;
    };
    expect(json.proposal).toMatchObject({ kind: "edit" });
    expect(json.proposal?.preview?.changes).toHaveLength(1);

    const recorded = await requestRow(json.proposal!.requestId);
    expect(recorded).toMatchObject({ kind: "edit", status: "pending" });
    const [draft] = await db
      .select()
      .from(planDrafts)
      .where(eq(planDrafts.id, recorded!.draftId!));
    expect(draft!.payload).toMatchObject({ kind: "edit_proposal", source: "coach" });

    const applied = await approve(json.proposal!.requestId);
    expect(applied.ok).toBe(true);
    expect(Number((await plannedRow(plannedFuture)).targetLoadKg)).toBe(
      option.bundle.targetLoad,
    );
  });
});
