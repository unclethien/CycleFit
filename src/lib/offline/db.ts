import Dexie, { type Table } from "dexie";

import type { OperationKind } from "@/lib/workouts/operations";
import {
  workoutSnapshotSchema,
  SNAPSHOT_KEYS,
  type SnapshotKey,
  type WorkoutSnapshotPayload,
} from "@/lib/workouts/snapshot";

/**
 * The offline store (docs/OFFLINE_SYNC.md §2).
 *
 * Two tables with very different jobs. `pendingOps` is the durable write queue
 * and is the only authority for work the server has not acknowledged yet.
 * `snapshot` is a read cache for the offline app shell — never a source of
 * truth, never merged with pending operations for storage, and overwritten
 * wholesale on every refresh.
 *
 * Dexie rather than raw `idb` (see the offline research report): `.version()
 * .stores()` migrations, because this schema will evolve while real queued work
 * is sitting in it, and indexed `.where().sortBy()` for the FIFO drain.
 *
 * Client-only. Nothing here is imported by a Server Component or a Route
 * Handler, and the singleton below is lazy so that merely importing this module
 * during a server render touches no IndexedDB that does not exist there.
 */

export type PendingOpStatus = "pending" | "sending" | "failed";

/**
 * One queued mutation.
 *
 * The envelope fields (`opId`, `kind`, `entityId`, `payload`) are exactly what
 * `POST /api/workouts/ops` takes, so the drain posts the row rather than
 * rebuilding a request from it. Everything else is queue bookkeeping and is
 * never sent — the server keeps its own account of an operation in
 * `client_operations`, which is the authority the moment it exists.
 */
export type PendingOp = {
  /**
   * Auto-increment insert order, and the drain's ONLY sort key (§2).
   *
   * Not `createdAt` and not the timestamp inside `opId`: an NTP correction
   * mid-session moves a device clock backwards, and two operations that were
   * queued in a definite order must not swap because of it.
   */
  seq: number;
  /** UUIDv7; the idempotency identity the server dedupes on. */
  opId: string;
  kind: OperationKind;
  /**
   * The FIFO group, which is the session id for session-scoped operations.
   *
   * §2 calls this `sessionId`, but `checkin` belongs to no session, and
   * IndexedDB does not index `undefined` — a check-in keyed that way would be
   * invisible to the drain's `where(...)` and would never be sent at all. Every
   * check-in shares one group instead, which is also what preserves their order:
   * two check-ins for the same date resolve last-write-wins server-side, so the
   * later one must not overtake the earlier.
   */
  queueGroup: string;
  /** The row the operation targets; kind-dependent, per `entity_id`. */
  entityId: string;
  /** Already validated against `workoutOperationSchema` when enqueued. */
  payload: unknown;
  /** Milliseconds since epoch, for display only. Ordering is `seq`'s job. */
  createdAt: number;
  status: PendingOpStatus;
  attempts: number;
  lastError: string | null;
  lastAttemptAt: number | null;
};

/** A row on its way in, before Dexie assigns the auto-increment key. */
export type NewPendingOp = Omit<PendingOp, "seq">;

/**
 * One of the three snapshot keys §2 names.
 *
 * Stored as `unknown` and validated on the way out as well as in. A row written
 * by an earlier build can be read by a later one (§11), so the read is a
 * boundary too — and a snapshot that fails to validate degrades to "no cached
 * workout" rather than throwing inside the one screen that has to render with
 * no network.
 */
export type SnapshotRow = {
  key: SnapshotKey;
  value: unknown;
};

export class OfflineDb extends Dexie {
  /**
   * The third parameter is the INSERT type: `seq` is Dexie's own auto-increment
   * key, so a row on its way in does not have one yet and must not have to
   * pretend it does.
   */
  pendingOps!: Table<PendingOp, number, NewPendingOp>;
  snapshot!: Table<SnapshotRow, string>;

