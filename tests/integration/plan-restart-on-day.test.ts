import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { resetAiGateway } from "@/server/ai/gateway";
import { dayCountOf } from "@/lib/cycles/cycle-length";
import { sidesFor } from "@/lib/workouts/modality";
import { db, pool } from "@/server/db/client";
import {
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
import { activateCycle } from "@/server/services/cycle-activation";
import { computeCycleReview } from "@/server/services/cycle-review";
import { createDeterministicNextCycle } from "@/server/services/deterministic-plan";
import { generateFirstCycle } from "@/server/services/first-cycle-generation";
import { applyPlanChange, previewPlanControl } from "@/server/services/plan-controls";
import { generateReplacementCycle } from "@/server/services/plan-replacement";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import { readHeatmap, readLoggedExercises } from "@/server/stats/repository";
import {
  EQUIPMENT_ITEMS,
  resetCatalog,
  seedCatalog,
} from "../fixtures/exercise-catalog";
import { addDays } from "../fixtures/workout-plan";

/**
 * A fresh plan after training, on a day the lifter picks.
 *
 * Every clock here is pinned: the day a plan opens, the week it is sized to and
 * whether "today" has been trained are all read from the instant a request is
 * judged at, so nothing below depends on when the suite runs.
 */

const signedInUser = { id: "", displayName: "Restart fixture", isAdmin: false };
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () => Promise.resolve({ ok: true, user: signedInUser }),
}));

const routes = {
  replacement: (await import("@/app/api/cycles/[cycleId]/changes/replacement/route"))
    .POST,
};

/** A Thursday. */
const NOW = new Date("2026-10-15T10:00:00Z");
const TODAY = "2026-10-15";
/** A Friday, so the replacement runs through the Sunday two weeks on: 17 days. */
const TOMORROW = "2026-10-16";
const TRAINED_ON = new Date("2026-10-14T17:00:00Z");
/** The live plan opens on a Tuesday two days before NOW. */
const PLAN_OPENED = new Date("2026-10-13T10:00:00Z");
const AVAILABLE_DAYS = [2, 4, 6];

let userId: string;
let cycleId: string;
let baseRevision: number;

async function equip(...slugs: string[]): Promise<void> {
  const { equipment } = await import("@/server/db/schema");
  const rows = await db
    .select({ id: equipment.id, slug: equipment.slug })
    .from(equipment);
  for (const slug of slugs) {
    const row = rows.find((candidate) => candidate.slug === slug);
    if (!row) throw new Error(`fixture has no equipment ${slug}`);
    await db.insert(userEquipment).values({ userId, equipmentId: row.id });
  }
}

async function cycleRow(id = cycleId) {
  const [row] = await db.select().from(trainingCycles).where(eq(trainingCycles.id, id));
  return row;
}

async function storedRequest(requestId: string) {
  const [row] = await db
    .select()
    .from(planChangeRequests)
    .where(
      and(
        eq(planChangeRequests.userId, userId),
        eq(planChangeRequests.requestId, requestId),
      ),
    );
  return row!;
}

async function sessionsOf(id: string) {
  return db
    .select({ id: workoutSessions.id, status: workoutSessions.status })
    .from(workoutSessions)
    .where(eq(workoutSessions.cycleId, id));
}

async function anyExerciseId() {
  const [row] = await db.select({ id: exercises.id }).from(exercises).limit(1);
  return row!.id;
}

/**
 * A workout straight into the tables, on the live plan's first training day or
 * as an ad-hoc session, with `completedSets` ticked sets. Zero still writes one
 * unticked row, as a started workout does.
 */
