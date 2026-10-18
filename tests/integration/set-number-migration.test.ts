import { readFileSync } from "node:fs";

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import { setLogs, users } from "@/server/db/schema";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import {
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import { buildStartSession, resetWorkouts, seedPlan } from "../fixtures/workout-plan";

/**
 * The migration that makes a set number unique per exercise and side, run over
 * a database that holds duplicates, and the audit that counts them first.
 *
 * Production may hold rows the old, non-unique index let through. The rule is
 * that none of them is lost: every row stays, one per group keeps its number and
 * the others move above the highest number in use. A unique index that could
 * only be built by deleting somebody's logged set would be the wrong trade.
 *
 * The statements are read from the migration and audit files themselves and run
 * inside a transaction that is always rolled back, so what is proved is the SQL
 * that will actually be deployed and the shared test database is left exactly as
 * it was found, index included.
 */

const NEW_INDEX = "set_logs_exercise_log_id_set_number_side_idx";
const OLD_INDEX = "set_logs_exercise_log_id_set_number_idx";

const migrationStatements = readFileSync(
  new URL("../../drizzle/0032_unique-set-number.sql", import.meta.url),
  "utf8",
)
  .split("--> statement-breakpoint")
  .map((statement) => statement.trim())
  .filter((statement) => statement.length > 0);

/**
 * The audit's two SELECTs. Its transaction control is dropped because the test
 * owns the transaction; everything between BEGIN and ROLLBACK runs as written.
 */
const auditQueries = readFileSync(
  new URL("../../scripts/audit-duplicate-set-numbers.sql", import.meta.url),
  "utf8",
)
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("--"))
  .join("\n")
  .replace(/^\s*BEGIN READ ONLY;\s*$/m, "")
  .replace(/^\s*ROLLBACK;\s*$/m, "")
  .split(";")
  .map((query) => query.trim())
  .filter((query) => query.length > 0);

class Rollback extends Error {}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

let catalog: SeededCatalog;
let userId: string;

