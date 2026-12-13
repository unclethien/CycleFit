import "fake-indexeddb/auto";

import { afterEach, describe, expect, it } from "vitest";

import { completeSet, editSet } from "@/features/workouts/set-operations";
import { createOfflineDb, type OfflineDb } from "@/lib/offline/db";
import { toOperation } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import { setVariantFor } from "@/lib/workouts/modality";
import { workoutOperationSchema } from "@/lib/workouts/operations";
import { emptyEntry, type SetEntry } from "@/lib/workouts/set-entry";

/**
 * What a set write says about a cell the lifter emptied: `null` where the set
 * holds a value, so the stored number is really cleared, and nothing at all
 * where there was nothing to clear.
 */

let db: OfflineDb | null = null;

function freshDb(): OfflineDb {
  db = createOfflineDb(`set-operations-clear-${newOperationId()}`);
  return db;
}

afterEach(async () => {
  if (db === null) return;
  db.close();
  await db.delete();
  db = null;
});

const strength = setVariantFor({ modality: "strength" });

const NOTHING_STORED = {
  loadKg: null,
  addedLoadKg: null,
  assistedLoadKg: null,
  reps: null,
  durationSeconds: null,
  distanceM: null,
  speedKmh: null,
  inclinePct: null,
};

function entry(values: Partial<SetEntry>): SetEntry {
  return { ...emptyEntry(), ...values };
}

async function onlyPayload(database: OfflineDb): Promise<Record<string, unknown>> {
  const rows = await database.pendingOps.orderBy("seq").toArray();
  expect(rows).toHaveLength(1);
  // What the queue holds must still be an operation the server accepts.
  expect(workoutOperationSchema.safeParse(toOperation(rows[0]!)).success).toBe(true);
  return rows[0]!.payload as Record<string, unknown>;
}

describe("a cleared cell on a stored set", () => {
  it("sends null for a load the lifter emptied, and no unit with it", async () => {
    const database = freshDb();

    await editSet(database, {
      sessionId: newOperationId(),
      setLogId: newOperationId(),
      entry: entry({ reps: 8 }),
      stored: { ...NOTHING_STORED, loadKg: "60.00", reps: 8 },
      blank: ["load"],
      unit: "kg",
      variant: strength,
      bodyweightKg: null,
    });

    expect(await onlyPayload(database)).toEqual({ loadKg: null, reps: 8 });
  });

  it("sends null on a re-tick for a load emptied after the untick", async () => {
    const database = freshDb();

    await completeSet(database, {
      sessionId: newOperationId(),
      setLogId: newOperationId(),
      entry: entry({ reps: 8 }),
      stored: { ...NOTHING_STORED, loadKg: "60.00", reps: 8 },
      blank: ["load"],
      unit: "lb",
      variant: strength,
      bodyweightKg: null,
      now: new Date("2026-12-13T15:00:00Z"),
    });

    expect(await onlyPayload(database)).toEqual({
      loadKg: null,
      reps: 8,
      completedAt: "2026-12-13T15:00:00.000Z",
    });
  });

  it("says nothing about an empty cell the set never held a value for", async () => {
    const database = freshDb();

    await completeSet(database, {
      sessionId: newOperationId(),
      setLogId: newOperationId(),
      entry: entry({ reps: 8 }),
      stored: NOTHING_STORED,
      unit: "kg",
      variant: strength,
      bodyweightKg: null,
      now: new Date("2026-12-13T15:00:00Z"),
    });

    expect(await onlyPayload(database)).toEqual({
      reps: 8,
      completedAt: "2026-12-13T15:00:00.000Z",
    });
  });

  it("never clears a measurement the row does not show", async () => {
    const database = freshDb();

    await editSet(database, {
      sessionId: newOperationId(),
      setLogId: newOperationId(),
      entry: entry({ load: 60, reps: 9 }),
      // A duration no strength row shows, from some older write.
      stored: { ...NOTHING_STORED, loadKg: "60.00", reps: 8, durationSeconds: 30 },
      unit: "kg",
      variant: strength,
      bodyweightKg: null,
    });

    expect(await onlyPayload(database)).toEqual({
      loadKg: 60,
      entryUnit: "kg",
      reps: 9,
    });
  });

  it("never clears a value whose cell is not blank, whatever the entry says", async () => {
    const database = freshDb();

    // The load cell held "60..5": no number, but not emptied by the lifter.
    await editSet(database, {
      sessionId: newOperationId(),
      setLogId: newOperationId(),
      entry: entry({ reps: 9 }),
      stored: { ...NOTHING_STORED, loadKg: "60.00", reps: 8 },
      blank: [],
      unit: "kg",
      variant: strength,
      bodyweightKg: null,
    });

    expect(await onlyPayload(database)).toEqual({ reps: 9 });
  });

  it("clears nothing for a caller that does not say which cells are blank", async () => {
    const database = freshDb();

    const filed = await editSet(database, {
      sessionId: newOperationId(),
      setLogId: newOperationId(),
      entry: entry({}),
      stored: { ...NOTHING_STORED, loadKg: "60.00", reps: 8 },
      unit: "kg",
      variant: strength,
      bodyweightKg: null,
    });

    expect(filed).toBe(false);
  });

  it("files an edit that only clears, which is a real correction", async () => {
    const database = freshDb();

    const filed = await editSet(database, {
      sessionId: newOperationId(),
      setLogId: newOperationId(),
      entry: entry({}),
      stored: { ...NOTHING_STORED, reps: 8 },
      blank: ["load", "reps"],
      unit: "kg",
      variant: strength,
      bodyweightKg: null,
    });

    expect(filed).toBe(true);
    expect(await onlyPayload(database)).toEqual({ reps: null });
  });
});