async function seedSession(input: {
  status: "active" | "completed" | "abandoned";
  startedAt: Date;
  completedSets: number;
  adHoc?: boolean;
}): Promise<string> {
  let workoutDayId: string | null = null;
  let exerciseId = await anyExerciseId();
  if (!input.adHoc) {
    const [day] = await db
      .select({ id: workoutDays.id })
      .from(workoutDays)
      .where(and(eq(workoutDays.cycleId, cycleId), eq(workoutDays.isRest, false)))
      .orderBy(asc(workoutDays.dayOffset));
    workoutDayId = day!.id;
    const [planned] = await db
      .select({ exerciseId: plannedExercises.exerciseId })
      .from(plannedExercises)
      .where(eq(plannedExercises.workoutDayId, day!.id))
      .orderBy(asc(plannedExercises.position));
    exerciseId = planned!.exerciseId;
  }
  const [session] = await db
    .insert(workoutSessions)
    .values({
      userId,
      cycleId: input.adHoc ? null : cycleId,
      workoutDayId,
      status: input.status,
      startedAt: input.startedAt,
      completedAt: input.status === "active" ? null : input.startedAt,
      timezone: "UTC",
    })
    .returning({ id: workoutSessions.id });
  const exerciseLogId = uuidv7();
  await db.insert(exerciseLogs).values({
    id: exerciseLogId,
    sessionId: session!.id,
    exerciseId,
    position: 0,
    exerciseNameSnapshot: "Fixture lift",
    exerciseSlugSnapshot: "fixture-lift",
    exerciseModalitySnapshot: "strength",
    exerciseLateralitySnapshot: "bilateral",
  });
  await db.insert(setLogs).values(
    Array.from({ length: Math.max(input.completedSets, 1) }, (_, index) => ({
      id: uuidv7(),
      exerciseLogId,
      setNumber: index + 1,
      completed: index < input.completedSets,
      reps: index < input.completedSets ? 8 : null,
      completedAt: index < input.completedSets ? input.startedAt : null,
    })),
  );
  return session!.id;
}

/** Preview the reset and record it as intent, as the client would. */
async function recordedReset(startsOn?: string, now = NOW, wish?: string) {
  const preview = await previewPlanControl(
    userId,
    cycleId,
    {
      kind: "reset",
      expectedRevision: baseRevision,
      ...(startsOn === undefined ? {} : { startsOn }),
    },
    now,
  );
  if (!preview.ok) throw new Error(`Expected a preview, got ${preview.reason}`);
  const requestId = uuidv7();
  await recordPlanChangeRequest(userId, {
    schemaVersion: 1,
    requestId,
    cycleId,
    kind: "reset",
    expectedRevision: preview.preview.expectedRevision,
    contextHash: preview.preview.contextHash,
    ...(startsOn === undefined ? {} : { startsOn }),
    ...(wish === undefined ? {} : { wish }),
  });
  return {
    requestId,
    preview: preview.preview,
    approval: {
      requestId,
      expectedRevision: preview.preview.expectedRevision,
      contextHash: preview.preview.contextHash,
      acknowledgeAvailabilityException: false,
    },
  };
}

async function generatedReplacement(requestId: string, now = NOW) {
  const outcome = await generateReplacementCycle(
    userId,
    cycleId,
    { requestId, regenerate: false },
    now,
  );
  if (!outcome.ok) throw new Error(`Expected a replacement, got ${outcome.reason}`);
  return outcome.cycleId;
}

function previewReset(startsOn?: string) {
  return previewPlanControl(
    userId,
    cycleId,
    {
      kind: "reset",
      expectedRevision: baseRevision,
      ...(startsOn === undefined ? {} : { startsOn }),
    },
    NOW,
  );
}

