import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asc, eq, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  estimated1rms,
  exerciseLogs,
  exercises,
  personalRecords,
  setLogs,
  users,
  workoutSessions,
} from "@/server/db/schema";
import {
  refreshRecordsForSessions,
  refreshSessionRecords,
  type RefreshedRecords,
} from "@/server/services/records";
import {
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import { resetWorkouts } from "../fixtures/workout-plan";

/**
 * Refreshing many sessions at once against refreshing each in turn.
 *
 * The one-call refresh an import makes must leave exactly the rows that a
 * refresh after every written workout would. Each seeded history below is
 * refreshed both ways inside one transaction, each way under its own savepoint
 * that is rolled back afterwards, so both start from the same stored records
 * and see the same set ids and the same `now()`. Every column is compared
 * except `personal_records.id` and `estimated_1rms.id`: both are minted by the
 * insert that first creates the row, so no two refreshes share them.
 *
 * The histories carry what decides a record: ties across and within sessions,
 * warm-ups, unticked sets, sets with no timestamp of their own, loads whose sum
 * a float cannot hold exactly, the same exercise logged under different
 * modality snapshots, the same exercise twice in one session, records already
 * standing from earlier sessions, and values too large for the record columns.
 * The sessions are refreshed in a shuffled order, because that order, not the
 * calendar, is what breaks a tie.
 */

const SEEDS = 200;
const EXERCISES = 5;
const MODALITIES = [
  "strength",
  "bodyweight",
  "timed",
  "distance",
  "cardio",
  "isometric",
] as const;
const CHICAGO = "America/Chicago";

let catalog: SeededCatalog;

beforeAll(async () => {
  await resetWorkouts();
  await db.delete(users);
  await resetCatalog();
  catalog = await seedCatalog();
});

afterAll(async () => {
  await resetWorkouts();
  await db.delete(users);
  await resetCatalog();
  await pool.end();
});

/** Mulberry32: a small seeded generator, so a failing seed can be replayed. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Thrown to roll a savepoint back once its outcome has been read. */
class Rewind extends Error {}

type Outcome =
  | { threw: false; counts: RefreshedRecords; records: unknown[]; estimates: unknown[] }
  | { threw: true; code: string | undefined };

function sqlStateOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string") return code;
    current = current.cause;
  }
  return undefined;
}

async function storedRows(tx: Tx, userId: string) {
  const records = await tx
    .select({
      userId: personalRecords.userId,
      exerciseId: personalRecords.exerciseId,
      category: personalRecords.category,
      value: personalRecords.value,
      secondaryValue: personalRecords.secondaryValue,
      setLogId: personalRecords.setLogId,
      achievedAt: personalRecords.achievedAt,
      createdAt: personalRecords.createdAt,
    })
    .from(personalRecords)
    .where(eq(personalRecords.userId, userId))
    .orderBy(asc(personalRecords.exerciseId), asc(personalRecords.category));

  const estimates = await tx
    .select({
      userId: estimated1rms.userId,
      exerciseId: estimated1rms.exerciseId,
      setLogId: estimated1rms.setLogId,
      formula: estimated1rms.formula,
      valueKg: estimated1rms.valueKg,
      calculatedAt: estimated1rms.calculatedAt,
    })
    .from(estimated1rms)
    .where(eq(estimated1rms.userId, userId))
    .orderBy(asc(estimated1rms.setLogId));

  return { records, estimates };
}

/** Runs `refresh` under a savepoint, reads what it left, and rolls it back. */
async function outcomeOf(
  tx: Tx,
  userId: string,
  refresh: (sp: Tx) => Promise<RefreshedRecords>,
): Promise<Outcome> {
  let outcome: Outcome | undefined;

  try {
    await tx.transaction(async (sp) => {
      const counts = await refresh(sp);
      outcome = { threw: false, counts, ...(await storedRows(sp, userId)) };
      throw new Rewind();
    });
  } catch (error) {
    if (!(error instanceof Rewind)) outcome = { threw: true, code: sqlStateOf(error) };
  }

  if (outcome === undefined) throw new Error("the refresh left no outcome");
  return outcome;
}

