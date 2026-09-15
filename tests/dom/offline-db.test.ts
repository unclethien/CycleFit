import "fake-indexeddb/auto";

import Dexie, { type Table } from "dexie";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearSnapshot,
  createOfflineDb,
  readRefreshMeta,
  readSnapshot,
  writeSnapshot,
  SNAPSHOT_REFRESH_KEY,
  type OfflineDb,
  type PendingOp,
} from "@/lib/offline/db";
import { enqueueOperation } from "@/lib/offline/queue";
import { refreshSnapshot } from "@/lib/offline/snapshot-refresh";
import { SNAPSHOT_KEYS, type WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";

import { completeSet, editSet } from "../fixtures/offline-operations";

/**
 * The offline store itself (docs/OFFLINE_SYNC.md §2, §9).
 *
 * Two properties here are the ones the whole offline story rests on, and neither
 * is provable by reading the schema string: that `seq` really does hand out
 * insert order regardless of what the clock says, and that the queue is still
 * there after the connection goes away. §9 calls the second one "standard
 * IndexedDB durability" — true, and worth a test anyway, because the way to lose
 * it is to key rows on something that changes between sessions.
 */

let opened: OfflineDb[] = [];
let counter = 0;

/** A private database per test; a shared name would leak state between them. */
function freshDb(): { db: OfflineDb; name: string } {
  const name = `offline-db-test-${++counter}`;
  const db = createOfflineDb(name);
  opened.push(db);
  return { db, name };
}

function reopen(name: string): OfflineDb {
  const db = createOfflineDb(name);
  opened.push(db);
  return db;
}

afterEach(async () => {
  for (const db of opened) {
    db.close();
    await db.delete();
  }
  opened = [];
});

function snapshotPayload(
  overrides?: Partial<WorkoutSnapshotPayload>,
): WorkoutSnapshotPayload {
  return {
    activeSession: null,
    todayPlan: null,
    exerciseNames: [
      {
        id: "018f9c3a-0000-7000-8000-00000000aaaa",
        name: "Back Squat",
        modality: "strength",
        laterality: "bilateral",
        substitutionFor: [],
        mediaGifPath: null,
        mediaImagePath: null,
      },
    ],
    preferences: {
      unitSystem: "imperial",
      effortScale: "rir",
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
    },
    ...overrides,
  };
}

describe("the pending-op table", () => {
  it("hands out seq in insert order", async () => {
    const { db } = freshDb();

    const first = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    const second = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });

    expect(second.seq).toBeGreaterThan(first.seq);
  });

  it("orders by seq even when the device clock runs backwards", async () => {
    const { db } = freshDb();

    // An NTP correction mid-session. §2 is explicit that ordering must survive
    // it, which is why the drain sorts on seq and not on createdAt or on the
    // timestamp inside the uuidv7 operation id.
    const earlier = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
      now: 1_700_000_000_000,
    });
    const later = await enqueueOperation(db, {
      operation: editSet(),
      queueGroup: "session-a",
      now: 1_600_000_000_000,
    });

    expect(later.createdAt).toBeLessThan(earlier.createdAt);

    const ordered = await db.pendingOps.orderBy("seq").toArray();
    expect(ordered.map((op) => op.opId)).toEqual([earlier.opId, later.opId]);
  });

  it("refuses a second row carrying an operation id already queued", async () => {
    const { db } = freshDb();
    const operation = completeSet();

    await enqueueOperation(db, { operation, queueGroup: "session-a" });

    // The `&opId` index. Without it a double-tap that reuses one id would sit in
    // the queue twice and be delivered twice — harmless server-side thanks to
    // the ledger, but it would make the unsynced count lie.
    await expect(
      enqueueOperation(db, { operation, queueGroup: "session-a" }),
    ).rejects.toThrow();
  });

  it("indexes the queue group so a check-in with no session is still found", async () => {
    const { db } = freshDb();

    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "checkin" });

    const found = await db.pendingOps.where("queueGroup").equals("checkin").toArray();
    expect(found).toHaveLength(1);
  });
});

