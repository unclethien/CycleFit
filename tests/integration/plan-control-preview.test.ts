import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { db, pool } from "@/server/db/client";
import {
  equipment,
  exerciseGroups,
  exercises,
  movementRestrictions,
  planChangeRequests,
  plannedExercises,
  trainingCycles,
  userEquipment,
  userProfiles,
  users,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import { apiError } from "@/server/http/request";
import { MUTATION_RATE_LIMIT, resetRateLimits } from "@/server/http/rate-limit";
import { previewPlanControl } from "@/server/services/plan-controls";
import { seedSessionWithSets } from "../fixtures/session-with-sets";

const signedInUser = { id: "", displayName: "Plan preview fixture", isAdmin: false };
let authenticated = true;
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () =>
    Promise.resolve(
      authenticated
        ? { ok: true, user: signedInUser }
        : { ok: false, response: apiError("unauthorized", "Sign in required.") },
    ),
}));

const { POST } = await import("@/app/api/cycles/[cycleId]/changes/preview/route");
const NOW = new Date("2026-09-07T15:00:00Z");
const START = "2026-09-07";
let ownerId: string;
let otherId: string;
let cycleId: string;
let otherCycleId: string;
let dayIds: string[];
let exerciseId: string;
let equipmentId: string;
let prescriptionId: string;

function context(id = cycleId) {
  return { params: Promise.resolve({ cycleId: id }) };
}
function request(body: unknown, headers: Record<string, string> = {}) {
  return new Request(`http://localhost/api/cycles/${cycleId}/changes/preview`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}
const skip = () => ({
  kind: "skip" as const,
  expectedRevision: 0,
  requestedDate: START,
});
const reset = () => ({ kind: "reset" as const, expectedRevision: 0 });

async function seedCycle(userId: string) {
  const [cycle] = await db
    .insert(trainingCycles)
    .values({
      userId,
      startsOn: START,
      endsOn: "2026-09-20",
      status: "active",
      goal: "Preserve my current cycle",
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
        isRest: ![0, 1, 3, 7, 8, 10].includes(dayOffset),
      })),
    )
    .returning();
  return {
    cycleId: cycle!.id,
    dayIds: days.sort((a, b) => a.dayOffset - b.dayOffset).map((day) => day.id),
  };
}

async function seedSession(
  status: "active" | "completed" | "abandoned",
  dayOffset = 0,
  completedSets = 0,
) {
  return seedSessionWithSets({
    userId: ownerId,
    cycleId,
    workoutDayId: dayIds[dayOffset]!,
    exerciseId,
    status,
    completedSets,
    startedAt: NOW,
  });
}

async function storedState() {
  return {
    cycles: await db
      .select()
      .from(trainingCycles)
      .where(inArray(trainingCycles.userId, [ownerId, otherId]))
      .orderBy(trainingCycles.id),
    days: await db
      .select()
      .from(workoutDays)
      .where(inArray(workoutDays.cycleId, [cycleId, otherCycleId]))
      .orderBy(workoutDays.id),
    groups: await db
      .select()
      .from(exerciseGroups)
      .where(inArray(exerciseGroups.workoutDayId, dayIds))
      .orderBy(exerciseGroups.id),
    prescriptions: await db
      .select()
      .from(plannedExercises)
      .where(inArray(plannedExercises.workoutDayId, dayIds))
      .orderBy(plannedExercises.id),
    profiles: await db
      .select()
      .from(userProfiles)
      .where(inArray(userProfiles.userId, [ownerId, otherId]))
      .orderBy(userProfiles.userId),
    equipment: await db
      .select()
      .from(userEquipment)
      .where(eq(userEquipment.userId, ownerId)),
    sessions: await db
      .select()
      .from(workoutSessions)
      .where(eq(workoutSessions.userId, ownerId))
      .orderBy(workoutSessions.id),
    requests: await db
      .select()
      .from(planChangeRequests)
      .where(inArray(planChangeRequests.userId, [ownerId, otherId]))
      .orderBy(planChangeRequests.id),
  };
}

