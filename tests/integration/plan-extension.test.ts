import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { resetAiGateway } from "@/server/ai/gateway";
import { splitCoachDays } from "@/lib/coach/plan-window";
import { dayCountOf, planWeeks } from "@/lib/cycles/cycle-length";
import { cyclePlanSchema } from "@/lib/cycles/plan-input";
import { sidesFor } from "@/lib/workouts/modality";
import { workoutOperationSchema } from "@/lib/workouts/operations";
import { db, pool } from "@/server/db/client";
import {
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
  findEditableCycle,
  replaceCyclePlan,
  type EditableDay,
} from "@/server/repositories/cycle-editor";
import { assembleCoachContext } from "@/server/services/coach-context";
import { readCycleReviewState } from "@/server/services/cycle-review";
import { activateCycle } from "@/server/services/cycle-activation";
import { nextCycleStart } from "@/server/services/deterministic-plan";
import { generateFirstCycle } from "@/server/services/first-cycle-generation";
import { applyPlanChange, previewPlanControl } from "@/server/services/plan-controls";
import { getWorkoutSnapshot } from "@/server/services/workout-snapshot";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import {
  EQUIPMENT_ITEMS,
  resetCatalog,
  seedCatalog,
} from "../fixtures/exercise-catalog";
import { addDays } from "../fixtures/workout-plan";

/**
 * Adding whole weeks to the plan being lived, against real Postgres.
 *
 * Every clock is pinned: whether a week fits, which weekday the plan then ends
 * on and whether a review is open are all read from the instant a request is
 * judged at. A Friday start is a seventeen-day plan, so a week fits and two do
 * not; a Thursday's eleven days is the shortest stored length, where both do.
 */

const THURSDAY = new Date("2026-10-15T09:00:00Z");
const FRIDAY = new Date("2026-10-16T09:00:00Z");
const AVAILABLE_DAYS = [2, 4, 6];

let userId: string;
let cycleId: string;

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
  return row!;
}

async function requestRow(requestId: string) {
  const [row] = await db
    .select()
    .from(planChangeRequests)
    .where(eq(planChangeRequests.requestId, requestId));
  return row;
}

/** Every day of the live plan with the exercises on it, in plan order. */
async function storedDays() {
  const days = await db
    .select()
    .from(workoutDays)
    .where(eq(workoutDays.cycleId, cycleId))
    .orderBy(asc(workoutDays.dayOffset));
  const rows = await db
    .select()
    .from(plannedExercises)
    .where(
      inArray(
        plannedExercises.workoutDayId,
        days.map((day) => day.id),
      ),
    )
    .orderBy(asc(plannedExercises.position));
  return days.map((day) => ({
    ...day,
    exercises: rows.filter((row) => row.workoutDayId === day.id),
  }));
}

/** What a day trains, independent of the ids the rows were stored under. */
function shape(day: Awaited<ReturnType<typeof storedDays>>[number]) {
  return {
    name: day.name,
    isRest: day.isRest,
    exercises: day.exercises.map((row) => ({
      exerciseId: row.exerciseId,
      sets: row.sets,
      repMin: row.repMin,
      repMax: row.repMax,
      grouped: row.groupId !== null,
    })),
  };
}

/** The plan as a Friday-or-Thursday generator wrote it, brought live. */
async function liveGenerated(now: Date): Promise<void> {
  const generated = await generateFirstCycle(userId, { now });
  if (!generated.ok) throw new Error(`fixture generation refused: ${generated.reason}`);
  cycleId = generated.cycleId;
  const activated = await activateCycle(userId, cycleId, now);
  if (!activated.ok) throw new Error(`fixture activation refused: ${activated.reason}`);
}

/**
 * A Thursday's eleven days, the shortest length a stored plan may have, brought
 * live. A draft written before the first-cycle length rule keeps its length while
 * its start date is unchanged, so the generated draft is shortened the way such
 * a draft is stored: its last date moved in, then its plan rewritten to match.
 * Its training days are the three weekdays the profile offers, each carrying the
 * exercises of one of the generated plan's own training days, and `superset`
 * puts the first two exercises of the one on the seventh day in a group, a day
 * inside the last week, which is the week a copy reads.
 */
