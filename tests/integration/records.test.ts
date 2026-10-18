import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import { estimated1rms, personalRecords, users } from "@/server/db/schema";
import type { WorkoutOperation } from "@/lib/workouts/operations";
import { refreshSessionRecords } from "@/server/services/records";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import {
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import {
  buildStartSession,
  plannedForDay,
  resetWorkouts,
  seedPlan,
  type SeededPlan,
  type SeededPlannedExercise,
} from "../fixtures/workout-plan";

/**
 * Records and estimated one-rep maxes, written by finishing a workout.
 *
 * Driven entirely through the operation appliers, because that is the only way
 * records are ever written: the service is called inside the transaction that
 * closes the session, so a test that called it directly would prove the
 * arithmetic and not the wiring. The one direct call is the idempotence case,
 * which has to run the service a second time over a session that is already
 * finished.
 *
 * The fixture catalog walks its modalities in threes, so the first exercise of
 * a training day is the strength one and the third is the isometric hold — the
 * loaded categories and `longest_duration` come from one session each.
 */

let catalog: SeededCatalog;
let plan: SeededPlan;
let userId: string;

beforeEach(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  userId = uuidv7();
  await db
    .insert(users)
    .values({ id: userId, username: "records-1", displayName: "Lifter" });

  plan = await seedPlan({ userId, catalog });
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

async function apply(operation: WorkoutOperation): Promise<void> {
  const outcome = await applyWorkoutOperation({ userId, operation });
  if (outcome.status === "rejected") {
    throw new Error(`${operation.kind} rejected: ${outcome.message}`);
  }
}

/** The strength exercise of a training day: the first planned one. */
function strengthOn(dayOffset: number): SeededPlannedExercise {
  const planned = plannedForDay(plan, dayOffset)[0];
  if (!planned || planned.modality !== "strength") {
    throw new Error(`fixture day ${dayOffset} does not open with a strength exercise`);
  }
  return planned;
}

/** The isometric hold of a training day: the third planned one. */
function isometricOn(dayOffset: number): SeededPlannedExercise {
  const planned = plannedForDay(plan, dayOffset)[2];
  if (!planned || planned.modality !== "isometric") {
    throw new Error(`fixture day ${dayOffset} has no isometric exercise`);
  }
  return planned;
}

type FinishedSession = {
  sessionId: string;
  finish: WorkoutOperation;
  /** Set-log ids of one planned exercise, in set order. */
  setIdsFor: (planned: SeededPlannedExercise) => string[];
};

/**
 * One finished session of day 0: the strength exercise at `loadKg` for the
 * given reps, the hold for the given seconds, everything else left untouched.
 */
async function performDayZero(input: {
  startedAt: string;
  loadKg: number;
  reps: number[];
  seconds: number[];
}): Promise<FinishedSession> {
  const start = buildStartSession({
    plan,
    dayOffset: 0,
    startedAt: input.startedAt,
    repeat: true,
  });
  await apply(start);

  const startedAt = new Date(input.startedAt).getTime();
  const logFor = (planned: SeededPlannedExercise) => {
    const log = start.payload.exerciseLogs.find(
      (candidate) => candidate.plannedExerciseId === planned.id,
    );
    if (!log) throw new Error("fixture produced no log for that planned exercise");
    return log;
  };

  const strengthLog = logFor(strengthOn(0));
  for (const [index, set] of strengthLog.setLogs.entries()) {
    const reps = input.reps[index];
    if (reps === undefined) continue;
    await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: set.id,
      payload: {
        completedAt: new Date(startedAt + (index + 1) * 60_000).toISOString(),
        loadKg: input.loadKg,
        reps,
      },
    });
  }

  const holdLog = logFor(isometricOn(0));
  for (const [index, set] of holdLog.setLogs.entries()) {
    const seconds = input.seconds[index];
    if (seconds === undefined) continue;
    await apply({
      operationId: uuidv7(),
      kind: "complete_set",
      entityId: set.id,
      payload: {
        completedAt: new Date(startedAt + (index + 10) * 60_000).toISOString(),
        durationSeconds: seconds,
      },
    });
  }

  const finish: WorkoutOperation = {
    operationId: uuidv7(),
    kind: "finish_session",
    entityId: start.entityId,
    payload: { completedAt: new Date(startedAt + 3_600_000).toISOString() },
  };
  await apply(finish);

  return {
    sessionId: start.entityId,
    finish,
    setIdsFor: (planned) => logFor(planned).setLogs.map((set) => set.id),
  };
}

