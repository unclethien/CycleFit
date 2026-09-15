import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import type { PoolClient } from "pg";

import { db, pool } from "@/server/db/client";
import {
  clientOperations,
  exerciseLogs,
  setLogs,
  users,
  workoutSessions,
} from "@/server/db/schema";
import { hashPayload } from "@/server/workouts/payload-hash";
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
} from "../fixtures/workout-plan";
import { maximumTimeBudgetWorkoutStart } from "../fixtures/maximum-workout-start";
import { makeDeferrable, shorterStart } from "../fixtures/time-budget-start";

/**
 * The idempotency ledger against real Postgres.
 *
 * Mocking the ledger would prove only that the caller branches correctly. The
 * whole claim being made here — that a duplicate delivery blocks on a primary
 * key and then reads a committed result — is a property of Postgres, so every
 * case below runs a real transaction against a real index.
 */

let catalog: SeededCatalog;
let plan: SeededPlan;
let userId: string;
let otherUserId: string;

beforeEach(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  userId = uuidv7();
  otherUserId = uuidv7();
  await db.insert(users).values([
    { id: userId, username: "workout-ops-ledger-1", displayName: "Lifter" },
    { id: otherUserId, username: "workout-ops-ledger-2", displayName: "Other Lifter" },
  ]);

  plan = await seedPlan({ userId, catalog });
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

async function countSessions(): Promise<number> {
  const rows = await db.select({ id: workoutSessions.id }).from(workoutSessions);
  return rows.length;
}

describe("a duplicate delivery", () => {
  it("answers identically and writes the session once", async () => {
    const operation = buildStartSession({ plan, dayOffset: 0 });

    const first = await applyWorkoutOperation({ userId, operation });
    const second = await applyWorkoutOperation({ userId, operation });

    expect(first.status).toBe("applied");
    expect(second.status).toBe("replayed");
    if (first.status === "rejected" || second.status === "rejected") return;

    // Byte-identical, including the server's own applied-at stamp: the drain
    // must not be able to tell a replay from the delivery that applied.
    expect(second.result).toEqual(first.result);
    expect(await countSessions()).toBe(1);

    const logs = await db
      .select({ id: exerciseLogs.id })
      .from(exerciseLogs)
      .where(eq(exerciseLogs.sessionId, operation.entityId));
    expect(logs).toHaveLength(operation.payload.exerciseLogs.length);
  });

  it("writes exactly one ledger row", async () => {
    const operation = buildStartSession({ plan, dayOffset: 0 });

    await applyWorkoutOperation({ userId, operation });
    await applyWorkoutOperation({ userId, operation });

    const rows = await db
      .select({
        operationId: clientOperations.operationId,
        kind: clientOperations.kind,
        entityId: clientOperations.entityId,
        payloadHash: clientOperations.payloadHash,
        appliedAt: clientOperations.appliedAt,
      })
      .from(clientOperations);

    expect(rows).toHaveLength(1);
    expect(rows[0]?.kind).toBe("start_session");
    expect(rows[0]?.entityId).toBe(operation.entityId);
    expect(rows[0]?.payloadHash).toBe(hashPayload(operation.payload));
    expect(rows[0]?.appliedAt).not.toBeNull();
  });
});

describe("a replay carrying a different payload", () => {
  it("returns the first result and applies nothing from the second", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const operation = buildStartSession({ plan, dayOffset: 0 });
    const first = await applyWorkoutOperation({ userId, operation });

    const tampered = {
      ...operation,
      payload: { ...operation.payload, timezone: "Europe/Berlin", energy: 1 },
    };
    const second = await applyWorkoutOperation({ userId, operation: tampered });

    expect(second.status).toBe("replayed");
    if (first.status !== "applied" || second.status !== "replayed") return;
    expect(second.result).toEqual(first.result);

    const [session] = await db
      .select({ timezone: workoutSessions.timezone, energy: workoutSessions.energy })
      .from(workoutSessions)
      .where(eq(workoutSessions.id, operation.entityId));

    // The stored row still describes the FIRST payload. A replay is an answer,
    // never a second write.
    expect(session?.timezone).toBe("America/Chicago");
    expect(session?.energy).toBeNull();

    // Recorded as an audit signal rather than refused: parking a real workout
    // over a field nobody reads is the worse outcome (OFFLINE_SYNC.md §7).
    expect(warning).toHaveBeenCalledOnce();
    warning.mockRestore();
  });
});

