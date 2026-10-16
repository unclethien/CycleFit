import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { db, pool } from "@/server/db/client";
import {
  clientOperations,
  cycleRevisions,
  exerciseLogs,
  exercises,
  plannedExercises,
  setLogs,
  trainingCycles,
  users,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import {
  captureCycleRevision,
  advanceCycleRevision,
  plannedDate,
} from "@/server/repositories/cycle-revisions";
import {
  previewWorkoutRecovery,
  recoverWorkout,
} from "@/server/services/workout-recovery";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import { RECOVERY_TOKEN_LIFETIME_MS } from "@/server/workouts/recovery-token";
import {
  workoutOperationSchema,
  type StartSessionOperation,
} from "@/lib/workouts/operations";
import { signPreparationProof } from "@/server/workouts/preparation-token";
import type { SessionStartContextV2 } from "@/domain/workouts/session-start-context";
import {
  selectTimeBudgetVariant,
  timeBudgetInputFromContext,
} from "@/domain/workouts/time-budget-variant";

let userId: string;
let otherId: string;
let cycleId: string;
let dayIds: string[];
let exerciseIds: string[];
let plannedIds: string[];
let original: StartSessionOperation;

function newOperation(provenance = true): StartSessionOperation {
  return workoutOperationSchema.options[0].parse({
    operationId: uuidv7(),
    kind: "start_session",
    entityId: uuidv7(),
    payload: {
      cycleId,
      workoutDayId: dayIds[0],
      startedAt: "2026-09-07T15:00:00Z",
      timezone: "America/Chicago",
      ...(provenance ? { planRevision: 0, plannedFor: "2026-09-07" } : {}),
      exerciseLogs: exerciseIds.map((exerciseId, position) => ({
        id: uuidv7(),
        plannedExerciseId: plannedIds[position],
        exerciseId,
        position,
        setLogs: [1, 2, 3].map((setNumber) => ({ id: uuidv7(), setNumber })),
      })),
    },
  });
}

beforeEach(async () => {
  userId = uuidv7();
  otherId = uuidv7();
  cycleId = uuidv7();
  dayIds = Array.from({ length: 14 }, () => uuidv7());
  exerciseIds = [uuidv7(), uuidv7()];
  plannedIds = [uuidv7(), uuidv7()];
  await db.insert(users).values([
    { id: userId, username: "workout-recovery-1", displayName: "Recovery fixture" },
    {
      id: otherId,
      username: "workout-recovery-2",
      displayName: "Other recovery fixture",
    },
  ]);
  await db.insert(trainingCycles).values({
    id: cycleId,
    userId,
    status: "active",
    startsOn: "2026-09-07",
    endsOn: "2026-09-20",
  });
  await db.insert(workoutDays).values(
    dayIds.map((id, dayOffset) => ({
      id,
      cycleId,
      dayOffset,
      name: dayOffset === 0 ? "Original upper day" : `Day ${dayOffset}`,
      isRest: dayOffset !== 0,
    })),
  );
  await db.insert(exercises).values(
    exerciseIds.map((id, position) => ({
      id,
      createdBy: userId,
      name: position === 0 ? "Original assisted pull" : "Original press",
      slug: `recovery-${id}`,
      modality: position === 0 ? ("bodyweight" as const) : ("strength" as const),
    })),
  );
  await db.insert(plannedExercises).values(
    plannedIds.map((id, position) => ({
      id,
      workoutDayId: dayIds[0]!,
      exerciseId: exerciseIds[position]!,
      position,
      sets: 3,
      repMin: 8,
      repMax: 12,
      targetAssistedLoadKg: position === 0 ? "30.00" : null,
      targetLoadKg: position === 1 ? "50.00" : null,
    })),
  );
  original = newOperation();
});

afterEach(async () => {
  vi.useRealTimers();
  await db.delete(users).where(inArray(users.id, [userId, otherId]));
  await db.delete(exercises).where(inArray(exercises.id, exerciseIds));
});
afterAll(async () => {
  await pool.end();
});

async function movePlan(
  options: {
    archive?: boolean;
    legacyMetadata?: boolean;
    changeTargets?: boolean;
  } = {},
) {
  await db.transaction(async (tx) => {
    if (options.legacyMetadata) {
      const [cycle] = await tx
        .select()
        .from(trainingCycles)
        .where(eq(trainingCycles.id, cycleId));
      const days = await tx
        .select()
        .from(workoutDays)
        .where(eq(workoutDays.cycleId, cycleId));
      const planned = await tx
        .select()
        .from(plannedExercises)
        .where(inArray(plannedExercises.id, plannedIds));
      await tx.insert(cycleRevisions).values({
        cycleId,
        revision: 0,
        snapshot: {
          version: 1,
          cycle: {
            ...cycle!,
            createdAt: cycle!.createdAt.toISOString(),
            approvedAt: null,
          },
          days: days.map((day) => ({
            ...day,
            plannedFor: plannedDate(cycle!.startsOn, day.dayOffset),
          })),
          groups: [],
          plannedExercises: planned,
        },
      });
    } else {
      await captureCycleRevision(tx, userId, cycleId);
    }
    await tx
      .update(workoutDays)
      .set({ dayOffset: 14 })
      .where(eq(workoutDays.id, dayIds[0]!));
    await tx
      .update(workoutDays)
      .set({ dayOffset: 0 })
      .where(eq(workoutDays.id, dayIds[1]!));
    await tx
      .update(workoutDays)
      .set({ dayOffset: 1, name: "Moved upper day" })
      .where(eq(workoutDays.id, dayIds[0]!));
    if (options.changeTargets)
      await tx
        .update(plannedExercises)
        .set({ sets: 5, targetAssistedLoadKg: null })
        .where(eq(plannedExercises.id, plannedIds[0]!));
    if (options.archive)
      await tx
        .update(trainingCycles)
        .set({ status: "archived" })
        .where(eq(trainingCycles.id, cycleId));
    await advanceCycleRevision(tx, userId, cycleId);
  });
}

async function candidate(operation = original, revision = 0) {
  const preview = await previewWorkoutRecovery(userId, operation);
  if (!preview.ok) throw new Error(`Preview refused: ${preview.message}`);
  const selected = preview.candidates.find((row) => row.revision === revision);
  if (!selected) throw new Error(`No candidate for revision ${revision}`);
  return selected;
}

async function sessionTree() {
  return {
    sessions: await db
      .select()
      .from(workoutSessions)
      .where(eq(workoutSessions.userId, userId)),
    exercises: await db
      .select()
      .from(exerciseLogs)
      .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
      .where(eq(workoutSessions.userId, userId)),
    sets: await db
      .select()
      .from(setLogs)
      .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
      .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
      .where(eq(workoutSessions.userId, userId)),
    ledger: await db
      .select()
      .from(clientOperations)
      .where(eq(clientOperations.userId, userId)),
  };
}

describe("explicit original-workout recovery", () => {
  it("leaves pre-existing completed and abandoned session history and performed snapshots untouched", async () => {
    await movePlan();
    const previousIds = [uuidv7(), uuidv7()];
    const previousLogIds = [uuidv7(), uuidv7()];
    await db.insert(workoutSessions).values(
      previousIds.map((id, index) => ({
        id,
        userId,
        status: index === 0 ? ("completed" as const) : ("abandoned" as const),
        startedAt: new Date("2026-08-20T15:00:00Z"),
        completedAt: new Date("2026-08-20T16:00:00Z"),
        notes: "Earlier workout history",
      })),
    );
    await db.insert(exerciseLogs).values(
      previousLogIds.map((id, index) => ({
        id,
        sessionId: previousIds[index]!,
        exerciseId: exerciseIds[1]!,
        position: 0,
        exerciseNameSnapshot: "Original press",
        exerciseSlugSnapshot: `recovery-${exerciseIds[1]}`,
        exerciseModalitySnapshot: "strength" as const,
        exerciseLateralitySnapshot: "none" as const,
      })),
    );
    await db.insert(setLogs).values(
      previousLogIds.map((exerciseLogId) => ({
        exerciseLogId,
        setNumber: 1,
        completed: true,
        reps: 10,
        loadKg: "40.00",
        completedAt: new Date("2026-08-20T15:30:00Z"),
      })),
    );
    const previousHistory = async () => ({
      sessions: await db
        .select()
        .from(workoutSessions)
        .where(inArray(workoutSessions.id, previousIds))
        .orderBy(workoutSessions.id),
      logs: await db
        .select()
        .from(exerciseLogs)
        .where(inArray(exerciseLogs.id, previousLogIds))
        .orderBy(exerciseLogs.id),
      sets: await db
        .select()
        .from(setLogs)
        .where(inArray(setLogs.exerciseLogId, previousLogIds))
        .orderBy(setLogs.id),
    });
    const before = await previousHistory();
    expect(
      await recoverWorkout(userId, original, (await candidate()).token),
    ).toMatchObject({ status: "applied" });
    expect(await previousHistory()).toEqual(before);
  });

  it("previews without writes, then preserves original IDs and metadata while the live plan stays changed", async () => {
    await movePlan({ changeTargets: true });
    expect(await applyWorkoutOperation({ userId, operation: original })).toMatchObject({
      status: "rejected",
      reason: "conflict",
    });
    const before = await sessionTree();
    const livePlan = await db
      .select()
      .from(plannedExercises)
      .where(inArray(plannedExercises.id, plannedIds))
      .orderBy(plannedExercises.id);
    const selected = await candidate();
    expect(selected).toMatchObject({
      revision: 0,
      plannedFor: "2026-09-07",
      dayName: "Original upper day",
    });
    expect(await sessionTree()).toEqual(before);
    await db
      .update(exercises)
      .set({ name: "Renamed catalog exercise" })
      .where(eq(exercises.id, exerciseIds[0]!));
    expect(await recoverWorkout(userId, original, selected.token)).toMatchObject({
      status: "applied",
      result: {
        kind: "start_session",
        entityId: original.entityId,
        detail: {
          recovery: {
            revision: 0,
            plannedFor: "2026-09-07",
            hadPlanRevision: true,
            hadPlannedFor: true,
          },
        },
      },
    });
    const tree = await sessionTree();
    expect(tree.sessions).toMatchObject([
      {
        id: original.entityId,
        workoutDayId: dayIds[0],
        originalPlanRevision: 0,
        originalPlannedFor: "2026-09-07",
        dayNameSnapshot: "Original upper day",
        status: "active",
      },
    ]);
    expect(tree.exercises.map((row) => row.exercise_logs.id).sort()).toEqual(
      original.payload.exerciseLogs.map((row) => row.id).sort(),
    );
    expect(
      tree.exercises.find((row) => row.exercise_logs.exerciseId === exerciseIds[0])!
        .exercise_logs.exerciseNameSnapshot,
    ).toBe("Original assisted pull");
    expect(tree.sets.map((row) => row.set_logs.id).sort()).toEqual(
      original.payload.exerciseLogs
        .flatMap((row) => row.setLogs.map((set) => set.id))
        .sort(),
    );
    expect(
      await db
        .select()
        .from(plannedExercises)
        .where(inArray(plannedExercises.id, plannedIds))
        .orderBy(plannedExercises.id),
    ).toEqual(livePlan);
    expect(
      (await db.select().from(trainingCycles).where(eq(trainingCycles.id, cycleId)))[0]!
        .revision,
    ).toBe(1);
  });

  it("keeps later complete/edit/add measurements bound to the original assisted prescription", async () => {
    await movePlan({ changeTargets: true });
    expect(
      await recoverWorkout(userId, original, (await candidate()).token),
    ).toMatchObject({ status: "applied" });
    const first = original.payload.exerciseLogs[0]!;
    const operations = [
      {
        operationId: uuidv7(),
        kind: "complete_set",
        entityId: first.setLogs[0]!.id,
        payload: { completedAt: "2026-09-07T15:01:00Z", assistedLoadKg: 25, reps: 8 },
      },
      {
        operationId: uuidv7(),
        kind: "edit_set",
        entityId: first.setLogs[0]!.id,
        payload: { assistedLoadKg: 20 },
      },
      {
        operationId: uuidv7(),
        kind: "add_set",
        entityId: uuidv7(),
        payload: { exerciseLogId: first.id, setNumber: 4, assistedLoadKg: 20, reps: 8 },
      },
    ];
    for (const operation of operations)
      expect(
        await applyWorkoutOperation({
          userId,
          operation: workoutOperationSchema.parse(operation),
        }),
      ).toMatchObject({ status: "applied" });
    expect(
      (await db.select().from(setLogs).where(eq(setLogs.id, first.setLogs[0]!.id)))[0]!
        .assistedLoadKg,
    ).toBe("20.00");
    expect(
      await applyWorkoutOperation({
        userId,
        operation: workoutOperationSchema.parse({
          operationId: uuidv7(),
          kind: "edit_set",
          entityId: first.setLogs[0]!.id,
          payload: { addedLoadKg: 10 },
        }),
      }),
    ).toMatchObject({ status: "rejected", reason: "conflict" });
  });

  it("requires explicit selection for missing provenance and rejects a different selection on replay", async () => {
    await movePlan();
    const legacy = newOperation(false);
    expect(await applyWorkoutOperation({ userId, operation: legacy })).toMatchObject({
      status: "rejected",
      reason: "conflict",
    });
    const preview = await previewWorkoutRecovery(userId, legacy);
    if (!preview.ok) throw new Error(preview.message);
    expect(
      preview.candidates.map(({ revision, plannedFor }) => ({ revision, plannedFor })),
    ).toEqual([
      { revision: 0, plannedFor: "2026-09-07" },
      { revision: 1, plannedFor: "2026-09-08" },
    ]);
    const first = preview.candidates[0]!;
    const otherSelection = preview.candidates[1]!;
    expect(await recoverWorkout(userId, legacy, first.token)).toMatchObject({
      status: "applied",
      result: {
        detail: { recovery: { hadPlanRevision: false, hadPlannedFor: false } },
      },
    });
    expect(await recoverWorkout(userId, legacy, otherSelection.token)).toMatchObject({
      status: "rejected",
      reason: "conflict",
    });
    expect(await recoverWorkout(userId, legacy, first.token)).toMatchObject({
      status: "replayed",
    });
  });

  it.each(["revision", "date"])(
    "restricts partial provenance to the supplied %s",
    async (field) => {
      await movePlan();
      const operation = newOperation(false);
      if (field === "revision") operation.payload.planRevision = 0;
      else operation.payload.plannedFor = "2026-09-07";
      const preview = await previewWorkoutRecovery(userId, operation);
      expect(preview).toMatchObject({
        ok: true,
        candidates: [{ revision: 0, plannedFor: "2026-09-07" }],
      });
      if (preview.ok) expect(preview.candidates).toHaveLength(1);
    },
  );

  it.each([
    { planRevision: 9 },
    { plannedFor: "2026-09-06" },
    { planRevision: 0, plannedFor: "2026-09-08" },
  ])("refuses unmatched supplied provenance (%#)", async (overrides) => {
    await movePlan();
    const operation = structuredClone(original);
    Object.assign(operation.payload, overrides);
    expect(await previewWorkoutRecovery(userId, operation)).toMatchObject({
      ok: false,
      reason: "conflict",
    });
    expect((await sessionTree()).sessions).toEqual([]);
  });

  it("recovers from an archived current cycle only against a snapshot that was active", async () => {
    await movePlan({ archive: true });
    expect(
      await recoverWorkout(userId, original, (await candidate()).token),
    ).toMatchObject({ status: "applied" });
    expect(
      (await db.select().from(trainingCycles).where(eq(trainingCycles.id, cycleId)))[0]!
        .status,
    ).toBe("archived");
  });

  it("leaves legacy snapshots without canonical metadata unresolved", async () => {
    await movePlan({ legacyMetadata: true });
    expect(await previewWorkoutRecovery(userId, original)).toMatchObject({
      ok: false,
      reason: "conflict",
    });
    expect((await sessionTree()).ledger).toEqual([]);
  });

  it.each(["draft", "completed"] as const)(
    "does not broaden admission to a %s current cycle",
    async (status) => {
      await movePlan();
      await db
        .update(trainingCycles)
        .set({ status })
        .where(eq(trainingCycles.id, cycleId));
      expect(await previewWorkoutRecovery(userId, original)).toMatchObject({
        ok: false,
        reason: "conflict",
      });
    },
  );

  it("does not offer snapshots created only while the plan was a draft", async () => {
    await db
      .update(trainingCycles)
      .set({ status: "draft" })
      .where(eq(trainingCycles.id, cycleId));
    await db.transaction((tx) => captureCycleRevision(tx, userId, cycleId));
    await db
      .update(trainingCycles)
      .set({ status: "archived", revision: 1 })
      .where(eq(trainingCycles.id, cycleId));
    expect(await previewWorkoutRecovery(userId, original)).toMatchObject({
      ok: false,
      reason: "conflict",
    });
  });

  it("rejects an ad-hoc start and an original rest day", async () => {
    await movePlan();
    const adHoc = newOperation(false);
    adHoc.payload.cycleId = null;
    adHoc.payload.workoutDayId = null;
    adHoc.payload.exerciseLogs = [];
    expect(await previewWorkoutRecovery(userId, adHoc)).toMatchObject({
      ok: false,
      reason: "conflict",
    });
    const rest = structuredClone(original);
    rest.payload.workoutDayId = dayIds[1]!;
    rest.payload.plannedFor = "2026-09-08";
    rest.payload.exerciseLogs = [];
    expect(await previewWorkoutRecovery(userId, rest)).toMatchObject({
      ok: false,
      reason: "conflict",
    });
  });

  it("keeps ordinary admission for unchanged legacy baseline zero and first active revision after draft edits", async () => {
    const legacy = newOperation(false);
    expect(await previewWorkoutRecovery(userId, legacy)).toMatchObject({
      ok: false,
      reason: "conflict",
    });
    expect(await applyWorkoutOperation({ userId, operation: legacy })).toMatchObject({
      status: "applied",
    });
    await db
      .update(workoutSessions)
      .set({ status: "abandoned" })
      .where(eq(workoutSessions.id, legacy.entityId));
    await db
      .update(trainingCycles)
      .set({ revision: 4 })
      .where(eq(trainingCycles.id, cycleId));
    await db.transaction((tx) => captureCycleRevision(tx, userId, cycleId));
    const afterDraftEdits = newOperation(false);
    expect(
      await applyWorkoutOperation({ userId, operation: afterDraftEdits }),
    ).toMatchObject({ status: "applied" });
    expect(
      (
        await db
          .select()
          .from(workoutSessions)
          .where(eq(workoutSessions.id, afterDraftEdits.entityId))
      )[0],
    ).toMatchObject({ originalPlanRevision: null, originalPlannedFor: null });
  });

  it("prevents a moved identity that was recovered and completed from starting twice", async () => {
    await movePlan();
    expect(
      await recoverWorkout(userId, original, (await candidate()).token),
    ).toMatchObject({ status: "applied" });
    await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "finish_session",
        entityId: original.entityId,
        payload: { completedAt: "2026-09-07T16:00:00Z" },
      },
    });
    const duplicate = newOperation();
    duplicate.payload.planRevision = 1;
    duplicate.payload.plannedFor = "2026-09-08";
    expect(await applyWorkoutOperation({ userId, operation: duplicate })).toMatchObject(
      { status: "rejected", reason: "conflict" },
    );
    expect(await previewWorkoutRecovery(userId, newOperation())).toMatchObject({
      ok: false,
      reason: "conflict",
    });
    expect((await sessionTree()).sessions).toHaveLength(1);
  });
});