describe("survival", () => {
  it("keeps queued operations across a new connection to the same database", async () => {
    const { db, name } = freshDb();
    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    db.close();

    // A refresh, a PWA reopen, a reboot — from IndexedDB's point of view all
    // three are this: a new connection to a database that already exists.
    const reopened = reopen(name);
    const rows = await reopened.pendingOps.toArray();

    expect(rows).toHaveLength(1);
    expect(rows[0]?.opId).toBe(queued.opId);
    expect(rows[0]?.seq).toBe(queued.seq);
  });

  it("keeps the cached snapshot across a new connection to the same database", async () => {
    const { db, name } = freshDb();
    const payload = snapshotPayload();
    await writeSnapshot(db, payload);
    db.close();

    // The whole point of the cache: force-quit, airplane mode, cold open. If it
    // did not survive this, an offline cold start would have nothing to render
    // and the phase's headline requirement would be unmet.
    expect(await readSnapshot(reopen(name))).toEqual(payload);
  });

  it("carries existing operations through an upgrade to a later schema", async () => {
    const { db, name } = freshDb();
    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    db.close();

    /**
     * A future version of the store, declared here because there is no v2 yet.
     * What is under test is not Dexie's upgrade machinery but our v1: rows keyed
     * on an auto-increment primary key survive an index being added, which is the
     * migration shape §2 anticipates ("the op-queue schema will evolve") and the
     * one that would silently drop real queued work if the key changed.
     */
    class UpgradedDb extends Dexie {
      pendingOps!: Table<PendingOp & { note?: string }, number>;

      constructor(dbName: string) {
        super(dbName);
        this.version(1).stores({
          pendingOps: "++seq, &opId, createdAt, status, queueGroup",
          snapshot: "key",
        });
        this.version(2).stores({
          pendingOps: "++seq, &opId, createdAt, status, queueGroup, kind",
          snapshot: "key",
        });
      }
    }

    const upgraded = new UpgradedDb(name);
    try {
      const rows = await upgraded.pendingOps.toArray();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.opId).toBe(queued.opId);

      // The index added by v2 is usable, so the upgrade really ran.
      const byKind = await upgraded.pendingOps
        .where("kind")
        .equals("complete_set")
        .toArray();
      expect(byKind).toHaveLength(1);
    } finally {
      upgraded.close();
      await upgraded.delete();
      // Deleted by the subclass; keep the shared teardown off it.
      opened = opened.filter((entry) => entry !== db);
    }
  });
});

describe("the snapshot cache", () => {
  it("round-trips a snapshot through the three keys §2 names", async () => {
    const { db } = freshDb();
    const payload = snapshotPayload();

    await writeSnapshot(db, payload);

    expect(await db.snapshot.count()).toBe(SNAPSHOT_KEYS.length);
    expect(await readSnapshot(db)).toEqual(payload);
  });

  it("replaces the whole snapshot rather than merging into it", async () => {
    const { db } = freshDb();

    await writeSnapshot(db, snapshotPayload());
    await writeSnapshot(db, snapshotPayload({ exerciseNames: [] }));

    // §2: overwritten wholesale. A merge would leave an exercise name behind
    // that today's plan no longer references.
    expect(await readSnapshot(db)).toEqual(snapshotPayload({ exerciseNames: [] }));
  });

  it("reads as absent when the cache was never written", async () => {
    const { db } = freshDb();
    expect(await readSnapshot(db)).toBeNull();
  });

  it("reads as absent when one key is missing rather than returning a torn snapshot", async () => {
    const { db } = freshDb();
    await writeSnapshot(db, snapshotPayload());
    await db.snapshot.delete("todayPlan");

    expect(await readSnapshot(db)).toBeNull();
  });

  it("ignores a cached row this build can no longer validate", async () => {
    const { db } = freshDb();
    await writeSnapshot(db, snapshotPayload());

    // A row written by another version of the app (§11). The offline cold start
    // has to degrade to "no cached workout", not throw inside the one screen
    // that must render with no network.
    await db.snapshot.put({ key: "exerciseNames", value: "not an array" });

    expect(await readSnapshot(db)).toBeNull();
  });

  it("leaves the queue alone when the cache is cleared", async () => {
    const { db } = freshDb();
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });
    await writeSnapshot(db, snapshotPayload());

    await clearSnapshot(db);

    expect(await readSnapshot(db)).toBeNull();
    // The cache is disposable. Unsent work never is.
    expect(await db.pendingOps.count()).toBe(1);
  });
});

