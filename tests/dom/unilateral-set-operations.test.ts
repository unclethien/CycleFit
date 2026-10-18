import "fake-indexeddb/auto";

import { afterEach, describe, expect, it } from "vitest";

import {
  addSet,
  removeSet,
  restoreSets,
  uncompleteSet,
} from "@/features/workouts/set-operations";
import { createOfflineDb, type OfflineDb } from "@/lib/offline/db";
import { toOperation } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";

let db: OfflineDb | null = null;

function freshDb(): OfflineDb {
  db = createOfflineDb(`unilateral-set-operations-${newOperationId()}`);
  return db;
}

afterEach(async () => {
  if (db === null) return;
  db.close();
  await db.delete();
  db = null;
});

describe("unilateral logical-set durability", () => {
  it("stores both added sides together with reciprocal sibling metadata", async () => {
    const database = freshDb();
    const ids = await addSet(database, {
      sessionId: newOperationId(),
      exerciseLogId: newOperationId(),
      setNumber: 4,
      sides: ["left", "right"],
    });

    const rows = await database.pendingOps.orderBy("seq").toArray();
    expect(rows.map((row) => row.entityId)).toEqual(ids);
    expect(rows.map((row) => row.payload)).toEqual([
      expect.objectContaining({ side: "left", siblingSetLogId: ids[1] }),
      expect.objectContaining({ side: "right", siblingSetLogId: ids[0] }),
    ]);
  });

  it("rolls the first side back when storage fails on the second", async () => {
    const database = freshDb();
    let writes = 0;
    database.pendingOps.hook("creating", () => {
      writes += 1;
      if (writes === 2) throw new Error("simulated storage failure");
    });

    await expect(
      addSet(database, {
        sessionId: newOperationId(),
        exerciseLogId: newOperationId(),
        setNumber: 4,
        sides: ["left", "right"],
      }),
    ).rejects.toThrow("simulated storage failure");

    expect(await database.pendingOps.count()).toBe(0);
  });

  it("stores removal of both physical rows in one logical action", async () => {
    const database = freshDb();
    const ids = [newOperationId(), newOperationId()];

    await removeSet(database, {
      sessionId: newOperationId(),
      setLogIds: ids,
    });

    const rows = await database.pendingOps.orderBy("seq").toArray();
    expect(rows.map((row) => row.entityId)).toEqual(ids);
    expect(rows.map((row) => row.payload)).toEqual([
      { siblingSetLogId: ids[1] },
      { siblingSetLogId: ids[0] },
    ]);
  });

  it("rolls the first removal back when storage fails on the second", async () => {
    const database = freshDb();
    let writes = 0;
    database.pendingOps.hook("creating", () => {
      writes += 1;
      if (writes === 2) throw new Error("simulated storage failure");
    });

    await expect(
      removeSet(database, {
        sessionId: newOperationId(),
        setLogIds: [newOperationId(), newOperationId()],
      }),
    ).rejects.toThrow("simulated storage failure");

    expect(await database.pendingOps.count()).toBe(0);
  });
});

const COMPLETED_AT = "2026-08-29T15:20:00.000Z";

function removedSet(
  overrides: Partial<Parameters<typeof restoreSets>[1]["sets"][number]>,
) {
  return {
    id: newOperationId(),
    setNumber: 2,
    isWarmup: false,
    side: "both" as const,
    completed: true,
    completedAt: COMPLETED_AT,
    loadKg: "61.23",
    addedLoadKg: null,
    assistedLoadKg: null,
    bodyweightKg: null,
    reps: 5,
    durationSeconds: null,
    distanceM: null,
    speedKmh: null,
    inclinePct: null,
    rir: 2,
    rpe: null,
    effortScale: "rir" as const,
    entryUnit: "lb" as const,
    ...overrides,
  };
}