/** One seeded history: sessions written directly, some already refreshed. */
async function writeHistory(tx: Tx, userId: string, seed: number) {
  const random = generator(seed);
  const pick = <T>(list: readonly T[]): T =>
    list[Math.floor(random() * list.length)] as T;
  const chance = (p: number) => random() < p;
  const extreme = seed % 10 === 0;

  const exerciseIds = catalog.idByIndex.slice(0, EXERCISES);
  const specs = catalog.specByIndex.slice(0, EXERCISES);
  const base = Date.parse("2026-01-05T13:00:00Z");

  const writeSession = async (day: number, pending: boolean): Promise<string> => {
    const sessionId = uuidv7();
    const startedAt = new Date(base + day * 86_400_000);

    await tx.insert(workoutSessions).values({
      id: sessionId,
      userId,
      status: "completed",
      startedAt,
      completedAt: chance(0.1) ? null : new Date(startedAt.getTime() + 3_600_000),
      timezone: CHICAGO,
    });

    const logs = 1 + Math.floor(random() * 4);
    for (let position = 0; position < logs; position += 1) {
      const index = Math.floor(random() * EXERCISES);
      const spec = specs[index];
      if (spec === undefined) throw new Error("fixture catalog is too small");

      // The snapshot is the exercise's modality at the moment the log is
      // written (a trigger copies it), so a changed modality is written onto
      // the exercise first. It stays changed for the later sessions, and can
      // differ between two logs of the same exercise in one session.
      if (chance(pending && extreme ? 0.6 : 0.3)) {
        const modality =
          pending && extreme && chance(0.5)
            ? pick(["cardio", "distance"] as const)
            : pick(MODALITIES);
        await tx
          .update(exercises)
          .set({ modality })
          .where(eq(exercises.id, exerciseIds[index] as string));
      }

      const exerciseLogId = uuidv7();
      await tx.insert(exerciseLogs).values({
        id: exerciseLogId,
        sessionId,
        exerciseId: exerciseIds[index] as string,
        position,
        exerciseNameSnapshot: spec.name,
        exerciseSlugSnapshot: spec.slug,
        exerciseModalitySnapshot: spec.modality,
        exerciseLateralitySnapshot: spec.laterality,
      });

      const sets = 1 + Math.floor(random() * 5);
      const rows = Array.from({ length: sets }, (_, set) => {
        const huge = pending && extreme && chance(0.3);
        const load = pick([null, 40, 40.1, 50, 50, 60, 60, 100]);
        return {
          id: uuidv7(),
          exerciseLogId,
          setNumber: set + 1,
          isWarmup: chance(0.2),
          completed: chance(0.8),
          loadKg: load === null ? null : load.toFixed(2),
          addedLoadKg: chance(0.1) ? pick(["10.00", "10.20"]) : null,
          assistedLoadKg: chance(0.05) ? pick(["20.00", "20.10"]) : null,
          reps: chance(0.9) ? 1 + Math.floor(random() * 8) : null,
          durationSeconds: huge
            ? pick([1_000, 1_500_000])
            : chance(0.5)
              ? pick([30, 30, 60, 90])
              : null,
          distanceM: huge ? "0.50" : chance(0.4) ? pick(["500.00", "1000.00"]) : null,
          completedAt: chance(0.15)
            ? null
            : new Date(startedAt.getTime() + pick([1, 1, 2, 3]) * 60_000),
        };
      });
      await tx.insert(setLogs).values(rows);
    }

    return sessionId;
  };

  let day = 0;
  const standing = Math.floor(random() * 4);
  for (let i = 0; i < standing; i += 1) {
    await refreshSessionRecords(tx, userId, await writeSession((day += 1), false));
  }

  const pending: string[] = [];
  const count = 1 + Math.floor(random() * 10);
  for (let i = 0; i < count; i += 1) pending.push(await writeSession((day += 1), true));

  // Shuffled, so the order given differs from the calendar order.
  for (let i = pending.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [pending[i], pending[j]] = [pending[j] as string, pending[i] as string];
  }
  if (chance(0.1)) pending.push(pick(pending));

  return pending;
}

/** Highest-load records whose value more than one working set reached. */
async function tiedLoadRecords(tx: Tx, userId: string): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(personalRecords)
    .where(
      sql`${personalRecords.userId} = ${userId}
        and ${personalRecords.category} = 'highest_load'
        and (
          select count(*) from ${setLogs}
            join ${exerciseLogs} on ${exerciseLogs.id} = ${setLogs.exerciseLogId}
            join ${workoutSessions} on ${workoutSessions.id} = ${exerciseLogs.sessionId}
           where ${workoutSessions.userId} = ${userId}
             and ${exerciseLogs.exerciseId} = ${personalRecords.exerciseId}
             and ${exerciseLogs.exerciseModalitySnapshot} in ('strength', 'bodyweight')
             and ${setLogs.completed} and not ${setLogs.isWarmup}
             and ${setLogs.reps} >= 1
             and coalesce(${setLogs.loadKg}, 0) + coalesce(${setLogs.addedLoadKg}, 0)
                 - coalesce(${setLogs.assistedLoadKg}, 0) = ${personalRecords.value}
        ) > 1`,
    );
  return row?.n ?? 0;
}