describe("two deliveries racing", () => {
  /**
   * These run concurrently but cannot GUARANTEE that the second delivery meets
   * the first mid-transaction — the two may serialize before either reaches the
   * ledger. What they prove is the outcome: concurrent delivery of one operation
   * never applies it twice. The blocking property itself is proven below, by
   * holding a claim open on purpose.
   */
  it("applies one and replays the other", async () => {
    const operation = buildStartSession({ plan, dayOffset: 0 });

    const [first, second] = await Promise.all([
      applyWorkoutOperation({ userId, operation }),
      applyWorkoutOperation({ userId, operation }),
    ]);

    const outcomes = [first.status, second.status].sort();
    expect(outcomes).toEqual(["applied", "replayed"]);

    if (first.status === "rejected" || second.status === "rejected") return;
    // Whichever lost the race still answers with the winner's result — the
    // loser's `ON CONFLICT DO NOTHING` blocks on the key until the winner
    // commits, so there is no window where the result is still null.
    expect(second.result).toEqual(first.result);

    expect(await countSessions()).toBe(1);
    expect(
      await db.select({ id: clientOperations.operationId }).from(clientOperations),
    ).toHaveLength(1);
  });

  it("keeps set logs unduplicated when a set completion races itself", async () => {
    const operation = buildStartSession({ plan, dayOffset: 0 });
    await applyWorkoutOperation({ userId, operation });

    const setLogId = operation.payload.exerciseLogs[0]?.setLogs[0]?.id;
    if (setLogId === undefined) throw new Error("fixture produced no set logs");

    const completion = {
      operationId: uuidv7(),
      kind: "complete_set" as const,
      entityId: setLogId,
      payload: { completedAt: "2026-08-25T17:10:00Z", reps: 8, loadKg: 60 },
    };

    const results = await Promise.all([
      applyWorkoutOperation({ userId, operation: completion }),
      applyWorkoutOperation({ userId, operation: completion }),
      applyWorkoutOperation({ userId, operation: completion }),
    ]);

    expect(results.filter((result) => result.status === "applied")).toHaveLength(1);
    expect(results.filter((result) => result.status === "replayed")).toHaveLength(2);

    const [row] = await db
      .select({ reps: setLogs.reps, completed: setLogs.completed })
      .from(setLogs)
      .where(eq(setLogs.id, setLogId));
    expect(row?.reps).toBe(8);
    expect(row?.completed).toBe(true);
  });
});

describe("a rejected operation", () => {
  it("leaves no ledger row, so a manual retry can re-attempt it", async () => {
    const operation = {
      operationId: uuidv7(),
      kind: "complete_set" as const,
      entityId: uuidv7(),
      payload: { completedAt: "2026-08-25T17:10:00Z", reps: 8 },
    };

    const rejected = await applyWorkoutOperation({ userId, operation });
    expect(rejected.status).toBe("rejected");

    // If the claim survived a rejection, a retry would read back a row with an
    // empty result and answer 200 with nothing in it.
    expect(
      await db.select({ id: clientOperations.operationId }).from(clientOperations),
    ).toHaveLength(0);

    const retried = await applyWorkoutOperation({ userId, operation });
    expect(retried.status).toBe("rejected");
    if (retried.status !== "rejected") return;
    expect(retried.reason).toBe("not_found");
  });
});

describe("another user's operation id", () => {
  it("is reported as absent rather than answered", async () => {
    const operation = buildStartSession({ plan, dayOffset: 0 });
    await applyWorkoutOperation({ userId, operation });

    const stolen = await applyWorkoutOperation({ userId: otherUserId, operation });

    expect(stolen.status).toBe("rejected");
    if (stolen.status !== "rejected") return;
    // Not a conflict: a conflict would confirm that the id exists on another
    // account, and the stored result would be somebody else's session.
    expect(stolen.reason).toBe("not_found");
  });
});

