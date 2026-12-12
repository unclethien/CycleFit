import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import { clientOperations, users } from "@/server/db/schema";
import {
  countOperationsWithoutResult,
  countSweepableOperations,
  LEDGER_RETENTION_DAYS,
  retentionCutoff,
  sweepLedger,
} from "@/server/workouts/ledger-sweep";
import { resetWorkouts } from "../fixtures/workout-plan";

/**
 * The ninety-day ledger sweep (docs/OFFLINE_SYNC.md §10).
 *
 * Exercises the exact functions `scripts/sweep-ledger.ts` calls, against real
 * rows. A test of a reimplementation of the same WHERE clause would prove
 * nothing about the script anybody actually runs.
 */

let userId: string;

/** A ledger row stamped a given number of days ago. */
async function seedOperation(input: {
  daysAgo: number;
  withResult?: boolean;
}): Promise<string> {
  const operationId = uuidv7();
  const createdAt = new Date(Date.now() - input.daysAgo * 24 * 60 * 60 * 1000);
  const withResult = input.withResult ?? true;

  await db.insert(clientOperations).values({
    operationId,
    userId,
    kind: "complete_set",
    entityId: uuidv7(),
    payloadHash: "hash",
    createdAt,
    appliedAt: withResult ? createdAt : null,
    result: withResult
      ? {
          kind: "complete_set",
          entityId: uuidv7(),
          appliedAt: createdAt.toISOString(),
          detail: {},
        }
      : null,
  });

  return operationId;
}

beforeEach(async () => {
  await resetWorkouts();
  await db.delete(users);

  userId = uuidv7();
  await db
    .insert(users)
    .values({ id: userId, username: "ledger-sweep-1", displayName: "Lifter" });
});

afterAll(async () => {
  await resetWorkouts();
  await db.delete(users);
  await pool.end();
});

describe("the sweep", () => {
  it("removes rows past the window and leaves newer ones", async () => {
    const ancient = await seedOperation({ daysAgo: 200 });
    const stale = await seedOperation({ daysAgo: LEDGER_RETENTION_DAYS + 1 });
    const fresh = await seedOperation({ daysAgo: LEDGER_RETENTION_DAYS - 1 });
    const today = await seedOperation({ daysAgo: 0 });

    const { deleted } = await sweepLedger(db, retentionCutoff(new Date()));

    expect(deleted).toBe(2);

    const remaining = await db
      .select({ operationId: clientOperations.operationId })
      .from(clientOperations);
    expect(remaining.map((row) => row.operationId).sort()).toEqual(
      [fresh, today].sort(),
    );
    expect(remaining.map((row) => row.operationId)).not.toContain(ancient);
    expect(remaining.map((row) => row.operationId)).not.toContain(stale);
  });

  it("deletes nothing when every row is inside the window", async () => {
    await seedOperation({ daysAgo: 1 });
    await seedOperation({ daysAgo: 89 });

    const { deleted } = await sweepLedger(db, retentionCutoff(new Date()));

    expect(deleted).toBe(0);
    expect(
      await db
        .select({ operationId: clientOperations.operationId })
        .from(clientOperations),
    ).toHaveLength(2);
  });

  it("honours a shorter window", async () => {
    const kept = await seedOperation({ daysAgo: 3 });
    await seedOperation({ daysAgo: 10 });

    const { deleted } = await sweepLedger(db, retentionCutoff(new Date(), 7));

    expect(deleted).toBe(1);
    const [remaining] = await db
      .select({ operationId: clientOperations.operationId })
      .from(clientOperations);
    expect(remaining?.operationId).toBe(kept);
  });

  it("touches nothing but the ledger", async () => {
    await seedOperation({ daysAgo: 200 });

    await sweepLedger(db, retentionCutoff(new Date()));

    // The ledger is a cleanup target; the user it referenced is not.
    expect(
      await db.select({ id: users.id }).from(users).where(eq(users.id, userId)),
    ).toHaveLength(1);
  });
});

describe("the dry-run count", () => {
  it("counts exactly the rows a real sweep then deletes, and deletes none itself", async () => {
    await seedOperation({ daysAgo: 400 });
    await seedOperation({ daysAgo: 200, withResult: false });
    await seedOperation({ daysAgo: LEDGER_RETENTION_DAYS + 1 });
    await seedOperation({ daysAgo: LEDGER_RETENTION_DAYS - 1 });
    await seedOperation({ daysAgo: 0 });
    const cutoff = retentionCutoff(new Date());

    const wouldDelete = await countSweepableOperations(db, cutoff);

    expect(wouldDelete).toBe(3);
    expect(
      await db
        .select({ operationId: clientOperations.operationId })
        .from(clientOperations),
    ).toHaveLength(5);

    const { deleted } = await sweepLedger(db, cutoff);

    expect(deleted).toBe(wouldDelete);
    expect(await countSweepableOperations(db, cutoff)).toBe(0);
  });

  it("is zero when nothing is old enough", async () => {
    await seedOperation({ daysAgo: 1 });

    expect(await countSweepableOperations(db, retentionCutoff(new Date()))).toBe(0);
  });
});

describe("the pre-sweep audit read", () => {
  it("counts rows that carry no result", async () => {
    await seedOperation({ daysAgo: 1 });
    await seedOperation({ daysAgo: 1, withResult: false });

    // Should be impossible — the applying transaction writes the row and its
    // result together — which is exactly why the script reports it before
    // deleting anything.
    expect(await countOperationsWithoutResult(db)).toBe(1);
  });

  it("is zero for a healthy ledger", async () => {
    await seedOperation({ daysAgo: 1 });
    await seedOperation({ daysAgo: 100 });

    expect(await countOperationsWithoutResult(db)).toBe(0);
  });
});