describe("recovery ownership, signing and races", () => {
  it("rejects foreign ownership and tokens bound to another operation/entity/payload", async () => {
    await movePlan();
    const selected = await candidate();
    expect(await previewWorkoutRecovery(otherId, original)).toMatchObject({
      ok: false,
      reason: "not_found",
    });
    expect(await recoverWorkout(otherId, original, selected.token)).toMatchObject({
      status: "rejected",
    });
    for (const changed of [
      { ...original, operationId: uuidv7() },
      { ...original, entityId: uuidv7() },
      { ...original, payload: { ...original.payload, notes: "Different payload" } },
    ])
      expect(await recoverWorkout(userId, changed, selected.token)).toMatchObject({
        status: "rejected",
        reason: "conflict",
      });
    expect((await sessionTree()).ledger).toEqual([]);
  });

  it("rejects a tampered signature and expiry before applying anything", async () => {
    await movePlan();
    const selected = await candidate();
    const [body, signature] = selected.token.split(".");
    expect(
      await recoverWorkout(
        userId,
        original,
        `${body}.${signature![0] === "A" ? "B" : "A"}${signature!.slice(1)}`,
      ),
    ).toMatchObject({ status: "rejected", reason: "conflict" });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + RECOVERY_TOKEN_LIFETIME_MS + 1);
    expect(await recoverWorkout(userId, original, selected.token)).toMatchObject({
      status: "rejected",
      reason: "conflict",
    });
    expect((await sessionTree()).ledger).toEqual([]);
  });

  it("allows an exact committed replay after token expiry but rejects changed recovery payloads", async () => {
    await movePlan();
    const selected = await candidate();
    const first = await recoverWorkout(userId, original, selected.token);
    if (first.status !== "applied") throw new Error("Expected a recovery");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + RECOVERY_TOKEN_LIFETIME_MS + 1);
    expect(await recoverWorkout(userId, original, selected.token)).toEqual({
      status: "replayed",
      result: first.result,
    });
    expect(await previewWorkoutRecovery(userId, original)).toEqual({
      ok: true,
      candidates: [],
      alreadyApplied: first.result,
    });
    expect(
      await recoverWorkout(userId, { ...original, entityId: uuidv7() }, selected.token),
    ).toMatchObject({ status: "rejected", reason: "conflict" });
    expect(
      await recoverWorkout(
        userId,
        { ...original, payload: { ...original.payload, notes: "Changed retry" } },
        selected.token,
      ),
    ).toMatchObject({ status: "rejected", reason: "conflict" });
    expect((await sessionTree()).sessions).toHaveLength(1);
  });

  it("checks ledger ownership and operation kind without changing ordinary replay behavior", async () => {
    await movePlan();
    const selected = await candidate();
    await db.insert(clientOperations).values({
      operationId: original.operationId,
      userId: otherId,
      kind: "start_session",
      entityId: original.entityId,
      payloadHash: "a".repeat(64),
      result: {
        kind: "start_session",
        entityId: original.entityId,
        appliedAt: new Date().toISOString(),
        detail: {},
      },
    });
    expect(await recoverWorkout(userId, original, selected.token)).toMatchObject({
      status: "rejected",
      reason: "not_found",
    });
    await db
      .update(clientOperations)
      .set({ userId, kind: "finish_session" })
      .where(eq(clientOperations.operationId, original.operationId));
    expect(await recoverWorkout(userId, original, selected.token)).toMatchObject({
      status: "rejected",
      reason: "conflict",
    });
  });

  it.each(["set-count", "exercise-id", "position", "duplicate-set-id"])(
    "rejects changed original shape: %s",
    async (change) => {
      await movePlan();
      const changed = structuredClone(original);
      const log = changed.payload.exerciseLogs[0]!;
      if (change === "set-count") log.setLogs.pop();
      if (change === "exercise-id") log.exerciseId = exerciseIds[1]!;
      if (change === "position") log.position = 5;
      if (change === "duplicate-set-id") log.setLogs[1]!.id = log.setLogs[0]!.id;
      expect(await previewWorkoutRecovery(userId, changed)).toMatchObject({
        ok: false,
        reason: "conflict",
      });
      expect((await sessionTree()).sessions).toEqual([]);
    },
  );

  it.each([
    "deleted-plan-row",
    "changed-canonical",
    "retired-canonical",
    "reparented-plan-row",
  ])("keeps incompatible original evidence unresolved: %s", async (change) => {
    await movePlan();
    const selected = await candidate();
    if (change === "deleted-plan-row")
      await db.delete(plannedExercises).where(eq(plannedExercises.id, plannedIds[0]!));
    if (change === "changed-canonical")
      await db
        .update(exercises)
        .set({ laterality: "unilateral" })
        .where(eq(exercises.id, exerciseIds[0]!));
    if (change === "retired-canonical")
      await db
        .update(exercises)
        .set({ active: false })
        .where(eq(exercises.id, exerciseIds[0]!));
    if (change === "reparented-plan-row")
      await db
        .update(plannedExercises)
        .set({ workoutDayId: dayIds[2]! })
        .where(eq(plannedExercises.id, plannedIds[0]!));
    expect(await recoverWorkout(userId, original, selected.token)).toMatchObject({
      status: "rejected",
      reason: "conflict",
    });
    expect((await sessionTree()).ledger).toEqual([]);
  });

  it("leaves another active session untouched and succeeds after it is normally resolved", async () => {
    await movePlan();
    const selected = await candidate();
    const activeId = uuidv7();
    await db.insert(workoutSessions).values({ id: activeId, userId, status: "active" });
    expect(await recoverWorkout(userId, original, selected.token)).toMatchObject({
      status: "rejected",
      reason: "conflict",
    });
    expect((await sessionTree()).sessions).toMatchObject([
      { id: activeId, status: "active" },
    ]);
    expect(
      await applyWorkoutOperation({
        userId,
        operation: {
          operationId: uuidv7(),
          kind: "abandon_session",
          entityId: activeId,
          payload: { completedAt: new Date().toISOString() },
        },
      }),
    ).toMatchObject({ status: "applied" });
    expect(await recoverWorkout(userId, original, selected.token)).toMatchObject({
      status: "applied",
    });
  });

  it("serializes simultaneous identical confirmations into one session tree and ledger result", async () => {
    await movePlan();
    const selected = await candidate();
    const results = await Promise.all([
      recoverWorkout(userId, original, selected.token),
      recoverWorkout(userId, original, selected.token),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([
      "applied",
      "replayed",
    ]);
    const tree = await sessionTree();
    expect(tree.sessions).toHaveLength(1);
    expect(tree.exercises).toHaveLength(2);
    expect(tree.sets).toHaveLength(6);
    expect(tree.ledger).toHaveLength(1);
  });

  it("serializes recovery and a current-plan start without finalizing either session automatically", async () => {
    await movePlan();
    const selected = await candidate();
    const current = newOperation();
    current.payload.planRevision = 1;
    current.payload.plannedFor = "2026-09-08";
    const results = await Promise.all([
      recoverWorkout(userId, original, selected.token),
      applyWorkoutOperation({ userId, operation: current }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([
      "applied",
      "rejected",
    ]);
    const tree = await sessionTree();
    expect(tree.sessions).toHaveLength(1);
    expect(tree.sessions[0]!.status).toBe("active");
    expect(tree.ledger).toHaveLength(1);
  });
});

/**
 * One frozen slot of the original day, as the device would have kept it.
 *
 * Only the fields the server re-checks against the preserved plan matter here;
 * the rest is what a real materialization carries so the shape stays honest.
 */
function frozenOriginalSlot(index: number, exerciseLogId: string | null) {
  return {
    id: plannedIds[index]!,
    exerciseId: exerciseIds[index]!,
    exerciseLogId,
    laterality: null,
    name: index === 0 ? "Original assisted pull" : "Original press",
    modality: index === 0 ? "bodyweight" : "strength",
    position: index,
    groupId: null,
    groupPosition: null,
    sets: 3,
    plannedSets: null,
    repMin: 8,
    repMax: 12,
    targetLoadKg: index === 1 ? "50.00" : null,
    targetRir: null,
    targetRpe: null,
    targetDurationSeconds: null,
    targetDistanceM: null,
    targetAssistedLoadKg: index === 0 ? "30.00" : null,
    restSeconds: null,
    progressionStrategy: "double_progression",
    note: null,
    workingSets: [1, 2, 3].map((setNumber) => ({ setNumber, sides: ["both"] })),
  };
}

/**
 * The original day as an accepted shorter workout: the first exercise kept, the
 * second deferred, and the server's own proof of the plan both were chosen
 * against.
 *
 * The intent is filled in from a real run of the selector rather than written
 * by hand, because the point of the case is that the server's rerun agrees —
 * hard-coding the answer here would let the two drift and still pass.
 */
function shorterOriginal(budgetMinutes = 5): StartSessionOperation {
  const keptLogId = uuidv7();
  const facts = {
    version: 1 as const,
    userId,
    cycleId,
    workoutDayId: dayIds[0]!,
    planRevision: 0,
    plannedFor: "2026-09-07",
    selectorVersion: 1 as const,
    protectionPolicyVersion: 1 as const,
    durationEstimatorVersion: 1 as const,
    groups: [],
    slots: [
      {
        id: plannedIds[0]!,
        exerciseId: exerciseIds[0]!,
        position: 0,
        groupId: null,
        patternBucket: "pull" as const,
      },
      {
        id: plannedIds[1]!,
        exerciseId: exerciseIds[1]!,
        position: 1,
        groupId: null,
        patternBucket: "core" as const,
      },
    ],
  };

  const context = {
    version: 2 as const,
    cycleId,
    workoutDayId: dayIds[0]!,
    planRevision: 0,
    plannedFor: "2026-09-07",
    name: "Original upper day",
    groups: [],
    baseSlots: [frozenOriginalSlot(0, keptLogId), frozenOriginalSlot(1, null)],
    acceptedSlotIds: [plannedIds[0]!],
    timeBudget: {
      budgetMinutes,
      selectorVersion: 1 as const,
      protectionPolicyVersion: 1 as const,
      durationEstimatorVersion: 1 as const,
      proof: signPreparationProof(facts),
      baseEstimatedMinutes: 0,
      acceptedEstimatedMinutes: 0,
      retainedUnitIds: [plannedIds[0]!],
      deferredUnitIds: [plannedIds[1]!],
    },
  } as SessionStartContextV2;

  const selection = selectTimeBudgetVariant(timeBudgetInputFromContext(context, facts));
  if (selection.status !== "variant")
    throw new Error(`expected a shorter version, got ${selection.status}`);
  context.timeBudget = {
    ...context.timeBudget,
    baseEstimatedMinutes: selection.baseEstimatedMinutes,
    acceptedEstimatedMinutes: selection.acceptedEstimatedMinutes,
    retainedUnitIds: selection.retainedUnitIds,
    deferredUnitIds: selection.deferredUnitIds,
  };

  return workoutOperationSchema.options[0].parse({
    operationId: uuidv7(),
    kind: "start_session",
    entityId: uuidv7(),
    payload: {
      cycleId,
      workoutDayId: dayIds[0],
      startedAt: "2026-09-07T15:00:00Z",
      timezone: "America/Chicago",
      planRevision: 0,
      plannedFor: "2026-09-07",
      startContext: context,
      exerciseLogs: [
        {
          id: keptLogId,
          plannedExerciseId: plannedIds[0],
          exerciseId: exerciseIds[0],
          position: 0,
          setLogs: [1, 2, 3].map((setNumber) => ({ id: uuidv7(), setNumber })),
          targetSnapshot: {
            version: 1,
            exerciseId: exerciseIds[0],
            plannedExerciseId: plannedIds[0],
            modality: "bodyweight",
            manual: false,
            reason: null,
            previousSessionId: null,
            sets: [1, 2, 3].map((setNumber) => ({
              setNumber,
              side: "both",
              isWarmup: false,
              values: {
                loadKg: null,
                addedLoadKg: null,
                assistedLoadKg: 30,
                reps: 12,
                durationSeconds: null,
                distanceM: null,
                speedKmh: null,
                inclinePct: null,
                rir: null,
                rpe: null,
              },
              // A field with no value carries no provenance either.
              sources: {
                loadKg: "unknown",
                addedLoadKg: "unknown",
                assistedLoadKg: "plan",
                reps: "plan",
                durationSeconds: "unknown",
                distanceM: "unknown",
                speedKmh: "unknown",
                inclinePct: "unknown",
                rir: "unknown",
                rpe: "unknown",
              },
            })),
          },
        },
      ],
    },
  });
}

describe("a shorter workout recovered after the plan moved", () => {
  it("is still verifiable, because the proof was never time-limited", async () => {
    const operation = shorterOriginal();
    await movePlan();

    // The plan has moved on, so this start can only be applied against the
    // revision it was made under. The proof states that revision and carries no
    // expiry, which is what lets a workout performed offline still be admitted.
    const selected = await candidate(operation, 0);
    expect(await recoverWorkout(userId, operation, selected.token)).toMatchObject({
      status: "applied",
      result: { kind: "start_session", entityId: operation.entityId },
    });

    const tree = await sessionTree();
    // Only the accepted work was written, and the reason the rest is missing
    // survived the recovery rather than being flattened into an ordinary start.
    expect(tree.exercises).toHaveLength(1);
    expect(tree.sessions[0]?.startContext?.version).toBe(2);
    expect(tree.sessions[0]?.startContext?.baseSlots).toHaveLength(2);
    expect(
      tree.sessions[0]?.startContext?.version === 2
        ? tree.sessions[0]?.startContext.timeBudget.deferredUnitIds
        : null,
    ).toEqual([plannedIds[1]]);
  });

  it("is refused, and stays queued, when a kept slot disagrees with that plan", async () => {
    const operation = shorterOriginal();
    const context = operation.payload.startContext;
    if (context?.version !== 2) throw new Error("the fixture carries no time budget");
    // Fewer reps on retained work would have made a longer day fit the budget.
    // A preserved plan is judged exactly as the live one is, so no revision can
    // match this — and the answer is "keep it queued", never a silent repair.
    context.baseSlots[0]!.repMax = 6;
    await movePlan();

    const preview = await previewWorkoutRecovery(userId, operation);

    expect(preview.ok).toBe(false);
    expect((await sessionTree()).sessions).toHaveLength(0);
  });
});
