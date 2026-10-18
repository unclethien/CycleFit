import {
  REPEAT_NOT_CONFIRMED_CODE,
  SESSION_ALREADY_ACTIVE_CODE,
  workoutOperationSchema,
  type WorkoutOperation,
} from "@/lib/workouts/operations";

import type { OfflineDb, NewPendingOp, PendingOp } from "./db";
import { assertWorkoutOperationSize } from "@/lib/workouts/payload-limits";

/**
 * The durable write queue (docs/OFFLINE_SYNC.md §4, §6, §11).
 *
 * Everything here is storage. Deciding when to send, how to interpret a status
 * code and when to give up belongs to the sync engine; this module only knows
 * how to put work on disk, read it back in the order it was written, and take it
 * off again. Keeping the two apart is what makes the engine testable without a
 * database and the queue testable without a network.
 */

/**
 * The group check-ins queue under.
 *
 * A check-in belongs to no workout session, but every row needs an indexable
 * group (see `PendingOp.queueGroup`). Sharing one group also gives them an
 * order, which matters: `upsertCheckin` resolves a repeat for the same date by
 * replacing it, so the last one sent has to be the last one made.
 */
export const CHECKIN_QUEUE_GROUP = "checkin";

/**
 * Writes one mutation to disk, and nothing else (§4 steps 1-2).
 *
 * Awaiting this is what makes the local write durable before the UI moves on.
 * The caller then updates its own state from the same payload and asks the
 * engine to drain — in that order, so a crash between the disk write and the
 * network attempt loses nothing.
 *
 * The operation is parsed, not cast, before it is stored. An invalid payload
 * that reaches disk becomes a 400 on the first drain, and §6 maps that to
 * permanent failure — so a load of 100000 kg has to be refused here, while the
 * user is still looking at the control that produced it, rather than parked
 * hours later as an unrecoverable queue entry. What gets stored is the parsed
 * value, with unknown keys stripped, so the drain sends exactly what validated.
 *
 * Throws the Zod error on an invalid operation. That is a caller-visible failure
 * on purpose: there is no sensible way to half-accept a mutation the server will
 * certainly reject.
 */
export async function enqueueOperation(
  db: OfflineDb,
  input: { operation: WorkoutOperation; queueGroup: string; now?: number },
): Promise<PendingOp> {
  const [row] = await enqueueOperations(db, [input]);
  if (!row) throw new Error("The operation was not queued.");
  return row;
}

/**
 * Validates a logical batch before opening one transaction, then persists all
 * rows or none. Unilateral add/remove uses this so a storage failure cannot
 * leave only one side durable on the device.
 */
export async function enqueueOperations(
  db: OfflineDb,
  inputs: readonly { operation: WorkoutOperation; queueGroup: string; now?: number }[],
): Promise<PendingOp[]> {
  const rows = inputs.map((input) => {
    const operation = workoutOperationSchema.parse(input.operation);
    assertWorkoutOperationSize(operation);

    return {
      opId: operation.operationId,
      kind: operation.kind,
      queueGroup: input.queueGroup,
      entityId: operation.entityId,
      payload: operation.payload,
      createdAt: input.now ?? Date.now(),
      status: "pending" as const,
      attempts: 0,
      lastError: null,
      lastAttemptAt: null,
    } satisfies NewPendingOp;
  });

  if (rows.length === 0) return [];

  return db.transaction("rw", db.pendingOps, async () => {
    const queued: PendingOp[] = [];
    for (const row of rows) {
      const seq = await db.pendingOps.add(row);
      queued.push({ ...row, seq });
    }
    return queued;
  });
}

/**
 * Rebuilds the wire envelope from a stored row.
 *
 * Re-validated rather than trusted, because a row can outlive the build that
 * wrote it (§11) and this is the last point before the payload becomes a request.
 */
export function toOperation(op: PendingOp): WorkoutOperation {
  return workoutOperationSchema.parse({
    operationId: op.opId,
    kind: op.kind,
    entityId: op.entityId,
    payload: op.payload,
  });
}

/** Every queued row, oldest first. Ordering is `seq`, never a timestamp. */
export function listAllOps(db: OfflineDb): Promise<PendingOp[]> {
  return db.pendingOps.orderBy("seq").toArray();
}