beforeEach(async () => {
  ownerId = uuidv7();
  otherId = uuidv7();
  exerciseId = uuidv7();
  equipmentId = uuidv7();
  authenticated = true;
  signedInUser.id = ownerId;
  resetRateLimits();
  await db.insert(users).values([
    {
      id: ownerId,
      username: "plan-control-preview-1",
      displayName: "Plan preview owner",
    },
    {
      id: otherId,
      username: "plan-control-preview-2",
      displayName: "Plan preview other",
    },
  ]);
  await db.insert(userProfiles).values(
    [ownerId, otherId].map((userId) => ({
      userId,
      timezone: "America/Chicago",
      availableDays: [1, 2, 4],
      primaryGoal: "Strength",
      trainingExperience: "intermediate" as const,
      maxWorkoutMinutes: 60,
      onboardedAt: NOW,
    })),
  );
  const own = await seedCycle(ownerId);
  cycleId = own.cycleId;
  dayIds = own.dayIds;
  otherCycleId = (await seedCycle(otherId)).cycleId;
  await db.insert(equipment).values({
    id: equipmentId,
    slug: `preview-equipment-${equipmentId}`,
    name: "Preview equipment fixture",
  });
  await db.insert(userEquipment).values({ userId: ownerId, equipmentId });
  await db.insert(exercises).values({
    id: exerciseId,
    slug: `preview-exercise-${exerciseId}`,
    name: "Preview exercise fixture",
    modality: "strength",
    createdBy: ownerId,
  });
  const [group] = await db
    .insert(exerciseGroups)
    .values({
      workoutDayId: dayIds[0]!,
      position: 0,
      kind: "superset",
      label: "A",
      rounds: 3,
      restSecondsAfter: 60,
    })
    .returning();
  const [prescription] = await db
    .insert(plannedExercises)
    .values({
      workoutDayId: dayIds[0]!,
      exerciseId,
      groupId: group!.id,
      groupPosition: 0,
      position: 0,
      sets: 3,
      repMin: 8,
      repMax: 12,
      targetLoadKg: "50.00",
      restSeconds: 90,
      plannedSets: {
        version: 1,
        items: [12, 10, 8].map((reps, index) => ({
          setNumber: index + 1,
          role: "working" as const,
          reps,
          durationSeconds: null,
          tempo: "3010",
        })),
      },
    })
    .returning();
  prescriptionId = prescription!.id;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(async () => {
  vi.useRealTimers();
  resetRateLimits();
  await db.delete(users).where(inArray(users.id, [ownerId, otherId]));
  await db.delete(exercises).where(eq(exercises.id, exerciseId));
  await db.delete(equipment).where(eq(equipment.id, equipmentId));
});
afterAll(async () => {
  await pool.end();
});

describe("read-only plan control service", () => {
  it("previews rest rotation and reset without changing plan, prescriptions, profile or intent storage", async () => {
    const before = await storedState();
    const rotation = await previewPlanControl(ownerId, cycleId, skip(), NOW);
    expect(rotation).toMatchObject({
      ok: true,
      preview: {
        kind: "skip",
        cycleId,
        expectedRevision: 0,
        contextHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        previewOnly: true,
        requiresAvailabilityConfirmation: true,
        today: START,
        weekStartOffset: 0,
        restDayId: dayIds[2],
        unavailableDates: ["2026-09-09"],
      },
    });
    if (!rotation.ok || rotation.preview.kind !== "skip")
      throw new Error("Expected a rest preview");
    expect(rotation.preview.moves).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          workoutDayId: dayIds[0],
          fromDate: START,
          toDate: "2026-09-08",
        }),
        expect.objectContaining({
          workoutDayId: dayIds[1],
          fromDate: "2026-09-08",
          toDate: "2026-09-09",
        }),
        expect.objectContaining({
          workoutDayId: dayIds[2],
          fromDate: "2026-09-09",
          toDate: START,
        }),
      ]),
    );
    expect(await previewPlanControl(ownerId, cycleId, reset(), NOW)).toMatchObject({
      ok: true,
      preview: {
        kind: "reset",
        cycleId,
        expectedRevision: 0,
        contextHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        previewOnly: true,
        currentStartsOn: START,
        currentEndsOn: "2026-09-20",
        keepsCurrentPlan: true,
        requiresReplacementApproval: true,
      },
    });
    expect(await storedState()).toEqual(before);
    expect(
      before.prescriptions.find((row) => row.id === prescriptionId)!.plannedSets!.items,
    ).toHaveLength(3);
  });

  it("computes a stable context hash and refreshes it when saved availability changes", async () => {
    const first = await previewPlanControl(ownerId, cycleId, skip(), NOW);
    const again = await previewPlanControl(ownerId, cycleId, skip(), NOW);
    expect(again).toEqual(first);
    if (!first.ok) throw new Error("Expected a preview");
    await db
      .update(userProfiles)
      .set({ availableDays: [1, 2, 3, 4] })
      .where(eq(userProfiles.userId, ownerId));
    const changed = await previewPlanControl(ownerId, cycleId, skip(), NOW);
    if (!changed.ok) throw new Error("Expected an updated preview");
    expect(changed.preview.contextHash).not.toBe(first.preview.contextHash);
    expect(changed.preview).toMatchObject({ unavailableDates: [] });
  });

  it.each(["equipment", "restriction", "prescription", "recovery"])(
    "changes the context hash when relevant %s data changes",
    async (field) => {
      const first = await previewPlanControl(ownerId, cycleId, skip(), NOW);
      if (!first.ok) throw new Error("Expected a preview");
      if (field === "equipment") {
        await db.delete(userEquipment).where(eq(userEquipment.userId, ownerId));
      } else if (field === "restriction") {
        await db.insert(movementRestrictions).values({
          userId: ownerId,
          exerciseId,
          description: "Avoid this movement today",
        });
      } else if (field === "prescription") {
        await db
          .update(plannedExercises)
          .set({ targetLoadKg: "45.00" })
          .where(eq(plannedExercises.id, prescriptionId));
      } else {
        await db
          .update(userProfiles)
          .set({ recoveryPreference: "Prefer an extra recovery day" })
          .where(eq(userProfiles.userId, ownerId));
      }
      const changed = await previewPlanControl(ownerId, cycleId, skip(), NOW);
      if (!changed.ok) throw new Error("Expected an updated preview");
      expect(changed.preview.contextHash).not.toBe(first.preview.contextHash);
      expect(await previewPlanControl(ownerId, cycleId, skip(), NOW)).toEqual(changed);
      expect(
        await db
          .select()
          .from(planChangeRequests)
          .where(eq(planChangeRequests.userId, ownerId)),
      ).toEqual([]);
    },
  );

  it("requires saved availability for rest rotation and still previews untouched manual reset", async () => {
    await db
      .update(userProfiles)
      .set({ availableDays: null })
      .where(eq(userProfiles.userId, ownerId));
    expect(await previewPlanControl(ownerId, cycleId, skip(), NOW)).toMatchObject({
      ok: false,
      reason: "profile_required",
    });
    await db.delete(userProfiles).where(eq(userProfiles.userId, ownerId));
    expect(await previewPlanControl(ownerId, cycleId, reset(), NOW)).toMatchObject({
      ok: true,
      preview: {
        kind: "reset",
        keepsCurrentPlan: true,
        requiresReplacementApproval: true,
      },
    });
  });

  it("uses local today when the optional target date is omitted", async () => {
    expect(
      await previewPlanControl(
        ownerId,
        cycleId,
        { kind: "skip", expectedRevision: 0 },
        NOW,
      ),
    ).toEqual(await previewPlanControl(ownerId, cycleId, skip(), NOW));
  });

  it("rejects an owner mismatch and missing cycle without disclosing either", async () => {
    const before = await storedState();
    const foreign = await previewPlanControl(ownerId, otherCycleId, reset(), NOW);
    const missing = await previewPlanControl(ownerId, uuidv7(), reset(), NOW);
    expect(foreign).toMatchObject({ ok: false, reason: "not_found" });
    expect(foreign).toEqual(missing);
    expect(await storedState()).toEqual(before);
  });

  it.each(["draft", "completed", "archived"] as const)(
    "rejects a %s cycle",
    async (status) => {
      await db
        .update(trainingCycles)
        .set({ status })
        .where(eq(trainingCycles.id, cycleId));
      expect(await previewPlanControl(ownerId, cycleId, skip(), NOW)).toMatchObject({
        ok: false,
        reason: "not_active",
      });
      expect(await previewPlanControl(ownerId, cycleId, reset(), NOW)).toMatchObject({
        ok: false,
        reason: "not_active",
      });
    },
  );

  it("refuses stale revisions without adding a plan change request", async () => {
    await db
      .update(trainingCycles)
      .set({ revision: 3 })
      .where(eq(trainingCycles.id, cycleId));
    const before = await storedState();
    expect(await previewPlanControl(ownerId, cycleId, skip(), NOW)).toMatchObject({
      ok: false,
      reason: "stale_revision",
    });
    expect(await previewPlanControl(ownerId, cycleId, reset(), NOW)).toMatchObject({
      ok: false,
      reason: "stale_revision",
    });
    expect(await storedState()).toEqual(before);
  });

  it.each([
    ["active", 0],
    ["completed", 0],
    ["abandoned", 1],
  ] as const)(
    "blocks reset for a %s session holding %i logged sets",
    async (status, completedSets) => {
      await seedSession(status, 10, completedSets);
      const before = await storedState();
      expect(await previewPlanControl(ownerId, cycleId, reset(), NOW)).toMatchObject({
        ok: false,
        reason: "started_workout",
      });
      expect(await storedState()).toEqual(before);
    },
  );

  it("allows reset when the only session was discarded with nothing logged", async () => {
    await seedSession("abandoned", 10);
    expect(await previewPlanControl(ownerId, cycleId, reset(), NOW)).toMatchObject({
      ok: true,
    });
  });

  it.each([
    ["active", 0],
    ["completed", 0],
    ["abandoned", 1],
  ] as const)(
    "blocks rest rotation for a moved %s session holding %i logged sets",
    async (status, completedSets) => {
      await seedSession(status, 1, completedSets);
      const before = await storedState();
      expect(await previewPlanControl(ownerId, cycleId, skip(), NOW)).toMatchObject({
        ok: false,
        reason: "started_workout",
      });
      expect(await storedState()).toEqual(before);
    },
  );

  it("allows rest rotation across a day whose session was discarded with nothing logged", async () => {
    await seedSession("abandoned", 1);
    expect(await previewPlanControl(ownerId, cycleId, skip(), NOW)).toMatchObject({
      ok: true,
    });
  });

  it("permits rest rotation when known starts belong to unaffected workouts", async () => {
    await seedSession("completed", 7);
    const before = await storedState();
    expect(await previewPlanControl(ownerId, cycleId, skip(), NOW)).toMatchObject({
      ok: true,
    });
    expect(await storedState()).toEqual(before);
  });

  it("preserves prior-cycle history and allows reset of the untouched current cycle", async () => {
    const [previousCycle] = await db
      .insert(trainingCycles)
      .values({
        userId: ownerId,
        startsOn: "2026-08-24",
        endsOn: "2026-09-06",
        status: "completed",
      })
      .returning();
    await db.insert(workoutSessions).values({
      userId: ownerId,
      cycleId: previousCycle!.id,
      status: "completed",
      startedAt: new Date("2026-08-25T15:00:00Z"),
      completedAt: new Date("2026-08-25T16:00:00Z"),
      timezone: "America/Chicago",
    });
    const before = await storedState();
    expect(await previewPlanControl(ownerId, cycleId, reset(), NOW)).toMatchObject({
      ok: true,
      preview: { kind: "reset", keepsCurrentPlan: true },
    });
    expect(await storedState()).toEqual(before);
    expect(before.sessions).toHaveLength(1);
  });

  it("uses the profile's local day when UTC has already reached tomorrow", async () => {
    const result = await previewPlanControl(
      ownerId,
      cycleId,
      skip(),
      new Date("2026-09-08T03:00:00Z"),
    );
    expect(result).toMatchObject({ ok: true, preview: { today: START } });
  });

  it.each(["2026-09-06", "2026-09-08"])(
    "rejects a requested date other than local today: %s",
    async (requestedDate) => {
      expect(
        await previewPlanControl(ownerId, cycleId, { ...skip(), requestedDate }, NOW),
      ).toMatchObject({ ok: false, reason: "invalid_request" });
    },
  );

  it("refreshes eligibility after a session starts between two previews", async () => {
    expect(await previewPlanControl(ownerId, cycleId, reset(), NOW)).toMatchObject({
      ok: true,
    });
    await seedSession("abandoned", 0, 1);
    expect(await previewPlanControl(ownerId, cycleId, reset(), NOW)).toMatchObject({
      ok: false,
      reason: "started_workout",
    });
    expect(
      await db
        .select()
        .from(planChangeRequests)
        .where(eq(planChangeRequests.userId, ownerId)),
    ).toEqual([]);
  });
});

