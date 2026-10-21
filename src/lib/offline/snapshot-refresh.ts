import { fetchJson } from "@/lib/query/fetch-json";
import {
  workoutSnapshotSchema,
  type WorkoutSnapshotPayload,
} from "@/lib/workouts/snapshot";

import {
  offlineDatabaseName,
  putSnapshotRows,
  readRefreshMeta,
  readSnapshot,
  verifySnapshotReadback,
  writeRefreshMeta,
  type OfflineDb,
  type SnapshotRefreshMeta,
} from "./db";
import { QUEUE_OWNER_HEADER } from "./queue-owner";
import { requestDeadlineMs, runWithDeadline } from "./request-deadline";
import { newOperationId } from "./uuid";

/** `GET /api/workouts/snapshot` for the queue's owner; the response is not validated here. */
export function fetchWorkoutSnapshot(
  queueOwnerId: string,
  signal?: AbortSignal,
): Promise<unknown> {
  return fetchJson<unknown>("/api/workouts/snapshot", {
    headers: { [QUEUE_OWNER_HEADER]: queueOwnerId },
    ...(signal ? { signal } : {}),
  });
}

/**
 * The same read under the request deadline.
 *
 * A refresh that never hears back would leave its caller waiting for as long as
 * the page lives — the Today control showing "Refreshing", the live query
 * loading. Failing at the deadline reads as an ordinary network failure there:
 * the cached copy stays, and the next refresh asks again.
 *
 * `cancel` is the caller's own withdrawal (a query that lost its last
 * observer). It is combined with the deadline by `runWithDeadline` rather than
 * `AbortSignal.any`, which iOS 16.4 does not have.
 */
export function fetchWorkoutSnapshotWithDeadline(
  queueOwnerId: string,
  cancel?: AbortSignal,
): Promise<unknown> {
  return runWithDeadline((signal) => fetchWorkoutSnapshot(queueOwnerId, signal), {
    deadlineMs: requestDeadlineMs(),
    ...(cancel ? { cancel } : {}),
  });
}

/**
 * The one way the offline read cache is replaced (docs/OFFLINE_SYNC.md §2).
 *
 * Three callers refresh the snapshot — the live query on mount and focus, the
 * drain after a productive queue group, and the manual control on Today — and
 * before this module they each fetched, validated and wrote on their own. Two of
 * them overlapping is not exotic: a drain finishing while the screen is
 * refocused is the ordinary case, and the slower response then landed last and
 * replaced the newer rows with older ones. A second tab signed in as the same
 * user made it worse, because the two runtimes share one IndexedDB.
 *
 * So every refresh takes a numbered turn before it asks the network anything,
 * and only the request still holding the latest turn is allowed to write. The
 * fence row lives in the snapshot store itself (`SNAPSHOT_REFRESH_KEY`), which
 * is what makes it work across tabs: IndexedDB serialises the transactions, so
 * "read the fence, write the rows, read them back, record the commit" is one
 * indivisible step whichever runtime runs it.
 *
 * What this module deliberately does NOT do: merge, retry, or touch the pending
 * queue. A refresh that fails leaves the previous committed copy and every
 * queued operation exactly where they were.
 */

export type SnapshotRefreshResult =
  /** This request held the fence and its rows are now on disk. */
  | { status: "committed"; snapshot: WorkoutSnapshotPayload; generation: number }
  /**
   * A newer request overtook this one, or the owner changed underneath it.
   *
   * `snapshot` is the committed state on disk, never this response: publishing
   * an overtaken response is precisely the regression the fence exists to stop.
   *
   * `reason` is the difference between "this account's disk was not written by
   * me" and "this is not this account's disk at all", and a caller that has
   * just changed the plan has to act on them differently. It is stated rather
   * than inferred from `snapshot` being null, because `overtaken` resolves to
   * null too whenever the device holds no committed copy yet — a first run, or
   * a database cleared since. Reading nullability as an owner change would call
   * the commonest starting state an account switch.
   *
   * Neither reason means this request's rows reached the disk. `overtaken` in
   * particular says only that a newer request holds the turn: that request may
   * still be in flight, may have failed, and may have asked the server BEFORE
   * the change this caller just made. Only `committed` is proof of persistence.
   */
  | {
      status: "superseded";
      reason: "overtaken" | "owner_changed";
      snapshot: WorkoutSnapshotPayload | null;
    }
  /** The server answered with something this build cannot use. */
  | { status: "invalid"; snapshot: WorkoutSnapshotPayload | null };

