import { getTableColumns, type Table } from "drizzle-orm";

/**
 * Batches that keep one statement under Postgres' bind-parameter limit.
 *
 * Free of `server-only` and relative-imported by `src/server/services/records.ts`,
 * so it loads under plain Node from `scripts/backfill-records.ts` as well.
 */

/**
 * The most bind parameters one statement may carry. The wire protocol counts
 * them in 16 bits, and a statement over it is refused (`08P01`) before it runs.
 */
export const MAX_BIND_PARAMETERS = 65_535;

/**
 * `items` split into consecutive batches, in order, each binding at most
 * `MAX_BIND_PARAMETERS`: `perItem` parameters for every item plus `fixed` for
 * the rest of the statement.
 */
export function bindBatches<T>(items: readonly T[], perItem: number, fixed = 0): T[][] {
  const size = Math.floor((MAX_BIND_PARAMETERS - fixed) / perItem);

  if (
    !Number.isInteger(perItem) ||
    perItem < 1 ||
    !Number.isInteger(fixed) ||
    fixed < 0 ||
    size < 1
  ) {
    throw new RangeError(
      `No batch of ${String(perItem)}-parameter items fits beside ${String(fixed)} more.`,
    );
  }

  const batches: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    batches.push(items.slice(start, start + size));
  }

  return batches;
}

/**
 * The rows of a multi-row INSERT into `table`, batched.
 *
 * Sized by the table's column count, which bounds what one row binds: Drizzle
 * writes every column of every row, each as a parameter or as `default`. For an
 * insert that binds nothing outside its VALUES list, such as `ON CONFLICT DO
 * NOTHING`. Assumes each column value binds at most one parameter, so a value
 * written as a multi-parameter `sql` template needs its own sizing.
 */
export function insertBatches<T>(table: Table, rows: readonly T[]): T[][] {
  return bindBatches(rows, Object.keys(getTableColumns(table)).length);
}
