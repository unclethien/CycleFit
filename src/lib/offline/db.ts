import Dexie, { type Table } from "dexie";
import { z } from "zod";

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
  /**
   * The server's machine-readable code for the refusal that parked this row.
   * Not indexed, so a row written before it existed simply reads as absent.
   */
  lastErrorCode?: string | null;
  lastAttemptAt: number | null;
  /**
   * Which runtime has this row in flight, and since when (milliseconds since
   * epoch), while `status` is `sending`. Not indexed, so a row written before
   * they existed reads as absent, and an absent owner reads as "nobody can
   * still be sending this".
   */
  sendingOwner?: string | null;
  sendingSince?: number | null;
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
  key: SnapshotKey | typeof SNAPSHOT_REFRESH_KEY;
  value: unknown;
};

/**
 * Where the refresh fence lives.
 *
 * A reserved string key in the existing snapshot store rather than a new table:
 * `readSnapshot` reads exactly `SNAPSHOT_KEYS` and nothing else, so a build that
 * predates this row never sees it, and a build that predates the row's OWNER
 * still reads the workout beside it. A new store would mean a Dexie version
 * bump on a database that is holding somebody's unsynced sets.
 *
 * Deliberately not a member of `SNAPSHOT_KEYS`: adding it there would make every
 * snapshot cached before this existed fail the whole-object parse and read back
 * as "no cached workout".
 */
export const SNAPSHOT_REFRESH_KEY = "__refresh";

/** How the last refresh this database heard about ended. */
export type SnapshotRefreshOutcome = {
  kind: "committed" | "failed" | "superseded";
  /** Milliseconds since epoch, for display and ordering only. */
  at: number;
  error?: string | undefined;
};

/**
 * The cross-tab fence for snapshot replacement.
 *
 * `issuedGeneration` is bumped when a refresh reserves its turn, before the
 * request goes out; `committedGeneration` only moves when that same request's
 * rows have been written AND read back. A response whose generation is no longer
 * the issued one belongs to a request another tab — or another trigger in this
 * one — has already overtaken, and writing it would replace newer rows with
 * older ones.
 */
export type SnapshotRefreshMeta = {
  issuedGeneration: number;
  committedGeneration: number;
  /** Identity of the request that holds `issuedGeneration`. */
  requestId: string | null;
  outcome: SnapshotRefreshOutcome | null;
};

const snapshotRefreshMetaSchema = z.object({
  issuedGeneration: z.number().int().min(0),
  committedGeneration: z.number().int().min(0),
  requestId: z.string().nullable(),
  outcome: z
    .object({
      kind: z.enum(["committed", "failed", "superseded"]),
      at: z.number(),
      error: z.string().optional(),
    })
    .nullable(),
});

/**
 * What a database with no fence row reads as.
 *
 * Zeros rather than an absent value, so a cached workout written before the
 * fence existed keeps working: the first refresh reserves generation 1 against
 * it and nothing about the workout rows is invalidated by the initialisation.
 */
export const INITIAL_SNAPSHOT_REFRESH_META: SnapshotRefreshMeta = {
  issuedGeneration: 0,
  committedGeneration: 0,
  requestId: null,
  outcome: null,
};

/**
 * The fence row, initialised lazily.
 *
 * Safe to call inside an open `rw` transaction on `snapshot` — Dexie joins the
 * surrounding transaction — which is what the reserve and commit steps rely on.
 * A row this build cannot parse reads as the initial fence rather than throwing:
 * coordination state is not the user's work, and refusing to refresh because of
 * it would be worse than starting the count again.
 */
export async function readRefreshMeta(db: OfflineDb): Promise<SnapshotRefreshMeta> {
  const row = await db.snapshot.get(SNAPSHOT_REFRESH_KEY);
  if (!row) return INITIAL_SNAPSHOT_REFRESH_META;

  const parsed = snapshotRefreshMetaSchema.safeParse(row.value);
  return parsed.success ? parsed.data : INITIAL_SNAPSHOT_REFRESH_META;
}

/** Writes the fence row. Joins the caller's transaction when there is one. */
export async function writeRefreshMeta(
  db: OfflineDb,
  meta: SnapshotRefreshMeta,
): Promise<void> {
  await db.snapshot.put({ key: SNAPSHOT_REFRESH_KEY, value: meta });
}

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
    await putSnapshotRows(db, payload);
  });
}

/**
 * The rows themselves, without a transaction of their own.
 *
 * Separate from `writeSnapshot` so the fenced refresh can put them inside the
 * transaction that also checks the fence and reads them back: the check, the
 * write and the verification have to succeed or roll back together, or a
 * readback failure would leave half a snapshot on the device.
 */
export async function putSnapshotRows(
  db: OfflineDb,
  payload: WorkoutSnapshotPayload,
): Promise<void> {
  await db.snapshot.bulkPut(SNAPSHOT_KEYS.map((key) => ({ key, value: payload[key] })));
}

/**
 * Reads the rows back and proves they are the payload that was just written.
 *
 * Throws rather than returning a verdict, because the only correct response to
 * a snapshot that did not survive its own write is to roll the whole
 * replacement back: the caller runs this inside the write transaction, so the
 * previous copy — which at least parsed once — stays on the device.
 *
 * Structural comparison rather than `JSON.stringify` equality: both sides are
 * Zod output, but key order is not part of the value, and an ordering
 * difference between the parse of a structured clone and the parse of the
 * response is not a corrupted cache.
 */
export async function verifySnapshotReadback(
  db: OfflineDb,
  payload: WorkoutSnapshotPayload,
): Promise<void> {
  const rows = await db.snapshot.bulkGet([...SNAPSHOT_KEYS]);
  if (rows.some((row) => row === undefined)) {
    throw new Error("The snapshot could not be read back after it was written.");
  }

  const candidate: Record<string, unknown> = {};
  for (const row of rows) {
    if (row) candidate[row.key] = row.value;
  }

  const parsed = workoutSnapshotSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new Error("The snapshot read back in a shape this app cannot use.");
  }

  if (!deepEquals(parsed.data, payload)) {
    throw new Error("The snapshot read back differently from what was written.");
  }
}

/** Structural equality over the JSON-shaped values a snapshot is made of. */
function deepEquals(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return false;
  }

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => deepEquals(item, b[index]));
  }

  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;

  return keys.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(right, key) &&
      deepEquals(left[key], right[key]),
  );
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