/** Every record of one exercise, by category. */
async function recordsOf(
  exerciseId: string,
): Promise<
  Map<
    string,
    { value: string; secondaryValue: string | null; setLogId: string; achievedAt: Date }
  >
> {
  const rows = await db
    .select({
      category: personalRecords.category,
      value: personalRecords.value,
      secondaryValue: personalRecords.secondaryValue,
      setLogId: personalRecords.setLogId,
      achievedAt: personalRecords.achievedAt,
    })
    .from(personalRecords)
    .where(
      and(
        eq(personalRecords.userId, userId),
        eq(personalRecords.exerciseId, exerciseId),
      ),
    );

  return new Map(rows.map((row) => [row.category, { ...row }]));
}

async function estimatesOf(
  exerciseId: string,
): Promise<{ setLogId: string; formula: string; valueKg: string }[]> {
  return db
    .select({
      setLogId: estimated1rms.setLogId,
      formula: estimated1rms.formula,
      valueKg: estimated1rms.valueKg,
    })
    .from(estimated1rms)
    .where(
      and(eq(estimated1rms.userId, userId), eq(estimated1rms.exerciseId, exerciseId)),
    )
    .orderBy(asc(estimated1rms.valueKg));
}

/** Every record row of the user, as a comparable snapshot including its id. */
async function allRecordRows(): Promise<Record<string, unknown>[]> {
  return db
    .select()
    .from(personalRecords)
    .where(eq(personalRecords.userId, userId))
    .orderBy(asc(personalRecords.exerciseId), asc(personalRecords.category));
}