async function liveEleven(options: { superset?: boolean } = {}): Promise<void> {
  const generated = await generateFirstCycle(userId, { now: THURSDAY });
  if (!generated.ok) throw new Error(`fixture generation refused: ${generated.reason}`);
  const draft = (await findEditableCycle(userId, generated.cycleId))!;
  const templates = draft.days.filter((day) => !day.isRest).slice(0, 3);
  if (templates.length < 3) throw new Error("the generated plan has too few workouts");

  const startsOn = draft.startsOn;
  const trainingOffsets = Array.from(
    { length: 11 },
    (_unused, offset) => offset,
  ).filter((offset) =>
    AVAILABLE_DAYS.includes(
      (new Date(`${startsOn}T00:00:00Z`).getUTCDay() + offset) % 7,
    ),
  );
  const days = Array.from({ length: 11 }, (_unused, dayOffset) => {
    const slot = trainingOffsets.indexOf(dayOffset);
    const template: EditableDay | undefined =
      slot >= 0 ? templates[slot % templates.length] : undefined;
    if (template === undefined) return { dayOffset, name: null, isRest: true };
    const groupId = options.superset === true && dayOffset === 7 ? uuidv7() : null;
    return {
      dayOffset,
      name: template.name,
      isRest: false,
      estimatedMinutes: template.estimatedMinutes,
      groups:
        groupId === null
          ? []
          : [
              {
                id: groupId,
                kind: "superset" as const,
                label: "A",
                rounds: 3,
                restSecondsAfter: 90,
              },
            ],
      exercises: template.exercises.map((row, position) => ({
        id: uuidv7(),
        exerciseId: row.exerciseId,
        groupId: groupId !== null && position < 2 ? groupId : null,
        // A pairing's members each do as many sets as it has rounds.
        sets: groupId !== null && position < 2 ? 3 : row.sets,
        repMin: row.repMin,
        repMax: row.repMax,
        restSeconds: row.restSeconds,
        progressionStrategy: row.progressionStrategy as "manual",
        sourceType: "established" as const,
      })),
    };
  });
  const plan = cyclePlanSchema.parse({ startsOn, goal: draft.goal, days });

  await db
    .update(trainingCycles)
    .set({ endsOn: addDays(startsOn, 10) })
    .where(eq(trainingCycles.id, generated.cycleId));
  const replaced = await replaceCyclePlan(userId, generated.cycleId, plan);
  if (!replaced) throw new Error("the eleven-day plan was not stored");
  cycleId = generated.cycleId;
  const activated = await activateCycle(userId, cycleId, THURSDAY);
  if (!activated.ok) throw new Error(`fixture activation refused: ${activated.reason}`);
}

async function previewExtend(weeks: number, now: Date) {
  const { revision } = await cycleRow();
  return previewPlanControl(
    userId,
    cycleId,
    { kind: "extend", expectedRevision: revision, weeks },
    now,
  );
}