/**
 * The fence that decides which refresh may replace the cache.
 *
 * It lives in the snapshot store as a reserved string key, so the properties
 * worth proving are about what OTHER readers see and about what survives a
 * write that goes wrong halfway.
 */
describe("the refresh fence", () => {
  it("is invisible to a reader that only knows the snapshot keys", async () => {
    const { db } = freshDb();
    const payload = snapshotPayload();

    await refreshSnapshot({ db, fetchSnapshot: () => Promise.resolve(payload) });

    // The row is there…
    expect(await db.snapshot.get(SNAPSHOT_REFRESH_KEY)).toBeDefined();
    expect(await db.snapshot.count()).toBe(SNAPSHOT_KEYS.length + 1);
    // …and the snapshot reads exactly as it did before the fence existed,
    // which is what makes it safe to add without a store version.
    expect(await readSnapshot(db)).toEqual(payload);
  });

  it("initialises from a cache written before it existed, without invalidating it", async () => {
    const { db } = freshDb();
    const payload = snapshotPayload();
    await writeSnapshot(db, payload);

    expect(await readRefreshMeta(db)).toEqual({
      issuedGeneration: 0,
      committedGeneration: 0,
      requestId: null,
      outcome: null,
    });
    expect(await readSnapshot(db)).toEqual(payload);
  });

  it("rolls the whole replacement back when the rows do not read back", async () => {
    const { db } = freshDb();
    const previous = snapshotPayload();
    await refreshSnapshot({ db, fetchSnapshot: () => Promise.resolve(previous) });
    const committed = (await readRefreshMeta(db)).committedGeneration;

    // Storage that accepts a write and hands back something else. Rare, and
    // exactly the case a write-then-read verification exists for: without the
    // rollback the device would be left with rows nobody has read successfully.
    const bulkGet = vi.spyOn(db.snapshot, "bulkGet").mockResolvedValueOnce([
      { key: "activeSession", value: null },
      { key: "todayPlan", value: null },
      // Not what the refresh below writes: the rows read back as the copy
      // that was already there.
      { key: "exerciseNames", value: previous.exerciseNames },
      { key: "preferences", value: previous.preferences },
    ]);

    await expect(
      refreshSnapshot({
        db,
        fetchSnapshot: () => Promise.resolve(snapshotPayload({ exerciseNames: [] })),
      }),
    ).rejects.toThrow(/read back/);

    bulkGet.mockRestore();

    // The previous copy is still whole, and the fence still points at it.
    expect(await readSnapshot(db)).toEqual(previous);
    const meta = await readRefreshMeta(db);
    expect(meta.committedGeneration).toBe(committed);
    expect(meta.outcome?.kind).toBe("failed");
  });

  it("keeps the previous rows and the queue when a refresh fails", async () => {
    const { db } = freshDb();
    const previous = snapshotPayload();
    await refreshSnapshot({ db, fetchSnapshot: () => Promise.resolve(previous) });
    await enqueueOperation(db, { operation: completeSet(), queueGroup: "session-a" });

    await expect(
      refreshSnapshot({
        db,
        fetchSnapshot: () => Promise.reject(new TypeError("Failed to fetch")),
      }),
    ).rejects.toThrow(/Failed to fetch/);

    expect(await readSnapshot(db)).toEqual(previous);
    expect(await db.pendingOps.count()).toBe(1);

    const meta = await readRefreshMeta(db);
    // The request that failed is the one marked failed; the copy the device
    // still holds is the one that committed before it.
    expect(meta.issuedGeneration).toBe(2);
    expect(meta.committedGeneration).toBe(1);
    expect(meta.outcome).toMatchObject({ kind: "failed" });
  });
});