describe("a delivery that arrives mid-apply", () => {
  /**
   * The single-transaction contract, proven rather than reasoned about.
   *
   * A claim is held open on its own connection so the second delivery is
   * guaranteed to meet an uncommitted row. If `INSERT ... ON CONFLICT DO
   * NOTHING` did not block on the primary key, the second delivery would read
   * an absent or resultless row and answer with nothing — which is the exact
   * window the two-statement version of this contract leaves open.
   */

  /** How long to wait before concluding the delivery really is blocked. */
  const BLOCKED_FOR_MS = 300;

  async function claimWithoutCommitting(
    holder: PoolClient,
    input: { operationId: string; kind: string; entityId: string; result: unknown },
  ): Promise<void> {
    await holder.query("begin");
    await holder.query(
      `insert into client_operations
         (operation_id, user_id, kind, entity_id, payload_hash, applied_at, result)
       values ($1, $2, $3, $4, $5, now(), $6)`,
      [
        input.operationId,
        userId,
        input.kind,
        input.entityId,
        "hash-from-the-first-delivery",
        JSON.stringify(input.result),
      ],
    );
  }

  it("waits for the first transaction and then answers with its result", async () => {
    const operation = buildStartSession({ plan, dayOffset: 0 });
    const committed = {
      kind: "start_session",
      entityId: operation.entityId,
      appliedAt: "2026-08-25T17:00:00.000Z",
      detail: { sessionId: operation.entityId, exerciseLogIds: [], setLogIds: [] },
    };

    const holder = await pool.connect();
    try {
      await claimWithoutCommitting(holder, {
        operationId: operation.operationId,
        kind: operation.kind,
        entityId: operation.entityId,
        result: committed,
      });

      let settled = false;
      const pending = applyWorkoutOperation({ userId, operation }).then((outcome) => {
        settled = true;
        return outcome;
      });

      await new Promise((resolve) => setTimeout(resolve, BLOCKED_FOR_MS));

      // The whole design decision in one assertion: the second delivery is
      // still waiting on the index rather than having read a null result.
      expect(settled).toBe(false);

      await holder.query("commit");

      const outcome = await pending;
      expect(outcome.status).toBe("replayed");
      if (outcome.status !== "replayed") return;
      expect(outcome.result).toEqual(committed);

      // And it applied nothing of its own.
      expect(
        await db
          .select({ id: workoutSessions.id })
          .from(workoutSessions)
          .where(eq(workoutSessions.id, operation.entityId)),
      ).toHaveLength(0);
    } finally {
      holder.release();
    }
  });

  it("applies normally when the first transaction aborts instead", async () => {
    const operation = buildStartSession({ plan, dayOffset: 0 });

    const holder = await pool.connect();
    try {
      await claimWithoutCommitting(holder, {
        operationId: operation.operationId,
        kind: operation.kind,
        entityId: operation.entityId,
        result: {
          kind: "start_session",
          entityId: operation.entityId,
          appliedAt: "x",
          detail: {},
        },
      });

      const pending = applyWorkoutOperation({ userId, operation });
      await new Promise((resolve) => setTimeout(resolve, BLOCKED_FOR_MS));

      await holder.query("rollback");

      const outcome = await pending;

      // The failed attempt left nothing behind, so this delivery is the first
      // one as far as the ledger is concerned.
      expect(outcome.status).toBe("applied");
      expect(await countSessions()).toBe(1);
    } finally {
      holder.release();
    }
  });
});

/**
 * A start the user shortened, through the same ledger as any other.
 *
 * The frozen context a time budget adds is the largest and deepest thing the
 * write path hashes, and the hash is what decides whether a replay is the same
 * delivery or an audited difference. Both cases below are about the ledger
 * rather than about the budget: the decision itself is proven against real rows
 * in the appliers suite.
 */
describe("a shortened start", () => {
  const SHORTER_NOW = new Date("2026-08-24T18:00:00Z");

  it("is claimed, applied and replayed exactly once, deferred rows and all", async () => {
    const day = plannedForDay(plan, 0);
    const last = day.at(-1);
    if (last === undefined) throw new Error("fixture produced no day to shorten");
    await makeDeferrable(last.exerciseId);

    const { operation, selection } = await shorterStart({ userId, now: SHORTER_NOW });
    expect(selection.deferredSlotIds).toEqual([last.id]);

    const first = await applyWorkoutOperation({ userId, operation });
    const second = await applyWorkoutOperation({ userId, operation });

    expect(first.status, JSON.stringify(first)).toBe("applied");
    expect(second.status).toBe("replayed");
    if (first.status === "rejected" || second.status === "rejected") return;
    expect(second.result).toEqual(first.result);

    const rows = await db
      .select({
        payloadHash: clientOperations.payloadHash,
        entityId: clientOperations.entityId,
      })
      .from(clientOperations);
    expect(rows).toHaveLength(1);
    // The hash walks the whole payload, so the frozen day and its budget are
    // part of what a replay is compared against.
    expect(rows[0]?.payloadHash).toBe(hashPayload(operation.payload));
    expect(rows[0]?.entityId).toBe(operation.entityId);

    // Only the accepted work became rows; the deferred slot exists on the
    // session's context and nowhere else.
    const logs = await db
      .select({ plannedExerciseId: exerciseLogs.plannedExerciseId })
      .from(exerciseLogs)
      .where(eq(exerciseLogs.sessionId, operation.entityId));
    expect(logs.map((row) => row.plannedExerciseId).sort()).toEqual(
      [...selection.acceptedSlotIds].sort(),
    );
    expect(await countSessions()).toBe(1);
  });

  it("answers the largest payload the wire admits without claiming it", async () => {
    // The maximal day, declared short, against a plan this account does not
    // hold: the point is that hashing and claiming a payload of this size and
    // depth is ordinary work, and that refusing it leaves nothing behind for a
    // retry to trip over.
    const operation = maximumTimeBudgetWorkoutStart();
    expect(hashPayload(operation.payload)).toMatch(/^[0-9a-f]{64}$/);

    const outcome = await applyWorkoutOperation({ userId, operation });
    expect(outcome.status).toBe("rejected");

    expect(
      await db.select({ id: clientOperations.operationId }).from(clientOperations),
    ).toHaveLength(0);
    expect(await countSessions()).toBe(0);
  });
});
