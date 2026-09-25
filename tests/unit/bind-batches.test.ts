import { describe, expect, it } from "vitest";
import { getTableColumns } from "drizzle-orm";

import {
  bindBatches,
  insertBatches,
  MAX_BIND_PARAMETERS,
} from "@/server/db/bind-batches";
import { estimated1rms, workoutImportRecords } from "@/server/db/schema";

const numbers = (count: number) => Array.from({ length: count }, (_, index) => index);

describe("bindBatches", () => {
  it("keeps every item, in order, with no batch over the limit", () => {
    const items = numbers(20_000);
    const batches = bindBatches(items, 7);

    expect(batches.flat()).toEqual(items);
    for (const batch of batches) {
      expect(batch.length * 7).toBeLessThanOrEqual(MAX_BIND_PARAMETERS);
    }
    // As full as the limit allows: 9,362 × 7 = 65,534.
    expect(batches.map((batch) => batch.length)).toEqual([9_362, 9_362, 1_276]);
  });

  it("leaves room for the parameters the rest of the statement binds", () => {
    const batches = bindBatches(numbers(MAX_BIND_PARAMETERS), 1, 2);

    expect(batches.map((batch) => batch.length)).toEqual([MAX_BIND_PARAMETERS - 2, 2]);
  });

  it("gives no batch for no items, and one for a few", () => {
    expect(bindBatches([], 10)).toEqual([]);
    expect(bindBatches([1, 2, 3], 10)).toEqual([[1, 2, 3]]);
  });

  it("refuses a size that no batch could fit", () => {
    expect(() => bindBatches([1], 0)).toThrow(RangeError);
    expect(() => bindBatches([1], -1)).toThrow(RangeError);
    expect(() => bindBatches([1], 1.5)).toThrow(RangeError);
    expect(() => bindBatches([1], MAX_BIND_PARAMETERS + 1)).toThrow(RangeError);
    expect(() => bindBatches([1], 1, MAX_BIND_PARAMETERS)).toThrow(RangeError);
    expect(() => bindBatches([1], 1, -1)).toThrow(RangeError);
  });
});

describe("insertBatches", () => {
  it("sizes an insert's batches by its table's column count", () => {
    const columns = Object.keys(getTableColumns(workoutImportRecords)).length;
    const batches = insertBatches(workoutImportRecords, numbers(100_000));

    expect(batches[0]).toHaveLength(Math.floor(MAX_BIND_PARAMETERS / columns));
    expect(batches.flat()).toHaveLength(100_000);
  });

  it("gives a narrower table larger batches", () => {
    const wide = insertBatches(workoutImportRecords, numbers(50_000))[0]?.length ?? 0;
    const narrow = insertBatches(estimated1rms, numbers(50_000))[0]?.length ?? 0;

    expect(narrow).toBeGreaterThan(wide);
  });
});