/** One group's rows, oldest first — the exact order the drain must send them. */
export function listGroupOps(db: OfflineDb, queueGroup: string): Promise<PendingOp[]> {
  return db.pendingOps.where("queueGroup").equals(queueGroup).sortBy("seq");
}

/**
 * The groups holding work, each positioned by its oldest row.
 *
 * Groups drain independently — a parked operation in one session must not hold
 * up another — but they are visited oldest-first so that a drain interrupted
 * halfway resumes somewhere predictable.
 */
export async function listQueueGroups(db: OfflineDb): Promise<string[]> {
  const groups: string[] = [];
  const seen = new Set<string>();

  for (const op of await listAllOps(db)) {
    if (seen.has(op.queueGroup)) continue;
    seen.add(op.queueGroup);
    groups.push(op.queueGroup);
  }

  return groups;
}

/** The Today badge's unsynced count: every row, whatever its status (§8). */
export function countPendingOps(db: OfflineDb): Promise<number> {
  return db.pendingOps.count();
}

/** Marks an operation as in flight. */
export async function markSending(db: OfflineDb, seq: number): Promise<void> {
  await db.pendingOps.update(seq, { status: "sending" });
}

/** Confirmed by the server; the ledger row is the record from here on. */
export async function removeOp(db: OfflineDb, seq: number): Promise<void> {
  await db.pendingOps.delete(seq);
}

/**
 * Returns an operation to the queue after a failure worth retrying.
 *
 * `attempts` is recorded for display and diagnosis only. The delay before the
 * next attempt comes from the engine's in-memory counter, because §2 is explicit
 * that this bookkeeping is not authoritative — a queue reopened tomorrow should
 * retry immediately, not resume yesterday's backoff.
 */
export async function markRetryable(
  db: OfflineDb,
  seq: number,
  input: { error: string; now: number },
): Promise<void> {
  const op = await db.pendingOps.get(seq);
  if (!op) return;

  await db.pendingOps.update(seq, {
    status: "pending",
    attempts: op.attempts + 1,
    lastError: input.error,
    lastAttemptAt: input.now,
  });
}

/**
 * Parks an operation the server will never accept. Needs a person.
 *
 * `code` is the server's machine-readable name for the refusal, kept so the
 * recovery sheet can offer the way out that refusal has instead of a generic one.
 */
export async function markFailed(
  db: OfflineDb,
  seq: number,
  input: { error: string; now: number; code?: string | undefined },
): Promise<void> {
  const op = await db.pendingOps.get(seq);
  if (!op) return;

  await db.pendingOps.update(seq, {
    status: "failed",
    attempts: op.attempts + 1,
    lastError: input.error,
    lastErrorCode: input.code ?? null,
    lastAttemptAt: input.now,
  });
}

/**
 * Returns operations stranded mid-send to the queue, and says how many.
 *
 * Load-bearing, and the reason the drain can obey §6's "skip anything already
 * sending" without that rule turning into a trap. `sending` is a persisted
 * status, so a tab closed or a phone killed with a request open leaves one
 * behind — and a drain that skips those and nothing else would step over a real
 * set of logged work on every future attempt, forever.
 *
 * The engine runs at most one drain at a time, so when a drain starts nothing
 * THIS runtime sent is still in flight. That does not make every `sending` row a
 * leftover: a second runtime sharing the same database — a browser tab open
 * beside the installed app — may have a request genuinely open, and this resets
 * that row too, so both end up sending it.
 *
 * Accepted rather than worked around, because the cure is worse. Distinguishing
 * the two cases needs either an owner stamp that a killed app never gets to
 * clear, or a staleness timeout guessing how long a request may legitimately
 * take — and guessing short strands work, which is the failure this exists to
 * prevent. The duplicate is harmless by construction: the second delivery meets
 * its own ledger row and is answered from the stored result rather than applied
 * again, which is what the idempotency key is for and what
 * `tests/integration/offline-drain.test.ts` proves against real Postgres.
 */
export async function reclaimStuckSends(db: OfflineDb, now: number): Promise<number> {
  const stranded = await db.pendingOps.where("status").equals("sending").toArray();

  for (const op of stranded) {
    await db.pendingOps.update(op.seq, {
      status: "pending",
      lastError: "Interrupted before the server answered; it will try again.",
      lastAttemptAt: now,
    });
  }

  return stranded.length;
}

