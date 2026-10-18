/**
 * A number from a `numeric` column's text (or from a number), or null when
 * nothing is there or what is there is not a finite number.
 *
 * Postgres hands `numeric` back as a string, and `Number()` of a malformed one
 * is NaN, which would flow into arithmetic and comparisons as if it were a
 * value. An empty or blank string is as malformed as any other (`Number("")` is
 * 0, a load nobody wrote), so it reads as null too. The editor and the readers work in numbers, so a column is parsed once
 * on the way out rather than in a component, where a forgotten `Number()` would
 * concatenate a load onto a stepper's increment.
 *
 * Browser-safe: no `server-only`, no Drizzle.
 */
export function parseNumeric(value: string | number | null | undefined): number | null {
  if (value == null) return null;
  if (typeof value === "string" && value.trim() === "") return null;

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