/** Previews an extension and records it as intent, as a coach proposal does. */
async function recordedExtend(weeks: 1 | 2, now: Date) {
  const preview = await previewExtend(weeks, now);
  if (!preview.ok) throw new Error(`Expected a preview, got ${preview.reason}`);
  const requestId = uuidv7();
  await recordPlanChangeRequest(userId, {
    schemaVersion: 1,
    requestId,
    cycleId,
    kind: "extend",
    expectedRevision: preview.preview.expectedRevision,
    contextHash: preview.preview.contextHash,
    weeks,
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

/** A finished workout on a training day of the live plan, with weighted sets. */
async function logCompletedWorkout(
  dayIndex: number,
  startedAt: Date,
  loadKg = 60,
): Promise<string> {
  const days = (await storedDays()).filter((day) => day.exercises.length > 0);
  const day = days[dayIndex]!;
  const [session] = await db
    .insert(workoutSessions)
    .values({
      userId,
      cycleId,
      workoutDayId: day.id,
      status: "completed",
      startedAt,
      completedAt: startedAt,
      timezone: "UTC",
      originalPlanRevision: (await cycleRow()).revision,
    })
    .returning({ id: workoutSessions.id });
  for (const [position, planned] of day.exercises.entries()) {
    const exerciseLogId = uuidv7();
    await db.insert(exerciseLogs).values({
      id: exerciseLogId,
      sessionId: session!.id,
      exerciseId: planned.exerciseId,
      plannedExerciseId: planned.id,
      position,
      exerciseNameSnapshot: "Fixture lift",
      exerciseSlugSnapshot: "fixture-lift",
      exerciseModalitySnapshot: "strength",
      exerciseLateralitySnapshot: "bilateral",
    });
    await db.insert(setLogs).values(
      [1, 2, 3].map((setNumber) => ({
        id: uuidv7(),
        exerciseLogId,
        setNumber,
        completed: true,
        loadKg: loadKg.toFixed(2),
        reps: 8,
        completedAt: startedAt,
      })),
    );
  }
  return day.id;
}

/**
 * One finished workout of `day`, under the day's own name and tied to no plan:
 * the history the starting weights are read from.
 */
async function logHistory(
  day: Awaited<ReturnType<typeof storedDays>>[number],
  startedAt: Date,
  loadKg: number,
): Promise<void> {
  const [session] = await db
    .insert(workoutSessions)
    .values({
      userId,
      status: "completed",
      startedAt,
      completedAt: startedAt,
      timezone: "UTC",
      dayNameSnapshot: day.name,
      dayNameSnapshotCaptured: true,
    })
    .returning({ id: workoutSessions.id });
  for (const [position, planned] of day.exercises.entries()) {
    const exerciseLogId = uuidv7();
    await db.insert(exerciseLogs).values({
      id: exerciseLogId,
      sessionId: session!.id,
      exerciseId: planned.exerciseId,
      position,
      exerciseNameSnapshot: "Fixture lift",
      exerciseSlugSnapshot: "fixture-lift",
      exerciseModalitySnapshot: "strength",
      exerciseLateralitySnapshot: "bilateral",
    });
    await db.insert(setLogs).values(
      [1, 2, 3].map((setNumber) => ({
        id: uuidv7(),
        exerciseLogId,
        setNumber,
        completed: true,
        loadKg: loadKg.toFixed(2),
        reps: 8,
        completedAt: startedAt,
      })),
    );
  }
}

/**
 * A start queued by a phone that read the plan at `planRevision`, on the first
 * training day, shaped as the app writes it.
 */
async function queuedStart(planRevision: number) {
  const days = await storedDays();
  const day = days.find((candidate) => candidate.exercises.length > 0)!;
  const cycle = await cycleRow();
  const joined = await db
    .select({ id: exercises.id, laterality: exercises.laterality })
    .from(exercises)
    .where(
      inArray(
        exercises.id,
        day.exercises.map((row) => row.exerciseId),
      ),
    );
  return workoutOperationSchema.options[0].parse({
    operationId: uuidv7(),
    kind: "start_session",
    entityId: uuidv7(),
    payload: {
      cycleId,
      planRevision,
      plannedFor: addDays(cycle.startsOn, day.dayOffset),
      workoutDayId: day.id,
      startedAt: new Date(THURSDAY.getTime() + 3_600_000).toISOString(),
      timezone: "UTC",
      exerciseLogs: day.exercises.map((planned, position) => ({
        id: uuidv7(),
        plannedExerciseId: planned.id,
        exerciseId: planned.exerciseId,
        position,
        setLogs: Array.from({ length: planned.sets ?? 1 }, (_unused, index) =>
          sidesFor(joined.find((row) => row.id === planned.exerciseId)?.laterality).map(
            (side) => ({
              id: uuidv7(),
              setNumber: index + 1,
              ...(side === "both" ? {} : { side }),
            }),
          ),
        ).flat(),
      })),
    },
  });
}

beforeEach(async () => {
  resetAiGateway();
  resetRateLimits();
  await resetCatalog();
  await seedCatalog();
  userId = uuidv7();
  await db.insert(users).values({
    id: userId,
    username: "plan-extension-1",
    displayName: "Extension owner",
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
});

afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
});
afterAll(async () => {
  await resetCatalog();
  await pool.end();
});

describe("extending a seventeen-day plan that opened on a Friday", () => {
  beforeEach(async () => {
    await liveGenerated(FRIDAY);
  });

  it("offers one week, ending on the Sunday a week later, and refuses two as too long", async () => {
    const cycle = await cycleRow();
    expect(dayCountOf(cycle.startsOn, cycle.endsOn)).toBe(17);
    expect(cycle.startsOn).toBe("2026-10-16");

    const one = await previewExtend(1, FRIDAY);
    expect(one).toMatchObject({
      ok: true,
      preview: {
        kind: "extend",
        weeks: 1,
        currentEndsOn: "2026-11-01",
        endsOn: "2026-11-08",
        dayCount: 24,
      },
    });
    if (!one.ok || one.preview.kind !== "extend") throw new Error("unreachable");
    expect(one.preview.days.map((day) => day.date)).toEqual(
      Array.from({ length: 7 }, (_unused, index) => addDays("2026-11-01", index + 1)),
    );
    expect(await previewExtend(2, FRIDAY)).toMatchObject({
      ok: false,
      reason: "too_long",
    });
  });

  it("writes only the new days, each the day a week before it, and leaves every other row alone", async () => {
    const before = await storedDays();
    const { revision } = await cycleRow();
    const { requestId, approval } = await recordedExtend(1, FRIDAY);

    const applied = await applyPlanChange(userId, cycleId, approval, FRIDAY);
    if (!applied.ok) throw new Error(`Expected an apply, got ${applied.reason}`);
    expect(applied.result).toMatchObject({
      kind: "extend",
      cycleId,
      weeks: 1,
      endsOn: "2026-11-08",
      dayCount: 24,
      revision: revision + 1,
    });

    const cycle = await cycleRow();
    expect(cycle).toMatchObject({
      endsOn: "2026-11-08",
      revision: revision + 1,
      status: "active",
    });
    const after = await storedDays();
    expect(after).toHaveLength(24);

    // What was there is exactly what was there, ids and all.
    expect(after.slice(0, 17).map((day) => day.id)).toEqual(
      before.map((day) => day.id),
    );
    expect(
      after.slice(0, 17).flatMap((day) => day.exercises.map((row) => row.id)),
    ).toEqual(before.flatMap((day) => day.exercises.map((row) => row.id)));

    // What was added trains what the day a week before trained.
    for (let offset = 17; offset < 24; offset += 1)
      expect(shape(after[offset]!)).toEqual(shape(after[offset - 7]!));
    expect(after.slice(17).some((day) => day.exercises.length > 0)).toBe(true);

    expect(await requestRow(requestId)).toMatchObject({ status: "applied" });
  });

  it("seeds the new days' loads from the lifter's own recent sets", async () => {
    // The first workout of the plan, done three times at 60 kg and better under
    // the day's own name, before the week is added.
    const days = (await storedDays()).filter((day) => day.exercises.length > 0);
    const trained = days[0]!;
    for (const [index, loadKg] of [60, 62.5, 65].entries())
      await logHistory(
        trained,
        new Date(`2026-10-${String(6 + index * 4).padStart(2, "0")}T08:00:00Z`),
        loadKg,
      );
    const { approval } = await recordedExtend(1, FRIDAY);
    const applied = await applyPlanChange(userId, cycleId, approval, FRIDAY);
    expect(applied.ok).toBe(true);

    const copies = (await storedDays())
      .slice(17)
      .filter((day) => day.name === trained.name && day.exercises.length > 0);
    expect(copies.length).toBeGreaterThan(0);
    const rows = copies.flatMap((day) => day.exercises);
    const loaded = rows.filter((row) => Number(row.targetLoadKg) > 0);
    // Whatever the engine could prescribe is the lifter's own weight, owned as a
    // seed; a row it could not is left empty, with no owner.
    expect(loaded.length).toBeGreaterThan(0);
    for (const row of loaded)
      expect(["seeded_same_day", "seeded_any_day"]).toContain(row.targetLoadSource);
    for (const row of rows.filter((entry) => !(Number(entry.targetLoadKg) > 0)))
      expect(row.targetLoadSource).toBeNull();
  });

  it("leaves a copied load empty, with no owner, when nothing has been lifted", async () => {
    const { approval } = await recordedExtend(1, FRIDAY);
    await applyPlanChange(userId, cycleId, approval, FRIDAY);

    const added = (await storedDays()).slice(17).flatMap((day) => day.exercises);
    expect(added.length).toBeGreaterThan(0);
    for (const row of added) {
      expect(row.targetLoadSource).toBeNull();
    }
  });

  it("answers a repeated approval as the same result, without adding a second week", async () => {
    const { approval } = await recordedExtend(1, FRIDAY);
    const first = await applyPlanChange(userId, cycleId, approval, FRIDAY);
    expect(first.ok).toBe(true);
    const { revision } = await cycleRow();

    const again = await applyPlanChange(userId, cycleId, approval, FRIDAY);
    // The recorded request is already applied: it answers as the same result.
    expect(again).toMatchObject({ ok: true, result: { kind: "extend", dayCount: 24 } });
    expect(await storedDays()).toHaveLength(24);
    expect((await cycleRow()).revision).toBe(revision);
  });

  it("refuses an approval after the plan changed, and after a workout was logged", async () => {
    const changed = await recordedExtend(1, FRIDAY);
    await db
      .update(trainingCycles)
      .set({ revision: sql`${trainingCycles.revision} + 1` })
      .where(eq(trainingCycles.id, cycleId));

    expect(
      await applyPlanChange(userId, cycleId, changed.approval, FRIDAY),
    ).toMatchObject({
      ok: false,
      reason: "stale_revision",
    });
    expect(await requestRow(changed.requestId)).toMatchObject({ status: "stale" });
    expect(await storedDays()).toHaveLength(17);

    const logged = await recordedExtend(1, FRIDAY);
    await logCompletedWorkout(0, new Date("2026-10-16T08:00:00Z"));

    expect(
      await applyPlanChange(userId, cycleId, logged.approval, FRIDAY),
    ).toMatchObject({
      ok: false,
      reason: "context_changed",
    });
    expect(await requestRow(logged.requestId)).toMatchObject({ status: "stale" });
    expect((await cycleRow()).endsOn).toBe("2026-11-01");
    expect(await storedDays()).toHaveLength(17);
  });

  it("refuses an approval signed with another context hash", async () => {
    const { approval } = await recordedExtend(1, FRIDAY);

    const outcome = await applyPlanChange(
      userId,
      cycleId,
      { ...approval, contextHash: "0".repeat(64) },
      FRIDAY,
    );

    expect(outcome.ok).toBe(false);
    expect(await storedDays()).toHaveLength(17);
  });

  it("refuses an extension once the plan's last day has passed", async () => {
    const preview = await previewExtend(1, new Date("2026-11-02T09:00:00Z"));
    expect(preview).toMatchObject({ ok: false, reason: "ended" });
  });

  it("refuses a week that no longer fits the days the lifter now trains, and writes nothing", async () => {
    await db
      .update(userProfiles)
      .set({ availableDays: [1, 3, 5] })
      .where(eq(userProfiles.userId, userId));

    expect(await previewExtend(1, FRIDAY)).toMatchObject({
      ok: false,
      reason: "schedule_changed",
    });
    expect(await storedDays()).toHaveLength(17);
  });

  it("refuses a week whose exercises need equipment the lifter no longer has", async () => {
    await db.delete(userEquipment).where(eq(userEquipment.userId, userId));

    expect(await previewExtend(1, FRIDAY)).toMatchObject({
      ok: false,
      reason: "schedule_changed",
    });
    expect(await storedDays()).toHaveLength(17);
  });

  it("closes a proposal when the profile changed after it was made", async () => {
    const { revision } = await cycleRow();
    const proposal = await recordedExtend(1, FRIDAY);
    await db
      .update(userProfiles)
      .set({ availableDays: [1, 3, 5] })
      .where(eq(userProfiles.userId, userId));

    expect(
      await applyPlanChange(userId, cycleId, proposal.approval, FRIDAY),
    ).toMatchObject({ ok: false, reason: "context_changed" });
    expect(await requestRow(proposal.requestId)).toMatchObject({ status: "stale" });
    expect(await storedDays()).toHaveLength(17);
    expect((await cycleRow()).revision).toBe(revision);
  });

  it("parks a workout queued offline against the plan as it was as a conflict", async () => {
    const { revision } = await cycleRow();
    const queued = await queuedStart(revision);
    const { approval } = await recordedExtend(1, FRIDAY);
    expect((await applyPlanChange(userId, cycleId, approval, FRIDAY)).ok).toBe(true);

    const drained = await applyWorkoutOperation({ userId, operation: queued });

    expect(drained).toMatchObject({ status: "rejected", reason: "conflict" });
    expect(
      await db
        .select({ id: workoutSessions.id })
        .from(workoutSessions)
        .where(eq(workoutSessions.userId, userId)),
    ).toEqual([]);
  });

  it("starts the same workout when the phone has read the extended plan", async () => {
    const { approval } = await recordedExtend(1, FRIDAY);
    expect((await applyPlanChange(userId, cycleId, approval, FRIDAY)).ok).toBe(true);

    const drained = await applyWorkoutOperation({
      userId,
      operation: await queuedStart((await cycleRow()).revision),
    });

    expect(drained).toMatchObject({ status: "applied" });
  });
});

describe("extending an eleven-day plan that opened on a Thursday", () => {
  beforeEach(async () => {
    await liveEleven();
  });

  it("offers one week to eighteen days and two to twenty-five, each ending on a Sunday", async () => {
    const cycle = await cycleRow();
    expect(dayCountOf(cycle.startsOn, cycle.endsOn)).toBe(11);
    expect(cycle.endsOn).toBe("2026-10-25");

    expect(await previewExtend(1, THURSDAY)).toMatchObject({
      ok: true,
      preview: { weeks: 1, dayCount: 18, endsOn: "2026-11-01" },
    });
    expect(await previewExtend(2, THURSDAY)).toMatchObject({
      ok: true,
      preview: { weeks: 2, dayCount: 25, endsOn: "2026-11-08" },
    });
  });

  it("adds two weeks, the second a copy of the first", async () => {
    const { approval } = await recordedExtend(2, THURSDAY);
    const { revision } = await cycleRow();
    const applied = await applyPlanChange(userId, cycleId, approval, THURSDAY);
    expect(applied).toMatchObject({
      ok: true,
      result: { dayCount: 25, revision: revision + 1 },
    });

    const days = await storedDays();
    expect(days).toHaveLength(25);
    for (let offset = 11; offset < 25; offset += 1)
      expect(shape(days[offset]!)).toEqual(shape(days[offset - 7]!));
    expect((await cycleRow()).endsOn).toBe("2026-11-08");
  });
});

describe("extending a plan with a superset", () => {
  beforeEach(async () => {
    await liveEleven({ superset: true });
  });

  it("gives each copied pairing a group of its own, with the exercises pointing at it", async () => {
    const { approval } = await recordedExtend(2, THURSDAY);
    expect((await applyPlanChange(userId, cycleId, approval, THURSDAY)).ok).toBe(true);

    const days = await storedDays();
    const groupRows = await db
      .select()
      .from(exerciseGroups)
      .where(
        inArray(
          exerciseGroups.workoutDayId,
          days.map((day) => day.id),
        ),
      );
    // The original pairing on the seventh day, and a copy a week and two weeks on.
    const groupedDays = days.filter((day) => day.exercises.some((row) => row.groupId));
    expect(groupedDays.map((day) => day.dayOffset)).toEqual([7, 14, 21]);
    expect(new Set(groupRows.map((group) => group.id)).size).toBe(groupRows.length);
    for (const day of groupedDays) {
      const own = groupRows.filter((group) => group.workoutDayId === day.id);
      expect(own).toHaveLength(1);
      expect(own[0]).toMatchObject({ kind: "superset", label: "A" });
      expect(day.exercises.filter((row) => row.groupId === own[0]!.id)).toHaveLength(2);
    }
  });
});

describe("what reads a plan after it has been extended", () => {
  beforeEach(async () => {
    await liveGenerated(FRIDAY);
  });

  async function extended() {
    const { approval } = await recordedExtend(1, FRIDAY);
    const applied = await applyPlanChange(userId, cycleId, approval, FRIDAY);
    if (!applied.ok) throw new Error(`Expected an apply, got ${applied.reason}`);
  }

  it("keeps the review closed until the new last day has passed", async () => {
    await extended();

    // The old last day was 2026-11-01. A review read the day after it, and for
    // a week after, would have opened without the extension.
    const dayAfterOldEnd = new Date("2026-11-02T10:00:00Z");
    expect(await readCycleReviewState(userId, cycleId, dayAfterOldEnd)).toMatchObject({
      eligibility: { status: "open", endsOn: "2026-11-08" },
      review: null,
    });
    const dayAfterNewEnd = new Date("2026-11-09T10:00:00Z");
    const afterNewEnd = await readCycleReviewState(userId, cycleId, dayAfterNewEnd);
    expect(afterNewEnd?.eligibility.status).not.toBe("open");
  });

  it("tells the offline copy how many days the plan now runs", async () => {
    const before = await getWorkoutSnapshot(userId, FRIDAY);
    expect(before.todayPlan?.cycleDayCount).toBe(17);

    await extended();

    const after = await getWorkoutSnapshot(userId, FRIDAY);
    expect(after.todayPlan).toMatchObject({
      cycleDayCount: 24,
      planRevision: before.todayPlan!.planRevision + 1,
    });
  });

  it("lays the weeks out as it did, with one more full week at the end", async () => {
    const before = planWeeks(17);
    await extended();
    const cycle = await cycleRow();
    const after = planWeeks(dayCountOf(cycle.startsOn, cycle.endsOn));

    expect(after).toEqual([...before, { first: 17, last: 23 }]);
  });

  it("starts the next plan on the day after the new last day", async () => {
    await extended();
    const cycle = await cycleRow();

    expect(nextCycleStart(cycle.endsOn, "2026-11-04")).toBe("2026-11-09");
    // Read late, it starts at once, as it does for any plan.
    expect(nextCycleStart(cycle.endsOn, "2026-11-12")).toBe("2026-11-12");
  });

  it("shows the coach the new last day, the first fourteen days in full and the rest on one line", async () => {
    await extended();

    const read = await assembleCoachContext(userId, cycleId, FRIDAY);
    const days = read.context.cycle!.days;
    expect(read.context.cycle!.endsOn).toBe("2026-11-08");
    expect(days).toHaveLength(24);

    const { full, later } = splitCoachDays(days);
    expect(full.map((day) => day.dayOffset)).toEqual(
      Array.from({ length: 14 }, (_unused, offset) => offset),
    );
    expect(later.map((day) => day.dayOffset)).toEqual(
      Array.from({ length: 10 }, (_unused, offset) => offset + 14),
    );
  });
});