beforeEach(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  userId = uuidv7();
  await db
    .insert(users)
    .values({ id: userId, username: "set-number-migration", displayName: "Lifter" });
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

/**
 * Starts today's workout and returns its bilateral and unilateral exercise logs.
 * Each holds sets 1 to 3; the unilateral one holds a left and a right row for
 * every number.
 */
async function startWorkout() {
  const plan = await seedPlan({ userId, catalog });
  const operation = buildStartSession({ plan, dayOffset: 0 });
  const applied = await applyWorkoutOperation({ userId, operation });
  if (applied.status === "rejected") throw new Error(applied.message);

  const [bilateral, unilateral] = operation.payload.exerciseLogs;
  if (!bilateral || !unilateral) throw new Error("fixture produced too few logs");
  return { bilateral, unilateral };
}

/** Puts the table back as it was before the migration: non-unique index only. */
async function restorePreMigrationIndex(tx: Tx): Promise<void> {
  await tx.execute(sql.raw(`DROP INDEX "${NEW_INDEX}"`));
  await tx.execute(
    sql.raw(
      `CREATE INDEX "${OLD_INDEX}" ON "set_logs" ("exercise_log_id", "set_number")`,
    ),
  );
}

async function runMigration(tx: Tx): Promise<void> {
  for (const statement of migrationStatements) {
    await tx.execute(sql.raw(statement));
  }
}

async function indexExists(
  runner: Pick<Tx, "execute">,
  name: string,
): Promise<boolean> {
  const result = await runner.execute(
    sql`select to_regclass(${`public.${name}`}) is not null as present`,
  );
  return (result.rows[0] as { present: boolean }).present;
}

/** Runs `body` in a transaction and always rolls it back. */
async function inRolledBackTransaction(body: (tx: Tx) => Promise<void>): Promise<void> {
  await expect(
    db.transaction(async (tx) => {
      await body(tx);
      throw new Rollback();
    }),
  ).rejects.toBeInstanceOf(Rollback);
}

async function rowsOf(tx: Tx, exerciseLogIds: string[]) {
  return tx
    .select({
      id: setLogs.id,
      exerciseLogId: setLogs.exerciseLogId,
      setNumber: setLogs.setNumber,
      side: setLogs.side,
      completed: setLogs.completed,
      reps: setLogs.reps,
    })
    .from(setLogs)
    .where(inArray(setLogs.exerciseLogId, exerciseLogIds))
    .orderBy(asc(setLogs.id));
}

describe("the unique set-number index", () => {
  it("is in place on a migrated database, and the old one is gone", async () => {
    expect(await indexExists(db, NEW_INDEX)).toBe(true);
    expect(await indexExists(db, OLD_INDEX)).toBe(false);
  });

  it("is a unique index over the exercise log, the number and the side", async () => {
    const result = await db.execute(
      sql`select indexdef from pg_indexes where indexname = ${NEW_INDEX}`,
    );
    const definition = (result.rows[0] as { indexdef: string }).indexdef;

    expect(definition).toContain("CREATE UNIQUE INDEX");
    expect(definition).toMatch(/\(exercise_log_id, set_number, side\)/);
  });
});

describe("the migration over duplicate set numbers", () => {
  it("keeps every row, moves the later duplicates above the highest number, and builds the index", async () => {
    const { bilateral, unilateral } = await startWorkout();
    const planned = bilateral.setLogs.find((set) => set.setNumber === 2);
    const plannedLeft = unilateral.setLogs.find(
      (set) => set.setNumber === 1 && set.side === "left",
    );
    const plannedRight = unilateral.setLogs.find(
      (set) => set.setNumber === 1 && set.side === "right",
    );
    if (!planned || !plannedLeft || !plannedRight) {
      throw new Error("fixture produced no set logs");
    }

    const earlier = uuidv7();
    const later = uuidv7();
    const leftCopy = uuidv7();
    const rightCopy = uuidv7();

    await inRolledBackTransaction(async (tx) => {
      await restorePreMigrationIndex(tx);

      // Set 2 of the bilateral exercise exists three times: the planned
      // placeholder (never completed) and two completed copies.
      await tx.insert(setLogs).values([
        {
          id: later,
          exerciseLogId: bilateral.id,
          setNumber: 2,
          side: "both",
          completed: true,
          completedAt: new Date("2026-08-25T17:10:00Z"),
          reps: 8,
        },
        {
          id: earlier,
          exerciseLogId: bilateral.id,
          setNumber: 2,
          side: "both",
          completed: true,
          completedAt: new Date("2026-08-25T17:05:00Z"),
          reps: 9,
        },
        // Both sides of the unilateral set 1 exist twice.
        {
          id: leftCopy,
          exerciseLogId: unilateral.id,
          setNumber: 1,
          side: "left",
          completed: true,
          completedAt: new Date("2026-08-25T17:20:00Z"),
          reps: 7,
        },
        {
          id: rightCopy,
          exerciseLogId: unilateral.id,
          setNumber: 1,
          side: "right",
          completed: false,
          reps: 6,
        },
      ]);

      const before = await rowsOf(tx, [bilateral.id, unilateral.id]);
      expect(before).toHaveLength(3 + 6 + 4);

      await runMigration(tx);

      const after = await rowsOf(tx, [bilateral.id, unilateral.id]);
      // Nothing was deleted, and nothing but a number changed.
      expect(after).toHaveLength(before.length);
      const byId = new Map(after.map((row) => [row.id, row]));
      for (const row of before) {
        const kept = byId.get(row.id);
        expect(kept).toMatchObject({
          exerciseLogId: row.exerciseLogId,
          side: row.side,
          completed: row.completed,
          reps: row.reps,
        });
      }

      // The copy completed earliest keeps the number. The later copy and the
      // never-completed placeholder move above the highest number in use (3),
      // in that order.
      expect(byId.get(earlier)?.setNumber).toBe(2);
      expect(byId.get(later)?.setNumber).toBe(4);
      expect(byId.get(planned.id)?.setNumber).toBe(5);

      // A completed copy outranks a row that never was, so on the left it is
      // the planned placeholder that moves; on the right neither was completed,
      // so the later id moves. Both moved rows take the same new number, so the
      // two sides of the set stay level.
      expect(byId.get(leftCopy)?.setNumber).toBe(1);
      expect(byId.get(plannedLeft.id)?.setNumber).toBe(4);
      expect(byId.get(plannedRight.id)?.setNumber).toBe(1);
      expect(byId.get(rightCopy)?.setNumber).toBe(4);

      // Rows nobody duplicated are untouched.
      for (const set of bilateral.setLogs.filter((row) => row.setNumber !== 2)) {
        expect(byId.get(set.id)?.setNumber).toBe(set.setNumber);
      }

      expect(await indexExists(tx, NEW_INDEX)).toBe(true);
      expect(await indexExists(tx, OLD_INDEX)).toBe(false);

      // And a duplicate can no longer be written, by anything.
      await expect(
        tx.transaction(async (inner) => {
          await inner.insert(setLogs).values({
            id: uuidv7(),
            exerciseLogId: bilateral.id,
            setNumber: 2,
            side: "both",
          });
        }),
      ).rejects.toMatchObject({
        cause: expect.objectContaining({ constraint: NEW_INDEX }),
      });
    });

    // The shared database is as it was: unique index back, old one absent.
    expect(await indexExists(db, NEW_INDEX)).toBe(true);
    expect(await indexExists(db, OLD_INDEX)).toBe(false);
  });

  it("leaves a database without duplicates exactly as it was", async () => {
    const { bilateral, unilateral } = await startWorkout();

    await inRolledBackTransaction(async (tx) => {
      await restorePreMigrationIndex(tx);
      const before = await rowsOf(tx, [bilateral.id, unilateral.id]);

      await runMigration(tx);

      expect(await rowsOf(tx, [bilateral.id, unilateral.id])).toEqual(before);
      expect(await indexExists(tx, NEW_INDEX)).toBe(true);
    });
  });

  it("never reuses a number within a group when several rows pile up on one", async () => {
    const { bilateral } = await startWorkout();
    const copies = [uuidv7(), uuidv7(), uuidv7()];

    await inRolledBackTransaction(async (tx) => {
      await restorePreMigrationIndex(tx);
      await tx.insert(setLogs).values(
        copies.map((id) => ({
          id,
          exerciseLogId: bilateral.id,
          setNumber: 1,
          side: "both" as const,
        })),
      );

      await runMigration(tx);

      const rows = await tx
        .select({ id: setLogs.id, setNumber: setLogs.setNumber })
        .from(setLogs)
        .where(eq(setLogs.exerciseLogId, bilateral.id));
      // Sets 1 to 3 as planned plus three more copies of 1: the planned row (the
      // lowest id, none being completed) keeps 1 and the copies take 4, 5 and 6.
      expect(rows.map((row) => row.setNumber).sort((a, b) => a - b)).toEqual([
        1, 2, 3, 4, 5, 6,
      ]);
      expect(copies.map((id) => rows.find((row) => row.id === id)?.setNumber)).toEqual([
        4, 5, 6,
      ]);
    });
  });
});

describe("the duplicate audit", () => {
  it("runs two read-only queries between its own BEGIN and ROLLBACK", () => {
    const text = readFileSync(
      new URL("../../scripts/audit-duplicate-set-numbers.sql", import.meta.url),
      "utf8",
    );

    expect(text).toMatch(/^BEGIN READ ONLY;$/m);
    expect(text).toMatch(/^ROLLBACK;$/m);
    expect(auditQueries).toHaveLength(2);
    for (const query of auditQueries) {
      expect(query).toMatch(/^WITH /);
      expect(query).not.toMatch(/\b(UPDATE|DELETE|INSERT|DROP|ALTER)\b/i);
    }
  });

  it("counts what the migration then renumbers", async () => {
    const { bilateral, unilateral } = await startWorkout();

    await inRolledBackTransaction(async (tx) => {
      await restorePreMigrationIndex(tx);

      const clean = await tx.execute(sql.raw(auditQueries[0]!));
      expect(clean.rows[0]).toEqual({
        duplicate_groups: "0",
        rows_to_renumber: "0",
        completed_rows_to_renumber: "0",
        exercise_logs_affected: "0",
      });
      expect((await tx.execute(sql.raw(auditQueries[1]!))).rows).toHaveLength(0);

      await tx.insert(setLogs).values([
        {
          id: uuidv7(),
          exerciseLogId: bilateral.id,
          setNumber: 2,
          side: "both",
          completed: true,
          completedAt: new Date("2026-08-25T17:05:00Z"),
        },
        {
          id: uuidv7(),
          exerciseLogId: bilateral.id,
          setNumber: 2,
          side: "both",
          completed: true,
          completedAt: new Date("2026-08-25T17:10:00Z"),
        },
        {
          id: uuidv7(),
          exerciseLogId: unilateral.id,
          setNumber: 1,
          side: "left",
          completed: true,
          completedAt: new Date("2026-08-25T17:20:00Z"),
        },
        {
          id: uuidv7(),
          exerciseLogId: unilateral.id,
          setNumber: 1,
          side: "right",
        },
      ]);

      const found = await tx.execute(sql.raw(auditQueries[0]!));
      // Three groups collide and four rows move, each group keeping the row
      // completed earliest: the second completed copy and the planned
      // placeholder on the bilateral set 2, the planned left row, and the later
      // right row. Only the second completed copy was a completed set.
      expect(found.rows[0]).toEqual({
        duplicate_groups: "3",
        rows_to_renumber: "4",
        completed_rows_to_renumber: "1",
        exercise_logs_affected: "2",
      });

      const listed = await tx.execute(sql.raw(auditQueries[1]!));
      expect(listed.rows).toHaveLength(2);
      expect(
        listed.rows
          .map((row) => (row as { exercise_log_id: string }).exercise_log_id)
          .sort(),
      ).toEqual([bilateral.id, unilateral.id].sort());

      // The audit and the migration agree on how many rows move.
      const before = await rowsOf(tx, [bilateral.id, unilateral.id]);
      await runMigration(tx);
      const after = await rowsOf(tx, [bilateral.id, unilateral.id]);
      const beforeById = new Map(before.map((row) => [row.id, row.setNumber]));
      const moved = after.filter((row) => beforeById.get(row.id) !== row.setNumber);
      expect(moved).toHaveLength(4);
    });
  });
});
