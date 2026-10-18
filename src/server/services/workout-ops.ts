import "server-only";

import { db } from "@/server/db/client";
import type { TransactionRunner } from "@/server/db/client";
import type { OperationResult, WorkoutOperation } from "@/lib/workouts/operations";
import { hashPayload } from "@/server/workouts/payload-hash";
import {
  claimOperation,
  findOperation,
  recordResult,
} from "@/server/repositories/operations";
import { startSession } from "@/server/repositories/session-start";
import type {
  Applied,
  ApplyFailure,
} from "@/server/repositories/session-write-support";
import {
  abandonSession,
  addSet,
  completeSet,
  editSet,
  finishSession,
  flagPain,
  removeSet,
  substituteExercise,
  upsertCheckin,
} from "@/server/repositories/sessions";

/**
 * The idempotent write path (docs/OFFLINE_SYNC.md §7).
 *
 * OFFLINE_SYNC sketches this as insert-then-read-prior-result. Taken literally
 * that leaves a window: a replay arriving while the first request is still
 * applying finds a row whose `result` is still null and answers null as though
 * that were the answer. Doing the claim, the apply and the result write in ONE
 * transaction closes it — a concurrent replay's `INSERT ... ON CONFLICT DO
 * NOTHING` blocks on the primary key until the first transaction commits, and
 * the following read (a fresh statement snapshot under READ COMMITTED) sees the
 * committed result. If the first transaction aborts instead, the row is gone
 * and the replay applies normally.
 *
 * A rejected operation therefore leaves NO ledger row: the throw rolls the
 * claim back with it. That matters, because a 4xx parks the operation as
 * permanently failed (§6) and a manual retry must be able to re-attempt it and
 * receive the same answer — not read back a claimed row with an empty result.
 */

export type ApplyOutcome =
  | { status: "applied"; result: OperationResult }
  | { status: "replayed"; result: OperationResult }
  | {
      status: "rejected";
      reason: ApplyFailure["reason"];
      message: string;
      code?: ApplyFailure["code"];
    };

/** Rolls the ledger claim back with the rejected write. */
class OperationRejected extends Error {
  constructor(
    readonly reason: ApplyFailure["reason"],
    message: string,
    readonly code?: ApplyFailure["code"],
  ) {
    super(message);
    this.name = "OperationRejected";
  }
}

export async function applyWorkoutOperation(input: {
  userId: string;
  operation: WorkoutOperation;
}): Promise<ApplyOutcome> {
  const { userId, operation } = input;
  const payloadHash = hashPayload(operation.payload);

  try {
    return await db.transaction(async (tx) => {
      const claimed = await claimOperation(tx, {
        operationId: operation.operationId,
        userId,
        kind: operation.kind,
        entityId: operation.entityId,
        payloadHash,
      });

      if (!claimed) return replay(tx, { userId, operation, payloadHash });

      const appliedAt = new Date();
      const applied = await dispatch(tx, userId, operation);

      if (!applied.ok)
        throw new OperationRejected(applied.reason, applied.message, applied.code);

      const result: OperationResult = {
        kind: operation.kind,
        entityId: operation.entityId,
        appliedAt: appliedAt.toISOString(),
        detail: applied.detail,
      };

      await recordResult(tx, operation.operationId, result);

      return { status: "applied", result };
    });
  } catch (error) {
    if (error instanceof OperationRejected) {
      return {
        status: "rejected",
        reason: error.reason,
        message: error.message,
        ...(error.code ? { code: error.code } : {}),
      };
    }
    throw error;
  }
}

/**
 * Answers a duplicate delivery from the stored result.
 *
 * A replay carrying a DIFFERENT payload still gets the first answer and does
 * not apply the second payload — OFFLINE_SYNC.md §7 makes the payload hash an
 * audit signal, not a hard block, because refusing the write would park a real
 * workout over what is almost always a client bug in a field nobody reads.
 */
async function replay(
  tx: TransactionRunner,
  input: { userId: string; operation: WorkoutOperation; payloadHash: string },
): Promise<ApplyOutcome> {
  const prior = await findOperation(tx, input.operation.operationId);

  if (!prior) {
    // The claim was refused but no row is visible: the competing transaction
    // aborted between the two statements. Retrying is the correct answer, and a
    // 409 is the only 4xx the drain treats as worth a manual retry.
    throw new OperationRejected(
      "conflict",
      "That operation is still being applied. Retry it.",
    );
  }

  if (prior.userId !== input.userId) {
    // Someone else's operation id. Reported as absent rather than as a
    // conflict, so nothing about another account's data is confirmed.
    throw new OperationRejected("not_found", "That operation does not exist.");
  }

  if (prior.result === null) {
    throw new OperationRejected(
      "conflict",
      "That operation was recorded without a result and needs attention.",
    );
  }

  if (prior.payloadHash !== input.payloadHash) {
    console.warn(
      `Operation ${input.operation.operationId} was replayed with a different payload; ` +
        "returning the stored result and applying nothing.",
    );
  }

  return { status: "replayed", result: prior.result };
}

/**
 * Routes an operation to the write that performs it.
 *
 * The return type is written out rather than inferred: without it, forgetting a
 * kind makes the inferred type silently include `undefined` and the error
 * surfaces later, at the `applied.ok` read, instead of here at the switch.
 */
function dispatch(
  tx: TransactionRunner,
  userId: string,
  operation: WorkoutOperation,
): Promise<Applied<Record<string, unknown>>> {
  switch (operation.kind) {
    case "start_session":
      return startSession(tx, userId, operation);
    case "complete_set":
      return completeSet(tx, userId, operation);
    case "edit_set":
      return editSet(tx, userId, operation);
    case "add_set":
      return addSet(tx, userId, operation);
    case "remove_set":
      return removeSet(tx, userId, operation);
    case "substitute_exercise":
      return substituteExercise(tx, userId, operation);
    case "finish_session":
      return finishSession(tx, userId, operation);
    case "checkin":
      return upsertCheckin(tx, userId, operation);
    case "flag_pain":
      return flagPain(tx, userId, operation);
    case "abandon_session":
      return abandonSession(tx, userId, operation);
  }
}
