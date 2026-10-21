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

/**
 * How long a request another runtime started may stay open before its row is
 * taken to be abandoned even though that runtime still looks alive.
 *
 * A live-looking owner is not proof of a live request: a frozen or discarded
 * tab keeps its Web Lock while it sends nothing, and the queue's head waits on
 * that row until this passes. So the bound is the shortest that is still longer
 * than the request deadline of any ordinary send (an operation or a batch is
 * bounded on the server and answers in seconds), not a generous one. A request
 * that does outlast it, such as an upload of a very large workout start given
 * extra time (`requestDeadlineMs`), is sent again and answered from the
 * idempotency ledger, and the first runtime's late answer cannot change the row
 * (`markRetryable`, `markFailed` and `releaseSending` take the owner).
 */
export const STALE_SEND_MS = 90_000;

/**
 * Marks an operation as in flight.
 *
 * `claim` names the runtime that is sending it and when it began, so a drain in
 * another runtime can tell a request that is genuinely open from one left behind
 * by a killed app. Left out, the row carries no owner and reads as a leftover.
 */
export async function markSending(
  db: OfflineDb,
  seq: number,
  claim?: { owner: string; now: number },
): Promise<void> {
  await db.pendingOps.update(seq, {
    status: "sending",
    sendingOwner: claim?.owner ?? null,
    sendingSince: claim?.now ?? null,
  });
}

/**
 * Claims the leading run of `seqs` that are still waiting, in one transaction,
 * and returns how many it claimed.
 *
 * A batch is chosen from a read that can be a request old by the time it is
 * sent, and a second runtime may have claimed one of its rows since. Claiming
 * stops at the first row that is no longer pending, so what is sent is always an
 * unbroken run from the front of the group: skipping past a row would send the
 * ones behind it out of order.
 */
export async function markSendingRun(
  db: OfflineDb,
  seqs: readonly number[],
  claim: { owner: string; now: number },
): Promise<number> {
  return db.transaction("rw", db.pendingOps, async () => {
    let claimed = 0;
    for (const seq of seqs) {
      const op = await db.pendingOps.get(seq);
      if (op?.status !== "pending") break;
      await db.pendingOps.update(seq, {
        status: "sending",
        sendingOwner: claim.owner,
        sendingSince: claim.now,
      });
      claimed += 1;
    }
    return claimed;
  });
}

/**
 * Whether `op` is still the claim `owner` made: in flight, under that owner.
 *
 * A request can outlive its claim. A row open longer than `STALE_SEND_MS` is
 * reclaimed by another runtime, which may by then be sending it itself, and the
 * first runtime's late answer must not rewrite a row that is no longer its own.
 * Callers that name no owner are acting on rows they did not claim (a parked
 * row, a test) and are not held to this.
 */
function ownsSend(op: PendingOp, owner: string | undefined): boolean {
  return owner === undefined || (op.status === "sending" && op.sendingOwner === owner);
}

/**
 * Puts rows claimed for a request that never decided them back in the queue,
 * as they were: not an attempt, and no error to show.
 *
 * Only rows still marked `sending` are touched, so a row another runtime has
 * since parked or removed is left as that runtime left it. With `owner`, only
 * rows still claimed by that runtime are, so one another runtime reclaimed and
 * is now sending is not put back under it.
 */
export async function releaseSending(
  db: OfflineDb,
  seqs: readonly number[],
  owner?: string,
): Promise<void> {
  if (seqs.length === 0) return;

  await db.transaction("rw", db.pendingOps, async () => {
    for (const seq of seqs) {
      const op = await db.pendingOps.get(seq);
      if (op?.status !== "sending" || !ownsSend(op, owner)) continue;
      await db.pendingOps.update(seq, {
        status: "pending",
        sendingOwner: null,
        sendingSince: null,
      });
    }
  });
}