beforeEach(async () => {
  resetAiGateway();
  resetRateLimits();
  await resetCatalog();
  await seedCatalog();
  userId = uuidv7();
  signedInUser.id = userId;
  await db.insert(users).values({
    id: userId,
    username: "plan-restart-on-day-1",
    displayName: "Restart owner",
  });
  await db.insert(userProfiles).values({
    userId,
    timezone: "UTC",
    primaryGoal: "Get stronger",
    trainingExperience: "advanced",
    availableDays: AVAILABLE_DAYS,
    maxWorkoutMinutes: 60,
    onboardedAt: new Date(),
  });
  await equip(
    EQUIPMENT_ITEMS[0].slug,
    EQUIPMENT_ITEMS[1].slug,
    EQUIPMENT_ITEMS[2].slug,
  );

  const generated = await generateFirstCycle(userId, { now: PLAN_OPENED });
  if (!generated.ok) throw new Error(`fixture generation refused: ${generated.reason}`);
  cycleId = generated.cycleId;
  const activated = await activateCycle(userId, cycleId, PLAN_OPENED);
  if (!activated.ok) throw new Error(`fixture activation refused: ${activated.reason}`);
  baseRevision = (await cycleRow())!.revision;
});

afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
});
afterAll(async () => {
  await resetCatalog();
  await pool.end();
});

describe("a trained plan restarted on a chosen day", () => {
  it("archives the plan with its workouts and opens a first-sized plan tomorrow", async () => {
    const trained = await seedSession({
      status: "completed",
      startedAt: TRAINED_ON,
      completedSets: 3,
    });
    const { requestId, preview, approval } = await recordedReset(TOMORROW);
    expect(preview).toMatchObject({
      kind: "reset",
      startsOn: TOMORROW,
      loggedWorkouts: 1,
    });
    const replacementId = await generatedReplacement(requestId);

    const replacement = await cycleRow(replacementId);
    expect(replacement).toMatchObject({
      status: "draft",
      startsOn: TOMORROW,
      endsOn: "2026-11-01",
    });
    expect(dayCountOf(TOMORROW, "2026-11-01")).toBe(17);

    const applied = await applyPlanChange(userId, cycleId, approval, NOW);
    if (!applied.ok) throw new Error(`Expected an apply, got ${applied.reason}`);
    expect(applied.result).toMatchObject({
      kind: "reset",
      archivedCycleId: cycleId,
      replacementCycleId: replacementId,
    });

    expect((await cycleRow())?.status).toBe("archived");
    expect(await cycleRow(replacementId)).toMatchObject({
      status: "active",
      startsOn: TOMORROW,
      previousCycleId: cycleId,
    });
    // Archiving closes the plan, not its history.
    expect(await sessionsOf(cycleId)).toEqual([{ id: trained, status: "completed" }]);
  });

  it("keeps the archived plan's workouts in the heat map and the exercise list", async () => {
    await seedSession({ status: "completed", startedAt: TRAINED_ON, completedSets: 3 });
    const { requestId, approval } = await recordedReset(TOMORROW);
    await generatedReplacement(requestId);
    const applied = await applyPlanChange(userId, cycleId, approval, NOW);
    expect(applied.ok).toBe(true);

    expect(await readHeatmap(userId, "2026-10-01")).toEqual([
      expect.objectContaining({ date: "2026-10-14", sessions: 1, sets: 3 }),
    ]);
    expect((await readLoggedExercises(userId)).exercises).toEqual([
      expect.objectContaining({ sessions: 1 }),
    ]);
  });

  it("carries the user's wish into the replacement it plans", async () => {
    await seedSession({ status: "completed", startedAt: TRAINED_ON, completedSets: 3 });
    const { requestId } = await recordedReset(TOMORROW, NOW, "start with legs");

    expect((await storedRequest(requestId)).payload).toMatchObject({
      startsOn: TOMORROW,
      wish: "start with legs",
    });
    const replacementId = await generatedReplacement(requestId);
    expect((await cycleRow(replacementId))?.startsOn).toBe(TOMORROW);
  });

  it("leaves an untrained plan reset with no day opening today, as before", async () => {
    const { requestId, approval, preview } = await recordedReset();
    expect(preview).toMatchObject({ startsOn: TODAY, loggedWorkouts: 0 });
    const replacementId = await generatedReplacement(requestId);
    expect((await cycleRow(replacementId))?.startsOn).toBe(TODAY);

    const applied = await applyPlanChange(userId, cycleId, approval, NOW);
    expect(applied.ok).toBe(true);
    expect((await cycleRow(replacementId))?.status).toBe("active");
  });
});

