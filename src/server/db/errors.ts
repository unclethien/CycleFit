import "server-only";

/** Postgres SQLSTATE for a unique-constraint violation. */
const UNIQUE_VIOLATION = "23505";

/**
 * Whether a thrown value is a Postgres unique-constraint violation.
 *
 * Two things make this less obvious than it looks. `node-postgres` puts the
 * SQLSTATE on the error object rather than in the message, so matching the code
 * is the stable test — message text is localized and version-dependent. And
 * drizzle wraps driver errors in `DrizzleQueryError`, which carries no `code`
 * of its own and keeps the `DatabaseError` on `cause`. Checking only the
 * top-level object therefore never matches, and a caller relying on it silently
 * degrades to rethrowing — a raw 500 where a handled case was intended.
 *
 * Walking the cause chain covers both shapes and any future re-wrapping.
 */
export function isUniqueViolation(error: unknown): boolean {
  return hasSqlState(error, UNIQUE_VIOLATION);
}

/** Constraint/index name reported by Postgres for a unique violation. */
export function uniqueViolationConstraint(error: unknown): string | null {
  for (let current = error, depth = 0; depth < 5; depth += 1) {
    if (typeof current !== "object" || current === null) return null;

    if (
      (current as { code?: unknown }).code === UNIQUE_VIOLATION &&
      typeof (current as { constraint?: unknown }).constraint === "string"
    ) {
      return (current as { constraint: string }).constraint;
    }

    current = (current as { cause?: unknown }).cause;
  }

  return null;
}

function hasSqlState(error: unknown, code: string): boolean {
  // Bounded so a cyclic `cause` cannot spin. Nothing nests this deeply.
  for (let current = error, depth = 0; depth < 5; depth += 1) {
    if (typeof current !== "object" || current === null) return false;

    if ((current as { code?: unknown }).code === code) return true;

    current = (current as { cause?: unknown }).cause;
  }

  return false;
}
