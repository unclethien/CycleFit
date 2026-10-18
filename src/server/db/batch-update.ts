import { sql, type AnyColumn, type SQL } from "drizzle-orm";

/**
 * The SQL types a `valueByKey` branch is cast to. A closed list, because the
 * name is written into the statement with `sql.raw`.
 */
type BranchType = "text" | "integer" | "boolean";

type BranchValue = string | number | boolean | null;

/**
 * One column's new value for each of several rows, as a single expression:
 * `case key when k1 then v1 when k2 then v2 ... end`.
 *
 * Lets one `UPDATE ... WHERE key IN (...)` give every row its own value, where a
 * loop would send a statement per row. Each branch is cast to `type` because an
 * untyped parameter in a `case` result resolves to text, which a boolean or
 * integer column will not take. A key that matches no branch reads as null, so
 * the caller's WHERE has to list exactly the keys it passes. A key listed twice
 * takes its first value, so a caller that means "last one wins" collapses
 * duplicates first.
 */
export function valueByKey(
  key: AnyColumn,
  type: BranchType,
  entries: readonly (readonly [string, BranchValue])[],
): SQL {
  const branches = entries.map(
    ([entryKey, value]) => sql`when ${entryKey} then ${value}::${sql.raw(type)}`,
  );
  return sql`case ${key} ${sql.join(branches, sql` `)} end`;
}