export type SnapshotRefreshOptions = {
  db: OfflineDb;
  /** Returns the raw response; validated here, never by the caller. */
  fetchSnapshot: () => Promise<unknown>;
  /**
   * The account this refresh was started for.
   *
   * Checked against the database's own name at commit time. A user switching
   * accounts mid-request leaves the in-flight response bound to the previous
   * queue, and the fence cannot see that: the generations belong to the old
   * database and would still line up.
   */
  owner?: string | null;
  now?: () => number;
  /** Seam for deterministic request identities in tests. */
  newRequestId?: () => string;
};

/**
 * Reserves a turn, fetches, and commits under the fence.
 *
 * Rejects only for reasons the caller has to know about — the network, or
 * storage refusing the write. A validation failure resolves as `invalid`,
 * because the queue's work still reached the server and a cache this build
 * cannot read is not a drain failure.
 */
export async function refreshSnapshot(
  options: SnapshotRefreshOptions,
): Promise<SnapshotRefreshResult> {
  const { db, fetchSnapshot } = options;
  const now = options.now ?? (() => Date.now());
  const mintRequestId = options.newRequestId ?? newOperationId;

  const reservation = await db.transaction("rw", db.snapshot, async () => {
    const meta = await readRefreshMeta(db);
    const reserved: SnapshotRefreshMeta = {
      issuedGeneration: meta.issuedGeneration + 1,
      committedGeneration: meta.committedGeneration,
      requestId: mintRequestId(),
      outcome: meta.outcome,
    };
    await writeRefreshMeta(db, reserved);
    return reserved;
  });

  let response: unknown;
  try {
    // Outside every transaction on purpose: an IndexedDB transaction that waits
    // on a request is committed by the browser the moment the microtask queue
    // drains, and on iOS it is simply aborted.
    response = await fetchSnapshot();
  } catch (error) {
    await recordFailure(db, reservation, now(), errorMessage(error));
    throw error;
  }

  const parsed = workoutSnapshotSchema.safeParse(response);
  if (!parsed.success) {
    console.warn("The workout snapshot response failed validation; keeping the cache.");
    await recordFailure(
      db,
      reservation,
      now(),
      "The snapshot response did not match the expected shape.",
    );
    return { status: "invalid", snapshot: await readSnapshot(db) };
  }

  if (!ownsDatabase(db, options.owner)) {
    // The account changed while the response was in flight. The rows would land
    // in the previous user's database, and nothing about them describes the
    // person now signed in.
    return { status: "superseded", reason: "owner_changed", snapshot: null };
  }

  try {
    return await db.transaction("rw", db.snapshot, async () => {
      const meta = await readRefreshMeta(db);

      if (
        meta.issuedGeneration !== reservation.issuedGeneration ||
        meta.requestId !== reservation.requestId
      ) {
        // Overtaken. The fence row is left alone: it describes the request that
        // holds the turn now, and an older response has nothing to say about it.
        return {
          status: "superseded",
          reason: "overtaken",
          snapshot: await readSnapshot(db),
        };
      }

      await putSnapshotRows(db, parsed.data);
      // Throws on any mismatch, which rolls back the rows AND the fence update
      // in this same transaction — the previous copy survives intact.
      await verifySnapshotReadback(db, parsed.data);

      await writeRefreshMeta(db, {
        issuedGeneration: meta.issuedGeneration,
        committedGeneration: meta.issuedGeneration,
        requestId: meta.requestId,
        outcome: { kind: "committed", at: now() },
      });

      return {
        status: "committed",
        snapshot: parsed.data,
        generation: meta.issuedGeneration,
      };
    });
  } catch (error) {
    await recordFailure(db, reservation, now(), errorMessage(error));
    throw error;
  } finally {
    // Announced after the transaction has actually committed, so a listener
    // that re-reads the database sees the rows this refresh wrote.
    await announceIfCommitted(db, reservation);
  }
}