describe("what refuses a restart", () => {
  it("refuses while a workout is open, with or without a day", async () => {
    await seedSession({ status: "active", startedAt: NOW, completedSets: 1 });

    expect(await previewReset(TOMORROW)).toMatchObject({
      ok: false,
      reason: "workout_in_progress",
    });
    expect(await previewReset()).toMatchObject({
      ok: false,
      reason: "workout_in_progress",
    });
  });

  it("refuses an approval that finds a workout opened since the card was shown", async () => {
    await seedSession({ status: "completed", startedAt: TRAINED_ON, completedSets: 3 });
    const { requestId, approval } = await recordedReset(TOMORROW);
    await generatedReplacement(requestId);
    await seedSession({ status: "active", startedAt: NOW, completedSets: 0 });

    expect(await applyPlanChange(userId, cycleId, approval, NOW)).toMatchObject({
      ok: false,
      reason: "workout_in_progress",
    });
    expect((await cycleRow())?.status).toBe("active");
    expect((await storedRequest(requestId)).status).toBe("stale");
  });

  it("refuses to start today when any workout, ad hoc included, was logged today", async () => {
    await seedSession({
      status: "completed",
      startedAt: new Date("2026-10-15T07:00:00Z"),
      completedSets: 2,
      adHoc: true,
    });

    expect(await previewReset(TODAY)).toMatchObject({
      ok: false,
      reason: "trained_today",
    });
    expect(await previewReset(TOMORROW)).toMatchObject({ ok: true });
  });

  it("refuses a start today at approval when a workout was logged after the card was shown", async () => {
    await seedSession({ status: "completed", startedAt: TRAINED_ON, completedSets: 3 });
    const { requestId, approval } = await recordedReset(TODAY);
    await generatedReplacement(requestId);
    // An ad-hoc workout is outside the plan's fingerprint, so only the
    // by-date read under the lock can catch it.
    await seedSession({
      status: "completed",
      startedAt: new Date("2026-10-15T08:00:00Z"),
      completedSets: 2,
      adHoc: true,
    });

    expect(await applyPlanChange(userId, cycleId, approval, NOW)).toMatchObject({
      ok: false,
      reason: "trained_today",
    });
    expect((await cycleRow())?.status).toBe("active");
    expect((await storedRequest(requestId)).status).toBe("stale");
  });

  it("refuses a day a week out and a day that has passed", async () => {
    expect(await previewReset("2026-10-22")).toMatchObject({
      ok: false,
      reason: "invalid_start_date",
    });
    expect(await previewReset("2026-10-14")).toMatchObject({
      ok: false,
      reason: "invalid_start_date",
    });
    expect(await previewReset("2026-10-21")).toMatchObject({ ok: true });
  });

  it("refuses a forged date recorded against the plan when it is drafted and approved", async () => {
    const { requestId, approval } = await recordedReset(TOMORROW);
    // Rewrite the recorded day to one the preview would never have allowed.
    const row = await storedRequest(requestId);
    await db
      .update(planChangeRequests)
      .set({ payload: { ...row.payload, startsOn: "2026-12-01" } })
      .where(eq(planChangeRequests.id, row.id));

    const response = await routes.replacement(
      new Request(`http://localhost/api/cycles/${cycleId}/changes/replacement`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requestId }),
      }),
      { params: Promise.resolve({ cycleId }) },
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: { details: { reason: "invalid_start_date" } },
    });

    expect(await applyPlanChange(userId, cycleId, approval, NOW)).toMatchObject({
      ok: false,
      reason: "invalid_start_date",
    });
    expect((await cycleRow())?.status).toBe("active");
    expect((await storedRequest(requestId)).status).toBe("stale");
  });
});