describe("taking a tick back", () => {
  it("queues one edit that only says the set is not completed", async () => {
    const database = freshDb();
    const setLogId = newOperationId();

    await uncompleteSet(database, { sessionId: newOperationId(), setLogId });

    const rows = await database.pendingOps.orderBy("seq").toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "edit_set",
      entityId: setLogId,
      payload: { completed: false },
    });
    expect(toOperation(rows[0]!)).toMatchObject({ kind: "edit_set" });
  });
});

describe("putting removed sets back", () => {
  it("re-adds a completed set under its own id with what it held", async () => {
    const database = freshDb();
    const set = removedSet({});
    const exerciseLogId = newOperationId();

    await restoreSets(database, {
      sessionId: newOperationId(),
      exerciseLogId,
      sets: [set],
    });

    const [row] = await database.pendingOps.orderBy("seq").toArray();
    expect(row).toMatchObject({ kind: "add_set", entityId: set.id });
    expect(row?.payload).toEqual({
      exerciseLogId,
      setNumber: 2,
      completed: true,
      completedAt: COMPLETED_AT,
      loadKg: 61.23,
      reps: 5,
      rir: 2,
      effortScale: "rir",
      entryUnit: "lb",
    });
    // Whatever it stores, the wire still accepts it.
    expect(toOperation(row!)).toMatchObject({ kind: "add_set" });
  });

  it("brings an unrecorded set back unrecorded", async () => {
    const database = freshDb();
    const set = removedSet({
      completed: false,
      completedAt: null,
      loadKg: null,
      reps: null,
      rir: null,
      effortScale: null,
      entryUnit: null,
    });

    await restoreSets(database, {
      sessionId: newOperationId(),
      exerciseLogId: newOperationId(),
      sets: [set],
    });

    const [row] = await database.pendingOps.orderBy("seq").toArray();
    expect(row?.payload).not.toHaveProperty("completed");
    expect(row?.payload).not.toHaveProperty("completedAt");
    expect(toOperation(row!)).toMatchObject({ kind: "add_set" });
  });

  it("leaves out an effort rating that has no scale, and a unit that has no load", async () => {
    const database = freshDb();
    const set = removedSet({ loadKg: null, rir: 3, effortScale: null });

    await restoreSets(database, {
      sessionId: newOperationId(),
      exerciseLogId: newOperationId(),
      sets: [set],
    });

    const [row] = await database.pendingOps.orderBy("seq").toArray();
    expect(row?.payload).not.toHaveProperty("rir");
    expect(row?.payload).not.toHaveProperty("entryUnit");
    expect(toOperation(row!)).toMatchObject({ kind: "add_set" });
  });

  it("restores both sides of a unilateral set with reciprocal sibling metadata", async () => {
    const database = freshDb();
    const left = removedSet({ side: "left", setNumber: 3, reps: 8 });
    const right = removedSet({ side: "right", setNumber: 3, reps: 6 });

    await restoreSets(database, {
      sessionId: newOperationId(),
      exerciseLogId: newOperationId(),
      sets: [left, right],
    });

    const rows = await database.pendingOps.orderBy("seq").toArray();
    expect(rows.map((row) => row.entityId)).toEqual([left.id, right.id]);
    expect(rows.map((row) => row.payload)).toEqual([
      expect.objectContaining({ side: "left", siblingSetLogId: right.id, reps: 8 }),
      expect.objectContaining({ side: "right", siblingSetLogId: left.id, reps: 6 }),
    ]);
  });

  it("rolls the first side back when storage fails on the second", async () => {
    const database = freshDb();
    let writes = 0;
    database.pendingOps.hook("creating", () => {
      writes += 1;
      if (writes === 2) throw new Error("simulated storage failure");
    });

    await expect(
      restoreSets(database, {
        sessionId: newOperationId(),
        exerciseLogId: newOperationId(),
        sets: [removedSet({ side: "left" }), removedSet({ side: "right" })],
      }),
    ).rejects.toThrow("simulated storage failure");

    expect(await database.pendingOps.count()).toBe(0);
  });
});