/** Both refreshes of `pending`, which must agree; the per-session one is returned. */
async function refreshBothWays(
  tx: Tx,
  userId: string,
  pending: readonly string[],
  label: string,
): Promise<Outcome> {
  const inTurn = await outcomeOf(tx, userId, async (sp) => {
    const counts = { e1rmsInserted: 0, recordsUpserted: 0 };
    for (const sessionId of pending) {
      const one = await refreshSessionRecords(sp, userId, sessionId);
      counts.e1rmsInserted += one.e1rmsInserted;
      counts.recordsUpserted += one.recordsUpserted;
    }
    return counts;
  });
  const atOnce = await outcomeOf(tx, userId, (sp) =>
    refreshRecordsForSessions(sp, userId, pending),
  );

  expect(atOnce, label).toEqual(inTurn);
  return inTurn;
}

/** Runs `body` in a transaction for a fresh person and rolls all of it back. */
async function rolledBack(
  username: string,
  body: (tx: Tx, userId: string) => Promise<void>,
): Promise<void> {
  await db
    .transaction(async (tx) => {
      const userId = uuidv7();
      await tx.insert(users).values({ id: userId, username, displayName: "Lifter" });
      await body(tx, userId);
      throw new Rewind();
    })
    .catch((error: unknown) => {
      if (!(error instanceof Rewind)) throw error;
    });
}

describe("refreshing an import's sessions at once", () => {
  it("leaves the rows a refresh after each session leaves, for every seed", async () => {
    const tally = { records: 0, estimates: 0, refused: 0, tiedLoads: 0 };

    for (let seed = 1; seed <= SEEDS; seed += 1) {
      await rolledBack(`refresh-${String(seed)}`, async (tx, userId) => {
        const pending = await writeHistory(tx, userId, seed);
        const inTurn = await refreshBothWays(
          tx,
          userId,
          pending,
          `seed ${String(seed)}`,
        );

        if (inTurn.threw) {
          tally.refused += 1;
          return;
        }

        tally.records += inTurn.records.length;
        tally.estimates += inTurn.estimates.length;
        await refreshRecordsForSessions(tx, userId, pending);
        tally.tiedLoads += await tiedLoadRecords(tx, userId);
      });
    }

    // The seeds reach what they are meant to: stored rows of both kinds,
    // refusals of a value no record column holds, and tied bests.
    expect(tally.records).toBeGreaterThan(1_000);
    expect(tally.estimates).toBeGreaterThan(1_000);
    expect(tally.refused).toBeGreaterThan(0);
    expect(tally.tiedLoads).toBeGreaterThan(50);
  }, 180_000);

  it("is refused by a best too large to store even when a later session beats it", async () => {
    // A pace of two million seconds per kilometre overflows `numeric(8,2)`. A
    // refresh after each session writes it and is refused before the second
    // session's ordinary pace could replace it, so the one-call refresh must
    // be refused too rather than store only the pace that fits.
    await rolledBack("refresh-overflow", async (tx, userId) => {
      const [exerciseId] = catalog.idByIndex;
      const [spec] = catalog.specByIndex;
      if (exerciseId === undefined || spec === undefined) throw new Error("no catalog");

      await tx
        .update(exercises)
        .set({ modality: "cardio" })
        .where(eq(exercises.id, exerciseId));

      const sessions: string[] = [];
      for (const [day, distanceM, durationSeconds] of [
        [1, "0.50", 1_000],
        [2, "1000.00", 300],
      ] as const) {
        const sessionId = uuidv7();
        const exerciseLogId = uuidv7();
        const startedAt = new Date(
          Date.parse("2026-03-01T13:00:00Z") + day * 86_400_000,
        );

        await tx.insert(workoutSessions).values({
          id: sessionId,
          userId,
          status: "completed",
          startedAt,
          completedAt: startedAt,
          timezone: CHICAGO,
        });
        await tx.insert(exerciseLogs).values({
          id: exerciseLogId,
          sessionId,
          exerciseId,
          position: 0,
          exerciseNameSnapshot: spec.name,
          exerciseSlugSnapshot: spec.slug,
          exerciseModalitySnapshot: "cardio",
          exerciseLateralitySnapshot: spec.laterality,
        });
        await tx.insert(setLogs).values({
          id: uuidv7(),
          exerciseLogId,
          setNumber: 1,
          completed: true,
          distanceM,
          durationSeconds,
          completedAt: startedAt,
        });
        sessions.push(sessionId);
      }

      expect(await refreshBothWays(tx, userId, sessions, "overflow")).toEqual({
        threw: true,
        code: "22003",
      });
    });
  });
});