describe("POST plan control preview boundary", () => {
  it("returns the canonical preview and performs no mutation", async () => {
    const before = await storedState();
    const response = await POST(request(skip()), context());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      preview: { kind: "skip", cycleId, expectedRevision: 0, restDayId: dayIds[2] },
    });
    expect(await storedState()).toEqual(before);
  });

  it("requires authentication", async () => {
    authenticated = false;
    expect((await POST(request(reset()), context())).status).toBe(401);
  });

  it("returns the same not-found response for a foreign and absent cycle", async () => {
    const foreign = await POST(request(reset()), context(otherCycleId));
    const missing = await POST(request(reset()), context(uuidv7()));
    expect(foreign.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(await foreign.json()).toEqual(await missing.json());
  });

  it("validates the route UUID before querying PostgreSQL", async () => {
    expect((await POST(request(reset()), context("not-a-uuid"))).status).toBe(404);
  });

  it.each([
    {},
    { kind: "reset" },
    { kind: "edit", expectedRevision: 0 },
    { ...reset(), expectedRevision: -1 },
    { ...reset(), expectedRevision: 0.5 },
    { ...reset(), expectedRevision: "0" },
    { ...reset(), requestedDate: START },
    { ...skip(), requestedDate: "2026-02-30" },
    { ...skip(), moves: [{ workoutDayId: "forged", toOffset: 13 }] },
    { ...skip(), contextHash: "a".repeat(64) },
    { ...reset(), acknowledgeAvailabilityException: true },
    { ...reset(), userId: "forged-owner" },
  ])("rejects malformed bodies and caller-forged preview state (%#)", async (body) => {
    expect((await POST(request(body), context())).status).toBe(400);
    expect(
      await db
        .select()
        .from(planChangeRequests)
        .where(eq(planChangeRequests.userId, ownerId)),
    ).toEqual([]);
  });

  it("rejects malformed JSON and oversized actual bodies even with a false content length", async () => {
    const malformed = new Request("http://localhost/preview", {
      method: "POST",
      body: "{",
    });
    expect((await POST(malformed, context())).status).toBe(400);
    const oversized = request(
      { ...skip(), extra: "x".repeat(2049) },
      { "content-length": "1" },
    );
    expect((await POST(oversized, context())).status).toBe(413);
  });

  it("returns a conflict for revision or eligibility changes", async () => {
    expect(
      (await POST(request({ ...skip(), expectedRevision: 1 }), context())).status,
    ).toBe(409);
    await seedSession("abandoned", 0, 1);
    expect((await POST(request(reset()), context())).status).toBe(409);
    expect((await POST(request(skip()), context())).status).toBe(409);
  });

  it("rate limits repeated requests and supplies a retry window", async () => {
    let limited: Response | undefined;
    for (let index = 0; index <= MUTATION_RATE_LIMIT.limit; index += 1) {
      const response = await POST(request(reset()), context("not-a-uuid"));
      if (response.status === 429) {
        limited = response;
        break;
      }
      expect(response.status).toBe(404);
    }
    expect(limited?.status).toBe(429);
    expect(Number(limited?.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});
