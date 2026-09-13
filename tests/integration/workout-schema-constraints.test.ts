import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import { isUniqueViolation } from "@/server/db/errors";
import { OPERATION_KINDS } from "@/lib/workouts/operations";
import {
  clientOperations,
  dailyCheckins,
  bodyweightEntries,
  exerciseLogs,
  exercises,
  personalRecords,
  setLogs,
  trainingCycles,
  users,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import {
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import { addDays, resetWorkouts, seedPlan } from "../fixtures/workout-plan";

/**
 * What the tables refuse to store.
 *
 * These are the guards no amount of careful application code replaces. "One
 * active cycle per user" and "one active session per user" are checked by the
 * appliers too, but that check races under READ COMMITTED — two concurrent
 * requests both read "none active" and both write. The partial unique indexes
 * are the arbiter, so they are asserted here by inserts that must fail rather
 * than assumed from the migration having applied.
 *
 * The delete rules matter for the same reason: history is not supposed to be
 * erasable by removing the exercise it referenced.
 */

/** Postgres SQLSTATE for a foreign-key violation. */
const FOREIGN_KEY_VIOLATION = "23503";

function hasSqlState(error: unknown, code: string): boolean {
  for (let current = error, depth = 0; depth < 5; depth += 1) {
    if (typeof current !== "object" || current === null) return false;
    if ((current as { code?: unknown }).code === code) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

let catalog: SeededCatalog;
let userId: string;
let otherUserId: string;

function exerciseHistorySnapshots(exerciseId: string) {
  const index = catalog.idByIndex.indexOf(exerciseId);
  const spec = catalog.specByIndex[index];
  if (!spec) throw new Error("fixture produced an unknown exercise");

  return {
    exerciseNameSnapshot: spec.name,
    exerciseSlugSnapshot: spec.slug,
    exerciseModalitySnapshot: spec.modality,
    exerciseLateralitySnapshot: spec.laterality,
  } as const;
}

beforeEach(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  userId = uuidv7();
  otherUserId = uuidv7();
  await db.insert(users).values([
    { id: userId, username: "workout-schema-constrain-1", displayName: "Lifter" },
    {
      id: otherUserId,
      username: "workout-schema-constrain-2",
      displayName: "Other Lifter",
    },
  ]);
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

async function insertCycle(input: {
  userId: string;
  status: "draft" | "active" | "completed" | "archived";
  startsOn?: string;
}): Promise<string> {
  const id = uuidv7();
  const startsOn = input.startsOn ?? "2026-08-24";
  await db.insert(trainingCycles).values({
    id,
    userId: input.userId,
    status: input.status,
    startsOn,
    endsOn: addDays(startsOn, 13),
  });
  return id;
}

async function insertSession(input: {
  userId: string;
  status: "active" | "completed" | "abandoned";
}): Promise<string> {
  const id = uuidv7();
  await db
    .insert(workoutSessions)
    .values({ id, userId: input.userId, status: input.status });
  return id;
}

describe("one active training cycle per user", () => {
  it("refuses a second active cycle for the same user", async () => {
    await insertCycle({ userId, status: "active" });

    await expect(
      insertCycle({ userId, status: "active", startsOn: "2026-09-07" }),
    ).rejects.toSatisfy(isUniqueViolation);

    const rows = await db
      .select({ id: trainingCycles.id })
      .from(trainingCycles)
      .where(eq(trainingCycles.userId, userId));
    expect(rows).toHaveLength(1);
  });

  it("allows any number of cycles in every other status", async () => {
    await insertCycle({ userId, status: "active" });
    await insertCycle({ userId, status: "draft" });
    await insertCycle({ userId, status: "draft" });
    await insertCycle({ userId, status: "completed" });
    await insertCycle({ userId, status: "completed" });
    await insertCycle({ userId, status: "archived" });

    const rows = await db
      .select({ id: trainingCycles.id })
      .from(trainingCycles)
      .where(eq(trainingCycles.userId, userId));
    // A non-partial unique index would have rejected the second draft.
    expect(rows).toHaveLength(6);
  });

  it("constrains each user separately", async () => {
    await insertCycle({ userId, status: "active" });
    await expect(
      insertCycle({ userId: otherUserId, status: "active" }),
    ).resolves.toBeTypeOf("string");
  });
});

describe("one active workout session per user", () => {
  it("refuses a second active session for the same user", async () => {
    await insertSession({ userId, status: "active" });

    await expect(insertSession({ userId, status: "active" })).rejects.toSatisfy(
      isUniqueViolation,
    );
  });

  it("allows a new active session once the previous one is finished", async () => {
    const first = await insertSession({ userId, status: "active" });

    await db
      .update(workoutSessions)
      .set({ status: "completed", completedAt: new Date() })
      .where(eq(workoutSessions.id, first));

    await expect(insertSession({ userId, status: "active" })).resolves.toBeTypeOf(
      "string",
    );
  });

  it("allows many completed and abandoned sessions", async () => {
    await insertSession({ userId, status: "completed" });
    await insertSession({ userId, status: "completed" });
    await insertSession({ userId, status: "abandoned" });
    await insertSession({ userId, status: "abandoned" });

    const rows = await db
      .select({ id: workoutSessions.id })
      .from(workoutSessions)
      .where(eq(workoutSessions.userId, userId));
    expect(rows).toHaveLength(4);
  });
});

describe("plan structure", () => {
  it("refuses two workout days at the same offset in one cycle", async () => {
    const cycleId = await insertCycle({ userId, status: "draft" });
    await db.insert(workoutDays).values({ cycleId, dayOffset: 3 });

    await expect(
      db.insert(workoutDays).values({ cycleId, dayOffset: 3 }),
    ).rejects.toSatisfy(isUniqueViolation);
  });

  it("refuses a plan draft reference that does not exist", async () => {
    // The foreign key is the point: a plain uuid column would accept this and
    // the dangling reference would only surface when something tried to read
    // the draft.
    await expect(
      db.insert(trainingCycles).values({
        userId,
        status: "draft",
        startsOn: "2026-08-24",
        endsOn: "2026-09-06",
        planDraftId: uuidv7(),
      }),
    ).rejects.toSatisfy((error: unknown) => hasSqlState(error, FOREIGN_KEY_VIOLATION));
  });
});

describe("log integrity", () => {
  it("captures canonical metadata for legacy insert and substitution writers", async () => {
    const sessionId = await insertSession({ userId, status: "active" });
    const firstId = catalog.idByIndex[0]!;
    const secondId = catalog.idByIndex[1]!;
    const first = catalog.specByIndex[0]!;
    const second = catalog.specByIndex[1]!;
    const logId = uuidv7();

    await db.execute(sql`
      insert into exercise_logs (id, session_id, exercise_id, position)
      values (${logId}::uuid, ${sessionId}::uuid, ${firstId}::uuid, 0)
    `);

    let [row] = await db.select().from(exerciseLogs).where(eq(exerciseLogs.id, logId));
    expect(row).toMatchObject({
      exerciseNameSnapshot: first.name,
      exerciseSlugSnapshot: first.slug,
      exerciseModalitySnapshot: first.modality,
      exerciseLateralitySnapshot: first.laterality,
    });

    await db.execute(sql`
      update exercise_logs set exercise_id = ${secondId}::uuid where id = ${logId}::uuid
    `);
    [row] = await db.select().from(exerciseLogs).where(eq(exerciseLogs.id, logId));
    expect(row).toMatchObject({
      exerciseNameSnapshot: second.name,
      exerciseSlugSnapshot: second.slug,
      exerciseModalitySnapshot: second.modality,
      exerciseLateralitySnapshot: second.laterality,
    });
  });

  it("refuses to delete an exercise that a log references", async () => {
    const plan = await seedPlan({ userId, catalog });
    const sessionId = await insertSession({ userId, status: "completed" });
    const planned = plan.planned[0];
    if (!planned) throw new Error("fixture produced no planned exercises");

    await db.insert(exerciseLogs).values({
      sessionId,
      plannedExerciseId: planned.id,
      exerciseId: planned.exerciseId,
      position: 0,
      ...exerciseHistorySnapshots(planned.exerciseId),
    });

    // History is not erasable by deleting the catalog row underneath it.
    await expect(
      db.delete(exercises).where(eq(exercises.id, planned.exerciseId)),
    ).rejects.toSatisfy((error: unknown) => hasSqlState(error, FOREIGN_KEY_VIOLATION));
  });

  it("removes a session's logs and sets with it", async () => {
    const plan = await seedPlan({ userId, catalog });
    const sessionId = await insertSession({ userId, status: "active" });
    const planned = plan.planned[0];
    if (!planned) throw new Error("fixture produced no planned exercises");

    const exerciseLogId = uuidv7();
    await db.insert(exerciseLogs).values({
      id: exerciseLogId,
      sessionId,
      exerciseId: planned.exerciseId,
      position: 0,
      ...exerciseHistorySnapshots(planned.exerciseId),
    });
    await db.insert(setLogs).values({ exerciseLogId, setNumber: 1 });

    await db.delete(workoutSessions).where(eq(workoutSessions.id, sessionId));

    expect(
      await db
        .select({ id: exerciseLogs.id })
        .from(exerciseLogs)
        .where(eq(exerciseLogs.id, exerciseLogId)),
    ).toHaveLength(0);
    expect(
      await db
        .select({ id: setLogs.id })
        .from(setLogs)
        .where(eq(setLogs.exerciseLogId, exerciseLogId)),
    ).toHaveLength(0);
  });

  it("keeps a planned exercise's own log when the plan row is removed", async () => {
    const plan = await seedPlan({ userId, catalog });
    const sessionId = await insertSession({ userId, status: "completed" });
    const planned = plan.planned[0];
    if (!planned) throw new Error("fixture produced no planned exercises");

    const exerciseLogId = uuidv7();
    await db.insert(exerciseLogs).values({
      id: exerciseLogId,
      sessionId,
      plannedExerciseId: planned.id,
      exerciseId: planned.exerciseId,
      position: 0,
      ...exerciseHistorySnapshots(planned.exerciseId),
    });

    // Editing a cycle must not delete the record of work already performed
    // against it, which is why this reference nulls rather than cascades.
    await db.delete(trainingCycles).where(eq(trainingCycles.id, plan.cycleId));

    const [row] = await db
      .select({
        id: exerciseLogs.id,
        plannedExerciseId: exerciseLogs.plannedExerciseId,
      })
      .from(exerciseLogs)
      .where(eq(exerciseLogs.id, exerciseLogId));

    expect(row?.id).toBe(exerciseLogId);
    expect(row?.plannedExerciseId).toBeNull();
  });
});

describe("once-a-day rows", () => {
  it("refuses two check-ins on the same date", async () => {
    await db.insert(dailyCheckins).values({ userId, date: "2026-08-25", energy: 4 });

    await expect(
      db.insert(dailyCheckins).values({ userId, date: "2026-08-25", energy: 2 }),
    ).rejects.toSatisfy(isUniqueViolation);
  });

  it("refuses two bodyweight entries on the same date", async () => {
    await db
      .insert(bodyweightEntries)
      .values({ userId, measuredOn: "2026-08-25", weightKg: "80.50" });

    await expect(
      db
        .insert(bodyweightEntries)
        .values({ userId, measuredOn: "2026-08-25", weightKg: "81.00" }),
    ).rejects.toSatisfy(isUniqueViolation);
  });
});

describe("the current best per exercise", () => {
  it("refuses a second record in the same category for one exercise", async () => {
    const plan = await seedPlan({ userId, catalog });
    const sessionId = await insertSession({ userId, status: "completed" });
    const planned = plan.planned[0];
    if (!planned) throw new Error("fixture produced no planned exercises");

    const exerciseLogId = uuidv7();
    await db.insert(exerciseLogs).values({
      id: exerciseLogId,
      sessionId,
      plannedExerciseId: planned.id,
      exerciseId: planned.exerciseId,
      position: 0,
      ...exerciseHistorySnapshots(planned.exerciseId),
    });

    const firstSetId = uuidv7();
    const secondSetId = uuidv7();
    await db.insert(setLogs).values([
      { id: firstSetId, exerciseLogId, setNumber: 1, completed: true, loadKg: "95.00" },
      {
        id: secondSetId,
        exerciseLogId,
        setNumber: 2,
        completed: true,
        loadKg: "100.00",
      },
    ]);

    const record = {
      userId,
      exerciseId: planned.exerciseId,
      category: "highest_load" as const,
      achievedAt: new Date(),
    };
    await db
      .insert(personalRecords)
      .values({ ...record, value: "95.00", setLogId: firstSetId });

    // A record row is the current best, not a log of every best. Beating it is
    // an update; two finishing workouts racing to insert must not both win and
    // leave the review choosing between two answers for one exercise.
    await expect(
      db
        .insert(personalRecords)
        .values({ ...record, value: "100.00", setLogId: secondSetId }),
    ).rejects.toSatisfy(isUniqueViolation);
  });
});

describe("the operation ledger", () => {
  it("refuses a second row for the same operation id", async () => {
    const operationId = uuidv7();
    await db.insert(clientOperations).values({
      operationId,
      userId,
      kind: "complete_set",
      entityId: uuidv7(),
      payloadHash: "hash",
    });

    // The primary key, not an application read, is what makes a replay safe.
    await expect(
      db.insert(clientOperations).values({
        operationId,
        userId,
        kind: "complete_set",
        entityId: uuidv7(),
        payloadHash: "other-hash",
      }),
    ).rejects.toSatisfy(isUniqueViolation);
  });
});

describe("enums as the database actually holds them", () => {
  it.for([
    ["client_operation_kind", [...OPERATION_KINDS]],
    ["workout_session_status", ["active", "completed", "abandoned"]],
    ["training_cycle_status", ["draft", "active", "completed", "archived"]],
    ["set_log_side", ["both", "left", "right"]],
    ["set_log_entry_unit", ["lb", "kg"]],
  ] as const)("matches the declared values for %s", async ([name, expected]) => {
    const rows = await db.execute<{ label: string }>(sql`
      select e.enumlabel as label
      from pg_enum e
      join pg_type t on t.oid = e.enumtypid
      where t.typname = ${name}
      order by e.enumsortorder
    `);

    // The unit suite pins the browser-bundled tuples against the Drizzle enums.
    // This closes the last link in the chain: a value added to the schema but
    // never migrated is a 500 on the first real operation of that kind, and
    // every hermetic test stays green.
    expect(rows.rows.map((row) => row.label)).toEqual([...expected]);
  });
});