describe("finishing a workout", () => {
  it("writes an estimate per loaded set and a record per category", async () => {
    const strength = strengthOn(0);
    const hold = isometricOn(0);

    // 60 kg × 10, 8, 6. Epley: 60 × (1 + 10/30) = 80, then 76 and 72.
    const session = await performDayZero({
      startedAt: "2026-08-25T17:00:00Z",
      loadKg: 60,
      reps: [10, 8, 6],
      seconds: [45, 60, 30],
    });

    const estimates = await estimatesOf(strength.exerciseId);
    expect(estimates.map((row) => row.valueKg)).toEqual(["72.00", "76.00", "80.00"]);
    expect(new Set(estimates.map((row) => row.formula))).toEqual(new Set(["epley"]));

    const strengthSets = session.setIdsFor(strength);
    const records = await recordsOf(strength.exerciseId);

    expect([...records.keys()].sort()).toEqual([
      "highest_e1rm",
      "highest_load",
      "most_reps_at_load",
    ]);
    // Every set was at the same load, so the earliest holds the load record.
    expect(records.get("highest_load")).toMatchObject({
      value: "60.00",
      secondaryValue: null,
      setLogId: strengthSets[0],
    });
    expect(records.get("highest_e1rm")).toMatchObject({
      value: "80.00",
      setLogId: strengthSets[0],
    });
    expect(records.get("most_reps_at_load")).toMatchObject({
      value: "10.00",
      secondaryValue: "60.00",
      setLogId: strengthSets[0],
    });
    // The instant the set was ticked, not when the workout was closed.
    expect(records.get("highest_load")?.achievedAt).toEqual(
      new Date("2026-08-25T17:01:00Z"),
    );

    const holdSets = session.setIdsFor(hold);
    const holdRecords = await recordsOf(hold.exerciseId);

    // A hold sets one category, from its longest set — and no loaded ones.
    expect([...holdRecords.keys()]).toEqual(["longest_duration"]);
    expect(holdRecords.get("longest_duration")).toMatchObject({
      value: "60.00",
      secondaryValue: null,
      setLogId: holdSets[1],
    });
    expect(await estimatesOf(hold.exerciseId)).toEqual([]);
  });

  it("replaces a beaten record and keeps every estimate ever written", async () => {
    const strength = strengthOn(0);
    const hold = isometricOn(0);

    await performDayZero({
      startedAt: "2026-08-25T17:00:00Z",
      loadKg: 60,
      reps: [10, 8, 6],
      seconds: [45, 60, 30],
    });

    // Heavier for fewer reps: 65 × (1 + 8/30) = 82.333… → 82.3.
    const second = await performDayZero({
      startedAt: "2026-08-27T17:00:00Z",
      loadKg: 65,
      reps: [8, 8, 8],
      seconds: [50, 50, 50],
    });

    const secondSets = second.setIdsFor(strength);
    const records = await recordsOf(strength.exerciseId);

    expect(records.get("highest_load")).toMatchObject({
      value: "65.00",
      setLogId: secondSets[0],
    });
    expect(records.get("highest_e1rm")).toMatchObject({
      value: "82.30",
      setLogId: secondSets[0],
    });
    // The rep record follows the load: eight at 65 kg beats ten at 60 kg.
    expect(records.get("most_reps_at_load")).toMatchObject({
      value: "8.00",
      secondaryValue: "65.00",
      setLogId: secondSets[0],
    });

    // Six sets logged, six estimates: the superseded ones are history, not a
    // record, and nothing prunes them when the record moves on.
    expect(await estimatesOf(strength.exerciseId)).toHaveLength(6);

    // Fifty seconds does not beat sixty, so the first session keeps the hold.
    const holdRecords = await recordsOf(hold.exerciseId);
    expect(holdRecords.get("longest_duration")).toMatchObject({ value: "60.00" });
    expect(holdRecords.get("longest_duration")?.achievedAt).toEqual(
      new Date("2026-08-25T17:11:00Z"),
    );
  });

  it("changes nothing when the finish is replayed or the service re-run", async () => {
    const strength = strengthOn(0);
    const session = await performDayZero({
      startedAt: "2026-08-25T17:00:00Z",
      loadKg: 60,
      reps: [10, 8, 6],
      seconds: [45, 60, 30],
    });

    const before = await allRecordRows();
    const estimatesBefore = await estimatesOf(strength.exerciseId);

    // The queue redelivering the same operation is answered from the ledger.
    const replay = await applyWorkoutOperation({ userId, operation: session.finish });
    expect(replay.status).toBe("replayed");

    // And the service itself, run again over a session that already has its
    // records: a tie does not beat, so no row is rewritten.
    const counts = await db.transaction((tx) =>
      refreshSessionRecords(tx, userId, session.sessionId),
    );
    expect(counts).toEqual({ e1rmsInserted: 0, recordsUpserted: 0 });

    expect(await allRecordRows()).toEqual(before);
    expect(await estimatesOf(strength.exerciseId)).toEqual(estimatesBefore);
  });

  it("fills in a session whose records were never written", async () => {
    const strength = strengthOn(0);
    const session = await performDayZero({
      startedAt: "2026-08-25T17:00:00Z",
      loadKg: 60,
      reps: [10, 8, 6],
      seconds: [45, 60, 30],
    });

    const expected = await allRecordRows();

    // A workout logged before records existed: the rows are gone, the sets are
    // not. This is what `pnpm db:backfill-records` walks, one session per
    // transaction, and it calls exactly this.
    await db.delete(personalRecords).where(eq(personalRecords.userId, userId));
    await db.delete(estimated1rms).where(eq(estimated1rms.userId, userId));

    const counts = await db.transaction((tx) =>
      refreshSessionRecords(tx, userId, session.sessionId),
    );

    // Three loaded sets estimated; four records: three loaded plus the hold.
    expect(counts).toEqual({ e1rmsInserted: 3, recordsUpserted: 4 });
    expect(await estimatesOf(strength.exerciseId)).toHaveLength(3);

    const refilled = await allRecordRows();
    expect(refilled.map((row) => ({ ...row, id: null, createdAt: null }))).toEqual(
      expected.map((row) => ({ ...row, id: null, createdAt: null })),
    );
  });

  it("writes nothing for another user's session", async () => {
    const session = await performDayZero({
      startedAt: "2026-08-25T17:00:00Z",
      loadKg: 60,
      reps: [10, 8, 6],
      seconds: [45, 60, 30],
    });

    const stranger = uuidv7();
    await db
      .insert(users)
      .values({ id: stranger, username: "records-2", displayName: "Other Lifter" });

    const counts = await db.transaction((tx) =>
      refreshSessionRecords(tx, stranger, session.sessionId),
    );

    expect(counts).toEqual({ e1rmsInserted: 0, recordsUpserted: 0 });
    expect(
      await db
        .select({ id: personalRecords.id })
        .from(personalRecords)
        .where(eq(personalRecords.userId, stranger)),
    ).toEqual([]);
  });
});