  constructor(name: string) {
    super(name);
    this.version(1).stores({
      pendingOps: "++seq, &opId, createdAt, status, queueGroup",
      snapshot: "key",
    });
  }
}

export const OFFLINE_DATABASE_NAME = "cyclefit-offline";

/**
 * A database by name.
 *
 * Exported beside the singleton so a test can hold an isolated store, and so
 * "the queue survives a reload" is expressible: close the connection, open the
 * same name again, and the rows are still there because IndexedDB kept them.
 */
export function createOfflineDb(name: string = OFFLINE_DATABASE_NAME): OfflineDb {
  return new OfflineDb(name);
}

/**
 * The queue's name for one user.
 *
 * IndexedDB is scoped to the origin, not to whoever is signed in, and the
 * server takes the user from the session cookie rather than from the operation.
 * A single shared store therefore lets one person's queued work be delivered
 * under the next person's session on the same browser — their check-in, their
 * bodyweight, filed against someone else. Giving each user their own database
 * makes that impossible to express rather than merely guarded against, and it
 * leaves the first user's unsynced work intact for when they sign back in.
 */
export function offlineDatabaseName(userId: string): string {
  return `${OFFLINE_DATABASE_NAME}-${userId}`;
}

let singleton: OfflineDb | undefined;
let singletonName: string | undefined;

/**
 * The app's one connection for the signed-in user, opened on first use.
 *
 * Reopens under a new name when the user changes. The previous handle is
 * dropped but deliberately NOT closed: a drain may still be unwinding against
 * it, and closing a database mid-request surfaces as an unhandled rejection
 * rather than the handled storage failure the engine knows what to do with.
 * Leaving it to be collected costs an idle connection that nothing drains,
 * because stopping the old engine is what actually ends the old queue's work.
 */
export function getOfflineDb(userId: string): OfflineDb {
  const name = offlineDatabaseName(userId);

  if (singleton && singletonName === name) return singleton;

  singletonName = name;
  singleton = createOfflineDb(name);

  return singleton;
}

/**
 * Forgets the connection.
 *
 * A test seam. It does not close the handle, for the reason above — a caller
 * that genuinely needs the database shut has to be sure nothing is mid-drain.
 */
export function forgetOfflineDb(): void {
  singleton = undefined;
  singletonName = undefined;
}

/**
 * Replaces the whole snapshot in one transaction.
 *
 * Atomic because §2 makes the snapshot the offline cold start's only input: a
 * write that lands `todayPlan` and then fails before `activeSession` would leave
 * a plan from after a substitution beside a session from before it, and that
 * torn pair is exactly what the screen would then render.
 */
export async function writeSnapshot(
  db: OfflineDb,
  payload: WorkoutSnapshotPayload,
): Promise<void> {
  await db.transaction("rw", db.snapshot, async () => {
    await db.snapshot.bulkPut(
      SNAPSHOT_KEYS.map((key) => ({ key, value: payload[key] })),
    );
  });
}

/**
 * The cached snapshot, or null when there is none or it no longer validates.
 *
 * Returns null rather than throwing on a bad row for the same reason the write
 * is atomic: the caller is the offline cold start, and "I have no cached
 * workout" is a state it can render. An exception is not.
 */
export async function readSnapshot(
  db: OfflineDb,
): Promise<WorkoutSnapshotPayload | null> {
  const rows = await db.snapshot.bulkGet([...SNAPSHOT_KEYS]);
  if (rows.some((row) => row === undefined)) return null;

  const candidate: Record<string, unknown> = {};
  for (const row of rows) {
    if (row) candidate[row.key] = row.value;
  }

  const parsed = workoutSnapshotSchema.safeParse(candidate);
  if (!parsed.success) {
    console.warn(
      "The cached workout snapshot no longer matches the expected shape and was ignored.",
    );
    return null;
  }

  return parsed.data;
}

/** Drops the read cache. The queue is deliberately untouched. */
export async function clearSnapshot(db: OfflineDb): Promise<void> {
  await db.snapshot.clear();
}