describe("a restart reviewed after the clock moves on", () => {
  it("treats an approval on the start day itself as a changed plan, not a crash", async () => {
    await seedSession({ status: "completed", startedAt: TRAINED_ON, completedSets: 3 });
    const { requestId, approval } = await recordedReset(TOMORROW);
    await generatedReplacement(requestId);

    // Today is part of what the user reviewed, so the day moving on is a stale
    // card even though the start day is still allowed.
    expect(
      await applyPlanChange(
        userId,
        cycleId,
        approval,
        new Date("2026-10-16T09:00:00Z"),
      ),
    ).toMatchObject({ ok: false, reason: "context_changed" });
    expect((await cycleRow())?.status).toBe("active");
    expect((await storedRequest(requestId)).status).toBe("stale");
  });

  it("refuses an approval once the start day has passed", async () => {
    const { requestId, approval } = await recordedReset(TOMORROW);
    await generatedReplacement(requestId);

    expect(
      await applyPlanChange(
        userId,
        cycleId,
        approval,
        new Date("2026-10-17T09:00:00Z"),
      ),
    ).toMatchObject({ ok: false, reason: "invalid_start_date" });
    expect((await cycleRow())?.status).toBe("active");
    expect((await storedRequest(requestId)).status).toBe("stale");
  });

  it("refuses to draft again across midnight instead of throwing", async () => {
    const { requestId } = await recordedReset(TOMORROW);
    const first = await generatedReplacement(requestId);

    const again = await generateReplacementCycle(
      userId,
      cycleId,
      { requestId, regenerate: true },
      new Date("2026-10-17T00:30:00Z"),
    );
    expect(again).toMatchObject({ ok: false, reason: "invalid_start_date" });
    // The draft the user was shown is still waiting.
    expect((await cycleRow(first))?.status).toBe("draft");
  });
});