/**
 * Confirmed by the server; the ledger row is the record from here on.
 *
 * Deliberately not owner-guarded: the server applied this operation, so the row
 * is spent whichever runtime holds the claim now. A runtime sending it again is
 * answered from the ledger.
 */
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
 *
 * With `owner`, the row changes only while it is still `sending` under that
 * owner; see `releaseSending`. The check and the write share one transaction so
 * a reclaim cannot slip between them.
 */
export async function markRetryable(
  db: OfflineDb,
  seq: number,
  input: { error: string; now: number; owner?: string | undefined },
): Promise<void> {
  await db.transaction("rw", db.pendingOps, async () => {
    const op = await db.pendingOps.get(seq);
    if (!op || !ownsSend(op, input.owner)) return;

    await db.pendingOps.update(seq, {
      status: "pending",
      attempts: op.attempts + 1,
      lastError: input.error,
      lastAttemptAt: input.now,
      sendingOwner: null,
      sendingSince: null,
    });
  });
}

/**
 * Parks an operation the server will never accept. Needs a person.
 *
 * `code` is the server's machine-readable name for the refusal, kept so the
 * recovery sheet can offer the way out that refusal has instead of a generic one.
 *
 * `owner` guards it as it does `markRetryable`.
 */
export async function markFailed(
  db: OfflineDb,
  seq: number,
  input: {
    error: string;
    now: number;
    code?: string | undefined;
    owner?: string | undefined;
  },
): Promise<void> {
  await db.transaction("rw", db.pendingOps, async () => {
    const op = await db.pendingOps.get(seq);
    if (!op || !ownsSend(op, input.owner)) return;

    await db.pendingOps.update(seq, {
      status: "failed",
      attempts: op.attempts + 1,
      lastError: input.error,
      lastErrorCode: input.code ?? null,
      lastAttemptAt: input.now,
      sendingOwner: null,
      sendingSince: null,
    });
  });
}

/**
 * Puts back a `sending` row nobody is sending any more.
 *
 * A request cut off by a killed app or a lost connection leaves its row at
 * `sending`, and nothing else ever moves it, so without this it would stay at
 * the head of its group and hold back every operation behind it forever. A
 * drain begins by reclaiming, so work interrupted in an earlier life of the app
 * is retried rather than stranded.
 *
 * The engine runs at most one drain at a time, so when a drain starts nothing
 * THIS runtime sent is still in flight, and its own rows are always reclaimed.
 * A second runtime sharing the same database — a browser tab open beside the
 * installed app — may have a request genuinely open, and that row is left alone:
 * it carries that runtime's owner and the time it began. It is taken back when
 * the owner is no longer alive (`liveOwners` names the ones that are, from
 * `sender-liveness.ts`), when no owner was written (a row from before owners
 * existed), or when it has been open longer than `STALE_SEND_MS`, which no live
 * request outlasts. Without `liveOwners` only the age tells a left-behind row
 * from an open one, and a stamp from the future of this clock counts as stale.
 *
 * If a request is reclaimed anyway the worst case is a second delivery, which
 * is harmless by construction: it meets its own ledger row and is answered from
 * the stored result rather than applied again, which is what the idempotency key
 * is for and what `tests/integration/offline-drain.test.ts` proves against real
 * Postgres.
 */
export async function reclaimStuckSends(
  db: OfflineDb,
  now: number,
  owner?: string,
  liveOwners?: ReadonlySet<string>,
): Promise<number> {
  const stranded = (
    await db.pendingOps.where("status").equals("sending").toArray()
  ).filter(
    (op) =>
      op.sendingOwner == null ||
      op.sendingOwner === owner ||
      (liveOwners !== undefined && !liveOwners.has(op.sendingOwner)) ||
      op.sendingSince == null ||
      op.sendingSince > now ||
      now - op.sendingSince >= STALE_SEND_MS,
  );

  for (const op of stranded) {
    await db.pendingOps.update(op.seq, {
      status: "pending",
      lastError: "Interrupted before the server answered; it will try again.",
      lastAttemptAt: now,
      sendingOwner: null,
      sendingSince: null,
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
