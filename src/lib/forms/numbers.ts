/**
 * A number input's value as a number, or null when it holds nothing.
 *
 * `Number("")` is 0 and `Number(undefined)` is NaN, and react-hook-form hands a
 * registered field either of those depending on whether the input has been
 * touched — so a blank optional box reaches Zod as "0 is not positive" or as a
 * type error rather than as the absent value it is. Every optional number on
 * every form here goes through this.
 *
 * Browser-bundled: no `server-only`, no Drizzle.
 */
export function nullableNumber(value: unknown): number | null {
  if (value === "" || value === null || value === undefined) return null;

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
