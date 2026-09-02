import "fake-indexeddb/auto";

import { afterEach, describe, expect, it } from "vitest";

import { addSet, removeSet } from "@/features/workouts/set-operations";
import { createOfflineDb, type OfflineDb } from "@/lib/offline/db";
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