/**
 * Removes one operation and hands it back (§11's escape hatch).
 *
 * The row is returned rather than swallowed because discarding is only allowed
 * to be offered alongside the payload — the user has to be able to see and copy
 * what is being thrown away. "Nothing silently lost" is a product rule
 * (PRODUCT_SPEC's history guarantee), and returning the row is how this layer
 * keeps it without knowing anything about the screen that shows it.
 */
export async function discardOperation(
  db: OfflineDb,
  opId: string,
): Promise<PendingOp | null> {
  const op = await db.pendingOps.where("opId").equals(opId).first();
  if (!op) return null;

  await db.pendingOps.delete(op.seq);
  return op;
}

/** Abandon-session-locally: the same bargain, for a whole group. */
export async function discardQueueGroup(
  db: OfflineDb,
  queueGroup: string,
): Promise<PendingOp[]> {
  const ops = await listGroupOps(db, queueGroup);
  if (ops.length === 0) return [];

  await db.pendingOps.bulkDelete(ops.map((op) => op.seq));
  return ops;
}

/**
 * Un-parks failed operations so a manual retry re-attempts them.
 *
 * The same `opId` is kept deliberately (§11): a retry is another delivery of one
 * logical action, not a second action. A fresh id would defeat the ledger and
 * let one logged set apply twice.
 */
export async function retryFailedOperations(
  db: OfflineDb,
  queueGroup?: string,
): Promise<number> {
  const failed = (
    await db.pendingOps.where("status").equals("failed").toArray()
  ).filter((op) => queueGroup === undefined || op.queueGroup === queueGroup);

  for (const op of failed) {
    await db.pendingOps.update(op.seq, {
      status: "pending",
      lastError: null,
      lastErrorCode: null,
    });
  }

  return failed.length;
}

/**
 * Whether a parked row is a start the server refused only because the plan day
 * was already finished and the start did not say it meant a repeat.
 */
export function isUnconfirmedRepeat(op: PendingOp): boolean {
  return (
    op.status === "failed" &&
    op.kind === "start_session" &&
    op.lastErrorCode === REPEAT_NOT_CONFIRMED_CODE
  );
}

/**
 * Whether a parked row is a start the server refused only because a workout is
 * already open for this person, usually on another device.
 *
 * Every set queued behind it names this session, which the server never
 * created, so none of them can land: the way out is a choice about the whole
 * workout (`discardQueueGroup`), not a retry of one row.
 */
export function isStartBlockedByOpenSession(op: PendingOp): boolean {
  return (
    op.status === "failed" &&
    op.kind === "start_session" &&
    op.lastErrorCode === SESSION_ALREADY_ACTIVE_CODE
  );
}

/**
 * Re-queues a refused repeat as a deliberate one: the same start, flagged
 * `repeat`, under the same operation and session ids.
 *
 * The ids are the point. Every set and the finish queued behind this start
 * names this session, so a fresh id would orphan them, and the server wrote no
 * ledger row for the refusal, so the same operation id is a first delivery, not
 * a replay. Only this row is touched: the rest of its group is already waiting
 * behind it and drains as soon as it lands.
 *
 * Returns the updated row, or null when the row is gone or is not a refused
 * repeat, so a stale tap cannot flag some other start.
 */
export async function keepAsSecondWorkout(
  db: OfflineDb,
  opId: string,
): Promise<PendingOp | null> {
  return db.transaction("rw", db.pendingOps, async () => {
    const op = await db.pendingOps.where("opId").equals(opId).first();
    if (!op || !isUnconfirmedRepeat(op)) return null;

    const operation = toOperation(op);
    if (operation.kind !== "start_session") return null;

    const flagged = workoutOperationSchema.parse({
      ...operation,
      payload: { ...operation.payload, repeat: true },
    });
    assertWorkoutOperationSize(flagged);

    await db.pendingOps.update(op.seq, {
      payload: flagged.payload,
      status: "pending",
      lastError: null,
      lastErrorCode: null,
    });
    return (await db.pendingOps.get(op.seq)) ?? null;
  });
}
