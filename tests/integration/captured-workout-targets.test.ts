import { afterAll, beforeEach, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { db, pool } from "@/server/db/client";
import {
  equipment,
  exerciseEquipment,
  exerciseLogs,
  exercises,
  plannedExercises,
  users,
  userProfiles,
  workoutDays,
} from "@/server/db/schema";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import { getWorkoutSnapshot } from "@/server/services/workout-snapshot";
import { findSessionDetail } from "@/server/repositories/session-history";
import { LOADED_EQUIPMENT } from "@/server/repositories/exercise-load";
import {
  captureCycleRevision,
  advanceCycleRevision,
} from "@/server/repositories/cycle-revisions";
import {
  previewWorkoutRecovery,
  recoverWorkout,
} from "@/server/services/workout-recovery";
import { materializeSession } from "@/lib/workouts/materialize-session";
import {
  workoutOperationSchema,
  type WorkoutOperation,
} from "@/lib/workouts/operations";
import { resetCatalog, seedCatalog } from "../fixtures/exercise-catalog";
import { resetWorkouts, seedPlan, type SeededPlan } from "../fixtures/workout-plan";
import { makeDeferrable, shorterStart } from "../fixtures/time-budget-start";

let userId: string;
let plan: SeededPlan;
const NOW = new Date("2026-08-25T18:00:00Z");

beforeEach(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  const catalog = await seedCatalog();
  userId = uuidv7();
  await db
    .insert(users)
    .values({ id: userId, username: "captured-targets", displayName: "Lifter" });
  await db
    .insert(userProfiles)
    .values({ userId, timezone: "America/Chicago", unitSystem: "metric" });
  plan = await seedPlan({ userId, catalog, startsOn: "2026-08-25" });
  const target = plan.planned[0]!;
  await db
    .update(exercises)
    .set({ modality: "isometric", laterality: "bilateral" })
    .where(eq(exercises.id, target.exerciseId));
  await db
    .update(plannedExercises)
    .set({
      targetDurationSeconds: 45,
      targetLoadKg: null,
      repMin: null,
      repMax: null,
      progressionStrategy: "time_progression",
    })
    .where(eq(plannedExercises.id, target.id));
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

async function apply(operation: WorkoutOperation) {
  const result = await applyWorkoutOperation({ userId, operation });
  expect(result.status, JSON.stringify(result)).toBe("applied");
}

async function capturedStart(now = NOW) {
  const snapshot = await getWorkoutSnapshot(userId, now);
  if (!snapshot.todayPlan) throw new Error("Expected today's plan");
  const session = materializeSession(snapshot.todayPlan, {
    now,
    timezone: "America/Chicago",
    exerciseNames: snapshot.exerciseNames,
    // The same day is trained three times to watch the target advance.
    repeat: true,
  });
  return workoutOperationSchema.options[0].parse({
    operationId: uuidv7(),
    kind: "start_session",
    entityId: session.sessionId,
    payload: session.payload,
  });
}

it("advances timed targets from 45 to 50 to 55 through snapshot, capture, persisted actuals and history", async () => {
  const sessionIds: string[] = [];
  for (const [index, seconds] of [45, 50, 55].entries()) {
    const now = new Date(NOW.getTime() + index * 3_600_000);
    const start = await capturedStart(now);
    const log = start.payload.exerciseLogs[0]!;
    expect(log.targetSnapshot?.sets.map((set) => set.values.durationSeconds)).toEqual([
      seconds,
      seconds,
      seconds,
    ]);
    await apply(start);
    const active = (await getWorkoutSnapshot(userId, now)).activeSession!;
    expect(active.startContext).toEqual(start.payload.startContext);
    expect(active.exerciseLogs[0]?.targetSnapshot).toEqual(log.targetSnapshot);
    expect(
      active.exerciseLogs[0]?.setLogs.every(
        (set) => set.durationSeconds === null && !set.completed,
      ),
    ).toBe(true);
    for (const set of log.setLogs) {
      await apply({
        operationId: uuidv7(),
        kind: "complete_set",
        entityId: set.id,
        payload: {
          durationSeconds: seconds,
          completedAt: new Date(now.getTime() + 60_000).toISOString(),
        },
      });
    }
    await apply({
      operationId: uuidv7(),
      kind: "finish_session",
      entityId: start.entityId,
      payload: { completedAt: new Date(now.getTime() + 120_000).toISOString() },
    });
    sessionIds.push(start.entityId);
  }
  await db
    .update(plannedExercises)
    .set({ targetDurationSeconds: 90 })
    .where(eq(plannedExercises.id, plan.planned[0]!.id));
  await db
    .update(workoutDays)
    .set({ name: "Changed after training" })
    .where(eq(workoutDays.id, plan.dayIdByOffset[0]!));
  for (const [index, sessionId] of sessionIds.entries()) {
    const history = await findSessionDetail(userId, sessionId);
    expect(history?.dayName).toBe("Training day 0");
    expect(history?.exercises[0]?.targetSnapshot?.sets[0]?.values.durationSeconds).toBe(
      [45, 50, 55][index],
    );
    expect(history?.exercises[0]?.sets.map((set) => set.durationSeconds)).toEqual(
      Array(3).fill([45, 50, 55][index]),
    );
  }
});

it("retains every intended row after all actual rows are removed", async () => {
  const start = await capturedStart();
  await apply(start);
  const log = start.payload.exerciseLogs[0]!;
  for (const set of log.setLogs)
    await apply({
      operationId: uuidv7(),
      kind: "remove_set",
      entityId: set.id,
      payload: {},
    });
  await apply({
    operationId: uuidv7(),
    kind: "finish_session",
    entityId: start.entityId,
    payload: { completedAt: "2026-08-25T18:30:00Z" },
  });
  const history = await findSessionDetail(userId, start.entityId);
  expect(history?.exercises[0]?.sets).toEqual([]);
  expect(history?.exercises[0]?.targetSnapshot).toEqual(log.targetSnapshot);
});

it("rejects a frozen context whose referenced log has lost its targets", async () => {
  const start = await capturedStart();
  delete start.payload.exerciseLogs[0]!.targetSnapshot;
  const result = await applyWorkoutOperation({ userId, operation: start });
  expect(result.status).toBe("rejected");
  expect((await getWorkoutSnapshot(userId, NOW)).activeSession).toBeNull();
});

it("refuses recovery when a context-referenced log has lost its targets", async () => {
  const start = await capturedStart();
  await db.transaction(async (tx) => {
    await captureCycleRevision(tx, userId, plan.cycleId);
    await tx
      .update(workoutDays)
      .set({ name: "Changed name" })
      .where(eq(workoutDays.id, plan.dayIdByOffset[0]!));
    await advanceCycleRevision(tx, userId, plan.cycleId);
  });
  delete start.payload.exerciseLogs[0]!.targetSnapshot;
  const preview = await previewWorkoutRecovery(userId, start);
  expect(preview.ok).toBe(false);
  expect((await getWorkoutSnapshot(userId, NOW)).activeSession).toBeNull();
});

it("recovers the original context and targets after a newer plan revision", async () => {
  const start = await capturedStart();
  await db.transaction(async (tx) => {
    await captureCycleRevision(tx, userId, plan.cycleId);
    await tx
      .update(plannedExercises)
      .set({ targetDurationSeconds: 90 })
      .where(eq(plannedExercises.id, plan.planned[0]!.id));
    await tx
      .update(workoutDays)
      .set({ name: "New training name" })
      .where(eq(workoutDays.id, plan.dayIdByOffset[0]!));
    await advanceCycleRevision(tx, userId, plan.cycleId);
  });
  const rejected = await applyWorkoutOperation({ userId, operation: start });
  expect(rejected.status).toBe("rejected");
  const preview = await previewWorkoutRecovery(userId, start);
  if (!preview.ok) throw new Error(preview.message);
  const original = preview.candidates.find(
    (candidate) => candidate.revision === start.payload.planRevision,
  );
  expect(original).toBeDefined();
  const recovered = await recoverWorkout(userId, start, original!.token);
  expect(recovered.status, JSON.stringify(recovered)).toBe("applied");
  const active = (await getWorkoutSnapshot(userId, NOW)).activeSession;
  expect(active?.startContext).toEqual(start.payload.startContext);
  expect(active?.exerciseLogs[0]?.targetSnapshot).toEqual(
    start.payload.exerciseLogs[0]?.targetSnapshot,
  );
});

it("captures every accepted target and writes no row for the deferred slot", async () => {
  const day = plan.planned.filter((row) => row.dayOffset === 0);
  const deferred = day.at(-1);
  if (deferred === undefined) throw new Error("fixture produced no day to shorten");
  await makeDeferrable(deferred.exerciseId);

  const { operation, selection } = await shorterStart({ userId, now: NOW });
  expect(selection.deferredSlotIds).toEqual([deferred.id]);
  await apply(operation);

  // Work nobody is going to perform gets no row to perform it in — not an
  // empty log, not a log of skipped sets.
  const rows = await db
    .select({ plannedExerciseId: exerciseLogs.plannedExerciseId })
    .from(exerciseLogs)
    .where(eq(exerciseLogs.sessionId, operation.entityId));
  expect(rows.map((row) => row.plannedExerciseId).sort()).toEqual(
    [...selection.acceptedSlotIds].sort(),
  );

  // The accepted half is an ordinary workout: same frozen targets, same
  // timed prescription, read back from the database that stored them.
  const active = (await getWorkoutSnapshot(userId, NOW)).activeSession;
  expect(active?.exerciseLogs.map((log) => log.targetSnapshot)).toEqual(
    operation.payload.exerciseLogs.map((log) => log.targetSnapshot),
  );
  expect(active?.exerciseLogs[0]?.targetSnapshot?.sets[0]?.values.durationSeconds).toBe(
    45,
  );

  // The deferred slot survives on the session's own account of the day.
  const context = active?.startContext;
  expect(context?.version).toBe(2);
  expect(
    context?.baseSlots.find((slot) => slot.id === deferred.id)?.exerciseLogId,
  ).toBeNull();
});

it("names the planned exercise a swap replaced, beside its captured goals, and nothing without a swap", async () => {
  const start = await capturedStart();
  await apply(start);
  const log = start.payload.exerciseLogs[0]!;
  const before = await findSessionDetail(userId, start.entityId);
  const original = before?.exercises.find((exercise) => exercise.id === log.id);
  expect(original?.plannedExerciseName).toBeNull();

  const [planned] = await db
    .select()
    .from(exercises)
    .where(eq(exercises.id, log.exerciseId));
  const substitute = plan.planned.find((row) => row.exerciseId !== log.exerciseId)!;
  await db
    .update(exercises)
    .set({
      modality: planned!.modality,
      laterality: planned!.laterality,
      assisted: planned!.assisted,
      active: true,
    })
    .where(eq(exercises.id, substitute.exerciseId));
  await apply({
    operationId: uuidv7(),
    kind: "substitute_exercise",
    entityId: log.id,
    payload: { exerciseId: substitute.exerciseId },
  });

  const after = (await findSessionDetail(userId, start.entityId))?.exercises.find(
    (exercise) => exercise.id === log.id,
  );
  expect(after?.exerciseId).toBe(substitute.exerciseId);
  // The captured snapshot is kept whole: it still belongs to the planned one.
  expect(after?.targetSnapshot).toEqual(log.targetSnapshot);
  expect(after?.plannedExerciseName).toBe(planned!.name);
});

it("reads whether each exercise is assisted and takes a load, as the logger does", async () => {
  const start = await capturedStart();
  await apply(start);
  const [first, second, third] = start.payload.exerciseLogs;
  if (!first || !second || !third) throw new Error("the day has fewer than three logs");

  // Every exercise the fixture day starts on is a barbell lift. Three are
  // re-kitted with pieces that put no load on a lift (the body, a band, a
  // club whose weight the lifter rarely knows) and one of those is assisted,
  // so a read that called everything loaded, or nothing assisted, fails.
  const kit = await db
    .insert(equipment)
    .values([
      { name: "Resistance Band", slug: "resistance-band" },
      { name: "Indian Club", slug: "indian-club" },
    ])
    .returning({ id: equipment.id, slug: equipment.slug });
  const [bodyweight] = await db
    .select({ id: equipment.id })
    .from(equipment)
    .where(eq(equipment.slug, "bodyweight"));
  const rekit = async (exerciseId: string, equipmentId: string) => {
    await db
      .delete(exerciseEquipment)
      .where(eq(exerciseEquipment.exerciseId, exerciseId));
    await db
      .insert(exerciseEquipment)
      .values({ exerciseId, equipmentId, role: "primary", quantity: 1 });
  };
  await rekit(first.exerciseId, bodyweight!.id);
  await rekit(second.exerciseId, kit.find((row) => row.slug === "resistance-band")!.id);
  await rekit(third.exerciseId, kit.find((row) => row.slug === "indian-club")!.id);
  await db
    .update(exercises)
    .set({ assisted: true })
    .where(eq(exercises.id, second.exerciseId));

  const rows = await db
    .select({ exerciseId: exerciseEquipment.exerciseId, slug: equipment.slug })
    .from(exerciseEquipment)
    .innerJoin(equipment, eq(equipment.id, exerciseEquipment.equipmentId));
  const loadedIds = new Set(
    rows
      .filter((row) => LOADED_EQUIPMENT.includes(row.slug))
      .map((row) => row.exerciseId),
  );

  const read = await findSessionDetail(userId, start.entityId);
  const byLog = new Map(read?.exercises.map((exercise) => [exercise.id, exercise]));
  expect(byLog.get(first.id)).toMatchObject({ takesLoad: false, assisted: false });
  expect(byLog.get(second.id)).toMatchObject({ takesLoad: false, assisted: true });
  expect(byLog.get(third.id)).toMatchObject({ takesLoad: false, assisted: false });
  for (const exercise of read?.exercises ?? []) {
    expect(exercise.takesLoad).toBe(loadedIds.has(exercise.exerciseId));
  }
  // A loaded piece beside the club makes the lift loaded, so the answer is
  // read per exercise rather than being a constant.
  const [barbell] = await db
    .select({ id: equipment.id })
    .from(equipment)
    .where(eq(equipment.slug, "barbell"));
  await db.insert(exerciseEquipment).values({
    exerciseId: third.exerciseId,
    equipmentId: barbell!.id,
    role: "secondary",
    quantity: 1,
  });
  const reread = await findSessionDetail(userId, start.entityId);
  expect(
    reread?.exercises.find((exercise) => exercise.id === third.id)?.takesLoad,
  ).toBe(true);
});

it("reads a machine or a Smith machine as loaded, a stepmill or a SkiErg as not, and an assisted machine as assisted", async () => {
  const start = await capturedStart();
  await apply(start);
  const logs = start.payload.exerciseLogs;
  if (logs.length < 3) throw new Error("the day has fewer than three logs");

  const kit = await db
    .insert(equipment)
    .values([
      { name: "Machine", slug: "machine", category: "commercial-gym" },
      { name: "Smith Machine", slug: "smith-machine", category: "commercial-gym" },
      { name: "Stepmill", slug: "stepmill", category: "commercial-gym" },
      { name: "SkiErg", slug: "ski-erg", category: "commercial-gym" },
    ])
    .returning({ id: equipment.id, slug: equipment.slug });
  const idOf = (slug: string) => kit.find((row) => row.slug === slug)!.id;
  const rekit = async (exerciseId: string, slugs: string[]) => {
    await db
      .delete(exerciseEquipment)
      .where(eq(exerciseEquipment.exerciseId, exerciseId));
    await db.insert(exerciseEquipment).values(
      slugs.map((slug) => ({
        exerciseId,
        equipmentId: idOf(slug),
        role: "primary" as const,
        quantity: 1,
      })),
    );
  };
  const [first, second, third] = logs as [
    (typeof logs)[number],
    (typeof logs)[number],
    (typeof logs)[number],
  ];
  await rekit(first.exerciseId, ["machine"]);
  await rekit(second.exerciseId, ["smith-machine"]);
  await rekit(third.exerciseId, ["stepmill", "ski-erg"]);

  const read = await findSessionDetail(userId, start.entityId);
  const byLog = new Map(read?.exercises.map((exercise) => [exercise.id, exercise]));
  expect(byLog.get(first.id)).toMatchObject({ takesLoad: true, assisted: false });
  expect(byLog.get(second.id)).toMatchObject({ takesLoad: true });
  expect(byLog.get(third.id)).toMatchObject({ takesLoad: false });

  // An assisted pull-up machine keeps its machine, so it still reads as
  // loaded, and it is assisted: the logger lets the assisted variant win and
  // records the help, never a load.
  await db
    .update(exercises)
    .set({ assisted: true })
    .where(eq(exercises.id, first.exerciseId));
  const reread = await findSessionDetail(userId, start.entityId);
  expect(reread?.exercises.find((exercise) => exercise.id === first.id)).toMatchObject({
    takesLoad: true,
    assisted: true,
  });
});

it("keeps only the latest swap's moment: a second swap and a swap back move it on and never clear it", async () => {
  const start = await capturedStart();
  await apply(start);
  const log = start.payload.exerciseLogs[0]!;

  const [planned] = await db
    .select()
    .from(exercises)
    .where(eq(exercises.id, log.exerciseId));
  const others = [
    ...new Set(
      plan.planned
        .map((row) => row.exerciseId)
        .filter((exerciseId) => exerciseId !== log.exerciseId),
    ),
  ].slice(0, 2);
  expect(others).toHaveLength(2);
  await db
    .update(exercises)
    .set({
      modality: planned!.modality,
      laterality: planned!.laterality,
      assisted: planned!.assisted,
      active: true,
    })
    .where(inArray(exercises.id, others));

  // Past moments, so the server's bound to its own clock leaves them as sent.
  const base = Date.now() - 60 * 60_000;
  const moment = (minutes: number) => new Date(base + minutes * 60_000);
  const swap = async (exerciseId: string, at: Date) => {
    await apply({
      operationId: uuidv7(),
      kind: "substitute_exercise",
      entityId: log.id,
      payload: { exerciseId, substitutedAt: at.toISOString() },
    });
    return (await findSessionDetail(userId, start.entityId))?.exercises.find(
      (exercise) => exercise.id === log.id,
    );
  };

  const first = await swap(others[0]!, moment(5));
  expect(first).toMatchObject({ substituted: true, exerciseId: others[0] });
  expect(first?.substitutedAt?.toISOString()).toBe(moment(5).toISOString());

  // A second substitute overwrites the moment: the first swap's is gone.
  const second = await swap(others[1]!, moment(10));
  expect(second).toMatchObject({ substituted: true, exerciseId: others[1] });
  expect(second?.substitutedAt?.toISOString()).toBe(moment(10).toISOString());

  // A swap back to the plan is a swap like any other: the flag stays set, and
  // the moment is the swap back's, not cleared.
  const back = await swap(log.exerciseId, moment(15));
  expect(back).toMatchObject({ substituted: true, exerciseId: log.exerciseId });
  expect(back?.substitutedAt?.toISOString()).toBe(moment(15).toISOString());
  expect(back?.targetSnapshot?.exerciseId).toBe(log.exerciseId);
});
