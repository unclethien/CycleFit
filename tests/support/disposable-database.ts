/**
 * Refuses destructive test setup on any database that is not known to be
 * disposable.
 *
 * The integration suite deletes every user (and user deletion cascades to
 * workouts); the e2e reset clears identity and replaces the exercise catalog.
 * Both honour whatever connection setting the shell already holds, so a
 * development `DATABASE_URL` left exported would point them at real data. The
 * check asks the connection which database it actually reached — not the text
 * of the URL — and accepts only the suite's own names: the local default and
 * the per-worktree `<default>_<name>` databases.
 *
 * Messages name the database and the setting, never the connection string: a
 * URL carries a password.
 */

export type DisposableSuite = "integration" | "e2e";

const SUITES: Record<DisposableSuite, { base: string; setting: string }> = {
  integration: { base: "cyclefit_test", setting: "DATABASE_URL" },
  e2e: { base: "cyclefit_e2e", setting: "E2E_DATABASE_URL" },
};

/** Anything that runs a query the way a `pg` Pool or Client does. */
export interface DatabaseConnection {
  query(text: string): Promise<{ rows: unknown[] }>;
}

/** A refusal, kept distinct from a connection failure so callers can pass it through unwrapped. */
export class DisposableDatabaseError extends Error {
  override readonly name = "DisposableDatabaseError";
}

/** `cyclefit_test` / `cyclefit_test_<name>` for integration, the `cyclefit_e2e` pair for e2e. */
export function isDisposableDatabase(suite: DisposableSuite, name: string): boolean {
  const { base } = SUITES[suite];
  const prefix = `${base}_`;
  return name === base || (name.startsWith(prefix) && name.length > prefix.length);
}

/**
 * Fails unless `connection` is connected to a disposable database for `suite`.
 * Call it before the first write, on the same connection settings the tests
 * write through. A connection failure propagates unchanged.
 */
export async function assertDisposableDatabase(
  connection: DatabaseConnection,
  suite: DisposableSuite,
): Promise<void> {
  const result = await connection.query("select current_database()");
  const row = result.rows[0] as { current_database?: unknown } | undefined;
  const name = typeof row?.current_database === "string" ? row.current_database : "";

  if (isDisposableDatabase(suite, name)) return;

  const { base, setting } = SUITES[suite];
  throw new DisposableDatabaseError(
    [
      "",
      `Refusing to run the ${suite} suite: it is connected to database "${name}",`,
      `which is not a disposable test database. The suite deletes data, so it`,
      `runs only on ${base} or ${base}_<name>.`,
      "",
      `Point ${setting} at one of those, or unset it to use the local default.`,
      `Do not leave a development ${setting} exported when running the suite.`,
      "",
    ].join("\n"),
  );
}

/**
 * The database name from a connection URL, for messages that must not echo
 * the URL itself. Anything unparseable becomes a fixed placeholder.
 */
export function databaseNameFromUrl(url: string): string {
  try {
    const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
    return name === "" ? "(unreadable)" : name;
  } catch {
    return "(unreadable)";
  }
}