/**
 * Marks this request's own failure, and only while it still holds the fence.
 *
 * A request that has been overtaken must not write a failure over the newer
 * request's reservation: the newer one may be about to commit, and the screen
 * would report a failure that belongs to a response nobody is waiting for.
 */
async function recordFailure(
  db: OfflineDb,
  reservation: SnapshotRefreshMeta,
  at: number,
  error: string,
): Promise<void> {
  try {
    await db.transaction("rw", db.snapshot, async () => {
      const meta = await readRefreshMeta(db);
      if (
        meta.issuedGeneration !== reservation.issuedGeneration ||
        meta.requestId !== reservation.requestId
      ) {
        return;
      }

      await writeRefreshMeta(db, { ...meta, outcome: { kind: "failed", at, error } });
    });
  } catch {
    // The fence is coordination, not the user's work. Losing the record of a
    // failure must not turn a failed refresh into a failed anything else.
  }
}

/** Whether `db` is still the database of the account this refresh was for. */
function ownsDatabase(db: OfflineDb, owner: string | null | undefined): boolean {
  if (owner == null) return true;
  return db.name === offlineDatabaseName(owner);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "The snapshot could not be saved.";
}

async function announceIfCommitted(
  db: OfflineDb,
  reservation: SnapshotRefreshMeta,
): Promise<void> {
  try {
    const meta = await readRefreshMeta(db);
    if (meta.committedGeneration === reservation.issuedGeneration) {
      publishSnapshotCommit(db.name, meta.committedGeneration);
    }
  } catch {
    // A notification nobody can send is not a reason to fail the refresh that
    // already succeeded; the next foreground check re-reads the database anyway.
  }
}

/**
 * Same-owner tabs, and anything in this one that is watching.
 *
 * The readiness line is derived from what is on disk, and a second tab
 * replacing the snapshot changes that answer without this tab doing anything.
 * `BroadcastChannel` is the only way one tab hears about another's IndexedDB
 * write, and it is guarded because jsdom and older WebKit may not have it.
 */
export type SnapshotCommitEvent = { dbName: string; generation: number };

type SnapshotCommitListener = (event: SnapshotCommitEvent) => void;

const listeners = new Map<string, Set<SnapshotCommitListener>>();
const channels = new Map<string, BroadcastChannel>();

function channelName(dbName: string): string {
  return `${dbName}-snapshot-refresh`;
}

function openChannel(dbName: string): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  try {
    return new BroadcastChannel(channelName(dbName));
  } catch {
    return null;
  }
}

export function subscribeToSnapshotCommits(
  dbName: string,
  listener: SnapshotCommitListener,
): () => void {
  const existing = listeners.get(dbName) ?? new Set<SnapshotCommitListener>();
  existing.add(listener);
  listeners.set(dbName, existing);

  if (!channels.has(dbName)) {
    const channel = openChannel(dbName);
    if (channel) {
      channel.onmessage = (event: MessageEvent) => {
        const generation = (event.data as { generation?: unknown } | null)?.generation;
        if (typeof generation === "number") notifyLocal(dbName, generation);
      };
      channels.set(dbName, channel);
    }
  }

  return () => {
    const current = listeners.get(dbName);
    current?.delete(listener);
    if (current && current.size > 0) return;

    listeners.delete(dbName);
    channels.get(dbName)?.close();
    channels.delete(dbName);
  };
}

function notifyLocal(dbName: string, generation: number): void {
  for (const listener of listeners.get(dbName) ?? []) {
    listener({ dbName, generation });
  }
}

/**
 * Tells this tab's listeners directly and every other tab over the channel.
 *
 * Posted through the subscriber's own channel when there is one: a channel does
 * not deliver to itself, but a second channel object in the same document would
 * deliver to the subscriber's, and the listeners would run twice per commit.
 */
export function publishSnapshotCommit(dbName: string, generation: number): void {
  notifyLocal(dbName, generation);

  const subscribed = channels.get(dbName);
  if (subscribed) {
    subscribed.postMessage({ generation });
    return;
  }

  const channel = openChannel(dbName);
  if (!channel) return;
  channel.postMessage({ generation });
  channel.close();
}