describe("after a restart", () => {
  it("parks a workout queued offline against the archived plan as a conflict", async () => {
    await seedSession({ status: "completed", startedAt: TRAINED_ON, completedSets: 3 });
    const [day] = await db
      .select({ id: workoutDays.id })
      .from(workoutDays)
      .where(and(eq(workoutDays.cycleId, cycleId), eq(workoutDays.isRest, false)))
      .orderBy(asc(workoutDays.dayOffset));
    const queued = {
      operationId: uuidv7(),
      kind: "start_session" as const,
      entityId: uuidv7(),
      payload: {
        cycleId,
        workoutDayId: day!.id,
        startedAt: new Date("2026-10-15T11:00:00Z").toISOString(),
        timezone: "UTC",
        exerciseLogs: [],
      },
    };

    const { requestId, approval } = await recordedReset(TOMORROW);
    await generatedReplacement(requestId);
    expect((await applyPlanChange(userId, cycleId, approval, NOW)).ok).toBe(true);

    const drained = await applyWorkoutOperation({ userId, operation: queued });
    expect(drained).toMatchObject({ status: "rejected", reason: "conflict" });
  });

  /** One finished workout on a day of the replacement, every set ticked. */
  async function trainReplacementDay(
    replacementId: string,
    startsOn: string,
    dayOffset: number,
  ) {
    const rows = await db
      .select({
        id: plannedExercises.id,
        workoutDayId: plannedExercises.workoutDayId,
        exerciseId: plannedExercises.exerciseId,
        position: plannedExercises.position,
        sets: plannedExercises.sets,
        repMax: plannedExercises.repMax,
        targetLoadKg: plannedExercises.targetLoadKg,
        laterality: exercises.laterality,
        modality: exercises.modality,
      })
      .from(plannedExercises)
      .innerJoin(workoutDays, eq(workoutDays.id, plannedExercises.workoutDayId))
      .innerJoin(exercises, eq(exercises.id, plannedExercises.exerciseId))
      .where(
        and(
          eq(workoutDays.cycleId, replacementId),
          eq(workoutDays.dayOffset, dayOffset),
        ),
      )
      .orderBy(asc(plannedExercises.position));
    if (rows.length === 0) throw new Error(`day ${dayOffset} plans no work`);

    const dayDate = addDays(startsOn, dayOffset);
    const sessionId = uuidv7();
    const logs = rows.map((row) => ({
      id: uuidv7(),
      plannedExerciseId: row.id,
      exerciseId: row.exerciseId,
      position: row.position,
      setLogs: Array.from({ length: row.sets ?? 0 }, (_unused, index) =>
        sidesFor(row.laterality).map((side) => ({
          id: uuidv7(),
          setNumber: index + 1,
          ...(side === "both" ? {} : { side }),
        })),
      ).flat(),
    }));
    const started = await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "start_session",
        entityId: sessionId,
        payload: {
          cycleId: replacementId,
          workoutDayId: rows[0]!.workoutDayId,
          startedAt: `${dayDate}T17:00:00.000Z`,
          timezone: "UTC",
          exerciseLogs: logs,
        },
      },
    });
    if (started.status === "rejected")
      throw new Error(`start refused: ${started.message}`);

    for (const [logIndex, log] of logs.entries()) {
      const row = rows[logIndex]!;
      const measured =
        row.modality === "isometric" || row.modality === "timed"
          ? { durationSeconds: 60 }
          : row.modality === "bodyweight"
            ? { reps: row.repMax ?? 12 }
            : { reps: row.repMax ?? 12, loadKg: Number(row.targetLoadKg ?? 60) };
      for (const [index, set] of log.setLogs.entries()) {
        const completed = await applyWorkoutOperation({
          userId,
          operation: {
            operationId: uuidv7(),
            kind: "complete_set",
            entityId: set.id,
            payload: {
              completedAt: `${dayDate}T17:${String(10 + index).padStart(2, "0")}:00.000Z`,
              ...measured,
            },
          },
        });
        if (completed.status === "rejected")
          throw new Error(`set refused: ${completed.message}`);
      }
    }
    const finished = await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "finish_session",
        entityId: sessionId,
        payload: { completedAt: `${dayDate}T18:00:00.000Z` },
      },
    });
    if (finished.status === "rejected")
      throw new Error(`finish refused: ${finished.message}`);
  }

  it("lets the new plan be reviewed and followed although its predecessor was archived", async () => {
    await seedSession({ status: "completed", startedAt: TRAINED_ON, completedSets: 3 });
    const { requestId, approval } = await recordedReset(TOMORROW);
    const replacementId = await generatedReplacement(requestId);
    expect((await applyPlanChange(userId, cycleId, approval, NOW)).ok).toBe(true);

    // Four whole weeks back keeps every weekday and closes the window.
    const startsOn = addDays(TOMORROW, -28);
    const endsOn = addDays("2026-11-01", -28);
    await db
      .update(trainingCycles)
      .set({ startsOn, endsOn })
      .where(eq(trainingCycles.id, replacementId));
    const offsets = (
      await db
        .select({ dayOffset: workoutDays.dayOffset })
        .from(workoutDays)
        .where(
          and(eq(workoutDays.cycleId, replacementId), eq(workoutDays.isRest, false)),
        )
        .orderBy(asc(workoutDays.dayOffset))
    ).map((row) => row.dayOffset);
    for (const dayOffset of offsets.slice(0, 2)) {
      await trainReplacementDay(replacementId, startsOn, dayOffset);
    }

    expect((await cycleRow())?.status).toBe("archived");
    const reviewed = await computeCycleReview(userId, replacementId, NOW);
    if (!reviewed.ok) throw new Error(`review refused: ${reviewed.reason}`);

    const next = await createDeterministicNextCycle(userId, replacementId, NOW);
    if (!next.ok) throw new Error(`planning refused: ${next.reason}`);
    expect(await cycleRow(next.cycleId)).toMatchObject({
      status: "draft",
      previousCycleId: replacementId,
    });
    expect((await cycleRow(replacementId))?.previousCycleId).toBe(cycleId);
  });
});
